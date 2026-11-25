const { median } = require('../lib/context');
const { normalizeAddressKey } = require('./duplicate-detection');

const SLA_TARGETS_MINUTES = Object.freeze({ critical: 60, high: 240, normal: 1440, low: 2880 });

function average(values) {
  if (!values.length) return null;
  return Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(1));
}

function csvEscape(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\r\n]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

function registerAnalyticsRoutes(app, ctx) {
  const { db, authenticate, requireStaff } = ctx;

  function computeAnalytics(organizationId, query = {}) {
    const allowedDays = new Set([1, 7, 30, 90]);
    const requestedDays = Number(query.days);
    const days = allowedDays.has(requestedDays) ? requestedDays : 30;
    const now = new Date();
    const from = query.from && !Number.isNaN(new Date(query.from).getTime())
      ? new Date(query.from)
      : new Date(now.getTime() - days * 86_400_000);
    const to = query.to && !Number.isNaN(new Date(query.to).getTime())
      ? new Date(query.to)
      : now;
    const fromIso = from.toISOString();
    const toIso = to.toISOString();
    const priorityFilter = ['low', 'normal', 'high', 'critical'].includes(query.priority) ? query.priority : '';
    const categoryFilter = typeof query.category === 'string' && query.category.trim() ? query.category.trim() : '';
    const districtFilter = typeof query.district === 'string' && query.district.trim() ? query.district.trim() : '';

    const rawOrders = db.prepare(`
      SELECT work_orders.*,
        (SELECT MIN(created_at) FROM audit_events
          WHERE entity_type = 'work_order' AND entity_id = work_orders.id
            AND organization_id = work_orders.organization_id
            AND action IN ('updated', 'auto_assigned', 'crew_dispatched')) AS first_response_at
      FROM work_orders
      WHERE work_orders.organization_id = ?
    `).all(organizationId);

    const allOrders = rawOrders.filter((item) =>
      (!priorityFilter || item.priority === priorityFilter) &&
      (!categoryFilter || item.category === categoryFilter) &&
      (!districtFilter || (item.district || '').toLowerCase() === districtFilter.toLowerCase())
    );

    const periodOrders = allOrders.filter((item) => item.created_at >= fromIso && item.created_at <= toIso);
    const resolvedInPeriod = allOrders.filter((item) => {
      const completionTs = item.resolved_at || item.updated_at;
      return ['resolved', 'closed'].includes(item.status) && completionTs >= fromIso && completionTs <= toIso;
    });
    const backlog = allOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
    const overdueWorkOrders = backlog.filter((item) => {
      const target = SLA_TARGETS_MINUTES[item.priority] || 1440;
      const deadline = item.due_at ? new Date(item.due_at).getTime() : new Date(item.created_at).getTime() + target * 60_000;
      return now.getTime() > deadline;
    });

    const responseMinutes = periodOrders
      .filter((item) => item.first_response_at)
      .map((item) => (new Date(item.first_response_at) - new Date(item.created_at)) / 60_000)
      .filter((value) => Number.isFinite(value) && value >= 0);

    const resolutionMinutes = resolvedInPeriod
      .map((item) => (new Date(item.resolved_at || item.updated_at) - new Date(item.created_at)) / 60_000)
      .filter((value) => Number.isFinite(value) && value >= 0);

    const resolvedCohort = periodOrders.filter((item) => ['resolved', 'closed'].includes(item.status));
    const resolvedWithinSla = resolvedCohort.filter((item) => {
      const elapsed = (new Date(item.resolved_at || item.updated_at) - new Date(item.created_at)) / 60_000;
      return elapsed <= (SLA_TARGETS_MINUTES[item.priority] || 1440);
    }).length;

    const dailyMap = new Map();
    const spanDays = Math.max(1, Math.min(90, Math.ceil((to.getTime() - from.getTime()) / 86_400_000)));
    for (let offset = spanDays - 1; offset >= 0; offset -= 1) {
      const date = new Date(to.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
      dailyMap.set(date, { date, received: 0, resolved: 0 });
    }
    periodOrders.forEach((item) => {
      const bucket = dailyMap.get(item.created_at.slice(0, 10));
      if (bucket) bucket.received += 1;
    });
    resolvedInPeriod.forEach((item) => {
      const bucket = dailyMap.get((item.resolved_at || item.updated_at).slice(0, 10));
      if (bucket) bucket.resolved += 1;
    });

    const priorities = ['critical', 'high', 'normal', 'low'].map((priority) => {
      const cohort = periodOrders.filter((item) => item.priority === priority);
      const completed = cohort.filter((item) => ['resolved', 'closed'].includes(item.status));
      const within = completed.filter((item) =>
        (new Date(item.resolved_at || item.updated_at) - new Date(item.created_at)) / 60_000 <= SLA_TARGETS_MINUTES[priority]
      ).length;
      const openBreaches = backlog.filter((item) =>
        item.priority === priority && (now - new Date(item.created_at)) / 60_000 > SLA_TARGETS_MINUTES[priority]
      ).length;
      return {
        priority,
        targetMinutes: SLA_TARGETS_MINUTES[priority],
        received: cohort.length,
        completed: completed.length,
        completedWithinTarget: within,
        openBreaches,
        compliance: completed.length ? Math.round((within / completed.length) * 100) : null
      };
    });

    const categoryCounts = new Map();
    periodOrders.forEach((item) => categoryCounts.set(item.category, (categoryCounts.get(item.category) || 0) + 1));

    const crewWorkload = db.prepare(`
      SELECT id, name, status, shift_name FROM crews WHERE organization_id = ? ORDER BY name
    `).all(organizationId).map((crew) => ({
      id: crew.id,
      name: crew.name,
      status: crew.status,
      shiftName: crew.shift_name || 'Day shift',
      active: backlog.filter((item) => item.assigned_crew_id === crew.id).length,
      resolved: resolvedInPeriod.filter((item) => item.assigned_crew_id === crew.id).length
    }));

    // Incidents analytics (exclude cancelled from active/resolution metrics)
    const allIncidents = db.prepare(`
      SELECT * FROM incidents WHERE organization_id = ?
    `).all(organizationId).filter((inc) =>
      (!priorityFilter || inc.priority === priorityFilter) &&
      (!categoryFilter || inc.category === categoryFilter) &&
      (!districtFilter || (inc.district || '').toLowerCase() === districtFilter.toLowerCase())
    );
    const activeIncidents = allIncidents.filter((inc) => !['closed', 'cancelled'].includes(inc.status));
    const incidentCategories = new Map();
    const incidentStatuses = new Map();
    allIncidents.forEach((inc) => {
      incidentStatuses.set(inc.status, (incidentStatuses.get(inc.status) || 0) + 1);
      if (inc.status !== 'cancelled' && inc.created_at >= fromIso && inc.created_at <= toIso) {
        incidentCategories.set(inc.category || 'Leak', (incidentCategories.get(inc.category || 'Leak') || 0) + 1);
      }
    });

    // Repeated failures (normalized addresses with >= 2 work orders in period)
    const addressGroups = new Map();
    for (const order of periodOrders) {
      const key = normalizeAddressKey(order.address);
      if (!key) continue;
      const entry = addressGroups.get(key) || { address: order.address, district: order.district || '', count: 0, categories: new Set(), lastAt: order.created_at };
      entry.count += 1;
      entry.categories.add(order.category);
      if (order.created_at > entry.lastAt) entry.lastAt = order.created_at;
      addressGroups.set(key, entry);
    }
    const repeatedFailures = [...addressGroups.values()]
      .filter((entry) => entry.count >= 2)
      .map((entry) => ({
        address: entry.address,
        district: entry.district,
        count: entry.count,
        categories: [...entry.categories],
        lastReportedAt: entry.lastAt
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

    // Outage restoration metrics (excluding cancelled outages from restoration times)
    const allOutages = db.prepare('SELECT * FROM outages WHERE organization_id = ?').all(organizationId);
    const periodOutages = allOutages.filter((o) => o.created_at >= fromIso && o.created_at <= toIso && o.status !== 'cancelled');
    const restoredOutageMinutes = periodOutages
      .filter((o) => o.status === 'resolved' && (o.actual_restore_at || o.updated_at))
      .map((o) => (new Date(o.actual_restore_at || o.updated_at) - new Date(o.actual_start_at || o.start_at)) / 60_000)
      .filter((v) => Number.isFinite(v) && v >= 0);

    // Geographic distribution by district
    const districtMap = new Map();
    for (const order of periodOrders) {
      const d = order.district || 'Unassigned district';
      const entry = districtMap.get(d) || { district: d, workOrders: 0, open: 0, critical: 0 };
      entry.workOrders += 1;
      if (!['resolved', 'closed'].includes(order.status)) entry.open += 1;
      if (order.priority === 'critical') entry.critical += 1;
      districtMap.set(d, entry);
    }
    const geographicDistribution = [...districtMap.values()].sort((a, b) => b.workOrders - a.workOrders);

    // Asset maintenance metrics
    const todayIso = now.toISOString().slice(0, 10);
    const assets = db.prepare('SELECT * FROM network_assets WHERE organization_id = ?').all(organizationId);
    const overdueServices = assets.filter((a) => a.next_service_at && a.next_service_at < todayIso && a.status !== 'retired').length;
    const recentAssetEvents = db.prepare(`
      SELECT COUNT(*) AS count FROM asset_events
      WHERE organization_id = ? AND performed_at >= ? AND performed_at <= ?
    `).get(organizationId, fromIso, toIso).count;

    return {
      range: { days, from: fromIso, to: toIso },
      filters: { priority: priorityFilter || 'all', category: categoryFilter || 'all', district: districtFilter || 'all' },
      summary: {
        received: periodOrders.length,
        resolved: resolvedInPeriod.length,
        backlog: backlog.length,
        overdueWorkOrders: overdueWorkOrders.length,
        unassigned: backlog.filter((item) => !item.assigned_crew_id).length,
        activeIncidents: activeIncidents.length,
        activeOutages: allOutages.filter((o) => o.status === 'active').length,
        cancelledOutages: allOutages.filter((o) => o.status === 'cancelled' && o.created_at >= fromIso && o.created_at <= toIso).length,
        medianResponseMinutes: median(responseMinutes),
        averageResponseMinutes: average(responseMinutes),
        medianResolutionMinutes: median(resolutionMinutes),
        averageResolutionMinutes: average(resolutionMinutes),
        medianOutageRestorationMinutes: median(restoredOutageMinutes),
        averageOutageRestorationMinutes: average(restoredOutageMinutes),
        slaCompliance: resolvedCohort.length ? Math.round((resolvedWithinSla / resolvedCohort.length) * 100) : null
      },
      daily: [...dailyMap.values()],
      priorities,
      categories: [...categoryCounts.entries()]
        .map(([category, count]) => ({ category, count }))
        .sort((first, second) => second.count - first.count),
      incidentBreakdown: {
        byStatus: [...incidentStatuses.entries()].map(([status, count]) => ({ status, count })),
        byCategory: [...incidentCategories.entries()].map(([category, count]) => ({ category, count }))
      },
      repeatedFailures,
      geographicDistribution,
      crewWorkload,
      maintenance: {
        totalAssets: assets.length,
        criticalAssets: assets.filter((a) => a.condition === 'critical').length,
        poorAssets: assets.filter((a) => a.condition === 'poor').length,
        overdueServices,
        eventsInPeriod: Number(recentAssetEvents || 0)
      }
    };
  }

  app.get('/api/analytics', authenticate, requireStaff, (req, res) => {
    res.json(computeAnalytics(req.user.organization_id, req.query));
  });

  app.get('/api/analytics/export', authenticate, requireStaff, (req, res) => {
    const data = computeAnalytics(req.user.organization_id, req.query);
    const format = String(req.query.format || 'csv').toLowerCase();
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="aquaops-report-${stamp}.json"`
      });
      return res.send(JSON.stringify(data, null, 2));
    }
    const lines = [
      ['Section', 'Metric', 'Value', 'Detail'].map(csvEscape).join(','),
      ['Summary', 'Period From', data.range.from, `${data.range.days} days`].map(csvEscape).join(','),
      ['Summary', 'Period To', data.range.to, `Priority=${data.filters.priority};Category=${data.filters.category};District=${data.filters.district}`].map(csvEscape).join(','),
      ['Summary', 'Active Incidents', data.summary.activeIncidents, 'Excludes closed and cancelled'].map(csvEscape).join(','),
      ['Summary', 'Work Orders Received', data.summary.received, 'In selected period'].map(csvEscape).join(','),
      ['Summary', 'Work Orders Resolved', data.summary.resolved, 'In selected period'].map(csvEscape).join(','),
      ['Summary', 'Open Backlog', data.summary.backlog, `${data.summary.overdueWorkOrders} overdue`].map(csvEscape).join(','),
      ['Summary', 'Median Response (min)', data.summary.medianResponseMinutes ?? 'N/A', 'First staff action'].map(csvEscape).join(','),
      ['Summary', 'Median Resolution (min)', data.summary.medianResolutionMinutes ?? 'N/A', 'Created to resolved'].map(csvEscape).join(','),
      ['Summary', 'Median Outage Restoration (min)', data.summary.medianOutageRestorationMinutes ?? 'N/A', 'Excludes cancelled'].map(csvEscape).join(','),
      ['Summary', 'SLA Compliance (%)', data.summary.slaCompliance ?? 'N/A', 'Period cohort'].map(csvEscape).join(',')
    ];
    for (const c of data.crewWorkload) {
      lines.push(['Crew Workload', c.name, `${c.active} active / ${c.resolved} resolved`, c.status].map(csvEscape).join(','));
    }
    for (const r of data.repeatedFailures) {
      lines.push(['Repeated Failures', r.address, r.count, r.categories.join('; ')].map(csvEscape).join(','));
    }
    for (const g of data.geographicDistribution) {
      lines.push(['District Distribution', g.district, g.workOrders, `${g.open} open / ${g.critical} critical`].map(csvEscape).join(','));
    }
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="aquaops-report-${stamp}.csv"`
    });
    res.send(lines.join('\r\n') + '\r\n');
  });
}

module.exports = { registerAnalyticsRoutes };
