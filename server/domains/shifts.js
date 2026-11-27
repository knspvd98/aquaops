const { randomUUID } = require('node:crypto');
const validate = require('../validation');

const AUTHORIZED_SHIFT_ROLES = new Set(['dispatcher', 'supervisor', 'admin']);

function csvEscape(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\r\n;]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

function getOrgTimezone(db, organizationId) {
  try {
    const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get(organizationId);
    const parsed = row?.config_json ? JSON.parse(row.config_json) : {};
    const tz = String(parsed.timezone || 'UTC').trim();
    // Validate timezone via Intl
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return 'UTC';
  }
}

function getOrgShiftConfig(db, organizationId) {
  try {
    const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get(organizationId);
    const parsed = row?.config_json ? JSON.parse(row.config_json) : {};
    const wh = parsed.workingHours && typeof parsed.workingHours === 'object' ? parsed.workingHours : {};
    return {
      shiftStart: String(wh.shiftStart || '08:00'),
      shiftEnd: String(wh.shiftEnd || '20:00'),
      defaultLanguage: parsed.defaultLanguage || 'en'
    };
  } catch {
    return { shiftStart: '08:00', shiftEnd: '20:00', defaultLanguage: 'en' };
  }
}

function getLocalHourInTimezone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hour12: false }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    if (Number.isFinite(h)) return h % 24;
  } catch { /* fallback */ }
  return date.getUTCHours();
}

function formatInTimezone(isoString, timeZone, locale = 'en-GB') {
  if (!isoString) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(isoString));
  } catch {
    return isoString;
  }
}

function defaultShiftNameForTimezone(timeZone, now = new Date(), workingHours = { shiftStart: '08:00', shiftEnd: '20:00' }) {
  const hour = getLocalHourInTimezone(now, timeZone);
  const startH = Number(String(workingHours.shiftStart || '08:00').split(':')[0]);
  const endH = Number(String(workingHours.shiftEnd || '20:00').split(':')[0]);
  const dayStart = Number.isFinite(startH) ? startH : 8;
  const dayEnd = Number.isFinite(endH) ? endH : 20;
  return hour >= dayStart && hour < dayEnd
    ? `Day Shift (${workingHours.shiftStart || '08:00'}–${workingHours.shiftEnd || '20:00'})`
    : `Night Shift (${workingHours.shiftEnd || '20:00'}–${workingHours.shiftStart || '08:00'})`;
}

