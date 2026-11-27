const { randomUUID } = require('node:crypto');
const validate = require('../validation');

function csvEscape(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\r\n;]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

function registerShiftRoutes(app, ctx) {
  const { db, authenticate, requireStaff, writeAudit, notifyStaff } = ctx;

  function compileOperationalSnapshot(organizationId) {
    const nowIso = new Date().toISOString();
    const activeIncidents = db.prepare(`
      SELECT id, reference, title, status, priority, address, district, estimated_resolution_at
      FROM incidents
      WHERE organization_id = ? AND status NOT IN ('closed', 'cancelled')
      ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, created_at ASC
      LIMIT 50
    `).all(organizationId);

    const activeOutages = db.prepare(`
      SELECT o.id, o.title, o.address, o.outage_type, o.affected_service, o.status,
        o.start_at, o.estimated_restore_at, o.revised_restore_at, o.impacted_customers, o.water_tanker_required,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id) AS total_addresses,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id AND oa.restored_at IS NOT NULL) AS restored_addresses
      FROM outages o
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
      ORDER BY o.start_at ASC LIMIT 50
    `).all(organizationId);

    const openOrders = db.prepare(`
      SELECT w.id, w.reference, w.category, w.service_domain, w.work_type, w.priority, w.status,
        w.address, w.district, w.assigned_crew_id, w.hold_reason, w.due_at, w.created_at,
        c.name AS crew_name
      FROM work_orders w
      LEFT JOIN crews c ON c.id = w.assigned_crew_id
      WHERE w.organization_id = ? AND w.status NOT IN ('resolved', 'closed')
      ORDER BY CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, w.created_at ASC
      LIMIT 100
    `).all(organizationId);

    const nowMs = Date.now();
    const slaDefaults = { critical: 60, high: 240, normal: 1440, low: 2880 };
    const overdueWorkOrders = openOrders.filter((w) => {
      const deadline = w.due_at
        ? new Date(w.due_at).getTime()
        : new Date(w.created_at).getTime() + (slaDefaults[w.priority] || 1440) * 60_000;
      return nowMs > deadline;
    });
    const overdueOutages = activeOutages.filter((o) => {
      const eta = o.revised_restore_at || o.estimated_restore_at;
      return o.status === 'active' && eta && new Date(eta).getTime() < nowMs;
    });

    const unreadComm = db.prepare(`
      SELECT COALESCE(SUM(unread_count), 0) AS total, COUNT(*) AS threads
      FROM comm_threads WHERE organization_id = ? AND unread_count > 0 AND status <> 'closed'
    `).get(organizationId);
    const unreadSupport = db.prepare(`
      SELECT COUNT(*) AS count FROM support_messages m
      JOIN support_threads t ON t.id = m.thread_id
      WHERE t.organization_id = ? AND t.status = 'open'
        AND NOT EXISTS (SELECT 1 FROM support_message_reads r WHERE r.message_id = m.id)
    `).get(organizationId).count;

    const crews = db.prepare(`
      SELECT id, name, lead, master_name, vehicle, status, specialization, shift_name, shift_start, shift_end, home_district
      FROM crews WHERE organization_id = ? ORDER BY name
    `).all(organizationId);

    const recentEvents = db.prepare(`
      SELECT a.id, a.entity_type, a.entity_id, a.action, a.details_json, a.created_at, u.display_name AS actor_name
      FROM audit_events a JOIN users u ON u.id = a.actor_id
      WHERE a.organization_id = ?
      ORDER BY a.created_at DESC LIMIT 20
    `).all(organizationId).map((e) => {
      let details = {};
      try { details = JSON.parse(e.details_json || '{}'); } catch { details = {}; }
      return { id: e.id, entityType: e.entity_type, entityId: e.entity_id, action: e.action, actorName: e.actor_name, details, createdAt: e.created_at };
    });

    return {
      generatedAt: nowIso,
      counts: {
        activeIncidents: activeIncidents.length,
        activeOutages: activeOutages.filter((o) => o.status === 'active').length,
        plannedOutages: activeOutages.filter((o) => o.status === 'scheduled').length,
        overdueRestorations: overdueOutages.length,
        openWorkOrders: openOrders.length,
        urgentWorkOrders: openOrders.filter((w) => w.priority === 'critical' || w.priority === 'high').length,
        unassignedWorkOrders: openOrders.filter((w) => !w.assigned_crew_id).length,
        onHoldWorkOrders: openOrders.filter((w) => Boolean(w.hold_reason)).length,
        overdueWorkOrders: overdueWorkOrders.length,
        unreadCommunications: Number(unreadComm.total || 0) + Number(unreadSupport || 0),
        unreadThreads: Number(unreadComm.threads || 0)
      },
      activeIncidents,
      activeOutages: activeOutages.map((o) => ({
        id: o.id,
        title: o.title,
        address: o.address,
        outageType: o.outage_type,
        affectedService: o.affected_service,
        status: o.status,
        startAt: o.start_at,
        estimatedRestoreAt: o.revised_restore_at || o.estimated_restore_at || '',
        impactedCustomers: Number(o.impacted_customers || 0),
        waterTankerRequired: Boolean(o.water_tanker_required),
        restoredAddresses: Number(o.restored_addresses || 0),
        totalAddresses: Number(o.total_addresses || 0),
        overdue: overdueOutages.some((ov) => ov.id === o.id)
      })),
      urgentWorkOrders: openOrders.filter((w) => ['critical', 'high'].includes(w.priority) || overdueWorkOrders.some((ov) => ov.id === w.id)).slice(0, 25),
      overdueWorkOrders: overdueWorkOrders.slice(0, 25),
      crews,
      recentEvents
    };
  }

  function ensureActiveShift(organizationId, userId) {
    let shift = db.prepare(`
      SELECT s.*, u.display_name AS lead_name
      FROM shifts s LEFT JOIN users u ON u.id = s.lead_dispatcher_id
      WHERE s.organization_id = ? AND s.status = 'active'
      ORDER BY s.started_at DESC LIMIT 1
    `).get(organizationId);
    if (!shift) {
      const hour = new Date().getHours();
      const shiftName = hour >= 8 && hour < 20 ? 'Day Shift (08:00–20:00)' : 'Night Shift (20:00–08:00)';
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO shifts (id, organization_id, shift_name, started_at, status, lead_dispatcher_id, staff_ids_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)
      `).run(id, organizationId, shiftName, now, userId, JSON.stringify([userId]), now, now);
      shift = db.prepare(`
        SELECT s.*, u.display_name AS lead_name
        FROM shifts s LEFT JOIN users u ON u.id = s.lead_dispatcher_id WHERE s.id = ?
      `).get(id);
    }
    return shift;
  }

  function serializeShift(row) {
    let staffIds = [];
    try { staffIds = JSON.parse(row.staff_ids_json || '[]'); } catch { staffIds = []; }
    return {
      id: row.id,
      shiftName: row.shift_name,
      startedAt: row.started_at,
      endedAt: row.ended_at || '',
      status: row.status,
      leadDispatcherId: row.lead_dispatcher_id || '',
      leadDispatcherName: row.lead_name || '',
      staffIds,
      summaryNotes: row.summary_notes || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function serializeHandover(row) {
    let snapshot = {};
    let priorities = [];
    try { snapshot = JSON.parse(row.snapshot_json || '{}'); } catch { snapshot = {}; }
    try { priorities = JSON.parse(row.priorities_json || '[]'); } catch { priorities = []; }
    return {
      id: row.id,
      fromShiftId: row.from_shift_id || '',
      toShiftId: row.to_shift_id || '',
      outgoingUserId: row.outgoing_user_id,
      outgoingUserName: row.outgoing_name || '',
      incomingUserId: row.incoming_user_id || '',
      incomingUserName: row.incoming_name || '',
      snapshot,
      outgoingNotes: row.outgoing_notes || '',
      priorities,
      pendingDecisions: row.pending_decisions || '',
      status: row.status,
      submittedAt: row.submitted_at,
      acknowledgedAt: row.acknowledged_at || ''
    };
  }

  app.get('/api/shifts/current', authenticate, requireStaff, (req, res) => {
    const shift = ensureActiveShift(req.user.organization_id, req.user.id);
    const snapshot = compileOperationalSnapshot(req.user.organization_id);
    const pendingHandover = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      WHERE h.organization_id = ? AND h.status = 'submitted'
      ORDER BY h.submitted_at DESC LIMIT 1
    `).get(req.user.organization_id);
    res.json({
      shift: serializeShift(shift),
      snapshot,
      pendingHandover: pendingHandover ? serializeHandover(pendingHandover) : null
    });
  });

  app.post('/api/shifts/start', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const shiftName = validate.text(body.shiftName || 'Operational Shift', 'Shift name', 2, 120);
      const staffIds = Array.isArray(body.staffIds) ? body.staffIds.map((s) => validate.optionalText(s, 80)).filter(Boolean) : [req.user.id];
      const summaryNotes = validate.optionalText(body.summaryNotes, 2000);
      const now = new Date().toISOString();
      const id = randomUUID();

      db.transaction(() => {
        db.prepare("UPDATE shifts SET status = 'closed', ended_at = COALESCE(ended_at, ?), updated_at = ? WHERE organization_id = ? AND status = 'active'")
          .run(now, now, req.user.organization_id);
        db.prepare(`
          INSERT INTO shifts (id, organization_id, shift_name, started_at, status, lead_dispatcher_id, staff_ids_json, summary_notes, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
        `).run(id, req.user.organization_id, shiftName, now, body.leadDispatcherId || req.user.id, JSON.stringify(staffIds), summaryNotes, now, now);
      }).immediate();
      writeAudit('shift', id, req.user.id, 'started', { shiftName });
      const row = db.prepare('SELECT s.*, u.display_name AS lead_name FROM shifts s LEFT JOIN users u ON u.id = s.lead_dispatcher_id WHERE s.id = ?').get(id);
      res.status(201).json(serializeShift(row));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/shifts/handover', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const outgoingNotes = validate.text(body.outgoingNotes || 'Standard shift handover', 'Handover notes', 3, 4000);
      const pendingDecisions = validate.optionalText(body.pendingDecisions, 2000);
      const priorities = Array.isArray(body.priorities)
        ? body.priorities.map((p) => validate.optionalText(p, 240)).filter(Boolean).slice(0, 20)
        : [];
      const currentShift = ensureActiveShift(req.user.organization_id, req.user.id);
      const snapshot = compileOperationalSnapshot(req.user.organization_id);
      const now = new Date().toISOString();
      const id = randomUUID();

      db.transaction(() => {
        db.prepare("UPDATE shifts SET status = 'handed_over', ended_at = ?, summary_notes = ?, updated_at = ? WHERE id = ?")
          .run(now, outgoingNotes, now, currentShift.id);
        db.prepare(`
          INSERT INTO shift_handovers (
            id, organization_id, from_shift_id, outgoing_user_id, snapshot_json,
            outgoing_notes, priorities_json, pending_decisions, status, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
        `).run(id, req.user.organization_id, currentShift.id, req.user.id, JSON.stringify(snapshot), outgoingNotes, JSON.stringify(priorities), pendingDecisions, now);
      }).immediate();

      writeAudit('shift_handover', id, req.user.id, 'submitted', {
        fromShiftId: currentShift.id,
        activeIncidents: snapshot.counts.activeIncidents,
        activeOutages: snapshot.counts.activeOutages,
        openWorkOrders: snapshot.counts.openWorkOrders
      });
      notifyStaff(
        'report',
        `Shift handover ready (${currentShift.shift_name})`,
        `${snapshot.counts.activeIncidents} incidents · ${snapshot.counts.activeOutages} outages · ${snapshot.counts.openWorkOrders} open jobs`,
        'shift_handover',
        id,
        req.user.id
      );

      const row = db.prepare(`
        SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name
        FROM shift_handovers h
        JOIN users out_u ON out_u.id = h.outgoing_user_id
        LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
        WHERE h.id = ?
      `).get(id);
      res.status(201).json(serializeHandover(row));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/shifts/handovers/:id/acknowledge', authenticate, requireStaff, (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM shift_handovers WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Shift handover not found.' });
      if (existing.status === 'acknowledged') {
        return res.status(409).json({ error: 'This shift handover has already been acknowledged.' });
      }
      const nextShiftName = validate.optionalText(req.body?.nextShiftName, 120) ||
        (new Date().getHours() >= 8 && new Date().getHours() < 20 ? 'Day Shift (08:00–20:00)' : 'Night Shift (20:00–08:00)');
      const now = new Date().toISOString();
      const newShiftId = randomUUID();

      db.transaction(() => {
        db.prepare("UPDATE shifts SET status = 'closed', ended_at = COALESCE(ended_at, ?), updated_at = ? WHERE organization_id = ? AND status = 'active'")
          .run(now, now, req.user.organization_id);
        db.prepare(`
          INSERT INTO shifts (id, organization_id, shift_name, started_at, status, lead_dispatcher_id, staff_ids_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)
        `).run(newShiftId, req.user.organization_id, nextShiftName, now, req.user.id, JSON.stringify([req.user.id]), now, now);
        db.prepare(`
          UPDATE shift_handovers SET status = 'acknowledged', incoming_user_id = ?, to_shift_id = ?, acknowledged_at = ?
          WHERE id = ?
        `).run(req.user.id, newShiftId, now, existing.id);
      }).immediate();

      writeAudit('shift_handover', existing.id, req.user.id, 'acknowledged', { toShiftId: newShiftId });
      const row = db.prepare(`
        SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name
        FROM shift_handovers h
        JOIN users out_u ON out_u.id = h.outgoing_user_id
        LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
        WHERE h.id = ?
      `).get(existing.id);
      res.json(serializeHandover(row));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/shifts/handovers', authenticate, requireStaff, (req, res) => {
    const rows = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      WHERE h.organization_id = ?
      ORDER BY h.submitted_at DESC LIMIT 100
    `).all(req.user.organization_id);
    res.json(rows.map(serializeHandover));
  });

  app.get('/api/shifts/handovers/:id/export', authenticate, requireStaff, (req, res) => {
    const row = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      WHERE h.id = ? AND h.organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!row) return res.status(404).json({ error: 'Shift handover not found.' });
    const h = serializeHandover(row);
    const format = String(req.query.format || 'csv').toLowerCase();
    if (format === 'json') {
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="aquaops-shift-handover-${h.submittedAt.slice(0, 10)}.json"`
      });
      return res.send(JSON.stringify(h, null, 2));
    }
    const lines = [
      ['Type', 'Reference / Title', 'Address', 'Status', 'Priority / Service', 'Assignee / Restoration', 'Timestamp'].map(csvEscape).join(';'),
      ['Shift Handover', h.id, `Outgoing: ${h.outgoingUserName}`, h.status, `Incoming: ${h.incomingUserName || 'Pending'}`, h.outgoingNotes, h.submittedAt].map(csvEscape).join(';')
    ];
    for (const inc of h.snapshot.activeIncidents || []) {
      lines.push(['Incident', `${inc.reference} ${inc.title}`, inc.address, inc.status, inc.priority, inc.district || '', inc.estimated_resolution_at || ''].map(csvEscape).join(';'));
    }
    for (const out of h.snapshot.activeOutages || []) {
      lines.push(['Outage', out.title, out.address, out.status, `${out.outageType}/${out.affectedService}`, `${out.restoredAddresses}/${out.totalAddresses} restored`, out.estimatedRestoreAt || ''].map(csvEscape).join(';'));
    }
    for (const wo of h.snapshot.urgentWorkOrders || []) {
      lines.push(['Work Order', `${wo.reference} ${wo.category}`, wo.address, wo.status, wo.priority, wo.crew_name || 'Unassigned', wo.created_at || ''].map(csvEscape).join(';'));
    }
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="aquaops-shift-handover-${h.submittedAt.slice(0, 10)}.csv"`
    });
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  });
}

module.exports = { registerShiftRoutes };
