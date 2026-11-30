const { randomUUID } = require('node:crypto');
const validate = require('../validation');
const { findRelatedIncidentCandidates, resolveDistrictForAddress } = require('./duplicate-detection');
const { canonicalAddressKey, normalizeAddressKey } = require('../gis/address-match');

const INCIDENT_TRANSITIONS = Object.freeze({
  reported: new Set(['verified', 'assigned', 'in_progress', 'cancelled']),
  verified: new Set(['assigned', 'in_progress', 'awaiting_resources', 'cancelled']),
  assigned: new Set(['in_progress', 'awaiting_resources', 'verified', 'cancelled']),
  in_progress: new Set(['awaiting_resources', 'resolved', 'assigned']),
  awaiting_resources: new Set(['in_progress', 'assigned', 'cancelled']),
  resolved: new Set(['closed', 'reopened']),
  reopened: new Set(['assigned', 'in_progress', 'awaiting_resources', 'resolved']),
  closed: new Set(['reopened']),
  cancelled: new Set(['reopened'])
});

function fail(status, message, extra = {}) {
  throw Object.assign(new Error(message), { incidentStatus: status, incidentExtra: extra });
}

function input(value, max, name) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(400, 'Invalid ' + name + '.');
  }
  return value.trim();
}

function registerIncidents(app, db, authenticate, requireStaff, audit, notifyResidentsForOutage = null) {
  const base = '/api/incidents';
  const scoped = db.prepare(`
    SELECT i.*, u.display_name AS dispatcher_name, creator.display_name AS creator_name
    FROM incidents i
    LEFT JOIN users u ON u.id = i.responsible_dispatcher_id
    LEFT JOIN users creator ON creator.id = i.created_by
    WHERE i.id = ? AND i.organization_id = ?
  `);
  const roles = [authenticate, requireStaff];
  const workQuery = db.prepare(`
    SELECT w.id, w.reference, w.category, w.priority, w.address, w.district, w.status,
      w.assigned_crew_id AS crewId, c.name AS crewName, w.revision, w.latitude, w.longitude,
      w.created_at AS createdAt, w.updated_at AS updatedAt
    FROM work_orders w
    LEFT JOIN crews c ON c.id = w.assigned_crew_id
    WHERE w.incident_id = ?
    ORDER BY w.created_at
  `);
  const assetsQuery = db.prepare(`
    SELECT na.id, na.asset_code AS code, na.type, na.name, na.status, na.condition, na.address,
      ia.linked_at AS linkedAt
    FROM incident_assets ia
    JOIN network_assets na ON na.id = ia.asset_id
    WHERE ia.incident_id = ? AND na.organization_id = ?
    ORDER BY na.asset_code
  `);
  const outagesQuery = db.prepare(`
    SELECT id, title, outage_type AS outageType, status, start_at AS startedAt,
      scheduled_start_at AS scheduledStartAt, actual_start_at AS actualStartAt,
      estimated_restore_at AS estimatedRestoreAt, revised_restore_at AS revisedRestoreAt,
      actual_restore_at AS actualRestoreAt, affected_districts AS affectedDistricts,
      impacted_customers AS impactedCustomers, revision, cancelled_at AS cancelledAt
    FROM outages
    WHERE incident_id = ?
    ORDER BY start_at
  `);
  const pointsQuery = db.prepare(`
    SELECT oa.id, oa.address, oa.district, oa.restored_at AS restoredAt,
      u.display_name AS restoredBy
    FROM outage_addresses oa
    LEFT JOIN users u ON u.id = oa.restored_by
    WHERE oa.outage_id = ?
    ORDER BY oa.district, oa.address
  `);
  const reportsQuery = db.prepare(`
    SELECT r.id, r.address, r.summary, r.created_at AS time, w.reference, w.id AS workOrderId
    FROM resident_reports r
    JOIN work_orders w ON w.id = r.work_order_id
    WHERE w.incident_id = ?
    ORDER BY r.created_at DESC
  `);
  const handoversQuery = db.prepare(`
    SELECT h.id, h.author_id AS authorId, h.body, h.created_at AS time, u.display_name AS author,
      h.accepted_at AS acceptedAt, a.display_name AS acceptedBy
    FROM incident_handovers h
    JOIN users u ON h.author_id = u.id
    LEFT JOIN users a ON a.id = h.accepted_by
    WHERE h.incident_id = ?
    ORDER BY h.id DESC
  `);
  const timelineQuery = db.prepare(`
    SELECT ae.id, ae.action, ae.details_json AS detailsJson, ae.created_at AS createdAt,
      u.display_name AS actorName, u.role AS actorRole
    FROM audit_events ae
    JOIN users u ON u.id = ae.actor_id
    WHERE ae.organization_id = ? AND ae.entity_type = 'incident' AND ae.entity_id = ?
    ORDER BY ae.created_at DESC LIMIT 100
  `);

  function detail(row, viewer) {
    const linkedWork = workQuery.all(row.id).map((w) => ({
      ...w,
      location: Number.isFinite(w.latitude) && Number.isFinite(w.longitude)
        ? { lat: w.latitude, lng: w.longitude }
        : null
    }));
    const linkedOutages = outagesQuery.all(row.id).map((item) => {
      const addresses = pointsQuery.all(item.id);
      const restored = addresses.filter((a) => Boolean(a.restoredAt)).length;
      const total = addresses.length;
      return {
        ...item,
        affectedDistricts: (() => {
          try { return JSON.parse(item.affectedDistricts || '[]'); } catch { return []; }
        })(),
        addresses,
        restorationProgress: {
          restored,
          total,
          remaining: Math.max(0, total - restored),
          partial: total > 0 && restored > 0 && restored < total,
          percent: total > 0 ? Math.round((restored / total) * 100) : (item.status === 'resolved' ? 100 : 0)
        }
      };
    });
    const affectedAddresses = linkedOutages.flatMap((o) => o.addresses);
    const currentStatus = row.status || (row.closed_at ? 'closed' : 'reported');
    return {
      id: row.id,
      reference: row.reference,
      title: row.title,
      description: row.description || '',
      category: row.category || 'Leak',
      priority: row.priority || 'normal',
      status: currentStatus,
      allowedTransitions: [...(INCIDENT_TRANSITIONS[currentStatus] || [])],
      responsibleDispatcherId: row.responsible_dispatcher_id || '',
      responsibleDispatcherName: row.dispatcher_name || '',
      createdBy: row.created_by,
      createdByName: row.creator_name || '',
      address: row.address || '',
      district: row.district || '',
      location: Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
        ? { lat: row.latitude, lng: row.longitude }
        : null,
      revision: Number(row.revision || 1),
      createdAt: row.created_at,
      updatedAt: row.updated_at || row.created_at,
      estimatedResolutionAt: row.estimated_resolution_at || '',
      actualResolutionAt: row.actual_resolution_at || null,
      closedAt: row.closed_at || null,
      rootCause: row.root_cause || '',
      resolutionSummary: row.resolution_summary || '',
      work: linkedWork,
      assets: assetsQuery.all(row.id, row.organization_id),
      reports: reportsQuery.all(row.id),
      handovers: handoversQuery.all(row.id).map((note) => ({
        ...note,
        canAccept: !note.acceptedAt && note.authorId !== viewer.id
      })),
      outages: linkedOutages,
      affectedAddressesSummary: {
        total: affectedAddresses.length,
        restored: affectedAddresses.filter((a) => Boolean(a.restoredAt)).length,
        unrestored: affectedAddresses.filter((a) => !a.restoredAt).length
      },
      timeline: timelineQuery.all(row.organization_id, row.id).map((ev) => ({
        id: ev.id,
        action: ev.action,
        details: JSON.parse(ev.detailsJson || '{}'),
        actor: { displayName: ev.actorName, role: ev.actorRole },
        createdAt: ev.createdAt
      }))
    };
  }

  app.get(base, ...roles, (req, res) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const priorityFilter = typeof req.query.priority === 'string' ? req.query.priority.trim() : '';
    const assigneeFilter = typeof req.query.assignee === 'string' ? req.query.assignee.trim() : '';
    const searchFilter = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const fromFilter = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const toFilter = typeof req.query.to === 'string' ? req.query.to.trim() : '';

    const rawItems = db.prepare(`
      SELECT i.*, u.display_name AS dispatcher_name,
        (SELECT COUNT(*) FROM work_orders w WHERE w.incident_id = i.id) AS work_count,
        (SELECT COUNT(*) FROM work_orders w WHERE w.incident_id = i.id AND w.status NOT IN ('resolved', 'closed')) AS open_work_count,
        (SELECT COUNT(*) FROM outage_addresses oa JOIN outages o ON o.id = oa.outage_id
          WHERE o.incident_id = i.id AND o.status <> 'cancelled' AND oa.restored_at IS NULL) AS unrestored_addresses,
        (SELECT COUNT(*) FROM outage_addresses oa JOIN outages o ON o.id = oa.outage_id
          WHERE o.incident_id = i.id AND o.status <> 'cancelled') AS total_addresses,
        (SELECT COUNT(*) FROM incident_handovers h WHERE h.incident_id = i.id AND h.accepted_at IS NULL) AS pending_handovers
      FROM incidents i
      LEFT JOIN users u ON u.id = i.responsible_dispatcher_id
      WHERE i.organization_id = ?
      ORDER BY
        CASE WHEN i.status IN ('closed', 'cancelled') THEN 1 ELSE 0 END,
        CASE i.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
        i.created_at DESC
    `).all(req.user.organization_id);

    const items = rawItems
      .filter((row) => {
        if (statusFilter && statusFilter !== 'all') {
          if (statusFilter === 'active' && ['closed', 'cancelled'].includes(row.status)) return false;
          if (statusFilter !== 'active' && row.status !== statusFilter) return false;
        }
        if (priorityFilter && priorityFilter !== 'all' && row.priority !== priorityFilter) return false;
        if (assigneeFilter && assigneeFilter !== 'all') {
          if (assigneeFilter === 'unassigned' && row.responsible_dispatcher_id) return false;
          if (assigneeFilter !== 'unassigned' && row.responsible_dispatcher_id !== assigneeFilter) return false;
        }
        if (fromFilter && row.created_at < fromFilter) return false;
        if (toFilter && row.created_at > toFilter) return false;
        if (searchFilter) {
          const hay = [row.reference, row.title, row.description, row.address, row.district, row.category, row.dispatcher_name]
            .filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(searchFilter)) return false;
        }
        return true;
      })
      .map((row) => ({
        id: row.id,
        reference: row.reference,
        title: row.title,
        description: row.description || '',
        category: row.category || 'Leak',
        priority: row.priority || 'normal',
        status: row.status || (row.closed_at ? 'closed' : 'reported'),
        responsibleDispatcherId: row.responsible_dispatcher_id || '',
        responsibleDispatcherName: row.dispatcher_name || '',
        address: row.address || '',
        district: row.district || '',
        location: Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
          ? { lat: row.latitude, lng: row.longitude }
          : null,
        revision: Number(row.revision || 1),
        createdAt: row.created_at,
        updatedAt: row.updated_at || row.created_at,
        estimatedResolutionAt: row.estimated_resolution_at || '',
        actualResolutionAt: row.actual_resolution_at || null,
        closedAt: row.closed_at || null,
        workCount: Number(row.work_count || 0),
        openWorkCount: Number(row.open_work_count || 0),
        unrestoredAddresses: Number(row.unrestored_addresses || 0),
        totalAddresses: Number(row.total_addresses || 0),
        pendingHandovers: Number(row.pending_handovers || 0)
      }));

    const districts = db.prepare('SELECT DISTINCT district FROM gis_addresses WHERE organization_id = ? ORDER BY district')
      .all(req.user.organization_id);
    const orderId = typeof req.query.order === 'string' ? req.query.order : '';
    const selected = orderId
      ? db.prepare('SELECT * FROM work_orders WHERE organization_id = ? AND id = ?').get(req.user.organization_id, orderId)
      : null;
    const candidates = selected
      ? findRelatedIncidentCandidates(db, req.user.organization_id, selected)
      : [];
    res.json({
      items,
      districts: districts.map((row) => row.district),
      candidates,
      linked: selected?.incident_id || null
    });
  });

  app.get(base + '/:id', ...roles, (req, res) => {
    const row = scoped.get(req.params.id, req.user.organization_id);
    if (!row) return res.status(404).json({ error: 'Incident not found.' });
    res.json(detail(row, req.user));
  });

  function linkOrder(user, id, orderId) {
    const cleanId = input(orderId, 100, 'work order');
    const order = db.prepare('SELECT id, incident_id, address, district, latitude, longitude, category FROM work_orders WHERE organization_id = ? AND id = ?')
      .get(user.organization_id, cleanId);
    if (!order) fail(404, 'Work order not found.');
    if (order.incident_id && order.incident_id !== id) fail(409, 'This order already belongs to another incident.');
    db.prepare('UPDATE work_orders SET incident_id = ? WHERE id = ?').run(id, cleanId);
    // Backfill incident address/coords if currently blank
    const inc = db.prepare('SELECT address, district, latitude, longitude FROM incidents WHERE id = ?').get(id);
    if (inc && !inc.address && order.address) {
      db.prepare('UPDATE incidents SET address = ?, canonical_address_key = ?, district = ?, latitude = COALESCE(latitude, ?), longitude = COALESCE(longitude, ?) WHERE id = ?')
        .run(order.address, canonicalAddressKey(order.address), order.district || '', order.latitude, order.longitude, id);
    }
    return order;
  }

  function createIncidentOutage(user, id, body, now) {
    const title = input(body.title, 120, 'interruption title');
    const rawAddresses = Array.isArray(body.addresses) ? body.addresses : [];
    if (rawAddresses.length > 500) fail(400, 'Provide up to 500 addresses or a district.');
    const addresses = rawAddresses.map((text) => ({ address: input(text, 240, 'address'), district: '' }));
    const affectedDistricts = [];
    if (body.district) {
      const district = input(body.district, 180, 'district');
      const catalog = db.prepare('SELECT DISTINCT address, district FROM gis_addresses WHERE organization_id = ? AND district = ?')
        .all(user.organization_id, district);
      if (!catalog.length) fail(400, 'Unknown district.');
      addresses.push(...catalog);
      affectedDistricts.push(district);
    }
    if (!addresses.length) fail(400, 'Select a district or enter an address.');
    const outageType = body.outageType === 'planned' ? 'planned' : 'emergency';
    const status = outageType === 'planned' && body.scheduledStartAt && body.scheduledStartAt > now ? 'scheduled' : 'active';
    const startAt = validate.optionalText(body.startAt, 40) || now;
    const scheduledStartAt = outageType === 'planned' ? (validate.optionalText(body.scheduledStartAt, 40) || startAt) : '';
    const actualStartAt = status === 'active' ? now : '';
    const estimatedRestoreAt = validate.optionalText(body.estimatedRestoreAt, 40);
    const reason = validate.optionalText(body.reason, 1000);
    const impactedCustomers = Math.max(0, Number(body.impactedCustomers) || addresses.length);
    const oid = randomUUID();
    db.prepare(`
      INSERT INTO outages (
        id, organization_id, incident_id, title, address, canonical_address_key, reason, outage_type, status,
        impacted_customers, start_at, scheduled_start_at, actual_start_at,
        estimated_restore_at, affected_districts, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      oid, user.organization_id, id, title, body.district || addresses[0].address,
      canonicalAddressKey(body.district || addresses[0].address),
      reason, outageType, status, impactedCustomers, startAt, scheduledStartAt,
      actualStartAt, estimatedRestoreAt, JSON.stringify(affectedDistricts),
      user.id, now, now
    );
    const insert = db.prepare('INSERT INTO outage_addresses(outage_id, address, address_key, canonical_address_key, district) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
    const known = new Set(addresses.filter((row) => row.district).map((row) => normalizeAddressKey(row.address)));
    for (const row of addresses) {
      const key = normalizeAddressKey(row.address);
      const canon = canonicalAddressKey(row.address);
      if (!key) continue;
      if (row.district || !known.has(key)) insert.run(oid, row.address, key, canon, row.district);
    }
    return {
      outageId: oid,
      notify: { outageId: oid, title, address: body.district || addresses[0].address, kind: 'created', detailText: estimatedRestoreAt, user }
    };
  }

  function validateTransitionGuards(id, targetStatus) {
    const linkedOrders = workQuery.all(id);
    const linkedOutages = outagesQuery.all(id);
    const unrestoredCount = db.prepare(`
      SELECT COUNT(*) AS count FROM outage_addresses oa
      JOIN outages o ON o.id = oa.outage_id
      WHERE o.incident_id = ? AND o.status <> 'cancelled' AND oa.restored_at IS NULL
    `).get(id).count;
    const pendingHandovers = db.prepare(`
      SELECT COUNT(*) AS count FROM incident_handovers
      WHERE incident_id = ? AND accepted_at IS NULL
    `).get(id).count;

    if (targetStatus === 'resolved') {
      if (unrestoredCount > 0 || linkedOutages.some((o) => ['active', 'scheduled'].includes(o.status))) {
        fail(409, 'Restore all affected service addresses before marking the incident resolved.');
      }
    }
    if (targetStatus === 'closed') {
      if (linkedOrders.some((w) => !['closed', 'resolved'].includes(w.status))) {
        fail(409, 'Resolve linked work orders and restore all addresses before closing.');
      }
      if (db.prepare(`
        SELECT 1 FROM work_orders WHERE incident_id = ? AND status = 'resolved' AND supervisor_review_status = 'pending'
      `).get(id)) {
        fail(409, 'Complete supervisor review of linked work orders before closing.');
      }
      if (unrestoredCount > 0 || linkedOutages.some((o) => !['resolved', 'cancelled'].includes(o.status))) {
        fail(409, 'Resolve linked work and restore all addresses before closing.');
      }
      if (pendingHandovers > 0) {
        fail(409, 'Acknowledge pending shift handovers before closing this incident.');
      }
    }
    if (targetStatus === 'cancelled') {
      if (linkedOrders.some((w) => ['en_route', 'on_site'].includes(w.status))) {
        fail(409, 'Cannot cancel an incident while a field crew is actively en route or on site.');
      }
      if (unrestoredCount > 0 || linkedOutages.some((o) => o.status === 'active')) {
        fail(409, 'Cannot cancel an incident with active unrestored service interruptions.');
      }
    }
  }

  function command(req) {
    const user = req.user;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const now = new Date().toISOString();
    const postCommitNotifications = [];

    if (!req.params.id) {
      const id = randomUUID();
      const title = input(body.title, 160, 'incident title');
      const description = validate.optionalText(body.description, 4000);
      const category = validate.CATEGORIES.has(body.category) ? body.category : 'Leak';
      const priority = validate.PRIORITIES.has(body.priority) ? body.priority : 'normal';
      const initialStatus = ['reported', 'verified'].includes(body.status) ? body.status : 'reported';
      const responsibleDispatcherId = validate.optionalText(body.responsibleDispatcherId, 80) || user.id;
      if (!db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ?
          AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
      `).get(responsibleDispatcherId, user.organization_id)) {
        fail(400, 'Responsible dispatcher must be an active staff account in this organization.');
      }
      const address = validate.optionalText(body.address, 240);
      const district = resolveDistrictForAddress(db, user.organization_id, address, validate.optionalText(body.district, 120));
      const coords = validate.location(body.location);
      const estimatedResolutionAt = validate.optionalText(body.estimatedResolutionAt, 40);
      const reference = `INC-${now.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;

      db.prepare(`
        INSERT INTO incidents (
          id, organization_id, reference, title, description, category, priority, status,
          responsible_dispatcher_id, address, canonical_address_key, district, latitude, longitude,
          estimated_resolution_at, created_at, updated_at, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, user.organization_id, reference, title, description, category, priority, initialStatus,
        responsibleDispatcherId, address, canonicalAddressKey(address), district, coords.latitude, coords.longitude,
        estimatedResolutionAt, now, now, user.id
      );
      if (body.orderId) linkOrder(user, id, body.orderId);
      if (body.assetId) {
        const asset = db.prepare('SELECT id FROM network_assets WHERE id = ? AND organization_id = ?').get(body.assetId, user.organization_id);
        if (!asset) fail(400, 'Asset does not belong to this organization.');
        db.prepare('INSERT OR IGNORE INTO incident_assets (incident_id, asset_id, linked_by, linked_at) VALUES (?, ?, ?, ?)')
          .run(id, asset.id, user.id, now);
      }
      audit('incident', id, user.id, 'opened', { reference, priority, category, status: initialStatus });
      return { payload: detail(scoped.get(id, user.organization_id), user), postCommitNotifications };
    }

    const id = req.params.id;
    const row = scoped.get(id, user.organization_id);
    if (!row) fail(404, 'Incident not found.');
    const expectedRev = body.expectedRevision !== undefined ? body.expectedRevision : body.revision;
    if (!Number.isSafeInteger(Number(expectedRev)) || Number(expectedRev) < 1) {
      fail(400, 'A valid incident revision is required.');
    }
    if (Number(row.revision) !== Number(expectedRev)) {
      fail(409, 'Another dispatcher updated this record. Refresh before submitting.', {
        code: 'REVISION_CONFLICT',
        current: detail(row, user)
      });
    }

    const currentStatus = row.status || (row.closed_at ? 'closed' : 'reported');
    const action = body.action;

    // Allow reopening from closed/cancelled, block other mutations while closed/cancelled
    if (['closed', 'cancelled'].includes(currentStatus) && !(action === 'transition' && body.status === 'reopened')) {
      fail(409, `This incident is ${currentStatus}. Reopen it before making further changes.`);
    }

    let event = {};
    switch (action) {
      case 'update': {
        const title = body.title !== undefined ? input(body.title, 160, 'incident title') : row.title;
        const description = body.description !== undefined ? validate.optionalText(body.description, 4000) : (row.description || '');
        const category = body.category !== undefined && validate.CATEGORIES.has(body.category) ? body.category : (row.category || 'Leak');
        const priority = body.priority !== undefined && validate.PRIORITIES.has(body.priority) ? body.priority : (row.priority || 'normal');
        const responsibleDispatcherId = body.responsibleDispatcherId !== undefined
          ? (validate.optionalText(body.responsibleDispatcherId, 80) || null)
          : row.responsible_dispatcher_id;
        if (responsibleDispatcherId && !db.prepare(`
          SELECT id FROM users WHERE id = ? AND organization_id = ?
            AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
        `).get(responsibleDispatcherId, user.organization_id)) {
          fail(400, 'Responsible dispatcher must be an active staff account in this organization.');
        }
        const address = body.address !== undefined ? validate.optionalText(body.address, 240) : (row.address || '');
        const district = body.district !== undefined
          ? validate.optionalText(body.district, 120)
          : resolveDistrictForAddress(db, user.organization_id, address, row.district || '');
        const coords = body.location !== undefined ? validate.location(body.location) : { latitude: row.latitude, longitude: row.longitude };
        const estimatedResolutionAt = body.estimatedResolutionAt !== undefined ? validate.optionalText(body.estimatedResolutionAt, 40) : (row.estimated_resolution_at || '');
        const rootCause = body.rootCause !== undefined ? validate.optionalText(body.rootCause, 1000) : (row.root_cause || '');
        const resolutionSummary = body.resolutionSummary !== undefined ? validate.optionalText(body.resolutionSummary, 2000) : (row.resolution_summary || '');

        db.prepare(`
          UPDATE incidents SET
            title = ?, description = ?, category = ?, priority = ?, responsible_dispatcher_id = ?,
            address = ?, canonical_address_key = ?, district = ?, latitude = ?, longitude = ?,
            estimated_resolution_at = ?, root_cause = ?, resolution_summary = ?, updated_at = ?
          WHERE id = ? AND organization_id = ?
        `).run(
          title, description, category, priority, responsibleDispatcherId,
          address, canonicalAddressKey(address), district, coords.latitude, coords.longitude,
          estimatedResolutionAt, rootCause, resolutionSummary, now, id, user.organization_id
        );
        event = { priority, category, responsibleDispatcherId };
        break;
      }
      case 'transition': {
        const nextStatus = String(body.status || '').trim();
        if (!validate.INCIDENT_STATUSES.has(nextStatus)) {
          fail(400, 'Invalid incident status.');
        }
        const allowed = INCIDENT_TRANSITIONS[currentStatus];
        if (!allowed || !allowed.has(nextStatus)) {
          fail(409, `Cannot transition incident from ${currentStatus.replace('_', ' ')} to ${nextStatus.replace('_', ' ')}.`);
        }
        validateTransitionGuards(id, nextStatus);
        const rootCause = body.rootCause !== undefined ? validate.optionalText(body.rootCause, 1000) : (row.root_cause || '');
        const resolutionSummary = body.resolutionSummary !== undefined ? validate.optionalText(body.resolutionSummary, 2000) : (row.resolution_summary || '');
        const actualResolutionAt = nextStatus === 'resolved'
          ? now
          : nextStatus === 'closed'
            ? (row.actual_resolution_at || now)
            : nextStatus === 'reopened'
              ? null
              : row.actual_resolution_at;
        const closedAt = nextStatus === 'closed' ? now : nextStatus === 'reopened' ? null : row.closed_at;
        db.prepare(`
          UPDATE incidents SET status = ?, root_cause = ?, resolution_summary = ?,
            actual_resolution_at = ?, closed_at = ?, updated_at = ?
          WHERE id = ? AND organization_id = ?
        `).run(nextStatus, rootCause, resolutionSummary, actualResolutionAt, closedAt, now, id, user.organization_id);
        event = { from: currentStatus, to: nextStatus };
        break;
      }
      case 'link': {
        const cleanId = input(body.orderId, 100, 'work order');
        linkOrder(user, id, cleanId);
        if (currentStatus === 'reported' || currentStatus === 'verified') {
          const linked = db.prepare('SELECT assigned_crew_id, status FROM work_orders WHERE id = ? AND organization_id = ?')
            .get(cleanId, user.organization_id);
          if (linked?.assigned_crew_id && !['resolved', 'closed'].includes(linked.status)) {
            db.prepare("UPDATE incidents SET status = 'assigned', updated_at = ? WHERE id = ? AND organization_id = ?")
              .run(now, id, user.organization_id);
          }
        }
        event = { orderId: cleanId };
        break;
      }
      case 'unlink': {
        const orderId = input(body.orderId, 100, 'work order');
        const target = db.prepare('SELECT id, status FROM work_orders WHERE id = ? AND incident_id = ? AND organization_id = ?')
          .get(orderId, id, user.organization_id);
        if (!target) fail(404, 'Work order is not linked to this incident.');
        if (['en_route', 'on_site'].includes(target.status)) {
          fail(409, 'Cannot unlink a work order while a field crew is actively en route or on site.');
        }
        db.prepare('UPDATE work_orders SET incident_id = NULL WHERE id = ? AND incident_id = ? AND organization_id = ?')
          .run(orderId, id, user.organization_id);
        event = { orderId };
        break;
      }
      case 'link_asset': {
        const assetId = input(body.assetId, 100, 'asset');
        const asset = db.prepare('SELECT id, asset_code FROM network_assets WHERE id = ? AND organization_id = ?')
          .get(assetId, user.organization_id);
        if (!asset) fail(404, 'Asset not found.');
        db.prepare('INSERT OR IGNORE INTO incident_assets (incident_id, asset_id, linked_by, linked_at) VALUES (?, ?, ?, ?)')
          .run(id, asset.id, user.id, now);
        event = { assetId: asset.id, assetCode: asset.asset_code };
        break;
      }
      case 'unlink_asset': {
        const assetId = input(body.assetId, 100, 'asset');
        db.prepare('DELETE FROM incident_assets WHERE incident_id = ? AND asset_id = ?').run(id, assetId);
        event = { assetId };
        break;
      }
      case 'outage': {
        const created = createIncidentOutage(user, id, body, now);
        if (created.notify) postCommitNotifications.push(created.notify);
        event = { outageId: created.outageId };
        break;
      }
      case 'restore': {
        const address = db.prepare(`
          SELECT a.id, a.outage_id, a.address, o.title
          FROM outage_addresses a JOIN outages o ON a.outage_id = o.id
          WHERE a.id = ? AND o.incident_id = ? AND o.organization_id = ? AND o.status <> 'cancelled' AND a.restored_at IS NULL
        `).get(Number(body.addressId), id, user.organization_id);
        if (!address) fail(409, 'Address is not awaiting restoration on this incident.');
        db.prepare('UPDATE outage_addresses SET restored_at = ?, restored_by = ? WHERE id = ? AND restored_at IS NULL')
          .run(now, user.id, address.id);
        const remaining = db.prepare('SELECT COUNT(*) AS count FROM outage_addresses WHERE outage_id = ? AND restored_at IS NULL')
          .get(address.outage_id).count;
        db.prepare(`
          UPDATE outages SET updated_at = ?,
            actual_start_at = CASE WHEN actual_start_at = '' THEN ? ELSE actual_start_at END,
            status = CASE WHEN ? > 0 THEN 'active' ELSE 'resolved' END,
            actual_restore_at = CASE WHEN ? > 0 THEN actual_restore_at ELSE ? END
          WHERE id = ? AND organization_id = ?
        `).run(now, now, remaining, remaining, now, address.outage_id, user.organization_id);
        if (remaining === 0) {
          postCommitNotifications.push({ outageId: address.outage_id, title: address.title, address: address.address, kind: 'restored', detailText: '', user });
        }
        event = { addressId: address.id, address: address.address, remainingUnrestored: remaining };
        break;
      }
      case 'handover': {
        const noteBody = input(body.note, 2000, 'handover note');
        db.prepare('INSERT INTO incident_handovers(incident_id, author_id, body, created_at) VALUES (?, ?, ?, ?)')
          .run(id, user.id, noteBody, now);
        event = { preview: noteBody.slice(0, 120) };
        break;
      }
      case 'accept': {
        if (!db.prepare(`
          UPDATE incident_handovers SET accepted_at = ?, accepted_by = ?
          WHERE id = ? AND incident_id = ? AND accepted_at IS NULL AND author_id <> ?
        `).run(now, user.id, body.handoverId, id, user.id).changes) {
          fail(409, 'The incoming dispatcher must accept an outstanding handover.');
        }
        event = { handoverId: body.handoverId };
        break;
      }
      case 'close': {
        if (!INCIDENT_TRANSITIONS[currentStatus]?.has('closed')) {
          fail(409, `Cannot close an incident from ${currentStatus.replace('_', ' ')} status. Transition to resolved first.`);
        }
        validateTransitionGuards(id, 'closed');
        const rootCause = body.rootCause !== undefined ? validate.optionalText(body.rootCause, 1000) : (row.root_cause || '');
        const resolutionSummary = body.resolutionSummary !== undefined ? validate.optionalText(body.resolutionSummary, 2000) : (row.resolution_summary || '');
        db.prepare(`
          UPDATE incidents SET status = 'closed', closed_at = ?,
            actual_resolution_at = COALESCE(actual_resolution_at, ?),
            root_cause = ?, resolution_summary = ?, updated_at = ?
          WHERE id = ? AND organization_id = ?
        `).run(now, now, rootCause, resolutionSummary, now, id, user.organization_id);
        event = { from: currentStatus, to: 'closed' };
        break;
      }
      default:
        fail(400, 'Unknown incident action.');
    }

    audit('incident', id, user.id, action, event);
    db.prepare('UPDATE incidents SET revision = revision + 1, updated_at = ? WHERE id = ? AND organization_id = ?')
      .run(now, id, user.organization_id);
    return { payload: detail(scoped.get(id, user.organization_id), user), postCommitNotifications };
  }

  const commit = db.transaction(command);
  for (const routePath of [base, base + '/:id']) {
    app.post(routePath, ...roles, (req, res, next) => {
      try {
        const result = commit.immediate(req);
        if (notifyResidentsForOutage && result.postCommitNotifications?.length) {
          for (const n of result.postCommitNotifications) {
            notifyResidentsForOutage(n.outageId, n.title, n.address, n.kind, n.detailText, n.user);
          }
        }
        res.status(req.params.id ? 200 : 201).json(result.payload);
      } catch (error) {
        if (error.incidentStatus) {
          res.status(error.incidentStatus).json({ error: error.message, ...(error.incidentExtra || {}) });
        } else {
          next(error);
        }
      }
    });
  }
}

module.exports = { INCIDENT_TRANSITIONS, registerIncidents };
