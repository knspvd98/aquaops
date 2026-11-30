const { organizationDate } = require('../lib/organization-clock');
const { initializeInsertedOrder } = require('../lib/workflow');
const { randomUUID } = require('node:crypto');
const serialize = require('../serializers');
const validate = require('../validation');
const { canonicalAddressKey } = require('../gis/address-match');

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val) {
  if (!ISO_DATE_RE.test(String(val || ''))) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val;
}

function addDaysIso(dateStr, days) {
  const base = isValidIsoDate(dateStr) ? new Date(`${dateStr}T00:00:00Z`) : new Date();
  return new Date(base.getTime() + Number(days || 90) * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(fromDateStr, toDateStr) {
  const a = new Date(`${String(fromDateStr).slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${String(toDateStr).slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function registerAssetRoutes(app, ctx, options = {}) {
  const { db, authenticate, requireStaff, requireOperationalRole, writeAudit } = ctx;
  let pmSchedulerTimer = null;
  let lastCheckAt = '';
  let schedulerFailed = false;

  function serializePmRow(row, today) {
    const base = serialize.pmSchedule(row);
    const dueDate = String(row.next_due_at || '').slice(0, 10);
    const status = row.status || (row.active ? 'active' : 'paused');
    const isActive = status === 'active' && Boolean(row.active);
    const daysUntilDue = dueDate ? daysBetween(today, dueDate) : null;
    return {
      ...base,
      status,
      active: isActive,
      cadenceMode: row.cadence_mode || 'fixed_schedule',
      autoGenerate: row.auto_generate !== undefined ? Boolean(row.auto_generate) : true,
      missedCount: Number(row.missed_count || 0),
      lastCompletedAt: row.last_completed_at || '',
      rescheduleReason: row.reschedule_reason || '',
      cancellationReason: row.cancellation_reason || '',
      assignedCrewName: row.assigned_crew_name || '',
      assetType: row.asset_type || '',
      assetCondition: row.asset_condition || '',
      assetDistrict: row.asset_district || '',
      openWorkOrderId: row.open_wo_id || '',
      openWorkOrderReference: row.open_wo_ref || '',
      openWorkOrderStatus: row.open_wo_status || '',
      daysUntilDue,
      isOverdue: isActive && dueDate && dueDate < today,
      isDueToday: isActive && dueDate === today,
      isDue: isActive && dueDate && dueDate <= today
    };
  }

  /**
   * Core PM generation engine with strict duplicate prevention,
   * missed-occurrence tracking, planned vs actual vs next-due separation,
   * and fixed_schedule vs from_completion cadence support.
   */
  function generateDuePmForOrganization(organizationId, { asOf = '', scheduleId = '', actorId, actorName = 'System PM Scheduler', autoOnly = false } = {}) {
    const today = isValidIsoDate(asOf) ? asOf : organizationDate(db, organizationId);
    const now = new Date().toISOString();
    const generated = [];
    const skippedDuplicates = [];
    let missedRecorded = 0;

    // Resolve a fallback actorId for autonomous generation if none supplied
    let effectiveActorId = actorId;
    if (!effectiveActorId) {
      const admin = db.prepare(`
        SELECT id, display_name FROM users
        WHERE organization_id = ? AND role IN ('admin', 'supervisor', 'dispatcher') AND account_status = 'active'
        ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'supervisor' THEN 1 ELSE 2 END LIMIT 1
      `).get(organizationId);
      if (!admin) return { generatedCount: 0, generated: [], skippedDuplicates: [], missedRecorded: 0 };
      effectiveActorId = admin.id;
      actorName = admin.display_name || actorName;
    }

    db.transaction(() => {
      const dueRows = scheduleId
        ? db.prepare(`
            SELECT p.*, a.asset_code, a.name AS asset_name, a.address AS asset_address, a.district AS asset_district,
              a.type AS asset_type, a.latitude, a.longitude
            FROM asset_pm_schedules p
            JOIN network_assets a ON a.id = p.asset_id
            WHERE p.organization_id = ? AND p.id = ? AND p.active = 1 AND p.status = 'active'
          `).all(organizationId, scheduleId)
        : db.prepare(`
            SELECT p.*, a.asset_code, a.name AS asset_name, a.address AS asset_address, a.district AS asset_district,
              a.type AS asset_type, a.latitude, a.longitude
            FROM asset_pm_schedules p
            JOIN network_assets a ON a.id = p.asset_id
            WHERE p.organization_id = ? AND p.active = 1 AND p.status = 'active'
              AND (? = 0 OR p.auto_generate = 1)
              AND SUBSTR(p.next_due_at, 1, 10) <= ?
            ORDER BY p.next_due_at ASC LIMIT 50
          `).all(organizationId, autoOnly ? 1 : 0, today);

      for (const sched of dueRows) {
        const intervalDays = Math.max(1, Number(sched.interval_days || 90));
        let plannedDate = String(sched.next_due_at || today).slice(0, 10);
        if (!isValidIsoDate(plannedDate)) plannedDate = today;

        // 1. Strict Duplicate Prevention: never create a second open PM WO for the same schedule!
        const existingOpenWo = db.prepare(`
          SELECT id, reference, status, pm_occurrence_date FROM work_orders
          WHERE organization_id = ? AND pm_schedule_id = ? AND status NOT IN ('resolved', 'closed')
          LIMIT 1
        `).get(organizationId, sched.id);
        if (existingOpenWo) {
          skippedDuplicates.push({
            scheduleId: sched.id,
            assetCode: sched.asset_code,
            reason: 'open_work_order_exists',
            existingWorkOrderId: existingOpenWo.id,
            existingReference: existingOpenWo.reference
          });
          continue;
        }

        // 2. Missed-schedule handling: if plannedDate fell behind by > 1 full interval, log missed intervals
        let scheduleMissedAdded = 0;
        let safetySteps = 0;
        while (addDaysIso(plannedDate, intervalDays) <= today && safetySteps < 24) {
          const insMissed = db.prepare(`
            INSERT OR IGNORE INTO asset_pm_occurrences (
              id, organization_id, schedule_id, asset_id, planned_date, status, notes, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'missed', 'Missed scheduled window before next cycle', ?, ?)
          `).run(randomUUID(), organizationId, sched.id, sched.asset_id, plannedDate, now, now);
          if (insMissed.changes === 1) {
            scheduleMissedAdded += 1;
            missedRecorded += 1;
          }
          plannedDate = addDaysIso(plannedDate, intervalDays);
          safetySteps += 1;
        }

        // Check duplicate on exact (schedule_id, planned_date) occurrence
        const existingOcc = db.prepare(`
          SELECT id, generated_work_order_id FROM asset_pm_occurrences
          WHERE organization_id = ? AND schedule_id = ? AND planned_date = ?
        `).get(organizationId, sched.id, plannedDate);
        if (existingOcc && existingOcc.generated_work_order_id) {
          skippedDuplicates.push({
            scheduleId: sched.id,
            assetCode: sched.asset_code,
            reason: 'occurrence_already_generated',
            plannedDate,
            existingWorkOrderId: existingOcc.generated_work_order_id
          });
          continue;
        }

        const woId = randomUUID();
        const ref = `PM-${today.replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
        const serviceDomain = ['sewer_line', 'manhole', 'pumping_station'].includes(sched.asset_type) ? 'sewer' : 'water_supply';
        const status = sched.assigned_crew_id ? 'assigned' : 'new';
        const plannedStartIso = `${plannedDate}T09:00:00.000Z`;
        const dueIso = new Date(Math.max(Date.now(), new Date(plannedStartIso).getTime()) + 3 * 86_400_000).toISOString();
        const woAddress = sched.asset_address || sched.asset_name;

        db.prepare(`
          INSERT INTO work_orders (
            id, reference, service_domain, category, subcategory, work_type, description, address, canonical_address_key, district,
            reporter_name, reporter_phone, priority, status, assigned_crew_id, source, latitude, longitude,
            created_by, created_at, updated_at, organization_id, asset_id, pm_schedule_id, pm_occurrence_date,
            planned_start_at, due_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'normal', ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          woId, ref, serviceDomain, 'Planned Maintenance', sched.title, sched.work_type || 'preventive',
          `[PM ${sched.asset_code}] ${sched.title} — ${sched.asset_name} (Planned: ${plannedDate})`,
          woAddress, canonicalAddressKey(woAddress), sched.asset_district || '',
          actorName, status, sched.assigned_crew_id || null,
          sched.latitude, sched.longitude, effectiveActorId, now, now, organizationId,
          sched.asset_id, sched.id, plannedDate, plannedStartIso, dueIso
        );

        initializeInsertedOrder(db, organizationId, woId, {
          preservePriority: true, preserveType: true, allowUnassigned: true,
          checklist: serialize.parseJsonArray(sched.checklist_json)
        });

        db.prepare(`
          INSERT INTO asset_pm_occurrences (
            id, organization_id, schedule_id, asset_id, planned_date, generated_work_order_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'generated', ?, ?)
          ON CONFLICT(organization_id, schedule_id, planned_date) DO UPDATE SET
            generated_work_order_id = excluded.generated_work_order_id,
            status = 'generated',
            updated_at = excluded.updated_at
        `).run(randomUUID(), organizationId, sched.id, sched.asset_id, plannedDate, woId, now, now);

        const nextDue = addDaysIso(plannedDate, intervalDays);
        db.prepare(`
          UPDATE asset_pm_schedules
          SET last_generated_at = ?, next_due_at = ?, missed_count = missed_count + ?, updated_at = ?
          WHERE id = ?
        `).run(now, nextDue, scheduleMissedAdded, now, sched.id);
        db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
          .run(nextDue, now, sched.asset_id);

        writeAudit('work_order', woId, effectiveActorId, 'pm_generated', {
          scheduleId: sched.id, assetId: sched.asset_id, assetCode: sched.asset_code, plannedDate, missedIntervalsSkipped: scheduleMissedAdded
        });
        writeAudit('asset', sched.asset_id, effectiveActorId, 'pm_work_order_generated', {
          workOrderId: woId, reference: ref, plannedDate, nextDueAt: nextDue
        });
        generated.push({
          workOrderId: woId,
          reference: ref,
          scheduleId: sched.id,
          assetId: sched.asset_id,
          assetCode: sched.asset_code,
          title: sched.title,
          plannedDate,
          nextDueAt: nextDue
        });
      }
    }).immediate();

    return { generatedCount: generated.length, generated, skippedDuplicates, missedRecorded };
  }

  function startPmScheduler() {
    if (options.disableAutonomousPmScheduler || pmSchedulerTimer) return;
    pmSchedulerTimer = setInterval(() => {
      lastCheckAt = new Date().toISOString();
      try {
        const orgs = db.prepare(`
          SELECT DISTINCT organization_id FROM asset_pm_schedules
          WHERE active = 1 AND status = 'active' AND auto_generate = 1
        `).all();
        for (const o of orgs) {
          generateDuePmForOrganization(o.organization_id, { autoOnly: true });
        }
        schedulerFailed = false;
      } catch {
        schedulerFailed = true;
        console.error(JSON.stringify({ type: 'maintenance_worker_failed' }));
      }
    }, 60_000);
    if (typeof pmSchedulerTimer.unref === 'function') pmSchedulerTimer.unref();
  }

  function stopPmScheduler() {
    if (pmSchedulerTimer) {
      clearInterval(pmSchedulerTimer);
      pmSchedulerTimer = null;
    }
  }

  startPmScheduler();

  app.get('/api/assets', authenticate, requireOperationalRole, (req, res) => {
    const rows = db.prepare(`
      SELECT network_assets.*,
        (SELECT COUNT(*) FROM asset_events
          WHERE asset_events.asset_id = network_assets.id
            AND asset_events.organization_id = network_assets.organization_id) AS event_count,
        (SELECT COUNT(*) FROM asset_pm_schedules
          WHERE asset_pm_schedules.asset_id = network_assets.id
            AND asset_pm_schedules.organization_id = network_assets.organization_id
            AND asset_pm_schedules.active = 1 AND asset_pm_schedules.status = 'active') AS pm_schedule_count
      FROM network_assets WHERE organization_id = ?
      ORDER BY CASE condition WHEN 'critical' THEN 0 WHEN 'poor' THEN 1 ELSE 2 END,
        asset_code COLLATE NOCASE LIMIT 5000
    `).all(req.user.organization_id);
    const search = String(req.query.search || '').trim().toLowerCase();
    const type = String(req.query.type || '').trim();
    const status = String(req.query.status || '').trim();
    const district = String(req.query.district || '').trim().toLowerCase();
    const filtered = rows.filter((item) =>
      (!type || item.type === type) &&
      (!status || item.status === status) &&
      (!district || String(item.district || '').toLowerCase() === district) &&
      (!search || [item.asset_code, item.name, item.address, item.district, item.manufacturer, item.model]
        .some((value) => String(value || '').toLowerCase().includes(search)))
    );
    res.json(filtered.map(serialize.asset));
  });

  app.post('/api/assets', authenticate, requireStaff, (req, res, next) => {
    try {
      const item = validate.asset(req.body);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO network_assets (
          id, organization_id, asset_code, type, name, status, condition, criticality, address, canonical_address_key, district,
          manufacturer, model, specs_json, geometry_json, replacement_year,
          latitude, longitude, installed_at, last_inspected_at, next_service_at,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.type, item.name, item.status,
        item.condition, item.criticality, item.address, canonicalAddressKey(item.address), item.district,
        item.manufacturer, item.model, JSON.stringify(item.specs),
        item.geometry ? JSON.stringify(item.geometry) : '', item.replacementYear,
        item.latitude, item.longitude, item.installedAt,
        item.lastInspectedAt, item.nextServiceAt, item.notes, req.user.id, now, now
      );
      writeAudit('asset', id, req.user.id, 'created', { code: item.code, type: item.type, criticality: item.criticality });
      res.status(201).json(serialize.asset(db.prepare('SELECT * FROM network_assets WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'An asset with this code already exists in the organization.' });
      }
      next(error);
    }
  });

  app.patch('/api/assets/:id', authenticate, requireStaff, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM network_assets WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Asset not found.' });
      const item = validate.asset({ ...serialize.asset(existing), ...req.body });
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE network_assets SET asset_code = ?, type = ?, name = ?, status = ?, condition = ?,
          criticality = ?, address = ?, canonical_address_key = ?, district = ?, manufacturer = ?, model = ?,
          specs_json = ?, geometry_json = ?, replacement_year = ?,
          latitude = ?, longitude = ?, installed_at = ?, last_inspected_at = ?,
          next_service_at = ?, notes = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.type, item.name, item.status, item.condition,
        item.criticality, item.address, canonicalAddressKey(item.address), item.district, item.manufacturer, item.model,
        JSON.stringify(item.specs), item.geometry ? JSON.stringify(item.geometry) : '', item.replacementYear,
        item.latitude, item.longitude, item.installedAt, item.lastInspectedAt,
        item.nextServiceAt, item.notes, now, existing.id, req.user.organization_id
      );
      writeAudit('asset', existing.id, req.user.id, 'updated', {
        previousStatus: existing.status,
        status: item.status,
        previousCondition: existing.condition,
        condition: item.condition
      });
      res.json(serialize.asset(db.prepare('SELECT * FROM network_assets WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'An asset with this code already exists in the organization.' });
      }
      next(error);
    }
  });

  app.get('/api/assets/:id/history', authenticate, requireOperationalRole, (req, res) => {
    const today = organizationDate(db, req.user.organization_id);
    const assetRow = db.prepare(`
      SELECT * FROM network_assets WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!assetRow) return res.status(404).json({ error: 'Asset not found.' });
    const events = db.prepare(`
      SELECT asset_events.*, users.display_name AS author_name, users.role AS author_role
      FROM asset_events JOIN users ON users.id = asset_events.author_id
      WHERE asset_events.organization_id = ? AND asset_events.asset_id = ?
      ORDER BY performed_at DESC LIMIT 200
    `).all(req.user.organization_id, assetRow.id).map((row) => ({
      id: row.id,
      assetId: row.asset_id,
      eventType: row.event_type,
      summary: row.summary,
      details: row.details,
      performedAt: row.performed_at,
      author: { id: row.author_id, displayName: row.author_name, role: row.author_role },
      createdAt: row.created_at
    }));
    const workOrders = db.prepare(`
      SELECT * FROM work_orders WHERE organization_id = ? AND asset_id = ?
      ORDER BY created_at DESC LIMIT 100
    `).all(req.user.organization_id, assetRow.id).map(serialize.workOrder);
    const incidents = db.prepare(`
      SELECT DISTINCT i.* FROM incidents i
      JOIN work_orders w ON w.incident_id = i.id
      WHERE i.organization_id = ? AND w.asset_id = ?
      ORDER BY i.created_at DESC LIMIT 50
    `).all(req.user.organization_id, assetRow.id);
    const pmSchedules = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
        c.name AS assigned_crew_name,
        (SELECT w.id FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_id,
        (SELECT w.reference FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_ref,
        (SELECT w.status FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_status
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      LEFT JOIN crews c ON c.id = p.assigned_crew_id
      WHERE p.organization_id = ? AND p.asset_id = ?
      ORDER BY p.active DESC, p.next_due_at ASC
    `).all(req.user.organization_id, assetRow.id).map((r) => serializePmRow(r, today));
    const pmOccurrences = db.prepare(`
      SELECT o.*, s.title AS schedule_title, w.reference AS wo_reference, w.status AS wo_status
      FROM asset_pm_occurrences o
      JOIN asset_pm_schedules s ON s.id = o.schedule_id
      LEFT JOIN work_orders w ON w.id = o.generated_work_order_id
      WHERE o.organization_id = ? AND o.asset_id = ?
      ORDER BY o.planned_date DESC LIMIT 100
    `).all(req.user.organization_id, assetRow.id);
    res.json({
      asset: serialize.asset(assetRow),
      events,
      workOrders,
      incidents,
      pmSchedules,
      pmOccurrences
    });
  });

  app.get('/api/assets/:id/events', authenticate, requireOperationalRole, (req, res) => {
    const asset = db.prepare(`
      SELECT id FROM network_assets WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!asset) return res.status(404).json({ error: 'Asset not found.' });
    const rows = db.prepare(`
      SELECT asset_events.*, users.display_name AS author_name, users.role AS author_role
      FROM asset_events JOIN users ON users.id = asset_events.author_id
      WHERE asset_events.organization_id = ? AND asset_events.asset_id = ?
      ORDER BY performed_at DESC LIMIT 500
    `).all(req.user.organization_id, asset.id);
    res.json(rows.map((row) => ({
      id: row.id,
      assetId: row.asset_id,
      eventType: row.event_type,
      summary: row.summary,
      details: row.details,
      performedAt: row.performed_at,
      author: { id: row.author_id, displayName: row.author_name, role: row.author_role },
      createdAt: row.created_at
    })));
  });

  app.post('/api/assets/:id/events', authenticate, requireOperationalRole, (req, res, next) => {
    try {
      const asset = db.prepare(`
        SELECT * FROM network_assets WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!asset) return res.status(404).json({ error: 'Asset not found.' });
      const item = validate.assetEvent(req.body);
      const nextCondition = ['good', 'fair', 'poor', 'critical'].includes(req.body?.condition) ? req.body.condition : '';
      const id = randomUUID();
      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(`
          INSERT INTO asset_events (
            id, organization_id, asset_id, event_type, summary, details,
            performed_at, author_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, req.user.organization_id, asset.id, item.eventType, item.summary,
          item.details, item.performedAt, req.user.id, now
        );
        if (item.eventType === 'inspection') {
          db.prepare(`
            UPDATE network_assets SET last_inspected_at = ?, condition = COALESCE(NULLIF(?, ''), condition), updated_at = ?
            WHERE id = ? AND organization_id = ?
          `).run(item.performedAt, nextCondition, now, asset.id, req.user.organization_id);
        } else if (nextCondition) {
          db.prepare(`
            UPDATE network_assets SET condition = ?, updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(nextCondition, now, asset.id, req.user.organization_id);
        } else {
          db.prepare(`
            UPDATE network_assets SET updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(now, asset.id, req.user.organization_id);
        }
      })();
      writeAudit('asset', asset.id, req.user.id, item.eventType, { eventId: id, summary: item.summary, condition: nextCondition || undefined });
      res.status(201).json({
        id,
        assetId: asset.id,
        eventType: item.eventType,
        summary: item.summary,
        details: item.details,
        performedAt: item.performedAt,
        author: { id: req.user.id, displayName: req.user.display_name, role: req.user.role },
        createdAt: now
      });
    } catch (error) {
      next(error);
    }
  });

  // Preventive maintenance schedules + calendar + overdue + history
  app.get('/api/pm-schedules', authenticate, requireOperationalRole, (req, res) => {
    const today = organizationDate(db, req.user.organization_id);
    const statusFilter = String(req.query.status || '').trim();
    const rows = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
        c.name AS assigned_crew_name,
        (SELECT w.id FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_id,
        (SELECT w.reference FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_ref,
        (SELECT w.status FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_status
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      LEFT JOIN crews c ON c.id = p.assigned_crew_id
      WHERE p.organization_id = ?
      ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, p.next_due_at ASC LIMIT 500
    `).all(req.user.organization_id).map((r) => serializePmRow(r, today));

    const filtered = statusFilter && statusFilter !== 'all'
      ? rows.filter((r) => (statusFilter === 'overdue' ? r.isOverdue : statusFilter === 'due' ? r.isDue : r.status === statusFilter))
      : rows;
    res.json(filtered);
  });

  app.get('/api/pm-schedules/calendar', authenticate, requireOperationalRole, (req, res) => {
    const today = organizationDate(db, req.user.organization_id);
    const horizonDays = Math.max(7, Math.min(365, Number.parseInt(req.query.days, 10) || 60));
    const horizonEnd = addDaysIso(today, horizonDays);

    const schedules = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
        c.name AS assigned_crew_name,
        (SELECT w.id FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_id,
        (SELECT w.reference FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_ref,
        (SELECT w.status FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_status
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      LEFT JOIN crews c ON c.id = p.assigned_crew_id
      WHERE p.organization_id = ?
      ORDER BY p.next_due_at ASC LIMIT 500
    `).all(req.user.organization_id).map((r) => serializePmRow(r, today));

    const upcoming = [];
    for (const s of schedules) {
      if (!s.active) continue;
      let cursor = String(s.nextDueAt || '').slice(0, 10);
      if (!isValidIsoDate(cursor)) continue;
      let steps = 0;
      while (cursor <= horizonEnd && steps < 12) {
        upcoming.push({
          scheduleId: s.id,
          assetId: s.assetId,
          assetCode: s.assetCode,
          assetName: s.assetName,
          title: s.title,
          workType: s.workType,
          plannedDate: cursor,
          assignedCrewName: s.assignedCrewName,
          isOverdue: cursor < today,
          isDueToday: cursor === today,
          openWorkOrderId: steps === 0 ? s.openWorkOrderId : '',
          openWorkOrderReference: steps === 0 ? s.openWorkOrderReference : ''
        });
        if (s.cadenceMode === 'from_completion') break;
        cursor = addDaysIso(cursor, s.intervalDays);
        steps += 1;
      }
    }
    upcoming.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate));

    const history = db.prepare(`
      SELECT o.*, s.title AS schedule_title, s.work_type, a.asset_code, a.name AS asset_name,
        w.reference AS wo_reference, w.status AS wo_status, w.completed_asset_condition, w.follow_up_required
      FROM asset_pm_occurrences o
      JOIN asset_pm_schedules s ON s.id = o.schedule_id
      JOIN network_assets a ON a.id = o.asset_id
      LEFT JOIN work_orders w ON w.id = o.generated_work_order_id
      WHERE o.organization_id = ?
      ORDER BY o.planned_date DESC, o.created_at DESC LIMIT 200
    `).all(req.user.organization_id).map((r) => ({
      id: r.id,
      scheduleId: r.schedule_id,
      scheduleTitle: r.schedule_title,
      workType: r.work_type,
      assetId: r.asset_id,
      assetCode: r.asset_code,
      assetName: r.asset_name,
      plannedDate: r.planned_date,
      actualCompletedAt: r.actual_completed_at || '',
      status: r.status,
      workOrderId: r.generated_work_order_id || '',
      workOrderReference: r.wo_reference || '',
      workOrderStatus: r.wo_status || '',
      completedAssetCondition: r.completed_asset_condition || '',
      followUpRequired: Boolean(r.follow_up_required),
      notes: r.notes || ''
    }));

    res.json({
      today,
      horizonEnd,
      summary: {
        totalSchedules: schedules.length,
        activeSchedules: schedules.filter((s) => s.status === 'active').length,
        pausedSchedules: schedules.filter((s) => s.status === 'paused').length,
        cancelledSchedules: schedules.filter((s) => s.status === 'cancelled').length,
        overdueCount: schedules.filter((s) => s.isOverdue).length,
        dueTodayCount: schedules.filter((s) => s.isDueToday).length,
        missedOccurrences: history.filter((h) => h.status === 'missed').length,
        completedOccurrences: history.filter((h) => h.status === 'completed').length
      },
      overdue: schedules.filter((s) => s.isOverdue),
      upcoming: upcoming.slice(0, 120),
      history
    });
  });

  app.get('/api/assets/:id/pm-schedules', authenticate, requireOperationalRole, (req, res) => {
    const today = organizationDate(db, req.user.organization_id);
    const rows = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
        c.name AS assigned_crew_name,
        (SELECT w.id FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_id,
        (SELECT w.reference FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_ref,
        (SELECT w.status FROM work_orders w WHERE w.pm_schedule_id = p.id AND w.status NOT IN ('resolved', 'closed') LIMIT 1) AS open_wo_status
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      LEFT JOIN crews c ON c.id = p.assigned_crew_id
      WHERE p.organization_id = ? AND p.asset_id = ?
      ORDER BY p.active DESC, p.next_due_at ASC
    `).all(req.user.organization_id, req.params.id);
    res.json(rows.map((r) => serializePmRow(r, today)));
  });

  app.post('/api/assets/:id/pm-schedules', authenticate, requireStaff, (req, res, next) => {
    try {
      const asset = db.prepare('SELECT * FROM network_assets WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!asset) return res.status(404).json({ error: 'Asset not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const title = validate.text(body.title, 'Schedule title', 3, 180);
      const workType = ['preventive', 'inspection', 'planned_repair'].includes(body.workType) ? body.workType : 'preventive';
      const cadenceMode = ['fixed_schedule', 'from_completion'].includes(body.cadenceMode) ? body.cadenceMode : 'fixed_schedule';
      const autoGenerate = body.autoGenerate !== undefined ? (body.autoGenerate ? 1 : 0) : 1;
      const intervalDays = Number.parseInt(body.intervalDays, 10);
      if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 3650) {
        return res.status(400).json({ error: 'Interval days must be an integer between 1 and 3650.' });
      }
      const checklist = Array.isArray(body.checklist)
        ? body.checklist.map((item) => validate.optionalText(item, 200)).filter(Boolean).slice(0, 25)
        : [];
      const assignedCrewId = validate.optionalText(body.assignedCrewId, 80) || null;
      if (assignedCrewId && !db.prepare('SELECT id FROM crews WHERE id = ? AND organization_id = ?').get(assignedCrewId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
      }
      const rawNextDue = validate.optionalText(body.nextDueAt, 40);
      const nextDueAt = rawNextDue ? rawNextDue.slice(0, 10) : addDaysIso(organizationDate(db, req.user.organization_id), intervalDays);
      if (!isValidIsoDate(nextDueAt)) {
        return res.status(400).json({ error: 'nextDueAt must be a valid YYYY-MM-DD date.' });
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO asset_pm_schedules (
          id, organization_id, asset_id, title, work_type, interval_days, checklist_json,
          assigned_crew_id, next_due_at, active, status, cadence_mode, auto_generate,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, asset.id, title, workType, intervalDays,
        JSON.stringify(checklist), assignedCrewId, nextDueAt, cadenceMode, autoGenerate,
        req.user.id, now, now
      );
      db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
        .run(nextDueAt, now, asset.id);
      writeAudit('asset', asset.id, req.user.id, 'pm_schedule_created', { scheduleId: id, title, intervalDays, nextDueAt, cadenceMode });
      const today = organizationDate(db, req.user.organization_id, now);
      const row = db.prepare(`
        SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
          c.name AS assigned_crew_name
        FROM asset_pm_schedules p
        JOIN network_assets a ON a.id = p.asset_id
        LEFT JOIN crews c ON c.id = p.assigned_crew_id
        WHERE p.id = ?
      `).get(id);
      res.status(201).json(serializePmRow(row, today));
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/pm-schedules/:id', authenticate, requireStaff, (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM asset_pm_schedules WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Maintenance schedule not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const title = body.title !== undefined ? validate.text(body.title, 'Schedule title', 3, 180) : existing.title;
      const intervalDays = body.intervalDays !== undefined ? Number.parseInt(body.intervalDays, 10) : existing.interval_days;
      if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 3650) {
        return res.status(400).json({ error: 'Interval days must be between 1 and 3650.' });
      }
      let nextDueAt = existing.next_due_at;
      if (body.nextDueAt !== undefined) {
        const cand = validate.optionalText(body.nextDueAt, 40).slice(0, 10);
        if (!isValidIsoDate(cand)) return res.status(400).json({ error: 'nextDueAt must be a valid YYYY-MM-DD date.' });
        nextDueAt = cand;
      }
      const nextStatus = ['active', 'paused', 'cancelled'].includes(body.status)
        ? body.status
        : body.active !== undefined
          ? (body.active ? 'active' : 'paused')
          : (existing.status || (existing.active ? 'active' : 'paused'));
      const active = nextStatus === 'active' ? 1 : 0;
      const cadenceMode = ['fixed_schedule', 'from_completion'].includes(body.cadenceMode) ? body.cadenceMode : (existing.cadence_mode || 'fixed_schedule');
      const autoGenerate = body.autoGenerate !== undefined ? (body.autoGenerate ? 1 : 0) : Number(existing.auto_generate ?? 1);
      const rescheduleReason = body.rescheduleReason !== undefined ? validate.optionalText(body.rescheduleReason, 400) : (existing.reschedule_reason || '');
      const cancellationReason = body.cancellationReason !== undefined ? validate.optionalText(body.cancellationReason, 400) : (existing.cancellation_reason || '');
      if (nextStatus === 'cancelled' && existing.status !== 'cancelled' && !cancellationReason) {
        return res.status(400).json({ error: 'Provide a cancellation reason when cancelling a PM schedule.' });
      }

      const checklistJson = body.checklist !== undefined
        ? JSON.stringify((Array.isArray(body.checklist) ? body.checklist : []).map((i) => validate.optionalText(i, 200)).filter(Boolean).slice(0, 25))
        : existing.checklist_json;
      const assignedCrewId = body.assignedCrewId !== undefined ? (validate.optionalText(body.assignedCrewId, 80) || null) : existing.assigned_crew_id;
      if (assignedCrewId && !db.prepare('SELECT id FROM crews WHERE id = ? AND organization_id = ?').get(assignedCrewId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE asset_pm_schedules
        SET title = ?, interval_days = ?, next_due_at = ?, active = ?, status = ?,
          cadence_mode = ?, auto_generate = ?, reschedule_reason = ?, cancellation_reason = ?,
          checklist_json = ?, assigned_crew_id = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        title, intervalDays, nextDueAt, active, nextStatus,
        cadenceMode, autoGenerate, rescheduleReason, cancellationReason,
        checklistJson, assignedCrewId, now, existing.id, req.user.organization_id
      );
      if (nextDueAt !== existing.next_due_at) {
        db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
          .run(nextDueAt, now, existing.asset_id);
      }
      writeAudit('asset', existing.asset_id, req.user.id, 'pm_schedule_updated', {
        scheduleId: existing.id,
        status: nextStatus,
        previousNextDueAt: existing.next_due_at,
        nextDueAt,
        rescheduleReason: rescheduleReason || undefined,
        cancellationReason: cancellationReason || undefined
      });
      const today = organizationDate(db, req.user.organization_id, now);
      const row = db.prepare(`
        SELECT p.*, a.asset_code, a.name AS asset_name, a.type AS asset_type, a.condition AS asset_condition, a.district AS asset_district,
          c.name AS assigned_crew_name
        FROM asset_pm_schedules p
        JOIN network_assets a ON a.id = p.asset_id
        LEFT JOIN crews c ON c.id = p.assigned_crew_id
        WHERE p.id = ?
      `).get(existing.id);
      res.json(serializePmRow(row, today));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/pm-schedules/generate-due', authenticate, requireStaff, (req, res, next) => {
    try {
      const asOf = validate.optionalText(req.body?.asOf, 40);
      const scheduleId = validate.optionalText(req.body?.scheduleId, 80);
      const result = generateDuePmForOrganization(req.user.organization_id, {
        asOf,
        scheduleId,
        actorId: req.user.id,
        actorName: req.user.display_name
      });
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  return {
    stop: stopPmScheduler,
    getStatus: () => ({ scheduled: Boolean(pmSchedulerTimer), lastCheckAt, failed: schedulerFailed }),
    generateDuePmForOrganization
  };
}

module.exports = { registerAssetRoutes };
