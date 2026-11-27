const { randomUUID } = require('node:crypto');
const serialize = require('../serializers');
const validate = require('../validation');

function registerAssetRoutes(app, ctx) {
  const { db, authenticate, requireStaff, requireOperationalRole, writeAudit } = ctx;

  app.get('/api/assets', authenticate, requireOperationalRole, (req, res) => {
    const rows = db.prepare(`
      SELECT network_assets.*,
        (SELECT COUNT(*) FROM asset_events
          WHERE asset_events.asset_id = network_assets.id
            AND asset_events.organization_id = network_assets.organization_id) AS event_count,
        (SELECT COUNT(*) FROM asset_pm_schedules
          WHERE asset_pm_schedules.asset_id = network_assets.id
            AND asset_pm_schedules.organization_id = network_assets.organization_id
            AND asset_pm_schedules.active = 1) AS pm_schedule_count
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
          id, organization_id, asset_code, type, name, status, condition, criticality, address, district,
          manufacturer, model, specs_json, geometry_json, replacement_year,
          latitude, longitude, installed_at, last_inspected_at, next_service_at,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.type, item.name, item.status,
        item.condition, item.criticality, item.address, item.district,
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
          criticality = ?, address = ?, district = ?, manufacturer = ?, model = ?,
          specs_json = ?, geometry_json = ?, replacement_year = ?,
          latitude = ?, longitude = ?, installed_at = ?, last_inspected_at = ?,
          next_service_at = ?, notes = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.type, item.name, item.status, item.condition,
        item.criticality, item.address, item.district, item.manufacturer, item.model,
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

  // Full asset lifecycle view: events + linked work orders + linked incidents + PM schedules
  app.get('/api/assets/:id/history', authenticate, requireOperationalRole, (req, res) => {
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
      SELECT p.*, a.asset_code, a.name AS asset_name
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      WHERE p.organization_id = ? AND p.asset_id = ?
      ORDER BY p.active DESC, p.next_due_at ASC
    `).all(req.user.organization_id, assetRow.id).map(serialize.pmSchedule);
    res.json({
      asset: serialize.asset(assetRow),
      events,
      workOrders,
      incidents,
      pmSchedules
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
            UPDATE network_assets SET last_inspected_at = ?, updated_at = ?
            WHERE id = ? AND organization_id = ?
          `).run(item.performedAt, now, asset.id, req.user.organization_id);
        } else {
          db.prepare(`
            UPDATE network_assets SET updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(now, asset.id, req.user.organization_id);
        }
      })();
      writeAudit('asset', asset.id, req.user.id, item.eventType, { eventId: id, summary: item.summary });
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

  // Preventive maintenance schedules across organization or single asset
  app.get('/api/pm-schedules', authenticate, requireOperationalRole, (req, res) => {
    const rows = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      WHERE p.organization_id = ?
      ORDER BY p.active DESC, p.next_due_at ASC LIMIT 500
    `).all(req.user.organization_id);
    res.json(rows.map(serialize.pmSchedule));
  });

  app.get('/api/assets/:id/pm-schedules', authenticate, requireOperationalRole, (req, res) => {
    const rows = db.prepare(`
      SELECT p.*, a.asset_code, a.name AS asset_name
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      WHERE p.organization_id = ? AND p.asset_id = ?
      ORDER BY p.active DESC, p.next_due_at ASC
    `).all(req.user.organization_id, req.params.id);
    res.json(rows.map(serialize.pmSchedule));
  });

  app.post('/api/assets/:id/pm-schedules', authenticate, requireStaff, (req, res, next) => {
    try {
      const asset = db.prepare('SELECT * FROM network_assets WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!asset) return res.status(404).json({ error: 'Asset not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const title = validate.text(body.title, 'Schedule title', 3, 180);
      const workType = ['preventive', 'inspection', 'planned_repair'].includes(body.workType) ? body.workType : 'preventive';
      const intervalDays = Number.parseInt(body.intervalDays, 10) || 90;
      if (intervalDays < 1 || intervalDays > 3650) {
        return res.status(400).json({ error: 'Interval days must be between 1 and 3650.' });
      }
      const checklist = Array.isArray(body.checklist)
        ? body.checklist.map((item) => validate.optionalText(item, 200)).filter(Boolean).slice(0, 25)
        : [];
      const assignedCrewId = validate.optionalText(body.assignedCrewId, 80) || null;
      if (assignedCrewId && !db.prepare('SELECT id FROM crews WHERE id = ? AND organization_id = ?').get(assignedCrewId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
      }
      const nextDueAt = validate.optionalText(body.nextDueAt, 40) || new Date(Date.now() + intervalDays * 86_400_000).toISOString().slice(0, 10);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO asset_pm_schedules (
          id, organization_id, asset_id, title, work_type, interval_days, checklist_json,
          assigned_crew_id, next_due_at, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(
        id, req.user.organization_id, asset.id, title, workType, intervalDays,
        JSON.stringify(checklist), assignedCrewId, nextDueAt, req.user.id, now, now
      );
      db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
        .run(nextDueAt, now, asset.id);
      writeAudit('asset', asset.id, req.user.id, 'pm_schedule_created', { scheduleId: id, title, intervalDays, nextDueAt });
      const row = db.prepare(`
        SELECT p.*, a.asset_code, a.name AS asset_name
        FROM asset_pm_schedules p JOIN network_assets a ON a.id = p.asset_id WHERE p.id = ?
      `).get(id);
      res.status(201).json(serialize.pmSchedule(row));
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
      const nextDueAt = body.nextDueAt !== undefined ? validate.optionalText(body.nextDueAt, 40) : existing.next_due_at;
      const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;
      const checklistJson = body.checklist !== undefined
        ? JSON.stringify((Array.isArray(body.checklist) ? body.checklist : []).map((i) => validate.optionalText(i, 200)).filter(Boolean).slice(0, 25))
        : existing.checklist_json;
      const assignedCrewId = body.assignedCrewId !== undefined ? (validate.optionalText(body.assignedCrewId, 80) || null) : existing.assigned_crew_id;
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE asset_pm_schedules
        SET title = ?, interval_days = ?, next_due_at = ?, active = ?, checklist_json = ?, assigned_crew_id = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(title, intervalDays, nextDueAt, active, checklistJson, assignedCrewId, now, existing.id, req.user.organization_id);
      const row = db.prepare(`
        SELECT p.*, a.asset_code, a.name AS asset_name
        FROM asset_pm_schedules p JOIN network_assets a ON a.id = p.asset_id WHERE p.id = ?
      `).get(existing.id);
      res.json(serialize.pmSchedule(row));
    } catch (error) {
      next(error);
    }
  });

  // Generate real preventive work orders for all due active PM schedules
  app.post('/api/pm-schedules/generate-due', authenticate, requireStaff, (req, res, next) => {
    try {
      const asOf = validate.optionalText(req.body?.asOf, 40) || new Date().toISOString().slice(0, 10);
      const scheduleId = validate.optionalText(req.body?.scheduleId, 80);
      const now = new Date().toISOString();
      const generated = [];

      db.transaction(() => {
        const dueRows = scheduleId
          ? db.prepare(`
              SELECT p.*, a.asset_code, a.name AS asset_name, a.address AS asset_address, a.district AS asset_district,
                a.type AS asset_type, a.latitude, a.longitude
              FROM asset_pm_schedules p
              JOIN network_assets a ON a.id = p.asset_id
              WHERE p.organization_id = ? AND p.id = ? AND p.active = 1
            `).all(req.user.organization_id, scheduleId)
          : db.prepare(`
              SELECT p.*, a.asset_code, a.name AS asset_name, a.address AS asset_address, a.district AS asset_district,
                a.type AS asset_type, a.latitude, a.longitude
              FROM asset_pm_schedules p
              JOIN network_assets a ON a.id = p.asset_id
              WHERE p.organization_id = ? AND p.active = 1 AND SUBSTR(p.next_due_at, 1, 10) <= SUBSTR(?, 1, 10)
              ORDER BY p.next_due_at ASC LIMIT 50
            `).all(req.user.organization_id, asOf);

        for (const sched of dueRows) {
          const woId = randomUUID();
          const ref = `PM-${now.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
          const serviceDomain = ['sewer_line', 'manhole', 'pumping_station'].includes(sched.asset_type) ? 'sewer' : 'water_supply';
          const status = sched.assigned_crew_id ? 'assigned' : 'new';
          const dueIso = new Date(Date.now() + 3 * 86_400_000).toISOString();
          db.prepare(`
            INSERT INTO work_orders (
              id, reference, service_domain, category, subcategory, work_type, description, address, district,
              reporter_name, reporter_phone, priority, status, assigned_crew_id, source, latitude, longitude,
              created_by, created_at, updated_at, organization_id, asset_id, planned_start_at, due_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'normal', ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            woId, ref, serviceDomain, 'Planned Maintenance', sched.title, sched.work_type || 'preventive',
            `[PM ${sched.asset_code}] ${sched.title} — ${sched.asset_name}`,
            sched.asset_address || sched.asset_name, sched.asset_district || '',
            req.user.display_name, status, sched.assigned_crew_id || null,
            sched.latitude, sched.longitude, req.user.id, now, now, req.user.organization_id,
            sched.asset_id, now, dueIso
          );

          const checklist = serialize.parseJsonArray(sched.checklist_json);
          checklist.forEach((label, idx) => {
            db.prepare(`
              INSERT INTO work_order_checklist (id, work_order_id, organization_id, label, completed, sort_order, created_at)
              VALUES (?, ?, ?, ?, 0, ?, ?)
            `).run(randomUUID(), woId, req.user.organization_id, String(label).slice(0, 200), idx, now);
          });

          const baseDate = new Date(sched.next_due_at);
          const nextDueBase = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
          const nextDue = new Date(Math.max(nextDueBase.getTime(), Date.now()) + Number(sched.interval_days || 90) * 86_400_000)
            .toISOString().slice(0, 10);
          db.prepare(`
            UPDATE asset_pm_schedules SET last_generated_at = ?, next_due_at = ?, updated_at = ?
            WHERE id = ?
          `).run(now, nextDue, now, sched.id);
          db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
            .run(nextDue, now, sched.asset_id);

          writeAudit('work_order', woId, req.user.id, 'pm_generated', {
            scheduleId: sched.id, assetId: sched.asset_id, assetCode: sched.asset_code
          });
          writeAudit('asset', sched.asset_id, req.user.id, 'pm_work_order_generated', {
            workOrderId: woId, reference: ref, nextDueAt: nextDue
          });
          generated.push({ workOrderId: woId, reference: ref, assetCode: sched.asset_code, title: sched.title, nextDueAt: nextDue });
        }
      }).immediate();

      res.status(201).json({ generatedCount: generated.length, generated });
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { registerAssetRoutes };
