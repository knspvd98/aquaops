const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ATTACHMENT_TYPES, STAFF_ROLES, safeDownloadName } = require('../lib/context');
const { findRelatedIncidentCandidates, resolveDistrictForAddress } = require('./duplicate-detection');
const { canonicalAddressKey } = require('../gis/address-match');
const serialize = require('../serializers');
const validate = require('../validation');
const {
  REVIEW_ROLES, missingSkills, createWorkflowPlan, appendChecklist, getRegionalSettings,
  findCategory, needsApproval, workflowDates, listFromJson, initializeInsertedOrder
} = require('../lib/workflow');

const DRAFT_TTL_MS = 24 * 3_600_000;

function registerWorkOrderRoutes(app, ctx) {
  const {
    db,
    attachmentDirectory,
    attachmentUpload,
    authenticate,
    requireStaff,
    findAccessibleWorkOrder,
    attachmentPayload,
    writeAudit,
    notifyUser,
    notifyStaff,
    getConfiguredWorkflowPolicy,
    recommendCrew,
    assignRecommendedCrew,
    recommendDispatcher,
    routeToRecommendedDispatcher
  } = ctx;

  function fetchWorkOrderRow(id) {
    return db.prepare(`
      SELECT work_orders.*,
        (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = work_orders.id) AS attachment_count,
        (SELECT COUNT(*) FROM work_order_checklist WHERE work_order_id = work_orders.id) AS checklist_total,
        (SELECT COUNT(*) FROM work_order_checklist WHERE work_order_id = work_orders.id AND completed = 1) AS checklist_completed
      FROM work_orders WHERE id = ?
    `).get(id);
  }

  function conflictResponse(res, workOrderId, message) {
    const latest = fetchWorkOrderRow(workOrderId);
    return res.status(409).json({
      error: message || 'Another operator updated this work order. Review the latest state before saving.',
      code: 'REVISION_CONFLICT',
      current: latest ? serialize.workOrder(latest) : null
    });
  }

  // Persistent server-backed authenticated drafts (tenant + user scoped, TTL enforced)
  app.get('/api/intake-drafts/:key', authenticate, (req, res) => {
    const draftKey = String(req.params.key || '').trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(draftKey)) {
      return res.status(400).json({ error: 'Invalid draft key.' });
    }
    const now = new Date().toISOString();
    db.prepare('DELETE FROM intake_drafts WHERE organization_id = ? AND user_id = ? AND expires_at <= ?')
      .run(req.user.organization_id, req.user.id, now);
    const row = db.prepare(`
      SELECT payload_json, updated_at, expires_at FROM intake_drafts
      WHERE organization_id = ? AND user_id = ? AND draft_key = ? AND expires_at > ?
    `).get(req.user.organization_id, req.user.id, draftKey, now);
    if (!row) return res.json({ draft: null });
    let draft = null;
    try { draft = JSON.parse(row.payload_json); } catch { draft = null; }
    res.json({
      draft,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at
    });
  });

  app.put('/api/intake-drafts/:key', authenticate, (req, res) => {
    const draftKey = String(req.params.key || '').trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(draftKey)) {
      return res.status(400).json({ error: 'Invalid draft key.' });
    }
    const raw = req.body && typeof req.body === 'object' ? req.body.payload : null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return res.status(400).json({ error: 'Draft payload object is required.' });
    }
    const serialized = JSON.stringify(raw);
    if (serialized.length > 32_768) {
      return res.status(400).json({ error: 'Draft payload exceeds maximum allowed size.' });
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + DRAFT_TTL_MS).toISOString();
    const outcome = db.transaction(() => {
      db.prepare('DELETE FROM intake_drafts WHERE organization_id = ? AND user_id = ? AND expires_at <= ?')
        .run(req.user.organization_id, req.user.id, nowIso);
      const exists = db.prepare(`
        SELECT 1 FROM intake_drafts WHERE organization_id = ? AND user_id = ? AND draft_key = ?
      `).get(req.user.organization_id, req.user.id, draftKey);
      if (!exists) {
        const activeCount = db.prepare(`
          SELECT COUNT(*) AS count FROM intake_drafts WHERE organization_id = ? AND user_id = ?
        `).get(req.user.organization_id, req.user.id).count;
        if (activeCount >= 10) return { error: 'Maximum of 10 active drafts per user reached.' };
      }
      db.prepare(`
        INSERT INTO intake_drafts (organization_id, user_id, draft_key, payload_json, updated_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(organization_id, user_id, draft_key) DO UPDATE SET
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at,
          expires_at = excluded.expires_at
      `).run(req.user.organization_id, req.user.id, draftKey, serialized, nowIso, expiresIso);
      return { ok: true };
    }).immediate();
    if (outcome.error) return res.status(400).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
    res.json({ saved: true, updatedAt: nowIso, expiresAt: expiresIso });
  });

  app.delete('/api/intake-drafts/:key', authenticate, (req, res) => {
    const draftKey = String(req.params.key || '').trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/.test(draftKey)) {
      return res.status(400).json({ error: 'Invalid draft key.' });
    }
    db.prepare(`
      DELETE FROM intake_drafts WHERE organization_id = ? AND user_id = ? AND draft_key = ?
    `).run(req.user.organization_id, req.user.id, draftKey);
    res.sendStatus(204);
  });

  // Address history for dispatcher intake awareness (strict canonical indexed lookup)
  app.get('/api/work-orders/address-history', authenticate, requireStaff, (req, res) => {
    const address = validate.optionalText(req.query.address, 240);
    if (address.length < 2) return res.json({ items: [], candidates: [] });
    const canonKey = canonicalAddressKey(address);
    const matching = canonKey
      ? db.prepare(`
          SELECT * FROM work_orders
          WHERE organization_id = ? AND canonical_address_key = ?
          ORDER BY created_at DESC LIMIT 20
        `).all(req.user.organization_id, canonKey).map(serialize.workOrder)
      : [];
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const candidates = findRelatedIncidentCandidates(db, req.user.organization_id, {
      address,
      district: validate.optionalText(req.query.district, 120),
      category: validate.optionalText(req.query.category, 60),
      latitude: Number.isFinite(lat) && req.query.lat !== '' ? lat : null,
      longitude: Number.isFinite(lng) && req.query.lng !== '' ? lng : null,
      assetId: validate.optionalText(req.query.assetId, 80)
    });
    res.json({ items: matching, candidates });
  });

  app.get('/api/work-orders', authenticate, (req, res) => {
    const subqueries = `
      (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = work_orders.id) AS attachment_count,
      (SELECT COUNT(*) FROM work_order_checklist WHERE work_order_id = work_orders.id) AS checklist_total,
      (SELECT COUNT(*) FROM work_order_checklist WHERE work_order_id = work_orders.id AND completed = 1) AS checklist_completed
    `;
    let rows;
    if (req.user.role === 'resident') {
      rows = db.prepare(`
        SELECT work_orders.*, ${subqueries}
        FROM work_orders WHERE organization_id = ? AND created_by = ? ORDER BY created_at DESC
      `).all(req.user.organization_id, req.user.id);
    } else if (req.user.role === 'crew') {
      rows = db.prepare(`
        SELECT work_orders.*, ${subqueries}
        FROM work_orders
        WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('closed')
        ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 ELSE 3 END, created_at
      `).all(req.user.organization_id, req.user.crew_id || '');
    } else {
      rows = db.prepare(`
        SELECT work_orders.*, ${subqueries}
        FROM work_orders WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1000
      `).all(req.user.organization_id);
    }
    res.json(rows.map(serialize.workOrder));
  });

  app.post('/api/work-orders', authenticate, (req, res, next) => {
    let clientRequestId = '';
    try {
      clientRequestId = String(req.get('Idempotency-Key') || '').trim();
      if (clientRequestId && !/^[A-Za-z0-9._:-]{8,120}$/.test(clientRequestId)) {
        return res.status(400).json({ error: 'Idempotency-Key must contain 8–120 safe characters.' });
      }
      if (clientRequestId) {
        const replay = db.prepare(`
          SELECT * FROM work_orders
          WHERE organization_id = ? AND created_by = ? AND client_request_id = ?
        `).get(req.user.organization_id, req.user.id, clientRequestId);
        if (replay) {
          res.set('Idempotent-Replay', 'true');
          return res.json(serialize.workOrder(fetchWorkOrderRow(replay.id)));
        }
      }
      if (req.user.role === 'crew') {
        return res.status(403).json({ error: 'Crew accounts cannot create dispatcher work orders.' });
      }
      const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
      // Build strict allowlist BEFORE validation & FK lookups for residents (prevents injection & ID probing)
      const sanitizedInput = req.user.role === 'resident'
        ? {
            category: rawBody.category,
            description: rawBody.description,
            address: rawBody.address,
            district: rawBody.district,
            location: rawBody.location,
            serviceAccountId: rawBody.serviceAccountId,
            status: 'new',
            priority: 'normal',
            source: 'mobile',
            reporterName: req.user.display_name,
            reporterPhone: req.user.phone
          }
        : rawBody;
      const item = validate.workOrder(sanitizedInput);
      item.reference = `WO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
      if (req.user.role === 'resident') {
        item.status = 'new';
        item.priority = 'normal';
        item.workType = 'emergency';
        item.assignedCrewId = null;
        item.assignedDispatcherId = null;
        item.responsibleMasterId = null;
        item.assetId = null;
        item.outageId = null;
        item.resolutionNotes = '';
        item.materialsUsed = '';
        item.equipmentRequired = '';
        item.fieldObservations = '';
        item.holdReason = '';
        item.holdNotes = '';
        item.followUpRequired = false;
        item.followUpNotes = '';
        item.supervisorReviewStatus = 'not_required';
        item.supervisorReviewNotes = '';
        item.plannedStartAt = '';
        item.plannedEndAt = '';
        item.actualStartAt = '';
        item.dueAt = '';
        item.source = 'mobile';
        item.sourceChannelId = '';
        item.pipeId = null;
        item.nodeId = null;
        item.reporterName = req.user.display_name;
        item.reporterPhone = req.user.phone;
      }
      const now = new Date().toISOString();
      if (item.dueAt) {
        if (!Number.isFinite(Date.parse(item.dueAt))) throw new Error('SLA deadline must be a valid date and time.');
        item.dueAt = new Date(item.dueAt).toISOString();
      }
      const isStaff = STAFF_ROLES.has(req.user.role);
      const workflow = createWorkflowPlan(db, req.user.organization_id, item, {
        createdAt: now,
        templateId: isStaff ? validate.optionalText(rawBody.templateId, 80) : '',
        preservePriority: isStaff && rawBody.priority !== undefined,
        preserveType: isStaff && rawBody.workType !== undefined && !rawBody.templateId,
        useCategoryDomain: !isStaff,
        checklist: isStaff ? rawBody.checklist : []
      });
      item.priority = workflow.priority;
      item.workType = workflow.workType;
      item.serviceDomain = workflow.serviceDomain;
      item.equipmentRequired = workflow.equipmentRequired;
      item.supervisorReviewStatus = workflow.approvalRequired && item.status === 'resolved' ? 'pending' : 'not_required';
      item.supervisorReviewNotes = '';
      if (workflow.approvalRequired && item.status === 'closed') {
        return res.status(409).json({ code: 'APPROVAL_REQUIRED', error: 'Resolve and submit the work order for supervisor approval before closing.' });
      }
      if (item.assignedCrewId) {
        const crewRow = db.prepare(`
          SELECT id, status, skills_json FROM crews WHERE id = ? AND organization_id = ?
        `).get(item.assignedCrewId, req.user.organization_id);
        if (!crewRow) return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
        const missing = missingSkills({ required_skills_json: JSON.stringify(workflow.requiredSkills) }, crewRow);
        if (missing.length) return res.status(409).json({ code: 'CREW_SKILLS_REQUIRED', error: 'Crew is missing required skills.', missing });
        if (crewRow.status === 'offline') {
          return res.status(409).json({ error: 'An offline crew cannot receive a new assignment.' });
        }
      }
      if (item.assetId && !db.prepare(`
        SELECT id FROM network_assets WHERE id = ? AND organization_id = ?
      `).get(item.assetId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked asset does not belong to this organization.' });
      }
      if (item.outageId && !db.prepare(`
        SELECT id FROM outages WHERE id = ? AND organization_id = ?
      `).get(item.outageId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked outage does not belong to this organization.' });
      }
      if (item.pipeId && !db.prepare(`
        SELECT id FROM network_pipes WHERE id = ? AND organization_id = ?
      `).get(item.pipeId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked network pipe does not belong to this organization.' });
      }
      if (item.nodeId && !db.prepare(`
        SELECT id FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.nodeId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked network node does not belong to this organization.' });
      }
      if (item.serviceAccountId) {
        const serviceAccount = db.prepare(`
          SELECT id, contact_user_id FROM service_accounts WHERE id = ? AND organization_id = ?
        `).get(item.serviceAccountId, req.user.organization_id);
        if (!serviceAccount || (req.user.role === 'resident' && serviceAccount.contact_user_id !== req.user.id)) {
          return res.status(400).json({ error: 'Service account is not available to this user.' });
        }
      }
      if (item.assignedDispatcherId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ?
          AND role IN ('dispatcher', 'supervisor') AND account_status = 'active'
      `).get(item.assignedDispatcherId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Responsible dispatcher does not belong to this organization.' });
      }
      if (item.responsibleMasterId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ?
          AND role IN ('dispatcher', 'supervisor', 'admin', 'crew') AND account_status = 'active'
      `).get(item.responsibleMasterId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Responsible master does not belong to this organization.' });
      }
      const district = resolveDistrictForAddress(db, req.user.organization_id, item.address, item.district);
      const id = randomUUID();
      const actualStartAt = item.status === 'on_site' ? (item.actualStartAt || now) : item.actualStartAt;
      const resolvedAt = ['resolved', 'closed'].includes(item.status) ? now : null;
      const closedAt = item.status === 'closed' ? now : null;
      db.transaction(() => {
        db.prepare(`
          INSERT INTO work_orders (
            id, reference, service_domain, category, subcategory, work_type, description, address, canonical_address_key, district,
            reporter_name, reporter_phone, priority, status, assigned_crew_id, responsible_master_id,
            source, source_channel_id, latitude, longitude, created_by,
            created_at, updated_at, organization_id, asset_id, outage_id, assigned_dispatcher_id,
            client_request_id, service_account_id, resolution_notes, materials_used, equipment_required,
            field_observations, hold_reason, hold_notes, follow_up_required, follow_up_notes,
            supervisor_review_status, supervisor_review_notes, planned_start_at, planned_end_at,
            actual_start_at, due_at, resolved_at, closed_at, workflow_template_id, workflow_template_name,
            required_skills_json, required_materials_json, workflow_approval_required, template_approval_required,
            workflow_sla_managed, escalation_minutes_override, escalation_due_at, pipe_id, node_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, item.reference, item.serviceDomain, item.category, item.subcategory, item.workType,
          item.description, item.address, canonicalAddressKey(item.address), district, item.reporterName, item.reporterPhone,
          item.priority, item.status, item.assignedCrewId, item.responsibleMasterId,
          item.source, item.sourceChannelId, item.latitude, item.longitude,
          req.user.id, now, now, req.user.organization_id, item.assetId, item.outageId,
          item.assignedDispatcherId, clientRequestId || null, item.serviceAccountId,
          item.resolutionNotes, item.materialsUsed, item.equipmentRequired,
          item.fieldObservations, item.holdReason, item.holdNotes, item.followUpRequired ? 1 : 0,
          item.followUpNotes, item.supervisorReviewStatus, item.supervisorReviewNotes,
          item.plannedStartAt, item.plannedEndAt, actualStartAt, workflow.dueAt, resolvedAt, closedAt,
          workflow.templateId, workflow.templateName, JSON.stringify(workflow.requiredSkills),
          JSON.stringify(workflow.requiredMaterials), workflow.approvalRequired, workflow.templateApproval,
          workflow.managed, workflow.escalationOverride, workflow.escalationDueAt, item.pipeId, item.nodeId
        );
        appendChecklist(db, req.user.organization_id, id, workflow.checklist, now);
        writeAudit('work_order', id, req.user.id, 'created', {
          source: item.source, priority: item.priority, workType: item.workType, serviceDomain: item.serviceDomain
        });
      }).immediate();
      notifyStaff(
        'report', `New report ${item.reference}`,
        `${item.category} · ${item.address}`, 'work_order', id, req.user.id
      );
      let created = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
      if (req.user.role === 'resident' && process.env.AQUAOPS_AUTO_ROUTE !== 'false') {
        routeToRecommendedDispatcher(created, req.user.id);
        created = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
      }
      if (req.user.role === 'resident' && process.env.AQUAOPS_AUTO_ASSIGN === 'true') {
        assignRecommendedCrew(created, req.user.id);
        created = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
      }
      res.status(201).json(serialize.workOrder(fetchWorkOrderRow(id)));
    } catch (error) {
      if (clientRequestId && String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        const replay = db.prepare(`
          SELECT * FROM work_orders
          WHERE organization_id = ? AND created_by = ? AND client_request_id = ?
        `).get(req.user.organization_id, req.user.id, clientRequestId);
        if (replay) {
          res.set('Idempotent-Replay', 'true');
          return res.json(serialize.workOrder(fetchWorkOrderRow(replay.id)));
        }
      }
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'Work order reference already exists.' });
      }
      next(error);
    }
  });

  app.get('/api/work-orders/:id/assignment-suggestion', authenticate, requireStaff, (req, res) => {
    const workOrder = db.prepare(`
      SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
    res.json(recommendCrew(workOrder));
  });

  app.post('/api/work-orders/:id/auto-assign', authenticate, requireStaff, (req, res, next) => {
    try {
      const workOrder = db.prepare(`
        SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
      const expectedRevision = validate.requireRevision(req.body?.expectedRevision);
      if (workOrder.revision !== expectedRevision) {
        return conflictResponse(res, workOrder.id);
      }
      if (['resolved', 'closed'].includes(workOrder.status)) {
        return res.status(409).json({ error: 'Closed work orders cannot be assigned.' });
      }
      if (getConfiguredWorkflowPolicy(req.user.organization_id)?.assignmentRule === 'manual') {
        return res.status(409).json({ code: 'MANUAL_DISPATCH_POLICY', error: 'This organization requires manual crew dispatch.' });
      }
      const recommendation = assignRecommendedCrew(workOrder, req.user.id, expectedRevision);
      if (!recommendation) return res.status(409).json({ error: 'No available field crew was found.' });
      if (recommendation.conflict) return conflictResponse(res, workOrder.id);
      res.json({
        workOrder: serialize.workOrder(fetchWorkOrderRow(workOrder.id)),
        recommendation
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/work-orders/:id/assign-crew', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const crewId = validate.text(body.crewId, 'Crew', 2, 80);
      const outcome = db.transaction(() => {
        const workOrder = db.prepare(`
          SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
        `).get(req.params.id, req.user.organization_id);
        if (!workOrder) return { status: 404, error: 'Work order not found.' };
        if (workOrder.revision !== expectedRevision) return { status: 409, conflictId: workOrder.id };
        if (['resolved', 'closed'].includes(workOrder.status)) {
          return { status: 409, error: 'Closed work orders cannot be dispatched.' };
        }
        const crew = db.prepare(`
          SELECT * FROM crews WHERE id = ? AND organization_id = ?
        `).get(crewId, req.user.organization_id);
        if (!crew) return { status: 404, error: 'Field crew not found.' };
        if (crew.status === 'offline') {
          return { status: 409, error: 'An offline crew cannot receive a new assignment.' };
        }
        const missing = missingSkills(workOrder, crew);
        if (missing.length) return { status: 409, code: 'CREW_SKILLS_REQUIRED', error: 'Crew is missing required skills.', missing };
        const previousCrewId = workOrder.assigned_crew_id;
        const nextStatus = ['new', 'triaged'].includes(workOrder.status) ? 'assigned' : workOrder.status;
        const now = new Date().toISOString();
        const result = db.prepare(`
          UPDATE work_orders SET
            crew_accepted_by = CASE WHEN assigned_crew_id IS ? THEN crew_accepted_by END,
            crew_accepted_at = CASE WHEN assigned_crew_id IS ? THEN crew_accepted_at END,
            assigned_crew_id = ?, status = ?, updated_at = ?
          WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(crew.id, crew.id, crew.id, nextStatus, now, workOrder.id, req.user.organization_id, expectedRevision);
        if (result.changes !== 1) return { status: 409, conflictId: workOrder.id };
        db.prepare(`
          UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END,
            updated_at = ? WHERE id = ? AND organization_id = ?
        `).run(now, crew.id, req.user.organization_id);
        if (previousCrewId && previousCrewId !== crew.id) {
          const remaining = db.prepare(`
            SELECT COUNT(*) AS count FROM work_orders
            WHERE organization_id = ? AND assigned_crew_id = ?
              AND status NOT IN ('resolved', 'closed')
          `).get(req.user.organization_id, previousCrewId).count;
          if (!remaining) {
            db.prepare(`
              UPDATE crews SET status = CASE WHEN status = 'offline' THEN status ELSE 'available' END,
                updated_at = ? WHERE id = ? AND organization_id = ?
            `).run(now, previousCrewId, req.user.organization_id);
          }
        }
        writeAudit('work_order', workOrder.id, req.user.id, 'crew_dispatched', {
          previousCrewId,
          crewId: crew.id,
          source: 'dispatch_board'
        });
        return { status: 200, workOrder, crew };
      }).immediate();
      if (outcome.conflictId) return conflictResponse(res, outcome.conflictId);
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      const { workOrder, crew } = outcome;
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ? AND role = 'crew'
          AND crew_id = ? AND account_status = 'active'
      `).all(req.user.organization_id, crew.id).forEach((user) => notifyUser(
        user.id, 'report', `New assignment ${workOrder.reference}`,
        `${workOrder.category} · ${workOrder.address}`, 'work_order', workOrder.id, req.user.id
      ));
      notifyUser(
        workOrder.created_by, 'report', `${workOrder.reference} dispatched`,
        `${crew.name} has been assigned.`, 'work_order', workOrder.id, req.user.id
      );
      res.json(serialize.workOrder(fetchWorkOrderRow(workOrder.id)));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/work-orders/:id/dispatcher-suggestion', authenticate, requireStaff, (req, res) => {
    const workOrder = db.prepare(`
      SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
    res.json(recommendDispatcher(workOrder));
  });

  app.post('/api/work-orders/:id/auto-route', authenticate, requireStaff, (req, res, next) => {
    try {
      const workOrder = db.prepare(`
        SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
      const expectedRevision = validate.requireRevision(req.body?.expectedRevision);
      if (workOrder.revision !== expectedRevision) {
        return conflictResponse(res, workOrder.id);
      }
      if (['resolved', 'closed'].includes(workOrder.status)) {
        return res.status(409).json({ error: 'Closed work orders cannot be routed.' });
      }
      const recommendation = routeToRecommendedDispatcher(workOrder, req.user.id, expectedRevision);
      if (!recommendation) return res.status(409).json({ error: 'No eligible dispatcher is currently available.' });
      if (recommendation.conflict) return conflictResponse(res, workOrder.id);
      res.json({
        workOrder: serialize.workOrder(fetchWorkOrderRow(workOrder.id)),
        recommendation
      });
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/work-orders/:id', authenticate, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      if (body.status !== undefined && !['new', 'triaged', 'assigned', 'en_route', 'on_site', 'resolved', 'closed'].includes(body.status)) {
        return res.status(400).json({ error: `Invalid work order status: ${body.status}` });
      }
      const outcome = db.transaction(() => {
        const existing = db.prepare(`
          SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
        `).get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, error: 'Work order not found.' };
        if (req.user.role === 'resident') {
          if (existing.created_by !== req.user.id || existing.status !== 'new') {
            return { status: 403, error: 'This work order can no longer be edited.' };
          }
        }
        if (req.user.role === 'crew' && (!req.user.crew_id || existing.assigned_crew_id !== req.user.crew_id)) {
          return { status: 403, error: 'Work order is assigned to another crew.' };
        }
        if (existing.revision !== expectedRevision) {
          return { status: 409, conflictId: existing.id };
        }

        const base = serialize.workOrder(existing);
        let updateInput;
        if (req.user.role === 'resident') {
          // Strict resident allowlist BEFORE validation & FK checks (prevents field injection & ID probing)
          updateInput = {
            ...base,
            category: body.category !== undefined ? body.category : base.category,
            description: body.description !== undefined ? body.description : base.description,
            address: body.address !== undefined ? body.address : base.address,
            district: body.district !== undefined ? body.district : base.district,
            location: body.location !== undefined ? body.location : base.location
          };
        } else if (req.user.role === 'crew') {
          updateInput = {
            ...base,
            status: body.status !== undefined ? body.status : existing.status,
            resolutionNotes: body.resolutionNotes !== undefined ? body.resolutionNotes : existing.resolution_notes,
            materialsUsed: body.materialsUsed !== undefined ? body.materialsUsed : existing.materials_used,
            equipmentRequired: body.equipmentRequired !== undefined ? body.equipmentRequired : existing.equipment_required,
            fieldObservations: body.fieldObservations !== undefined ? body.fieldObservations : existing.field_observations,
            holdReason: body.holdReason !== undefined ? body.holdReason : existing.hold_reason,
            holdNotes: body.holdNotes !== undefined ? body.holdNotes : existing.hold_notes,
            followUpRequired: body.followUpRequired !== undefined ? body.followUpRequired : Boolean(existing.follow_up_required),
            followUpNotes: body.followUpNotes !== undefined ? body.followUpNotes : existing.follow_up_notes
          };
        } else {
          updateInput = { ...base, ...body };
          if (body.source === undefined) updateInput.source = existing.source;
          if (body.dueAt === undefined) updateInput.dueAt = existing.due_at;
          if (body.district === undefined) updateInput.district = existing.district;
          if (body.serviceDomain === undefined) updateInput.serviceDomain = existing.service_domain;
          if (body.workType === undefined) updateInput.workType = existing.work_type;
          if (body.responsibleMasterId === undefined) updateInput.responsibleMasterId = existing.responsible_master_id;
          if (body.outageId === undefined) updateInput.outageId = existing.outage_id;
          if (body.plannedStartAt === undefined) updateInput.plannedStartAt = existing.planned_start_at;
          if (body.plannedEndAt === undefined) updateInput.plannedEndAt = existing.planned_end_at;
          if (body.actualStartAt === undefined) updateInput.actualStartAt = existing.actual_start_at;
        }

        const merged = validate.workOrder(updateInput);
        if (req.user.role === 'resident') {
          merged.status = existing.status;
          merged.priority = existing.priority;
          merged.workType = existing.work_type || 'emergency';
          merged.assignedCrewId = existing.assigned_crew_id;
          merged.assetId = existing.asset_id;
          merged.outageId = existing.outage_id;
          merged.serviceAccountId = existing.service_account_id;
          merged.assignedDispatcherId = existing.assigned_dispatcher_id;
          merged.responsibleMasterId = existing.responsible_master_id;
          merged.resolutionNotes = existing.resolution_notes;
          merged.materialsUsed = existing.materials_used;
          merged.equipmentRequired = existing.equipment_required || '';
          merged.fieldObservations = existing.field_observations || '';
          merged.holdReason = existing.hold_reason || '';
          merged.holdNotes = existing.hold_notes || '';
          merged.followUpRequired = Boolean(existing.follow_up_required);
          merged.followUpNotes = existing.follow_up_notes || '';
          merged.supervisorReviewStatus = existing.supervisor_review_status || 'not_required';
          merged.supervisorReviewNotes = existing.supervisor_review_notes || '';
          merged.plannedStartAt = existing.planned_start_at || '';
          merged.plannedEndAt = existing.planned_end_at || '';
          merged.actualStartAt = existing.actual_start_at || '';
          merged.dueAt = existing.due_at;
          merged.source = existing.source;
          merged.reporterName = existing.reporter_name;
          merged.reporterPhone = existing.reporter_phone;
        }
        if (req.user.role === 'crew') {
          if (merged.status !== existing.status) {
            const allowedTransitions = { assigned: 'en_route', en_route: 'on_site', on_site: 'resolved' };
            if (allowedTransitions[existing.status] !== merged.status) {
              return { status: 403, error: 'Crew status changes must follow the assigned → en route → on site → resolved workflow.' };
            }
          }
          merged.priority = existing.priority;
          merged.workType = existing.work_type || 'emergency';
          merged.assignedCrewId = existing.assigned_crew_id;
          merged.assetId = existing.asset_id;
          merged.outageId = existing.outage_id;
          merged.serviceAccountId = existing.service_account_id;
          merged.assignedDispatcherId = existing.assigned_dispatcher_id;
          merged.responsibleMasterId = existing.responsible_master_id;
          merged.supervisorReviewStatus = existing.supervisor_review_status || 'not_required';
          merged.supervisorReviewNotes = existing.supervisor_review_notes || '';
          merged.plannedStartAt = existing.planned_start_at || '';
          merged.plannedEndAt = existing.planned_end_at || '';
          merged.dueAt = existing.due_at;
          merged.source = existing.source;
        }

        if (merged.assignedCrewId && merged.assignedCrewId !== existing.assigned_crew_id) {
          const crewRow = db.prepare(`
            SELECT id, status, skills_json FROM crews WHERE id = ? AND organization_id = ?
          `).get(merged.assignedCrewId, req.user.organization_id);
          if (!crewRow) return { status: 400, error: 'Assigned crew does not belong to this organization.' };
          const missing = missingSkills(existing, crewRow);
          if (missing.length) return { status: 409, code: 'CREW_SKILLS_REQUIRED', error: 'Crew is missing required skills.', missing };
          if (crewRow.status === 'offline') {
            return { status: 409, error: 'An offline crew cannot receive a new assignment.' };
          }
        }
        if (merged.assetId && merged.assetId !== existing.asset_id && !db.prepare(`
          SELECT id FROM network_assets WHERE id = ? AND organization_id = ?
        `).get(merged.assetId, req.user.organization_id)) {
          return { status: 400, error: 'Linked asset does not belong to this organization.' };
        }
        if (merged.outageId && merged.outageId !== existing.outage_id && !db.prepare(`
          SELECT id FROM outages WHERE id = ? AND organization_id = ?
        `).get(merged.outageId, req.user.organization_id)) {
          return { status: 400, error: 'Linked outage does not belong to this organization.' };
        }
        if (merged.serviceAccountId && merged.serviceAccountId !== existing.service_account_id && !db.prepare(`
          SELECT id FROM service_accounts WHERE id = ? AND organization_id = ?
        `).get(merged.serviceAccountId, req.user.organization_id)) {
          return { status: 400, error: 'Linked service account does not belong to this organization.' };
        }
        if (merged.assignedDispatcherId && merged.assignedDispatcherId !== existing.assigned_dispatcher_id && !db.prepare(`
          SELECT id FROM users WHERE id = ? AND organization_id = ?
            AND role IN ('dispatcher', 'supervisor') AND account_status = 'active'
        `).get(merged.assignedDispatcherId, req.user.organization_id)) {
          return { status: 400, error: 'Responsible dispatcher does not belong to this organization.' };
        }
        if (merged.responsibleMasterId && merged.responsibleMasterId !== existing.responsible_master_id && !db.prepare(`
          SELECT id FROM users WHERE id = ? AND organization_id = ?
            AND role IN ('dispatcher', 'supervisor', 'admin', 'crew') AND account_status = 'active'
        `).get(merged.responsibleMasterId, req.user.organization_id)) {
          return { status: 400, error: 'Responsible master does not belong to this organization.' };
        }

        // Prevent reopening a closed/resolved work order attached to a closed incident
        if (existing.incident_id && ['resolved', 'closed'].includes(existing.status) && !['resolved', 'closed'].includes(merged.status)) {
          const inc = db.prepare('SELECT status FROM incidents WHERE id = ? AND organization_id = ?')
            .get(existing.incident_id, req.user.organization_id);
          if (inc && inc.status === 'closed') {
            return { status: 409, error: 'Reopen the parent incident before reopening this linked work order.' };
          }
        }

        const now = new Date().toISOString();
        const settings = getRegionalSettings(db, req.user.organization_id);
        const approvalRequired = Boolean(existing.workflow_approval_required || existing.template_approval_required ||
          needsApproval(settings.workflowPolicy, merged.priority, merged.workType));
        const reopensOrder = ['resolved', 'closed'].includes(existing.status) && !['resolved', 'closed'].includes(merged.status);
        const submitsResolution = merged.status === 'resolved' && !['resolved', 'closed'].includes(existing.status);
        merged.supervisorReviewStatus = existing.supervisor_review_status || 'not_required';
        merged.supervisorReviewNotes = existing.supervisor_review_notes || '';
        if (approvalRequired && merged.status === 'closed' && (existing.status !== 'closed' && merged.supervisorReviewStatus !== 'approved')) {
          return { status: 409, code: 'APPROVAL_REQUIRED', error: 'Resolve and submit the work order for supervisor approval before closing.' };
        }
        const requiresNewReview = merged.status === 'resolved' && approvalRequired &&
          (submitsResolution || merged.supervisorReviewStatus === 'not_required');
        if (reopensOrder || submitsResolution || requiresNewReview) {
          merged.supervisorReviewStatus = requiresNewReview ? 'pending' : 'not_required';
          merged.supervisorReviewNotes = '';
        }
        const assignmentChanged = merged.assignedCrewId !== existing.assigned_crew_id;
        let acceptedAt = assignmentChanged ? null : existing.crew_accepted_at;
        let acceptedBy = assignmentChanged ? null : existing.crew_accepted_by;
        if (req.user.role === 'crew' && existing.status === 'assigned' && (body.acceptAssignment === true || merged.status === 'en_route')) {
          acceptedAt ||= now;
          acceptedBy ||= req.user.id;
        }
        let managed = existing.workflow_sla_managed;
        if (STAFF_ROLES.has(req.user.role) && body.dueAt !== undefined && merged.dueAt !== (existing.due_at || '')) {
          managed = Number(!merged.dueAt);
          if (merged.dueAt) {
            if (!Number.isFinite(Date.parse(merged.dueAt))) return { status: 400, error: 'SLA deadline must be a valid date and time.' };
            merged.dueAt = new Date(merged.dueAt).toISOString();
          }
        }
        let escalationDueAt = existing.escalation_due_at;
        const categoryChanged = merged.category !== existing.category || merged.serviceDomain !== existing.service_domain;
        if (categoryChanged || merged.priority !== existing.priority || (managed && !merged.dueAt)) {
          const category = findCategory(db, req.user.organization_id, merged.category, merged.serviceDomain);
          const dates = workflowDates(settings, category, merged.priority, existing.created_at, existing.escalation_minutes_override);
          if (managed) merged.dueAt = dates.dueAt;
          escalationDueAt = dates.escalationDueAt;
          if (categoryChanged) {
            appendChecklist(db, req.user.organization_id, existing.id, listFromJson(category?.default_checklist_json), now);
          }
        }
        const district = resolveDistrictForAddress(db, req.user.organization_id, merged.address, merged.district);
        const actualStartAt = merged.status === 'on_site'
          ? (existing.actual_start_at || merged.actualStartAt || now)
          : (merged.actualStartAt || existing.actual_start_at || '');
        const resolvedAt = ['resolved', 'closed'].includes(merged.status) ? (existing.resolved_at || now) : null;
        const closedAt = merged.status === 'closed' ? (existing.closed_at || now) : null;
        const update = db.prepare(`
          UPDATE work_orders SET service_domain = ?, category = ?, subcategory = ?, work_type = ?,
            description = ?, address = ?, canonical_address_key = ?, district = ?, reporter_name = ?,
            reporter_phone = ?, priority = ?, status = ?, assigned_crew_id = ?, responsible_master_id = ?,
            source = ?, latitude = ?, longitude = ?, asset_id = ?, outage_id = ?, service_account_id = ?,
            assigned_dispatcher_id = ?, resolution_notes = ?, materials_used = ?, equipment_required = ?,
            field_observations = ?, hold_reason = ?, hold_notes = ?, follow_up_required = ?, follow_up_notes = ?,
            supervisor_review_status = ?, supervisor_review_notes = ?, planned_start_at = ?, planned_end_at = ?,
            actual_start_at = ?, due_at = ?, resolved_at = ?, closed_at = ?, completed_asset_condition = ?, updated_at = ?,
            workflow_approval_required = ?, workflow_sla_managed = ?, escalation_due_at = ?,
            crew_accepted_at = ?, crew_accepted_by = ?,
            supervisor_reviewed_at = CASE WHEN ? THEN NULL ELSE supervisor_reviewed_at END,
            supervisor_reviewed_by = CASE WHEN ? THEN NULL ELSE supervisor_reviewed_by END
          WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(
          merged.serviceDomain, merged.category, merged.subcategory, merged.workType,
          merged.description, merged.address, canonicalAddressKey(merged.address), district, merged.reporterName,
          merged.reporterPhone, merged.priority, merged.status, merged.assignedCrewId, merged.responsibleMasterId,
          merged.source, merged.latitude, merged.longitude, merged.assetId, merged.outageId,
          merged.serviceAccountId, merged.assignedDispatcherId, merged.resolutionNotes,
          merged.materialsUsed, merged.equipmentRequired, merged.fieldObservations,
          merged.holdReason, merged.holdNotes, merged.followUpRequired ? 1 : 0, merged.followUpNotes,
          merged.supervisorReviewStatus, merged.supervisorReviewNotes, merged.plannedStartAt, merged.plannedEndAt,
          actualStartAt, merged.dueAt, resolvedAt, closedAt,
          ['good', 'fair', 'poor', 'critical'].includes(body.completedAssetCondition) ? body.completedAssetCondition : (existing.completed_asset_condition || ''),
          now, Number(approvalRequired), managed, escalationDueAt, acceptedAt, acceptedBy,
          Number(reopensOrder || submitsResolution), Number(reopensOrder || submitsResolution),
          existing.id, req.user.organization_id, expectedRevision
        );
        if (update.changes !== 1) return { status: 409, conflictId: existing.id };

        // Complete PM occurrence & update asset condition / last_inspected_at when a PM work order resolves
        if (['resolved', 'closed'].includes(merged.status) && !['resolved', 'closed'].includes(existing.status)) {
          const nextCondition = ['good', 'fair', 'poor', 'critical'].includes(body.completedAssetCondition)
            ? body.completedAssetCondition
            : '';
          if (existing.asset_id && (nextCondition || existing.pm_schedule_id || existing.work_type === 'inspection' || existing.work_type === 'preventive')) {
            if (nextCondition) {
              db.prepare('UPDATE network_assets SET condition = ?, last_inspected_at = ?, updated_at = ? WHERE id = ? AND organization_id = ?')
                .run(nextCondition, now, now, existing.asset_id, req.user.organization_id);
            } else {
              db.prepare('UPDATE network_assets SET last_inspected_at = ?, updated_at = ? WHERE id = ? AND organization_id = ?')
                .run(now, now, existing.asset_id, req.user.organization_id);
            }
            db.prepare(`
              INSERT INTO asset_events (id, organization_id, asset_id, event_type, summary, details, performed_at, author_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              randomUUID(), req.user.organization_id, existing.asset_id,
              existing.work_type === 'inspection' ? 'inspection' : 'maintenance',
              `Completed ${existing.reference}: ${merged.category}`,
              [merged.fieldObservations, merged.resolutionNotes, nextCondition ? `Asset condition updated to: ${nextCondition}` : ''].filter(Boolean).join(' · ').slice(0, 3900),
              now, req.user.id, now
            );
          }
          if (existing.pm_schedule_id) {
            db.prepare(`
              UPDATE asset_pm_occurrences SET status = 'completed', actual_completed_at = ?, updated_at = ?
              WHERE generated_work_order_id = ? AND organization_id = ?
            `).run(now, now, existing.id, req.user.organization_id);
            const sched = db.prepare('SELECT * FROM asset_pm_schedules WHERE id = ? AND organization_id = ?')
              .get(existing.pm_schedule_id, req.user.organization_id);
            if (sched) {
              const nextDueFromCompletion = sched.cadence_mode === 'from_completion'
                ? new Date(Date.now() + Number(sched.interval_days || 90) * 86_400_000).toISOString().slice(0, 10)
                : sched.next_due_at;
              db.prepare('UPDATE asset_pm_schedules SET last_completed_at = ?, next_due_at = ?, updated_at = ? WHERE id = ?')
                .run(now, nextDueFromCompletion, now, sched.id);
              if (existing.asset_id) {
                db.prepare('UPDATE network_assets SET next_service_at = ?, updated_at = ? WHERE id = ?')
                  .run(nextDueFromCompletion, now, existing.asset_id);
              }
            }
          }
        }

        if (merged.assignedCrewId && !['resolved', 'closed'].includes(merged.status)) {
          db.prepare(`
            UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END,
              updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(now, merged.assignedCrewId, req.user.organization_id);
        }
        const crewsToCheckRelease = new Set();
        if (existing.assigned_crew_id && existing.assigned_crew_id !== merged.assignedCrewId) {
          crewsToCheckRelease.add(existing.assigned_crew_id);
        }
        if (merged.assignedCrewId && ['resolved', 'closed'].includes(merged.status)) {
          crewsToCheckRelease.add(merged.assignedCrewId);
        }
        for (const cid of crewsToCheckRelease) {
          const remaining = db.prepare(`
            SELECT COUNT(*) AS count FROM work_orders
            WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('resolved', 'closed')
          `).get(req.user.organization_id, cid).count;
          if (!remaining) {
            db.prepare(`
              UPDATE crews SET status = CASE WHEN status = 'offline' THEN status ELSE 'available' END,
                updated_at = ? WHERE id = ? AND organization_id = ?
            `).run(now, cid, req.user.organization_id);
          }
        }
        writeAudit('work_order', existing.id, req.user.id, 'updated', {
          previousStatus: existing.status,
          status: merged.status,
          previousCrewId: existing.assigned_crew_id,
          crewId: merged.assignedCrewId,
          previousDispatcherId: existing.assigned_dispatcher_id,
          dispatcherId: merged.assignedDispatcherId
        });
        return { status: 200, existing, merged };
      }).immediate();

      if (outcome.conflictId) return conflictResponse(res, outcome.conflictId);
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      const { existing, merged } = outcome;
      notifyUser(
        existing.created_by, 'report', `${existing.reference} updated`,
        `Status: ${merged.status.replace('_', ' ')}.`, 'work_order', existing.id, req.user.id
      );
      if (merged.assignedCrewId && merged.assignedCrewId !== existing.assigned_crew_id) {
        db.prepare(`
          SELECT id FROM users WHERE organization_id = ? AND role = 'crew'
            AND crew_id = ? AND account_status = 'active'
        `).all(req.user.organization_id, merged.assignedCrewId)
          .forEach((user) => notifyUser(
            user.id, 'report', `New assignment ${existing.reference}`,
            `${merged.category} · ${merged.address}`, 'work_order', existing.id, req.user.id
          ));
      }
      if (merged.assignedDispatcherId && merged.assignedDispatcherId !== existing.assigned_dispatcher_id) {
        notifyUser(
          merged.assignedDispatcherId, 'report', `Report routed to you: ${existing.reference}`,
          `${merged.category} · ${merged.address}`, 'work_order', existing.id, req.user.id
        );
      }
      res.json(serialize.workOrder(fetchWorkOrderRow(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  function fetchChecklistItems(workOrderId, organizationId) {
    const rows = db.prepare(`
      SELECT c.*, u.display_name AS completed_by_name
      FROM work_order_checklist c
      LEFT JOIN users u ON u.id = c.completed_by
      WHERE c.work_order_id = ? AND c.organization_id = ?
      ORDER BY c.sort_order ASC, c.created_at ASC
    `).all(workOrderId, organizationId);
    return rows.map(serialize.checklistItem);
  }

  function checklistConflictResponse(res, workOrderId, organizationId, message) {
    const current = fetchWorkOrderRow(workOrderId);
    return res.status(409).json({
      error: message || 'Work order was updated by another operator. Refresh before modifying the checklist.',
      code: 'REVISION_CONFLICT',
      current: current ? serialize.workOrder(current) : null,
      checklist: fetchChecklistItems(workOrderId, organizationId)
    });
  }

  function parseOptionalIdempotencyKey(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const key = String(raw).trim();
    if (!/^[A-Za-z0-9._:-]{8,120}$/.test(key)) {
      const err = new Error('Idempotency-Key must be 8-120 URL-safe characters.');
      err.status = 400;
      throw err;
    }
    return key;
  }

  // Work order checklist CRUD (staff + assigned crew)
  app.get('/api/work-orders/:id/checklist', authenticate, (req, res) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false || req.user.role === 'resident') {
      return res.status(403).json({ error: 'Operational role required for field checklists.' });
    }
    res.json(fetchChecklistItems(workOrder.id, req.user.organization_id));
  });

  app.post('/api/work-orders/:id/checklist', authenticate, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const label = validate.text(body.label, 'Checklist item', 2, 200);
      const outcome = db.transaction(() => {
        const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
        if (workOrder === null) return { status: 404, error: 'Work order not found.' };
        if (workOrder === false || req.user.role === 'resident') {
          return { status: 403, error: 'Operational role required for field checklists.' };
        }
        if (workOrder.status === 'closed') {
          return { status: 409, error: 'Cannot modify checklist on a closed work order.' };
        }
        if (Number(workOrder.revision) !== expectedRevision) {
          return { conflict: true, workOrderId: workOrder.id };
        }
        const stats = db.prepare(`
          SELECT COUNT(*) AS count, COALESCE(MAX(sort_order), -1) AS max_sort
          FROM work_order_checklist WHERE work_order_id = ?
        `).get(workOrder.id);
        if (stats.count >= 40) return { status: 400, error: 'Maximum of 40 checklist items per work order.' };
        const id = randomUUID();
        const now = new Date().toISOString();
        const woUpdate = db.prepare(`
          UPDATE work_orders SET updated_at = ? WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(now, workOrder.id, req.user.organization_id, expectedRevision);
        if (woUpdate.changes !== 1) return { conflict: true, workOrderId: workOrder.id };
        db.prepare(`
          INSERT INTO work_order_checklist (id, work_order_id, organization_id, label, completed, sort_order, created_at)
          VALUES (?, ?, ?, ?, 0, ?, ?)
        `).run(id, workOrder.id, req.user.organization_id, label, stats.max_sort + 1, now);
        const nextRevision = expectedRevision + 1;
        writeAudit('work_order', workOrder.id, req.user.id, 'checklist_added', {
          itemId: id, label, expectedRevision, nextRevision
        });
        return { status: 201, id, workOrderRevision: nextRevision };
      }).immediate();
      if (outcome.conflict) {
        return checklistConflictResponse(res, outcome.workOrderId, req.user.organization_id);
      }
      if (outcome.status !== 201) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      const row = db.prepare(`
        SELECT c.*, u.display_name AS completed_by_name
        FROM work_order_checklist c LEFT JOIN users u ON u.id = c.completed_by WHERE c.id = ?
      `).get(outcome.id);
      res.status(201).json({ ...serialize.checklistItem(row), workOrderRevision: outcome.workOrderRevision });
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/work-orders/:id/checklist/:itemId', authenticate, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      if (body.completed !== undefined && typeof body.completed !== 'boolean') {
        return res.status(400).json({ error: 'Checklist completed value must be a boolean (true or false).' });
      }
      if (body.completed === undefined && body.label === undefined) {
        return res.status(400).json({ error: 'Provide completed or label to update a checklist item.' });
      }
      const nextLabel = body.label !== undefined ? validate.text(body.label, 'Checklist item', 2, 200) : undefined;
      const outcome = db.transaction(() => {
        const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
        if (workOrder === null) return { status: 404, error: 'Work order not found.' };
        if (workOrder === false || req.user.role === 'resident') {
          return { status: 403, error: 'Operational role required for field checklists.' };
        }
        if (workOrder.status === 'closed') {
          return { status: 409, error: 'Cannot modify checklist on a closed work order.' };
        }
        if (Number(workOrder.revision) !== expectedRevision) {
          return { conflict: true, workOrderId: workOrder.id };
        }
        const existing = db.prepare(`
          SELECT * FROM work_order_checklist WHERE id = ? AND work_order_id = ? AND organization_id = ?
        `).get(req.params.itemId, workOrder.id, req.user.organization_id);
        if (!existing) return { status: 404, error: 'Checklist item not found.' };
        const completed = body.completed !== undefined ? body.completed : Boolean(existing.completed);
        const label = nextLabel !== undefined ? nextLabel : existing.label;
        const now = new Date().toISOString();
        const woUpdate = db.prepare(`
          UPDATE work_orders SET updated_at = ? WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(now, workOrder.id, req.user.organization_id, expectedRevision);
        if (woUpdate.changes !== 1) return { conflict: true, workOrderId: workOrder.id };
        db.prepare(`
          UPDATE work_order_checklist
          SET label = ?, completed = ?, completed_by = ?, completed_at = ?
          WHERE id = ? AND organization_id = ?
        `).run(
          label,
          Number(completed),
          completed ? (existing.completed && body.completed === undefined ? existing.completed_by : req.user.id) : null,
          completed ? (existing.completed && body.completed === undefined ? existing.completed_at : now) : null,
          existing.id,
          req.user.organization_id
        );
        const nextRevision = expectedRevision + 1;
        const auditAction = body.completed === undefined
          ? 'checklist_updated'
          : (completed ? 'checklist_completed' : 'checklist_reopened');
        writeAudit('work_order', workOrder.id, req.user.id, auditAction, {
          itemId: existing.id,
          label,
          completed,
          expectedRevision,
          nextRevision
        });
        return { status: 200, id: existing.id, workOrderRevision: nextRevision };
      }).immediate();
      if (outcome.conflict) {
        return checklistConflictResponse(res, outcome.workOrderId, req.user.organization_id);
      }
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      const row = db.prepare(`
        SELECT c.*, u.display_name AS completed_by_name
        FROM work_order_checklist c LEFT JOIN users u ON u.id = c.completed_by WHERE c.id = ?
      `).get(outcome.id);
      res.json({ ...serialize.checklistItem(row), workOrderRevision: outcome.workOrderRevision });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/work-orders/:id/checklist/:itemId', authenticate, requireStaff, (req, res, next) => {
    try {
      const rawRev = req.body && typeof req.body === 'object' && req.body.expectedRevision !== undefined
        ? req.body.expectedRevision
        : req.query?.expectedRevision;
      const expectedRevision = validate.requireRevision(rawRev);
      const outcome = db.transaction(() => {
        const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
        if (workOrder === null) return { status: 404, error: 'Work order not found.' };
        if (workOrder.status === 'closed') {
          return { status: 409, error: 'Cannot modify checklist on a closed work order.' };
        }
        if (Number(workOrder.revision) !== expectedRevision) {
          return { conflict: true, workOrderId: workOrder.id };
        }
        const existing = db.prepare(`
          SELECT * FROM work_order_checklist WHERE id = ? AND work_order_id = ? AND organization_id = ?
        `).get(req.params.itemId, workOrder.id, req.user.organization_id);
        if (!existing) return { status: 404, error: 'Checklist item not found.' };
        const now = new Date().toISOString();
        const woUpdate = db.prepare(`
          UPDATE work_orders SET updated_at = ? WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(now, workOrder.id, req.user.organization_id, expectedRevision);
        if (woUpdate.changes !== 1) return { conflict: true, workOrderId: workOrder.id };
        db.prepare(`
          DELETE FROM work_order_checklist WHERE id = ? AND work_order_id = ? AND organization_id = ?
        `).run(existing.id, workOrder.id, req.user.organization_id);
        const nextRevision = expectedRevision + 1;
        writeAudit('work_order', workOrder.id, req.user.id, 'checklist_deleted', {
          itemId: existing.id,
          label: existing.label,
          expectedRevision,
          nextRevision
        });
        return { status: 200, itemId: existing.id, workOrderRevision: nextRevision };
      }).immediate();
      if (outcome.conflict) {
        return checklistConflictResponse(res, outcome.workOrderId, req.user.organization_id);
      }
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      res.set('X-Work-Order-Revision', String(outcome.workOrderRevision));
      res.status(200).json({ deleted: true, itemId: outcome.itemId, workOrderRevision: outcome.workOrderRevision });
    } catch (error) {
      next(error);
    }
  });

  // Attachments — check work order authorization BEFORE buffering upload in multer
  function verifyAttachmentUploadAccess(req, res, next) {
    try {
      req.attachmentIdempotencyKey = parseOptionalIdempotencyKey(req.get('Idempotency-Key'));
    } catch (error) {
      return next(error);
    }
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot add an attachment to this work order.' });
    if (workOrder.status === 'closed') return res.status(409).json({ error: 'Cannot add attachments to a closed work order.' });
    req.targetWorkOrder = workOrder;
    next();
  }

  app.get('/api/work-orders/:id/attachments', authenticate, (req, res) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access these attachments.' });
    const rows = db.prepare(`
      SELECT attachments.*, users.display_name AS author_name, users.role AS author_role
      FROM work_order_attachments AS attachments
      JOIN users ON users.id = attachments.author_id
      WHERE attachments.work_order_id = ? ORDER BY attachments.created_at ASC LIMIT 200
    `).all(workOrder.id);
    res.json(rows.map(attachmentPayload));
  });

  app.post('/api/work-orders/:id/attachments', authenticate, verifyAttachmentUploadAccess, attachmentUpload.single('file'), (req, res, next) => {
    const workOrder = req.targetWorkOrder;
    const clientRequestId = req.attachmentIdempotencyKey || null;
    if (clientRequestId) {
      const existing = db.prepare(`
        SELECT attachments.*, users.display_name AS author_name, users.role AS author_role
        FROM work_order_attachments AS attachments JOIN users ON users.id = attachments.author_id
        WHERE attachments.work_order_id = ? AND attachments.author_id = ? AND attachments.client_request_id = ?
      `).get(workOrder.id, req.user.id, clientRequestId);
      if (existing) {
        res.set('Idempotent-Replay', 'true');
        return res.status(200).json(attachmentPayload(existing));
      }
    }
    if (!req.file) {
      return res.status(415).json({ error: 'Attach one JPEG, PNG, WebP, or PDF file up to 8 MB.' });
    }
    const verifyType = ATTACHMENT_TYPES.get(req.file.mimetype);
    if (!verifyType?.(req.file.buffer)) {
      return res.status(415).json({ error: 'The file content does not match its declared type.' });
    }
    const id = randomUUID();
    const storedName = id;
    const originalName = safeDownloadName(req.file.originalname);
    const createdAt = new Date().toISOString();
    const destination = path.join(attachmentDirectory, storedName);
    try {
      fs.writeFileSync(destination, req.file.buffer, { flag: 'wx', mode: 0o600 });
      const insertOutcome = db.transaction(() => {
        if (clientRequestId) {
          const raced = db.prepare(`
            SELECT id FROM work_order_attachments
            WHERE work_order_id = ? AND author_id = ? AND client_request_id = ?
          `).get(workOrder.id, req.user.id, clientRequestId);
          if (raced) return { replay: true, id: raced.id };
        }
        db.prepare(`
          INSERT INTO work_order_attachments (
            id, work_order_id, author_id, original_name, stored_name, mime_type, byte_size, created_at, client_request_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, workOrder.id, req.user.id, originalName, storedName, req.file.mimetype, req.file.size, createdAt, clientRequestId);
        writeAudit('work_order', workOrder.id, req.user.id, 'attachment_added', {
          attachmentId: id, mimeType: req.file.mimetype, size: req.file.size
        });
        return { replay: false, id };
      }).immediate();
      if (insertOutcome.replay) {
        fs.rmSync(destination, { force: true });
      }
      const row = db.prepare(`
        SELECT attachments.*, users.display_name AS author_name, users.role AS author_role
        FROM work_order_attachments AS attachments JOIN users ON users.id = attachments.author_id
        WHERE attachments.id = ?
      `).get(insertOutcome.id);
      if (insertOutcome.replay) {
        res.set('Idempotent-Replay', 'true');
        return res.status(200).json(attachmentPayload(row));
      }
      res.status(201).json(attachmentPayload(row));
    } catch (error) {
      fs.rmSync(destination, { force: true });
      next(error);
    }
  });

  app.get('/api/attachments/:id/content', authenticate, (req, res) => {
    const row = db.prepare('SELECT * FROM work_order_attachments WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Attachment not found.' });
    const workOrder = findAccessibleWorkOrder(req.user, row.work_order_id);
    if (workOrder === null) return res.status(404).json({ error: 'Attachment not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access this attachment.' });
    const filename = safeDownloadName(row.original_name);
    const source = path.join(attachmentDirectory, row.stored_name);
    if (!fs.existsSync(source)) return res.status(410).json({ error: 'Attachment content is no longer available.' });
    const disposition = row.mime_type === 'application/pdf' ? 'attachment' : 'inline';
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': row.mime_type,
      'Content-Length': String(row.byte_size),
      'Content-Disposition': `${disposition}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(filename)}`
    });
    res.sendFile(source);
  });

  app.delete('/api/attachments/:id', authenticate, (req, res) => {
    const row = db.prepare('SELECT * FROM work_order_attachments WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Attachment not found.' });
    const workOrder = findAccessibleWorkOrder(req.user, row.work_order_id);
    if (workOrder === null) return res.status(404).json({ error: 'Attachment not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot delete this attachment.' });
    if (workOrder.status === 'closed') return res.status(409).json({ error: 'Cannot delete attachments from a closed work order.' });
    const mayDelete = STAFF_ROLES.has(req.user.role) || row.author_id === req.user.id;
    if (!mayDelete) return res.status(403).json({ error: 'Only the attachment author or staff can delete it.' });
    db.transaction(() => {
      db.prepare('DELETE FROM work_order_attachments WHERE id = ?').run(row.id);
      writeAudit('work_order', row.work_order_id, req.user.id, 'attachment_deleted', { attachmentId: row.id });
    }).immediate();
    fs.rmSync(path.join(attachmentDirectory, row.stored_name), { force: true });
    res.sendStatus(204);
  });

  app.post('/api/work-orders/:id/apply-template', authenticate, requireStaff, (req, res, next) => {
    try {
      const org = req.user.organization_id;
      const templateId = validate.text(req.body?.templateId, 'Workflow template', 1, 80);
      const expectedRevision = validate.requireRevision(req.body?.expectedRevision);
      const result = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM work_orders WHERE organization_id = ? AND id = ?').get(org, req.params.id);
        if (!existing) return { status: 404, error: 'Work order not found.' };
        if (existing.workflow_template_id === templateId) return { id: existing.id };
        if (existing.revision !== expectedRevision) return { conflictId: existing.id };
        if (existing.workflow_template_id || !['new', 'triaged', 'assigned'].includes(existing.status)) {
          return { status: 409, error: 'Apply a template once, before the crew starts work.' };
        }
        const plan = createWorkflowPlan(db, org, {
          ...serialize.workOrder(existing), dueAt: existing.workflow_sla_managed ? '' : existing.due_at
        }, { templateId, createdAt: existing.created_at });
        const assigned = db.prepare('SELECT * FROM crews WHERE organization_id = ? AND id = ?').get(org, existing.assigned_crew_id);
        const missing = assigned ? missingSkills({ required_skills_json: JSON.stringify(plan.requiredSkills) }, assigned) : [];
        if (missing.length) return { status: 409, code: 'CREW_SKILLS_REQUIRED', error: 'Assigned crew is missing required skills.', missing };
        const now = new Date().toISOString();
        db.prepare(`
          UPDATE work_orders SET workflow_template_id = ?, workflow_template_name = ?,
            work_type = ?, service_domain = ?, priority = ?, equipment_required = ?,
            required_skills_json = ?, required_materials_json = ?, workflow_approval_required = ?,
            template_approval_required = ?, workflow_sla_managed = ?, escalation_due_at = ?,
            escalation_minutes_override = ?, due_at = ?, updated_at = ?
          WHERE organization_id = ? AND id = ? AND revision = ?
        `).run(plan.templateId, plan.templateName, plan.workType, plan.serviceDomain, plan.priority, plan.equipmentRequired,
          JSON.stringify(plan.requiredSkills), JSON.stringify(plan.requiredMaterials), Math.max(existing.workflow_approval_required, plan.approvalRequired),
          plan.templateApproval, plan.managed, plan.escalationDueAt, plan.escalationOverride, plan.dueAt,
          now, org, existing.id, expectedRevision);
        appendChecklist(db, org, existing.id, plan.checklist, now);
        writeAudit('work_order', existing.id, req.user.id, 'template_applied', { templateId, name: plan.templateName });
        return { id: existing.id };
      }).immediate();
      if (result.conflictId) return conflictResponse(res, result.conflictId);
      if (result.status) return res.status(result.status).json({ error: result.error, code: result.code, missing: result.missing });
      res.json(serialize.workOrder(fetchWorkOrderRow(result.id)));
    } catch (error) {
      next(error);
    }
  });

  // Supervisory review (approve or request rework)
  app.post('/api/work-orders/:id/review', authenticate, requireStaff, (req, res, next) => {
    try {
      if (!REVIEW_ROLES.has(req.user.role)) {
        return res.status(403).json({ error: 'Supervisor or administrator role required for work order review.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const decision = ['approved', 'rework_requested'].includes(body.decision) ? body.decision : '';
      if (!decision) return res.status(400).json({ error: 'Decision must be approved or rework_requested.' });
      const notes = validate.optionalText(body.notes, 1000);
      const outcome = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM work_orders WHERE id = ? AND organization_id = ?')
          .get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, error: 'Work order not found.' };
        if (Number(existing.revision) !== expectedRevision) return { status: 409, conflictId: existing.id };
        if (existing.status !== 'resolved' && !(existing.status === 'closed' && decision === 'rework_requested')) {
          return { status: 409, code: 'REVIEW_NOT_READY', error: 'Only submitted resolutions can be reviewed.' };
        }
        if (decision === 'rework_requested' && existing.incident_id && db.prepare(`
          SELECT 1 FROM incidents WHERE organization_id = ? AND id = ? AND status = 'closed'
        `).get(req.user.organization_id, existing.incident_id)) {
          return { status: 409, error: 'Reopen the parent incident before returning this work order for rework.' };
        }
        const now = new Date().toISOString();
        const nextStatus = decision === 'rework_requested'
          ? (existing.assigned_crew_id ? 'assigned' : 'triaged')
          : (decision === 'approved' && existing.status === 'resolved' ? 'closed' : existing.status);
        const closedAt = nextStatus === 'closed' ? (existing.closed_at || now) : null;
        const resolvedAt = ['resolved', 'closed'].includes(nextStatus) ? (existing.resolved_at || now) : null;
        const upd = db.prepare(`
          UPDATE work_orders
          SET supervisor_review_status = ?, supervisor_reviewed_by = ?, supervisor_reviewed_at = ?,
              supervisor_review_notes = ?, status = ?, resolved_at = ?, closed_at = ?, updated_at = ?
          WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(decision, req.user.id, now, notes, nextStatus, resolvedAt, closedAt, now, existing.id, req.user.organization_id, expectedRevision);
        if (upd.changes !== 1) return { status: 409, conflictId: existing.id };
        writeAudit('work_order', existing.id, req.user.id, `review_${decision}`, { notes, nextStatus });
        return { status: 200, id: existing.id };
      }).immediate();
      if (outcome.conflictId) return conflictResponse(res, outcome.conflictId);
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, code: outcome.code, missing: outcome.missing });
      res.json(serialize.workOrder(fetchWorkOrderRow(outcome.id)));
    } catch (error) {
      next(error);
    }
  });

  // Create linked follow-up work order inheriting address, district, asset, and incident
  app.post('/api/work-orders/:id/follow-up', authenticate, requireStaff, (req, res, next) => {
    try {
      const parent = db.prepare('SELECT * FROM work_orders WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!parent) return res.status(404).json({ error: 'Parent work order not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const description = validate.text(
        body.description || `Follow-up for ${parent.reference}: ${parent.follow_up_notes || parent.description}`,
        'Description', 5, 2000
      );
      const priority = validate.PRIORITIES.has(body.priority) ? body.priority : parent.priority;
      const assignedCrewId = validate.optionalText(body.assignedCrewId, 80) || null;
      if (assignedCrewId) {
        const crewRow = db.prepare('SELECT id, status FROM crews WHERE id = ? AND organization_id = ?')
          .get(assignedCrewId, req.user.organization_id);
        if (!crewRow) return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
        if (crewRow.status === 'offline') return res.status(409).json({ error: 'An offline crew cannot receive a new assignment.' });
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      const ref = `WO-${now.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const status = assignedCrewId ? 'assigned' : 'new';
      db.transaction(() => {
        db.prepare(`
          INSERT INTO work_orders (
            id, reference, service_domain, category, subcategory, work_type, description, address, canonical_address_key, district,
            reporter_name, reporter_phone, priority, status, assigned_crew_id, responsible_master_id,
            source, latitude, longitude, created_by, created_at, updated_at, organization_id,
            asset_id, incident_id, outage_id, service_account_id, parent_work_order_id, planned_start_at, due_at
          ) VALUES (?, ?, ?, ?, ?, 'follow_up', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, ref, parent.service_domain || 'water_supply', parent.category, parent.subcategory || 'Follow-up',
          description, parent.address, parent.canonical_address_key || canonicalAddressKey(parent.address), parent.district || '', parent.reporter_name, parent.reporter_phone,
          priority, status, assignedCrewId, parent.responsible_master_id || null,
          parent.latitude, parent.longitude, req.user.id, now, now, req.user.organization_id,
          parent.asset_id || null, parent.incident_id || null, parent.outage_id || null,
          parent.service_account_id || null, parent.id, validate.optionalText(body.plannedStartAt, 40),
          validate.optionalText(body.dueAt, 40)
        );
        initializeInsertedOrder(db, req.user.organization_id, id, { preservePriority: true, preserveType: true });
        writeAudit('work_order', parent.id, req.user.id, 'follow_up_created', { followUpId: id, followUpRef: ref });
        writeAudit('work_order', id, req.user.id, 'created', { parentWorkOrderId: parent.id, workType: 'follow_up' });
      }).immediate();
      res.status(201).json(serialize.workOrder(fetchWorkOrderRow(id)));
    } catch (error) {
      next(error);
    }
  });

  // Bulk crew assignment for multiple work orders (staff only)
  app.post('/api/work-orders/bulk-assign', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ids = Array.isArray(body.workOrderIds) ? [...new Set(body.workOrderIds.slice(0, 50).map(String))] : [];
      if (!ids.length) return res.status(400).json({ error: 'Select at least one work order.' });
      const crewId = validate.text(body.crewId, 'Crew', 2, 80);
      const crew = db.prepare('SELECT id, name, status, skills_json FROM crews WHERE id = ? AND organization_id = ?')
        .get(crewId, req.user.organization_id);
      if (!crew) return res.status(404).json({ error: 'Field crew not found.' });
      if (crew.status === 'offline') return res.status(409).json({ error: 'An offline crew cannot receive assignments.' });
      const now = new Date().toISOString();
      const updated = [];
      const skipped = [];
      db.transaction(() => {
        for (const id of ids) {
          const wo = db.prepare("SELECT id, status, assigned_crew_id, required_skills_json FROM work_orders WHERE id = ? AND organization_id = ? AND status NOT IN ('resolved', 'closed')")
            .get(id, req.user.organization_id);
          if (!wo) continue;
          const missing = missingSkills(wo, crew);
          if (missing.length) {
            skipped.push({ workOrderId: wo.id, code: 'CREW_SKILLS_REQUIRED', missingSkills: missing });
            continue;
          }
          if (wo.assigned_crew_id === crew.id) continue;
          const nextStatus = ['new', 'triaged'].includes(wo.status) ? 'assigned' : wo.status;
          db.prepare('UPDATE work_orders SET assigned_crew_id = ?, status = ?, updated_at = ?, crew_accepted_at = NULL, crew_accepted_by = NULL WHERE id = ?')
            .run(crew.id, nextStatus, now, wo.id);
          writeAudit('work_order', wo.id, req.user.id, 'crew_dispatched', { crewId: crew.id, source: 'bulk_assign' });
          updated.push(wo.id);
        }
        if (updated.length) {
          db.prepare("UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END, updated_at = ? WHERE id = ?")
            .run(now, crew.id);
        }
      }).immediate();
      res.json({ assignedCount: updated.length, workOrderIds: updated, crewId: crew.id, skipped });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/work-orders/:id/audit', authenticate, requireStaff, (req, res) => {
    const workOrder = db.prepare(`
      SELECT id FROM work_orders WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
    const rows = db.prepare(`
      SELECT audit_events.*, users.display_name AS actor_name, users.role AS actor_role
      FROM audit_events JOIN users ON users.id = audit_events.actor_id
      WHERE audit_events.organization_id = ? AND entity_type = 'work_order' AND entity_id = ?
      ORDER BY created_at DESC LIMIT 200
    `).all(req.user.organization_id, req.params.id);
    res.json(rows.map((row) => {
      let details = {};
      try { details = JSON.parse(row.details_json || '{}'); } catch { details = {}; }
      return {
        id: row.id,
        action: row.action,
        actor: { id: row.actor_id, displayName: row.actor_name, role: row.actor_role },
        details,
        createdAt: row.created_at
      };
    }));
  });
}

module.exports = { registerWorkOrderRoutes };