function registerShiftRoutes(app, ctx) {
  const { db, authenticate, writeAudit, notifyStaff } = ctx;

  function requireShiftAuthority(req, res, next) {
    if (!req.user || !AUTHORIZED_SHIFT_ROLES.has(req.user.role)) {
      return res.status(403).json({ error: 'Only authorized dispatchers, supervisors, or administrators can manage shifts and handovers.' });
    }
    next();
  }

  function loadCategorySlaMap(organizationId) {
    const rows = db.prepare(`
      SELECT name_en, name_ru, sla_minutes FROM organization_categories WHERE organization_id = ? AND active = 1
    `).all(organizationId);
    const map = new Map();
    for (const r of rows) {
      if (r.name_en) map.set(r.name_en.toLowerCase(), Number(r.sla_minutes));
      if (r.name_ru) map.set(r.name_ru.toLowerCase(), Number(r.sla_minutes));
    }
    return map;
  }

  function compileOperationalSnapshot(organizationId) {
    const now = new Date();
    const nowIso = now.toISOString();
    const today = nowIso.slice(0, 10);
    const timeZone = getOrgTimezone(db, organizationId);
    const catSla = loadCategorySlaMap(organizationId);
    const slaDefaults = { critical: 60, high: 240, normal: 1440, low: 2880 };
    const nowMs = now.getTime();

    const activeIncidentsTotal = Number(db.prepare(`
      SELECT COUNT(*) AS cnt FROM incidents WHERE organization_id = ? AND status NOT IN ('closed', 'cancelled')
    `).get(organizationId).cnt || 0);
    const activeIncidents = db.prepare(`
      SELECT id, reference, title, status, priority, address, district, estimated_resolution_at
      FROM incidents
      WHERE organization_id = ? AND status NOT IN ('closed', 'cancelled')
      ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, created_at ASC
      LIMIT 100
    `).all(organizationId);

    const activeOutages = db.prepare(`
      SELECT o.id, o.title, o.address, o.outage_type, o.affected_service, o.status,
        o.start_at, o.estimated_restore_at, o.revised_restore_at, o.impacted_customers, o.water_tanker_required,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id) AS total_addresses,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id AND oa.restored_at IS NOT NULL) AS restored_addresses
      FROM outages o
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
      ORDER BY CASE o.status WHEN 'active' THEN 0 ELSE 1 END, o.start_at ASC LIMIT 100
    `).all(organizationId);

    const unrestoredOutageAddresses = Number(db.prepare(`
      SELECT COUNT(*) AS cnt FROM outage_addresses oa
      JOIN outages o ON o.id = oa.outage_id
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled') AND oa.restored_at IS NULL
    `).get(organizationId).cnt || 0);

    // Count ALL open work orders accurately (not truncated at 100!)
    const allOpenOrders = db.prepare(`
      SELECT w.id, w.reference, w.category, w.service_domain, w.work_type, w.priority, w.status,
        w.address, w.district, w.assigned_crew_id, w.hold_reason, w.due_at, w.created_at,
        w.supervisor_review_status, w.follow_up_required, c.name AS crew_name
      FROM work_orders w
      LEFT JOIN crews c ON c.id = w.assigned_crew_id
      WHERE w.organization_id = ? AND w.status NOT IN ('resolved', 'closed')
      ORDER BY CASE w.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, w.created_at ASC
    `).all(organizationId);

    const pendingReviewOrders = db.prepare(`
      SELECT w.id, w.reference, w.category, w.address, w.priority, w.status, w.resolved_at, c.name AS crew_name
      FROM work_orders w
      LEFT JOIN crews c ON c.id = w.assigned_crew_id
      WHERE w.organization_id = ? AND w.status = 'resolved' AND w.supervisor_review_status = 'pending'
      ORDER BY w.resolved_at ASC LIMIT 50
    `).all(organizationId);

    const overdueWorkOrders = allOpenOrders.filter((w) => {
      const catMins = catSla.get(String(w.category || '').toLowerCase());
      const slaMin = catMins || slaDefaults[w.priority] || 1440;
      const deadline = w.due_at
        ? new Date(w.due_at).getTime()
        : new Date(w.created_at).getTime() + slaMin * 60_000;
      return Number.isFinite(deadline) && nowMs > deadline;
    });

    const onHoldWorkOrders = allOpenOrders.filter((w) => Boolean(w.hold_reason));
    const unassignedWorkOrders = allOpenOrders.filter((w) => !w.assigned_crew_id);

    const overdueOutages = activeOutages.filter((o) => {
      const eta = o.revised_restore_at || o.estimated_restore_at;
      return o.status === 'active' && eta && new Date(eta).getTime() < nowMs;
    });

    const unreadComm = db.prepare(`
      SELECT COALESCE(SUM(unread_count), 0) AS total, COUNT(*) AS threads
      FROM comm_threads WHERE organization_id = ? AND unread_count > 0 AND status <> 'closed'
    `).get(organizationId);
    const unreadCommThreads = db.prepare(`
      SELECT id, channel, participant_name, participant_address, unread_count, last_message_at
      FROM comm_threads
      WHERE organization_id = ? AND unread_count > 0 AND status <> 'closed'
      ORDER BY last_message_at DESC LIMIT 30
    `).all(organizationId);

    const duePmRows = db.prepare(`
      SELECT p.id, p.title, p.next_due_at, p.work_type, a.asset_code, a.name AS asset_name
      FROM asset_pm_schedules p
      JOIN network_assets a ON a.id = p.asset_id
      WHERE p.organization_id = ? AND p.status = 'active' AND p.active = 1
        AND SUBSTR(p.next_due_at, 1, 10) <= ?
      ORDER BY p.next_due_at ASC LIMIT 50
    `).all(organizationId, today);
    const overduePmCount = duePmRows.filter((p) => String(p.next_due_at).slice(0, 10) < today).length;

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

    const scheduledOutagesCount = activeOutages.filter((o) => o.status === 'scheduled').length;

    return {
      generatedAt: nowIso,
      timezone: timeZone,
      generatedAtLocal: formatInTimezone(nowIso, timeZone),
      counts: {
        activeIncidents: activeIncidentsTotal,
        activeOutages: activeOutages.filter((o) => o.status === 'active').length,
        scheduledOutages: scheduledOutagesCount,
        plannedOutages: scheduledOutagesCount,
        overdueRestorations: overdueOutages.length,
        unrestoredOutageAddresses,
        openWorkOrders: allOpenOrders.length,
        urgentWorkOrders: allOpenOrders.filter((w) => w.priority === 'critical' || w.priority === 'high').length,
        unassignedWorkOrders: unassignedWorkOrders.length,
        onHoldWorkOrders: onHoldWorkOrders.length,
        overdueWorkOrders: overdueWorkOrders.length,
        pendingSupervisorReviews: pendingReviewOrders.length,
        unreadCommunications: Number(unreadComm.total || 0),
        unreadThreads: Number(unreadComm.threads || 0),
        duePmSchedules: duePmRows.length,
        overduePmSchedules: overduePmCount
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
      urgentWorkOrders: allOpenOrders.filter((w) => ['critical', 'high'].includes(w.priority) || overdueWorkOrders.some((ov) => ov.id === w.id)).slice(0, 40),
      overdueWorkOrders: overdueWorkOrders.slice(0, 40),
      onHoldWorkOrders: onHoldWorkOrders.slice(0, 30),
      pendingReviewWorkOrders: pendingReviewOrders,
      unreadCommThreads,
      duePmSchedules: duePmRows,
      crews,
      recentEvents
    };
  }

  function getActiveShift(organizationId) {
    return db.prepare(`
      SELECT s.*, u.display_name AS lead_name
      FROM shifts s LEFT JOIN users u ON u.id = s.lead_dispatcher_id
      WHERE s.organization_id = ? AND s.status = 'active'
      ORDER BY s.started_at DESC LIMIT 1
    `).get(organizationId);
  }

  function serializeShift(row, fallbackTz = 'UTC') {
    if (!row) return null;
    let staffIds = [];
    try { staffIds = JSON.parse(row.staff_ids_json || '[]'); } catch { staffIds = []; }
    const tz = row.timezone || fallbackTz;
    return {
      id: row.id,
      revision: Number(row.revision || 1),
      shiftName: row.shift_name,
      timezone: tz,
      startedAt: row.started_at,
      startedAtLocal: formatInTimezone(row.started_at, tz),
      endedAt: row.ended_at || '',
      endedAtLocal: formatInTimezone(row.ended_at, tz),
      scheduledStartAt: row.scheduled_start_at || '',
      scheduledEndAt: row.scheduled_end_at || '',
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
      revision: Number(row.revision || 1),
      fromShiftId: row.from_shift_id || '',
      toShiftId: row.to_shift_id || '',
      outgoingUserId: row.outgoing_user_id,
      outgoingUserName: row.outgoing_name || '',
      expectedIncomingUserId: row.expected_incoming_user_id || '',
      expectedIncomingUserName: row.expected_incoming_name || '',
      incomingUserId: row.incoming_user_id || '',
      incomingUserName: row.incoming_name || '',
      snapshot,
      outgoingNotes: row.outgoing_notes || '',
      priorities,
      pendingDecisions: row.pending_decisions || '',
      status: row.status,
      submittedAt: row.submitted_at,
      acknowledgedAt: row.acknowledged_at || '',
      supersededAt: row.superseded_at || '',
      supersededReason: row.superseded_reason || ''
    };
  }

  // READ-ONLY: Never silently creates a new shift on GET!
  app.get('/api/shifts/current', authenticate, requireShiftAuthority, (req, res) => {
    const tz = getOrgTimezone(db, req.user.organization_id);
    const shiftCfg = getOrgShiftConfig(db, req.user.organization_id);
    const shift = getActiveShift(req.user.organization_id);
    const snapshot = compileOperationalSnapshot(req.user.organization_id);
    const pendingHandover = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name,
        exp_u.display_name AS expected_incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      LEFT JOIN users exp_u ON exp_u.id = h.expected_incoming_user_id
      WHERE h.organization_id = ? AND h.status = 'submitted' AND h.superseded_at IS NULL
      ORDER BY h.submitted_at DESC LIMIT 1
    `).get(req.user.organization_id);

    const canAcknowledge = Boolean(
      pendingHandover &&
      (pendingHandover.outgoing_user_id !== req.user.id || ['supervisor', 'admin'].includes(req.user.role)) &&
      (!pendingHandover.expected_incoming_user_id || pendingHandover.expected_incoming_user_id === req.user.id || ['supervisor', 'admin'].includes(req.user.role))
    );

    res.json({
      shift: serializeShift(shift, tz),
      timezone: tz,
      workingHours: { shiftStart: shiftCfg.shiftStart, shiftEnd: shiftCfg.shiftEnd },
      suggestedShiftName: defaultShiftNameForTimezone(tz, new Date(), shiftCfg),
      canStartShift: !shift,
      snapshot,
      pendingHandover: pendingHandover ? { ...serializeHandover(pendingHandover), canAcknowledge } : null
    });
  });

  app.post('/api/shifts/start', authenticate, requireShiftAuthority, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const tz = getOrgTimezone(db, req.user.organization_id);
      const shiftCfg = getOrgShiftConfig(db, req.user.organization_id);
      const shiftName = validate.text(body.shiftName || defaultShiftNameForTimezone(tz, new Date(), shiftCfg), 'Shift name', 2, 120);
      const staffIds = Array.isArray(body.staffIds)
        ? body.staffIds.map((s) => validate.optionalText(s, 80)).filter(Boolean)
        : [req.user.id];
      const leadDispatcherId = validate.optionalText(body.leadDispatcherId, 80) || req.user.id;
      const leadUser = db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ?
          AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
      `).get(leadDispatcherId, req.user.organization_id);
      if (!leadUser) {
        return res.status(400).json({ error: 'Lead dispatcher must be an active authorized staff member in this organization.' });
      }
      const summaryNotes = validate.optionalText(body.summaryNotes, 2000);
      const now = new Date().toISOString();
      const id = randomUUID();

      const outcome = db.transaction(() => {
        const currentActive = getActiveShift(req.user.organization_id);
        if (currentActive && !body.forceCloseCurrent) {
          return {
            conflict: true,
            error: 'An active shift is already running. Submit a shift handover first or confirm replacing the active shift.',
            code: 'ACTIVE_SHIFT_EXISTS',
            currentShift: serializeShift(currentActive, tz)
          };
        }
        if (currentActive) {
          db.prepare("UPDATE shifts SET status = 'closed', ended_at = COALESCE(ended_at, ?), revision = revision + 1, updated_at = ? WHERE id = ?")
            .run(now, now, currentActive.id);
        }
        // Mark any older unacknowledged submitted handovers as superseded so they can NEVER close this newer shift!
        db.prepare(`
          UPDATE shift_handovers
          SET superseded_at = ?, superseded_reason = 'Superseded by new shift started directly'
          WHERE organization_id = ? AND status = 'submitted' AND superseded_at IS NULL
        `).run(now, req.user.organization_id);

        db.prepare(`
          INSERT INTO shifts (
            id, organization_id, shift_name, timezone, started_at, status,
            lead_dispatcher_id, staff_ids_json, summary_notes, revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?, ?)
        `).run(id, req.user.organization_id, shiftName, tz, now, leadDispatcherId, JSON.stringify(staffIds), summaryNotes, now, now);
        return { conflict: false };
      }).immediate();

      if (outcome.conflict) {
        return res.status(409).json(outcome);
      }

      writeAudit('shift', id, req.user.id, 'started', { shiftName, timezone: tz });
      const row = db.prepare('SELECT s.*, u.display_name AS lead_name FROM shifts s LEFT JOIN users u ON u.id = s.lead_dispatcher_id WHERE s.id = ?').get(id);
      res.status(201).json(serializeShift(row, tz));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'Another dispatcher already started an active shift.' });
      }
      next(error);
    }
  });

  app.post('/api/shifts/handover', authenticate, requireShiftAuthority, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const outgoingNotes = validate.text(body.outgoingNotes || 'Standard shift handover', 'Handover notes', 3, 4000);
      const pendingDecisions = validate.optionalText(body.pendingDecisions, 2000);
      const priorities = Array.isArray(body.priorities)
        ? body.priorities.map((p) => validate.optionalText(p, 240)).filter(Boolean).slice(0, 20)
        : [];
      const expectedShiftId = validate.optionalText(body.shiftId || body.expectedShiftId, 80);
      const expectedRevision = body.expectedRevision !== undefined ? Number(body.expectedRevision) : null;
      const expectedIncomingUserId = validate.optionalText(body.expectedIncomingUserId, 80) || null;

      if (expectedIncomingUserId) {
        const incomingUser = db.prepare(`
          SELECT id FROM users WHERE id = ? AND organization_id = ?
            AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
        `).get(expectedIncomingUserId, req.user.organization_id);
        if (!incomingUser) {
          return res.status(400).json({ error: 'Designated incoming dispatcher must be an active authorized staff member.' });
        }
        if (expectedIncomingUserId === req.user.id) {
          return res.status(400).json({ error: 'Incoming dispatcher must be a different operator than the outgoing dispatcher.' });
        }
      }

      const snapshot = compileOperationalSnapshot(req.user.organization_id);
      const now = new Date().toISOString();
      const id = randomUUID();

      const outcome = db.transaction(() => {
        const currentShift = getActiveShift(req.user.organization_id);
        if (!currentShift) {
          return { status: 409, code: 'NO_ACTIVE_SHIFT', error: 'No active shift to hand over. Start a shift first.' };
        }
        if (expectedShiftId && currentShift.id !== expectedShiftId) {
          return { status: 409, code: 'STALE_SHIFT', error: 'Active shift has changed. Refresh before submitting handover.' };
        }
        if (expectedRevision !== null && Number(currentShift.revision || 1) !== expectedRevision) {
          return { status: 409, code: 'REVISION_CONFLICT', error: 'Shift was modified by another operator. Refresh and retry.' };
        }
        // Only the lead dispatcher, on-duty shift staff, supervisor, or admin may initiate handover
        let shiftStaff = [];
        try { shiftStaff = JSON.parse(currentShift.staff_ids_json || '[]'); } catch { shiftStaff = []; }
        const isAssignedOrSenior = currentShift.lead_dispatcher_id === req.user.id ||
          shiftStaff.includes(req.user.id) ||
          ['supervisor', 'admin'].includes(req.user.role);
        if (!isAssignedOrSenior) {
          return { status: 403, code: 'NOT_ON_DUTY', error: 'Only the on-duty shift dispatcher, supervisor, or administrator may initiate handover.' };
        }

        const existingSubmitted = db.prepare(`
          SELECT id FROM shift_handovers WHERE from_shift_id = ? AND status = 'submitted'
        `).get(currentShift.id);
        if (existingSubmitted) {
          return { status: 409, code: 'HANDOVER_ALREADY_SUBMITTED', error: 'A handover has already been submitted for this shift.' };
        }

        const upd = db.prepare(`
          UPDATE shifts SET status = 'handed_over', ended_at = ?, summary_notes = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND status = 'active' AND revision = ?
        `).run(now, outgoingNotes, now, currentShift.id, Number(currentShift.revision || 1));
        if (upd.changes !== 1) {
          return { status: 409, code: 'REVISION_CONFLICT', error: 'Shift state changed concurrently. Refresh and retry.' };
        }

        db.prepare(`
          INSERT INTO shift_handovers (
            id, organization_id, from_shift_id, outgoing_user_id, expected_incoming_user_id, snapshot_json,
            outgoing_notes, priorities_json, pending_decisions, status, revision, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', 1, ?)
        `).run(
          id, req.user.organization_id, currentShift.id, req.user.id, expectedIncomingUserId,
          JSON.stringify(snapshot), outgoingNotes, JSON.stringify(priorities), pendingDecisions, now
        );
        return { status: 201, shift: currentShift };
      }).immediate();

      if (outcome.status !== 201) {
        return res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
      }

      writeAudit('shift_handover', id, req.user.id, 'submitted', {
        fromShiftId: outcome.shift.id,
        expectedIncomingUserId,
        activeIncidents: snapshot.counts.activeIncidents,
        activeOutages: snapshot.counts.activeOutages,
        openWorkOrders: snapshot.counts.openWorkOrders
      });
      notifyStaff(
        'report',
        `Shift handover ready (${outcome.shift.shift_name})`,
        `${snapshot.counts.activeIncidents} incidents · ${snapshot.counts.activeOutages} outages · ${snapshot.counts.openWorkOrders} open jobs`,
        'shift_handover',
        id,
        req.user.id
      );

      const row = db.prepare(`
        SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name,
          exp_u.display_name AS expected_incoming_name
        FROM shift_handovers h
        JOIN users out_u ON out_u.id = h.outgoing_user_id
        LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
        LEFT JOIN users exp_u ON exp_u.id = h.expected_incoming_user_id
        WHERE h.id = ?
      `).get(id);
      res.status(201).json(serializeHandover(row));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A conflicting handover submission already exists for this shift.', code: 'HANDOVER_ALREADY_SUBMITTED' });
      }
      next(error);
    }
  });

  app.post('/api/shifts/handovers/:id/acknowledge', authenticate, requireShiftAuthority, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const tz = getOrgTimezone(db, req.user.organization_id);
      const nextShiftName = validate.optionalText(body.nextShiftName, 120) || defaultShiftNameForTimezone(tz);
      const now = new Date().toISOString();
      const newShiftId = randomUUID();

      const outcome = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM shift_handovers WHERE id = ? AND organization_id = ?')
          .get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, error: 'Shift handover not found.' };
        if (existing.status === 'acknowledged') {
          return { status: 409, code: 'ALREADY_ACKNOWLEDGED', error: 'This shift handover has already been acknowledged.' };
        }
        if (existing.superseded_at) {
          return { status: 409, code: 'STALE_HANDOVER', error: 'This handover has been superseded by a newer shift and cannot be acknowledged.' };
        }
        // Outgoing dispatcher cannot silently self-acknowledge unless supervisor/admin explicitly overrides
        if (existing.outgoing_user_id === req.user.id) {
          if (!['supervisor', 'admin'].includes(req.user.role) || body.selfAcknowledgeOverride !== true) {
            return {
              status: 403,
              code: 'SELF_ACKNOWLEDGE_FORBIDDEN',
              error: 'The outgoing dispatcher cannot acknowledge their own handover. An incoming dispatcher or supervisor must accept it.'
            };
          }
        }
        // Respect designated incoming dispatcher if specified (supervisor/admin may accept on their behalf)
        if (existing.expected_incoming_user_id &&
            existing.expected_incoming_user_id !== req.user.id &&
            !['supervisor', 'admin'].includes(req.user.role)) {
          return {
            status: 403,
            code: 'WRONG_INCOMING_DISPATCHER',
            error: 'This handover is assigned to a specific incoming dispatcher.'
          };
        }

        // CRITICAL STALE-STATE GUARD: never close a newer active shift that started after this handover!
        const currentActive = getActiveShift(req.user.organization_id);
        if (currentActive) {
          return {
            status: 409,
            code: 'STALE_HANDOVER',
            error: 'A newer active shift is already running. Stale handovers cannot close an active shift.'
          };
        }

        db.prepare(`
          INSERT INTO shifts (
            id, organization_id, shift_name, timezone, started_at, status,
            lead_dispatcher_id, staff_ids_json, revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 1, ?, ?)
        `).run(newShiftId, req.user.organization_id, nextShiftName, tz, now, req.user.id, JSON.stringify([req.user.id]), now, now);

        const updHandover = db.prepare(`
          UPDATE shift_handovers
          SET status = 'acknowledged', incoming_user_id = ?, to_shift_id = ?, acknowledged_at = ?, revision = revision + 1
          WHERE id = ? AND status = 'submitted' AND superseded_at IS NULL
        `).run(req.user.id, newShiftId, now, existing.id);
        if (updHandover.changes !== 1) {
          throw Object.assign(new Error('Handover was updated concurrently.'), { httpStatus: 409, code: 'ALREADY_ACKNOWLEDGED' });
        }

        return { status: 200, handoverId: existing.id };
      }).immediate();

      if (outcome.status !== 200) {
        return res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
      }

      writeAudit('shift_handover', outcome.handoverId, req.user.id, 'acknowledged', { toShiftId: newShiftId, timezone: tz });
      const row = db.prepare(`
        SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name,
          exp_u.display_name AS expected_incoming_name
        FROM shift_handovers h
        JOIN users out_u ON out_u.id = h.outgoing_user_id
        LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
        LEFT JOIN users exp_u ON exp_u.id = h.expected_incoming_user_id
        WHERE h.id = ?
      `).get(outcome.handoverId);
      res.json(serializeHandover(row));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'Another shift became active concurrently.', code: 'STALE_HANDOVER' });
      }
      next(error);
    }
  });

  app.get('/api/shifts/handovers', authenticate, requireShiftAuthority, (req, res) => {
    const rows = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name,
        exp_u.display_name AS expected_incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      LEFT JOIN users exp_u ON exp_u.id = h.expected_incoming_user_id
      WHERE h.organization_id = ?
      ORDER BY h.submitted_at DESC LIMIT 100
    `).all(req.user.organization_id);
    res.json(rows.map(serializeHandover));
  });

  app.get('/api/shifts/handovers/:id/export', authenticate, requireShiftAuthority, (req, res) => {
    const row = db.prepare(`
      SELECT h.*, out_u.display_name AS outgoing_name, in_u.display_name AS incoming_name,
        exp_u.display_name AS expected_incoming_name
      FROM shift_handovers h
      JOIN users out_u ON out_u.id = h.outgoing_user_id
      LEFT JOIN users in_u ON in_u.id = h.incoming_user_id
      LEFT JOIN users exp_u ON exp_u.id = h.expected_incoming_user_id
      WHERE h.id = ? AND h.organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!row) return res.status(404).json({ error: 'Shift handover not found.' });
    const h = serializeHandover(row);
    const lang = String(req.query.lang || 'en').toLowerCase() === 'ru' ? 'ru' : 'en';
    const format = String(req.query.format || 'csv').toLowerCase();
    if (format === 'json') {
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="aquaops-shift-handover-${h.submittedAt.slice(0, 10)}.json"`
      });
      return res.send(JSON.stringify(h, null, 2));
    }
    const header = lang === 'ru'
      ? ['Тип', 'Номер / Название', 'Адрес', 'Статус', 'Приоритет / Услуга', 'Ответственный / Восстановление', 'Время']
      : ['Type', 'Reference / Title', 'Address', 'Status', 'Priority / Service', 'Assignee / Restoration', 'Timestamp'];
    const lines = [
      header.map(csvEscape).join(';'),
      [lang === 'ru' ? 'Передача смены' : 'Shift Handover', h.id, `${lang === 'ru' ? 'Сдал' : 'Outgoing'}: ${h.outgoingUserName}`, h.status, `${lang === 'ru' ? 'Принял' : 'Incoming'}: ${h.incomingUserName || (lang === 'ru' ? 'Ожидает' : 'Pending')}`, h.outgoingNotes, h.submittedAt].map(csvEscape).join(';')
    ];
    for (const inc of h.snapshot.activeIncidents || []) {
      lines.push([lang === 'ru' ? 'Инцидент' : 'Incident', `${inc.reference} ${inc.title}`, inc.address, inc.status, inc.priority, inc.district || '', inc.estimated_resolution_at || ''].map(csvEscape).join(';'));
    }
    for (const out of h.snapshot.activeOutages || []) {
      lines.push([lang === 'ru' ? 'Отключение' : 'Outage', out.title, out.address, out.status, `${out.outageType}/${out.affectedService}`, `${out.restoredAddresses}/${out.totalAddresses}`, out.estimatedRestoreAt || ''].map(csvEscape).join(';'));
    }
    for (const wo of h.snapshot.urgentWorkOrders || []) {
      lines.push([lang === 'ru' ? 'Наряд' : 'Work Order', `${wo.reference} ${wo.category}`, wo.address, wo.status, wo.priority, wo.crew_name || (lang === 'ru' ? 'Не назначена' : 'Unassigned'), wo.created_at || ''].map(csvEscape).join(';'));
    }
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="aquaops-shift-handover-${h.submittedAt.slice(0, 10)}.csv"`
    });
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  });
}

module.exports = { registerShiftRoutes, getOrgTimezone, defaultShiftNameForTimezone };
