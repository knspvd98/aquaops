const { median } = require('../lib/context');
const { normalizeAddressKey } = require('./duplicate-detection');
const { getRegionalSettings } = require('../lib/workflow');
const { localDateTime, localDayStart } = require('../lib/regional.mjs');
const serialize = require('../serializers');

const DEFAULT_SLA_MINUTES = Object.freeze({ critical: 60, high: 240, normal: 1440, low: 2880 });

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

  function loadCategorySlaMap(organizationId) {
    const rows = db.prepare(`
      SELECT name_en, name_ru, sla_minutes FROM organization_categories
      WHERE organization_id = ? AND active = 1
    `).all(organizationId);
    const map = new Map();
    for (const r of rows) {
      map.set(String(r.name_en || '').toLowerCase(), Number(r.sla_minutes));
      map.set(String(r.name_ru || '').toLowerCase(), Number(r.sla_minutes));
    }
    return map;
  }

  function slaTargetForOrder(order, categorySlaMap, prioritySla) {
    const byCategory = categorySlaMap.get(String(order.category || '').toLowerCase());
    if (Number.isFinite(byCategory) && byCategory > 0) return byCategory;
    return prioritySla[order.priority] || prioritySla.normal;
  }

  function filterOrders(rawOrders, query) {
    const priorityFilter = ['low', 'normal', 'high', 'critical'].includes(query.priority) ? query.priority : '';
    const categoryFilter = typeof query.category === 'string' && query.category.trim() ? query.category.trim() : '';
    const districtFilter = typeof query.district === 'string' && query.district.trim() ? query.district.trim() : '';
    const domainFilter = ['water_supply', 'sewer', 'general'].includes(query.serviceDomain) ? query.serviceDomain : '';
    return rawOrders.filter((item) =>
      (!priorityFilter || item.priority === priorityFilter) &&
      (!categoryFilter || item.category === categoryFilter) &&
      (!districtFilter || (item.district || '').toLowerCase() === districtFilter.toLowerCase()) &&
      (!domainFilter || (item.service_domain || 'water_supply') === domainFilter)
    );
  }

  function reportRange(organizationId, query, now) {
    const allowedDays = new Set([1, 7, 30, 90]);
    const requestedDays = Number(query.days);
    const days = allowedDays.has(requestedDays) ? requestedDays : 30;
    const settings = getRegionalSettings(db, organizationId);
    const timeZone = settings.timezone || 'UTC';
    const localDay = (timestamp) => localDateTime(timestamp, timeZone).slice(0, 10);
    const to = query.to && !Number.isNaN(new Date(query.to).getTime())
      ? new Date(query.to)
      : now;
    const lastDay = Date.parse(localDay(to) + 'T00:00Z');
    const defaultStart = new Date(lastDay - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const from = query.from && !Number.isNaN(new Date(query.from).getTime())
      ? new Date(query.from)
      : localDayStart(defaultStart, timeZone);
    return { days, settings, timeZone, localDay, lastDay, from, to };
  }

  function readOrders(organizationId) {
    return db.prepare(`
      SELECT work_orders.*,
        (SELECT MIN(created_at) FROM audit_events
          WHERE entity_type = 'work_order' AND entity_id = work_orders.id
            AND organization_id = work_orders.organization_id
            AND action IN ('updated', 'auto_assigned', 'crew_dispatched')) AS first_response_at
      FROM work_orders
      WHERE work_orders.organization_id = ? ORDER BY work_orders.created_at DESC
    `).all(organizationId);
  }

  const closedWork = (item) => ['resolved', 'closed'].includes(item.status);
  const completionTime = (item) => item.resolved_at || item.updated_at;
  const restoringMinutes = (outage) => (new Date(outage.actual_restore_at || outage.updated_at) - new Date(outage.actual_start_at || outage.start_at)) / 60_000;
  const responseTime = (item) => item.first_response_at ? (Date.parse(item.first_response_at) - Date.parse(item.created_at)) / 60_000 : NaN;
  const durationIsValid = (value) => Number.isFinite(value) && value >= 0;

  function readIncidents(organizationId, query) {
    const priority = Object.hasOwn(DEFAULT_SLA_MINUTES, query.priority) ? query.priority : '';
    const category = typeof query.category === 'string' && query.category !== 'all' ? query.category : '';
    const district = typeof query.district === 'string' && query.district !== 'all' ? query.district.toLowerCase() : '';
    return db.prepare('SELECT * FROM incidents WHERE organization_id = ? ORDER BY created_at DESC').all(organizationId)
      .filter((incident) => (!priority || incident.priority === priority)
        && (!category || incident.category === category)
        && (!district || (incident.district || '').toLowerCase() === district));
  }

  function computeAnalytics(organizationId, query = {}) {
    const now = new Date();
    const { days, settings, timeZone, localDay, lastDay, from, to } = reportRange(organizationId, query, now);
    const spanMs = Math.max(86_400_000, to.getTime() - from.getTime());
    const prevFromIso = new Date(from.getTime() - spanMs).toISOString();
    const fromIso = from.toISOString();
    const toIso = to.toISOString();
    const priorityFilter = ['low', 'normal', 'high', 'critical'].includes(query.priority) ? query.priority : '';
    const categoryFilter = typeof query.category === 'string' && query.category.trim() ? query.category.trim() : '';
    const districtFilter = typeof query.district === 'string' && query.district.trim() ? query.district.trim() : '';
    const domainFilter = ['water_supply', 'sewer', 'general'].includes(query.serviceDomain) ? query.serviceDomain : '';

    const categorySlaMap = loadCategorySlaMap(organizationId);
    const prioritySla = { ...DEFAULT_SLA_MINUTES, ...settings.workflowPolicy?.prioritySlaMinutes };
    const deadlineForOrder = (item) => item.due_at
      ? Date.parse(item.due_at)
      : Date.parse(item.created_at) + slaTargetForOrder(item, categorySlaMap, prioritySla) * 60_000;
    const withinSla = (item) => Date.parse(item.resolved_at || item.updated_at) <= deadlineForOrder(item);

    const allOrders = filterOrders(readOrders(organizationId), query);
    const periodOrders = allOrders.filter((item) => item.created_at >= fromIso && item.created_at <= toIso);
    const prevOrders = allOrders.filter((item) => item.created_at >= prevFromIso && item.created_at < fromIso);

    const resolvedInPeriod = allOrders.filter((item) => {
      const completionTs = item.resolved_at || item.updated_at;
      return ['resolved', 'closed'].includes(item.status) && completionTs >= fromIso && completionTs <= toIso;
    });
    const prevResolved = allOrders.filter((item) => {
      const completionTs = item.resolved_at || item.updated_at;
      return ['resolved', 'closed'].includes(item.status) && completionTs >= prevFromIso && completionTs < fromIso;
    });

    const isOverdueOrder = (item) => now.getTime() > deadlineForOrder(item);
    const backlog = allOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
    const overdueWorkOrders = backlog.filter(isOverdueOrder);

    const responseMinutes = periodOrders.map(responseTime).filter(durationIsValid);

    const resolutionMinutes = resolvedInPeriod
      .map((item) => (new Date(item.resolved_at || item.updated_at) - new Date(item.created_at)) / 60_000)
      .filter((value) => Number.isFinite(value) && value >= 0);

    const resolvedCohort = periodOrders.filter((item) => ['resolved', 'closed'].includes(item.status));
    const resolvedWithinSla = resolvedCohort.filter(withinSla).length;

    const prevResolvedCohort = prevOrders.filter((item) => ['resolved', 'closed'].includes(item.status));
    const prevWithinSla = prevResolvedCohort.filter(withinSla).length;

    const dailyMap = new Map();
    const firstDay = Date.parse(localDay(from) + 'T00:00Z');
    const spanDays = Math.max(1, Math.min(91, (lastDay - firstDay) / 86_400_000 + 1));
    for (let offset = spanDays - 1; offset >= 0; offset -= 1) {
      const date = new Date(lastDay - offset * 86_400_000).toISOString().slice(0, 10);
      dailyMap.set(date, { date, received: 0, resolved: 0 });
    }
    periodOrders.forEach((item) => {
      const bucket = dailyMap.get(localDay(item.created_at));
      if (bucket) bucket.received += 1;
    });
    resolvedInPeriod.forEach((item) => {
      const bucket = dailyMap.get(localDay(item.resolved_at || item.updated_at));
      if (bucket) bucket.resolved += 1;
    });

    const priorities = ['critical', 'high', 'normal', 'low'].map((priority) => {
      const cohort = periodOrders.filter((item) => item.priority === priority);
      const completed = cohort.filter((item) => ['resolved', 'closed'].includes(item.status));
      const within = completed.filter(withinSla).length;
      const openBreaches = backlog.filter((item) =>
        item.priority === priority && isOverdueOrder(item)
      ).length;
      return {
        priority,
        targetMinutes: prioritySla[priority],
        received: cohort.length,
        completed: completed.length,
        completedWithinTarget: within,
        openBreaches,
        compliance: completed.length ? Math.round((within / completed.length) * 100) : null
      };
    });

    const categoryCounts = new Map();
    const domainCounts = { water_supply: 0, sewer: 0, general: 0 };
    const workTypeCounts = new Map();
    periodOrders.forEach((item) => {
      categoryCounts.set(item.category, (categoryCounts.get(item.category) || 0) + 1);
      const dom = item.service_domain || 'water_supply';
      domainCounts[dom] = (domainCounts[dom] || 0) + 1;
      const wt = item.work_type || 'emergency';
      workTypeCounts.set(wt, (workTypeCounts.get(wt) || 0) + 1);
    });

    const crewWorkload = db.prepare(`
      SELECT id, name, status, shift_name, specialization FROM crews WHERE organization_id = ? ORDER BY name
    `).all(organizationId).map((crew) => ({
      id: crew.id,
      name: crew.name,
      status: crew.status,
      specialization: crew.specialization || 'water_supply',
      shiftName: crew.shift_name || 'Day shift',
      active: backlog.filter((item) => item.assigned_crew_id === crew.id).length,
      resolved: resolvedInPeriod.filter((item) => item.assigned_crew_id === crew.id).length
    }));

    // Incidents analytics (exclude cancelled from active/resolution metrics)
    const allIncidents = readIncidents(organizationId, query);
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
      .map(restoringMinutes).filter(durationIsValid);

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

    // Asset maintenance & PM metrics
    const todayIso = localDay(now);
    const assets = db.prepare('SELECT * FROM network_assets WHERE organization_id = ?').all(organizationId);
    const overdueServices = assets.filter((a) => a.next_service_at && a.next_service_at < todayIso && a.status !== 'retired').length;
    const duePmSchedules = db.prepare(`
      SELECT COUNT(*) AS count FROM asset_pm_schedules
      WHERE organization_id = ? AND active = 1 AND SUBSTR(next_due_at, 1, 10) <= ?
    `).get(organizationId, todayIso).count;
    const recentAssetEvents = db.prepare(`
      SELECT COUNT(*) AS count FROM asset_events
      WHERE organization_id = ? AND performed_at >= ? AND performed_at <= ?
    `).get(organizationId, fromIso, toIso).count;

    // Omnichannel communication metrics
    const commStats = db.prepare(`
      SELECT
        COUNT(*) AS total_threads,
        SUM(CASE WHEN status IN ('open', 'pending') THEN 1 ELSE 0 END) AS open_threads,
        SUM(unread_count) AS unread_messages,
        SUM(CASE WHEN channel = 'telegram' THEN 1 ELSE 0 END) AS telegram_threads
      FROM comm_threads WHERE organization_id = ?
    `).get(organizationId);

    const slaCompliance = resolvedCohort.length ? Math.round((resolvedWithinSla / resolvedCohort.length) * 100) : null;
    const prevSlaCompliance = prevResolvedCohort.length ? Math.round((prevWithinSla / prevResolvedCohort.length) * 100) : null;

    return {
      range: { days, from: fromIso, to: toIso, previousFrom: prevFromIso, timeZone },
      filters: {
        priority: priorityFilter || 'all',
        category: categoryFilter || 'all',
        district: districtFilter || 'all',
        serviceDomain: domainFilter || 'all'
      },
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
        slaCompliance
      },
      previousPeriod: {
        received: prevOrders.length,
        resolved: prevResolved.length,
        slaCompliance: prevSlaCompliance
      },
      metricDefinitions: {
        slaCompliance: {
          title: 'SLA Compliance (%)',
          sampleSize: resolvedCohort.length,
          formula: 'resolved_within_target / resolved_in_cohort * 100',
          inputs: `${resolvedWithinSla} of ${resolvedCohort.length} resolved orders from this period`,
          exclusions: 'Open orders still within SLA are excluded from the denominator; targets use organization category SLA rules or priority defaults.',
          usesCategoryRules: categorySlaMap.size > 0
        },
        medianResponseMinutes: {
          title: 'Median First Response Time (min)',
          sampleSize: responseMinutes.length,
          formula: 'median(first_staff_audit_action_at - created_at)',
          inputs: `${responseMinutes.length} work orders with recorded staff triage/dispatch action`,
          exclusions: 'Orders with no staff action yet are excluded.'
        },
        medianResolutionMinutes: {
          title: 'Median Resolution Time (min)',
          sampleSize: resolutionMinutes.length,
          formula: 'median(resolved_at - created_at)',
          inputs: `${resolutionMinutes.length} work orders resolved/closed during the selected window`,
          exclusions: 'Currently open backlog is excluded.'
        },
        medianOutageRestorationMinutes: {
          title: 'Median Outage Restoration (min)',
          sampleSize: restoredOutageMinutes.length,
          formula: 'median(actual_restore_at - actual_start_at)',
          inputs: `${restoredOutageMinutes.length} restored outages in period`,
          exclusions: 'Cancelled and still-active outages are excluded.'
        }
      },
      daily: [...dailyMap.values()],
      priorities,
      serviceDomains: domainCounts,
      workTypes: [...workTypeCounts.entries()].map(([workType, count]) => ({ workType, count })).sort((a, b) => b.count - a.count),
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
      communications: {
        totalThreads: Number(commStats?.total_threads || 0),
        openThreads: Number(commStats?.open_threads || 0),
        unreadMessages: Number(commStats?.unread_messages || 0),
        telegramThreads: Number(commStats?.telegram_threads || 0)
      },
      maintenance: {
        totalAssets: assets.length,
        criticalAssets: assets.filter((a) => a.condition === 'critical').length,
        poorAssets: assets.filter((a) => a.condition === 'poor').length,
        overdueServices,
        duePmSchedules: Number(duePmSchedules || 0),
        eventsInPeriod: Number(recentAssetEvents || 0)
      }
    };
  }

  app.get('/api/analytics', authenticate, requireStaff, (req, res) => {
    res.json(computeAnalytics(req.user.organization_id, req.query));
  });

  // Drill-down endpoint returning exact contributing records for any KPI
  app.get('/api/analytics/drilldown', authenticate, requireStaff, (req, res) => {
    const metric = String(req.query.metric || 'backlog');
    const orgId = req.user.organization_id;
    const now = new Date();
    const { from, to, settings, localDay } = reportRange(orgId, req.query, now);
    const fromIso = from.toISOString();
    const toIso = to.toISOString();
    const inRange = (value) => value >= fromIso && value <= toIso;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? req.query.day : '';
    const inBucket = (value) => inRange(value) && (!day || localDay(value) === day);
    const filtered = filterOrders(readOrders(orgId), req.query);

    const sendOrders = (items) => res.json({
      metric, entityType: 'work_order', total: items.length, items: items.map(serialize.workOrder)
    });
    if (metric === 'overdue') {
      const prioritySla = { ...DEFAULT_SLA_MINUTES, ...settings.workflowPolicy?.prioritySlaMinutes };
      const categorySlaMap = loadCategorySlaMap(orgId);
      return sendOrders(filtered.filter((item) => {
        if (closedWork(item)) return false;
        const target = slaTargetForOrder(item, categorySlaMap, prioritySla);
        const deadline = item.due_at ? Date.parse(item.due_at) : Date.parse(item.created_at) + target * 60_000;
        return now.getTime() > deadline;
      }));
    }
    if (metric === 'unassigned') return sendOrders(filtered.filter((item) => !closedWork(item) && !item.assigned_crew_id));
    if (metric === 'backlog') return sendOrders(filtered.filter((item) => !closedWork(item)));
    if (metric === 'received') return sendOrders(filtered.filter((item) => inBucket(item.created_at)));
    if (metric === 'first_response') return sendOrders(filtered.filter((item) => inRange(item.created_at) && durationIsValid(responseTime(item))));
    if (metric === 'resolved') return sendOrders(filtered.filter((item) => closedWork(item) && inBucket(completionTime(item))));
    if (metric === 'sla_cohort') return sendOrders(filtered.filter((item) => closedWork(item) && inRange(item.created_at)));
    if (metric === 'restored_outages') {
      const items = db.prepare("SELECT * FROM outages WHERE organization_id = ? AND status = 'resolved' AND ((actual_restore_at IS NOT NULL AND actual_restore_at != '') OR (updated_at IS NOT NULL AND updated_at != '')) ORDER BY created_at DESC")
        .all(orgId).filter((item) => inRange(item.created_at) && durationIsValid(restoringMinutes(item))).map(serialize.outage);
      return res.json({ metric, entityType: 'outage', total: items.length, items });
    }
    if (metric === 'active_outages') {
      const items = db.prepare("SELECT * FROM outages WHERE organization_id = ? AND status = 'active' ORDER BY start_at DESC")
        .all(orgId).map((o) => serialize.outage(o));
      return res.json({ metric, entityType: 'outage', total: items.length, items });
    }
    if (metric === 'active_incidents') {
      const items = readIncidents(orgId, req.query).filter((item) => !['closed', 'cancelled'].includes(item.status));
      return res.json({ metric, entityType: 'incident', total: items.length, items });
    }
    if (metric === 'critical_assets') {
      const items = db.prepare("SELECT * FROM network_assets WHERE organization_id = ? AND condition IN ('critical', 'poor') ORDER BY asset_code")
        .all(orgId).map(serialize.asset);
      return res.json({ metric, entityType: 'asset', total: items.length, items });
    }
    res.json({ metric, entityType: 'work_order', total: filtered.length, items: filtered.slice(0, 100).map(serialize.workOrder) });
  });

  app.get('/api/analytics/export', authenticate, requireStaff, (req, res) => {
    const data = computeAnalytics(req.user.organization_id, req.query);
    const format = String(req.query.format || 'csv').toLowerCase();
    const lang = String(req.query.lang || 'en').toLowerCase() === 'ru' ? 'ru' : 'en';
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="aquaops-report-${stamp}.json"`
      });
      return res.send(JSON.stringify(data, null, 2));
    }
    const L = lang === 'ru'
      ? {
          hdr: ['Раздел', 'Показатель', 'Значение', 'Подробности'],
          sum: 'Сводка',
          from: 'Период с',
          to: 'Период по',
          days: `${data.range.days} дн.`,
          inc: 'Активные инциденты',
          incD: 'Без закрытых и отмененных',
          rec: 'Поступило заявок',
          prev: 'Прошлый период',
          res: 'Выполнено заявок',
          open: 'Открытый бэклог',
          ovd: 'просрочено',
          resp: 'Медиана реакции (мин)',
          respD: 'До первого действия диспетчера',
          resol: 'Медиана выполнения (мин)',
          resolD: 'От создания до выполнения',
          outR: 'Медиана восстановления ХВС (мин)',
          outRD: 'Без отмененных отключений',
          sla: 'Соблюдение SLA (%)',
          crew: 'Загрузка бригад',
          rep: 'Повторные аварии по адресам',
          dist: 'Распределение по районам',
          na: 'Н/Д'
        }
      : {
          hdr: ['Section', 'Metric', 'Value', 'Detail'],
          sum: 'Summary',
          from: 'Period From',
          to: 'Period To',
          days: `${data.range.days} days`,
          inc: 'Active Incidents',
          incD: 'Excludes closed and cancelled',
          rec: 'Work Orders Received',
          prev: 'Previous period',
          res: 'Work Orders Resolved',
          open: 'Open Backlog',
          ovd: 'overdue',
          resp: 'Median Response (min)',
          respD: 'First staff action',
          resol: 'Median Resolution (min)',
          resolD: 'Created to resolved',
          outR: 'Median Outage Restoration (min)',
          outRD: 'Excludes cancelled',
          sla: 'SLA Compliance (%)',
          crew: 'Crew Workload',
          rep: 'Repeated Failures',
          dist: 'District Distribution',
          na: 'N/A'
        };
    const lines = [
      L.hdr.map(csvEscape).join(','),
      [L.sum, L.from, data.range.from, L.days].map(csvEscape).join(','),
      [L.sum, L.to, data.range.to, `Priority=${data.filters.priority};Category=${data.filters.category};District=${data.filters.district}`].map(csvEscape).join(','),
      [L.sum, L.inc, data.summary.activeIncidents, L.incD].map(csvEscape).join(','),
      [L.sum, L.rec, data.summary.received, `${L.prev}: ${data.previousPeriod.received}`].map(csvEscape).join(','),
      [L.sum, L.res, data.summary.resolved, `${L.prev}: ${data.previousPeriod.resolved}`].map(csvEscape).join(','),
      [L.sum, L.open, data.summary.backlog, `${data.summary.overdueWorkOrders} ${L.ovd}`].map(csvEscape).join(','),
      [L.sum, L.resp, data.summary.medianResponseMinutes ?? L.na, L.respD].map(csvEscape).join(','),
      [L.sum, L.resol, data.summary.medianResolutionMinutes ?? L.na, L.resolD].map(csvEscape).join(','),
      [L.sum, L.outR, data.summary.medianOutageRestorationMinutes ?? L.na, L.outRD].map(csvEscape).join(','),
      [L.sum, L.sla, data.summary.slaCompliance ?? L.na, data.metricDefinitions.slaCompliance.inputs].map(csvEscape).join(',')
    ];
    for (const c of data.crewWorkload) {
      lines.push([L.crew, c.name, `${c.active} / ${c.resolved}`, `${c.status} (${c.specialization})`].map(csvEscape).join(','));
    }
    for (const r of data.repeatedFailures) {
      lines.push([L.rep, r.address, r.count, r.categories.join('; ')].map(csvEscape).join(','));
    }
    for (const g of data.geographicDistribution) {
      lines.push([L.dist, g.district, g.workOrders, `${g.open} / ${g.critical}`].map(csvEscape).join(','));
    }
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="aquaops-report-${stamp}.csv"`
    });
    res.send((lang === 'ru' ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n');
  });
}

module.exports = { registerAnalyticsRoutes };
