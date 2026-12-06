const { randomUUID } = require('node:crypto');
const serialize = require('../serializers');
const validate = require('../validation');
const { canonicalAddressKey, normalizeAddressKey, parseCanonicalAddress } = require('../gis/address-match');

const OUTAGE_TRANSITIONS = Object.freeze({
  scheduled: new Set(['scheduled', 'active', 'cancelled']),
  active: new Set(['active', 'resolved', 'cancelled']),
  resolved: new Set(['resolved']),
  cancelled: new Set(['cancelled'])
});

function sanitizeOutageForRole(outage, role) {
  if (role !== 'resident') return outage;
  return {
    ...outage,
    incidentId: null,
    linkedWorkOrderId: null,
    responsibleMasterId: '',
    notifications: [],
    enquiries: [],
    addresses: Array.isArray(outage.addresses)
      ? outage.addresses.map(({ id, address, district, restoredAt }) => ({ id, address, district, restoredAt }))
      : []
  };
}

function registerOutageRoutes(app, ctx) {
  const { db, authenticate, requireStaff, writeAudit, notifyUser } = ctx;

  function fetchOutageWithDetails(id, organizationId) {
    const row = db.prepare(`
      SELECT outages.*,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id) AS total_address_count,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id AND restored_at IS NOT NULL) AS restored_address_count,
        (SELECT COUNT(*) FROM outage_enquiries WHERE outage_id = outages.id) AS enquiry_count
      FROM outages WHERE id = ? AND organization_id = ?
    `).get(id, organizationId);
    if (!row) return null;
    const addresses = db.prepare(`
      SELECT oa.id, oa.address, oa.district, oa.restored_at AS restoredAt, u.display_name AS restoredBy
      FROM outage_addresses oa
      LEFT JOIN users u ON u.id = oa.restored_by
      WHERE oa.outage_id = ?
      ORDER BY oa.district, oa.address
    `).all(row.id);
    const notifications = db.prepare(`
      SELECT n.id, n.channel, n.kind, n.recipient_count AS recipientCount, n.summary, n.sent_at AS sentAt,
        u.display_name AS sentBy
      FROM outage_notifications n
      JOIN users u ON u.id = n.sent_by
      WHERE n.outage_id = ?
      ORDER BY n.sent_at DESC LIMIT 50
    `).all(row.id);
    const enquiries = db.prepare(`
      SELECT e.id, e.source, e.caller_name AS callerName, e.caller_phone AS callerPhone,
        e.address, e.note, e.thread_id AS threadId, e.created_at AS createdAt,
        u.display_name AS createdByName
      FROM outage_enquiries e
      LEFT JOIN users u ON u.id = e.created_by
      WHERE e.outage_id = ?
      ORDER BY e.created_at DESC LIMIT 100
    `).all(row.id);
    return serialize.outage(row, addresses, notifications, enquiries);
  }

  function notifyResidentsForOutage(outageId, title, address, kind, detailText, actor, affectedAccountIds = []) {
    let residents;
    let targeted = false;
    if (Array.isArray(affectedAccountIds) && affectedAccountIds.length > 0) {
      targeted = true;
      const placeholders = affectedAccountIds.map(() => '?').join(', ');
      residents = db.prepare(`
        SELECT DISTINCT users.id
        FROM service_accounts
        JOIN users ON users.id = service_accounts.contact_user_id
        WHERE service_accounts.organization_id = ?
          AND service_accounts.id IN (${placeholders})
          AND users.organization_id = ?
          AND users.role = 'resident'
          AND users.account_status = 'active'
      `).all(actor.organization_id, ...affectedAccountIds, actor.organization_id);
    } else {
      residents = db.prepare(`
        SELECT id FROM users WHERE organization_id = ? AND role = 'resident' AND account_status = 'active'
      `).all(actor.organization_id);
    }
    let sentCount = 0;
    const body = `${address}${detailText ? ` · ${detailText}` : ''}`;
    residents.forEach((resident) => {
      if (notifyUser(resident.id, 'outage', title, body, 'outage', outageId, actor.id)) {
        sentCount += 1;
      }
    });
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO outage_notifications (
        id, outage_id, organization_id, channel, kind, recipient_count, summary, sent_by, sent_at
      ) VALUES (?, ?, ?, 'in_app', ?, ?, ?, ?, ?)
    `).run(randomUUID(), outageId, actor.organization_id, kind, sentCount, `${targeted ? '[Targeted] ' : ''}${title} — ${body}`.slice(0, 400), actor.id, now);
    return sentCount;
  }

  function insertOutageAddresses(outageId, organizationId, rawAddresses = [], districts = []) {
    const entries = [];
    if (Array.isArray(rawAddresses)) {
      for (const item of rawAddresses.slice(0, 500)) {
        const text = typeof item === 'string' ? item.trim() : String(item?.address || '').trim();
        const district = typeof item === 'object' ? validate.optionalText(item?.district, 120) : '';
        if (text) entries.push({ address: text.slice(0, 240), district });
      }
    }
    for (const district of districts) {
      const catalog = db.prepare(`
        SELECT DISTINCT address, district FROM gis_addresses WHERE organization_id = ? AND district = ?
      `).all(organizationId, district);
      entries.push(...catalog);
    }
    const insert = db.prepare(`
      INSERT INTO outage_addresses (outage_id, address, address_key, canonical_address_key, district)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `);
    const known = new Set(entries.filter((e) => e.district).map((e) => normalizeAddressKey(e.address)));
    for (const row of entries) {
      const key = normalizeAddressKey(row.address);
      const canon = canonicalAddressKey(row.address);
      if (!key) continue;
      if (row.district || !known.has(key)) insert.run(outageId, row.address, key, canon, row.district);
    }
  }

  // Public-safe active/planned outage feed for municipal status page / Telegram bot
  app.get('/api/public/outages/:slug', (req, res) => {
    const org = db.prepare('SELECT id, name, slug FROM organizations WHERE slug = ?').get(String(req.params.slug || '').trim().toLowerCase());
    if (!org) return res.status(404).json({ error: 'Organization not found.' });
    const rows = db.prepare(`
      SELECT outages.*,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id) AS total_address_count,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id AND restored_at IS NOT NULL) AS restored_address_count
      FROM outages
      WHERE organization_id = ? AND status IN ('active', 'scheduled')
      ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, start_at DESC
      LIMIT 100
    `).all(org.id);
    res.json({
      organization: org.name,
      slug: org.slug,
      updatedAt: new Date().toISOString(),
      items: rows.map((row) => {
        const s = serialize.outage(row);
        return {
          id: s.id,
          title: s.title,
          address: s.address,
          outageType: s.outageType,
          affectedService: s.affectedService,
          status: s.status,
          impactedCustomers: s.impactedCustomers,
          startAt: s.startAt,
          estimatedRestoreAt: s.revisedRestoreAt || s.estimatedRestoreAt,
          waterTankerRequired: s.waterTankerRequired,
          waterTankerSchedule: s.waterTankerSchedule,
          publicNotice: s.publicNotice || s.reason,
          affectedDistricts: s.affectedDistricts,
          restorationProgress: s.restorationProgress,
          location: s.location
        };
      })
    });
  });

  app.get('/api/outages', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT outages.*,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id) AS total_address_count,
        (SELECT COUNT(*) FROM outage_addresses WHERE outage_id = outages.id AND restored_at IS NOT NULL) AS restored_address_count,
        (SELECT COUNT(*) FROM outage_enquiries WHERE outage_id = outages.id) AS enquiry_count
      FROM outages WHERE organization_id = ?
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, start_at DESC
      LIMIT 1000
    `).all(req.user.organization_id);
    res.json(rows.map((row) => sanitizeOutageForRole(serialize.outage(row), req.user.role)));
  });

  app.get('/api/outages/for-address', authenticate, (req, res) => {
    const parsed = parseCanonicalAddress(validate.optionalText(req.query.address, 200));
    if (!parsed.hasHouseNumber || !parsed.canonicalKey) return res.json(null);
    const matches = db.prepare(`
      SELECT DISTINCT o.id FROM outages o
      JOIN outage_addresses a ON a.outage_id = o.id
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
        AND a.canonical_address_key = ? AND a.restored_at IS NULL
      UNION
      SELECT o.id FROM outages o
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
        AND o.canonical_address_key = ?
        AND NOT EXISTS (SELECT 1 FROM outage_addresses a WHERE a.outage_id = o.id)
    `).all(req.user.organization_id, parsed.canonicalKey, req.user.organization_id, parsed.canonicalKey);
    if (matches.length !== 1) return res.json(null);
    const item = fetchOutageWithDetails(matches[0].id, req.user.organization_id);
    res.json(item ? {
      id: item.id, title: item.title, status: item.status,
      reason: item.reason, address: req.query.address, waterTankerSchedule: item.waterTankerSchedule,
      estimatedRestoreAt: item.estimatedRestoreAt, revisedRestoreAt: item.revisedRestoreAt
    } : null);
  });

  app.get('/api/outages/:id', authenticate, (req, res) => {
    const item = fetchOutageWithDetails(req.params.id, req.user.organization_id);
    if (!item) return res.status(404).json({ error: 'Outage not found.' });
    res.json(sanitizeOutageForRole(item, req.user.role));
  });

  app.get('/api/outages/:id/enquiries', authenticate, requireStaff, (req, res) => {
    const outage = db.prepare('SELECT id FROM outages WHERE id = ? AND organization_id = ?').get(req.params.id, req.user.organization_id);
    if (!outage) return res.status(404).json({ error: 'Outage not found.' });
    const rows = db.prepare(`
      SELECT e.id, e.source, e.caller_name AS callerName, e.caller_phone AS callerPhone,
        e.address, e.note, e.thread_id AS threadId, e.created_at AS createdAt,
        u.display_name AS createdByName
      FROM outage_enquiries e
      LEFT JOIN users u ON u.id = e.created_by
      WHERE e.outage_id = ? AND e.organization_id = ?
      ORDER BY e.created_at DESC LIMIT 200
    `).all(outage.id, req.user.organization_id);
    res.json(rows);
  });

  // Register a resident "no water" enquiry directly against an existing outage (no duplicate WO created)
  app.post('/api/outages/:id/enquiries', authenticate, (req, res, next) => {
    try {
      const outage = db.prepare('SELECT * FROM outages WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!outage) return res.status(404).json({ error: 'Outage not found.' });
      if (outage.status === 'cancelled') {
        return res.status(409).json({ error: 'Cannot log enquiry against a cancelled outage.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const isResident = req.user.role === 'resident';
      const source = isResident ? 'mobile' : (['phone', 'telegram', 'mobile', 'walk_in', 'web'].includes(body.source) ? body.source : 'phone');
      const callerName = isResident ? req.user.display_name : (validate.optionalText(body.callerName, 120) || 'Resident');
      const callerPhone = isResident ? (req.user.phone || '') : validate.optionalText(body.callerPhone, 40);
      const address = validate.optionalText(body.address, 240) || outage.address;
      const note = validate.optionalText(body.note, 1000);
      const threadId = isResident ? '' : validate.optionalText(body.threadId, 80);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO outage_enquiries (
          id, organization_id, outage_id, source, caller_name, caller_phone, address, note, thread_id, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, req.user.organization_id, outage.id, source, callerName, callerPhone, address, note, threadId, req.user.id, now);
      writeAudit('outage', outage.id, req.user.id, 'enquiry_logged', { enquiryId: id, source, address });
      res.status(201).json({
        id,
        outageId: outage.id,
        source,
        callerName,
        callerPhone,
        address,
        note,
        threadId,
        createdAt: now,
        estimatedRestoreAt: outage.revised_restore_at || outage.estimated_restore_at || ''
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/outages', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const item = validate.outage(body);
      if (item.status === 'cancelled') {
        return res.status(400).json({ error: 'New outages cannot start in cancelled status.' });
      }
      if (item.status === 'resolved' && ((Array.isArray(body.addresses) && body.addresses.length) || item.affectedDistricts.length)) {
        return res.status(400).json({ error: 'Cannot create a resolved outage with unrestored service addresses.' });
      }
      if (item.incidentId && !db.prepare('SELECT id FROM incidents WHERE id = ? AND organization_id = ?').get(item.incidentId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked incident does not belong to this organization.' });
      }
      if (item.linkedWorkOrderId && !db.prepare('SELECT id FROM work_orders WHERE id = ? AND organization_id = ?').get(item.linkedWorkOrderId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked work order does not belong to this organization.' });
      }
      if (item.responsibleMasterId && !db.prepare('SELECT id FROM users WHERE id = ? AND organization_id = ?').get(item.responsibleMasterId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Responsible master does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      const id = randomUUID();
      const scheduledStartAt = item.outageType === 'planned' ? (item.scheduledStartAt || item.startAt) : item.scheduledStartAt;
      const actualStartAt = item.status === 'active' ? (item.actualStartAt || item.startAt || now) : item.actualStartAt;
      const actualRestoreAt = item.status === 'resolved' ? (item.actualRestoreAt || now) : '';

      db.transaction(() => {
        db.prepare(`
          INSERT INTO outages (
            id, title, address, canonical_address_key, reason, outage_type, affected_service, cause_category,
            responsible_master_id, water_tanker_required, water_tanker_schedule, public_notice, polygon_json,
            status, impacted_customers,
            start_at, scheduled_start_at, actual_start_at, estimated_restore_at,
            revised_restore_at, actual_restore_at, affected_districts,
            affected_pipe_ids_json, closed_valve_ids_json, affected_account_ids_json,
            incident_id, linked_work_order_id, latitude, longitude,
            created_by, created_at, updated_at, organization_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, item.title, item.address, canonicalAddressKey(item.address), item.reason, item.outageType, item.affectedService, item.causeCategory,
          item.responsibleMasterId, item.waterTankerRequired ? 1 : 0, item.waterTankerSchedule, item.publicNotice,
          item.polygon ? JSON.stringify(item.polygon) : '',
          item.status, item.impactedCustomers,
          item.startAt, scheduledStartAt, actualStartAt, item.estimatedRestoreAt,
          item.revisedRestoreAt, actualRestoreAt, JSON.stringify(item.affectedDistricts),
          JSON.stringify(item.affectedPipeIds), JSON.stringify(item.closedValveIds), JSON.stringify(item.affectedAccountIds),
          item.incidentId, item.linkedWorkOrderId, item.latitude, item.longitude,
          req.user.id, now, now, req.user.organization_id
        );
        insertOutageAddresses(id, req.user.organization_id, body.addresses, item.affectedDistricts);
        writeAudit('outage', id, req.user.id, 'created', {
          outageType: item.outageType, status: item.status, affectedService: item.affectedService,
          targetedAccounts: item.affectedAccountIds.length
        });
      }).immediate();

      const notifiedCount = notifyResidentsForOutage(
        id, item.title, item.address, 'created',
        item.estimatedRestoreAt ? `Estimated restoration ${item.estimatedRestoreAt}` : '',
        req.user,
        item.affectedAccountIds
      );
      const created = fetchOutageWithDetails(id, req.user.organization_id);
      if (item.affectedAccountIds.length > 0) {
        created.notificationDelivery = { targeted: true, recipientsCount: notifiedCount };
      }
      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/outages/:id', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const tx = db.transaction(() => {
        const existing = db.prepare(`
          SELECT * FROM outages WHERE id = ? AND organization_id = ?
        `).get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, body: { error: 'Outage not found.' } };
        if (Number(existing.revision) !== expectedRevision) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before saving.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        if (existing.status === 'cancelled') {
          return { status: 409, body: { error: 'Cancelled outages cannot be modified.' } };
        }
        if (existing.incident_id && (
          (body.status !== undefined && body.status !== existing.status) ||
          (body.address !== undefined && body.address !== existing.address) ||
          body.affectedDistricts !== undefined ||
          body.actualRestoreAt !== undefined
        )) {
          return { status: 409, body: { error: 'Manage restoration and affected addresses in the incident register.' } };
        }
        const mergedInput = { ...serialize.outage(existing), ...body };
        if (body.scheduledStartAt === undefined) mergedInput.scheduledStartAt = existing.scheduled_start_at;
        if (body.actualStartAt === undefined) mergedInput.actualStartAt = existing.actual_start_at;
        if (body.actualRestoreAt === undefined) mergedInput.actualRestoreAt = existing.actual_restore_at;
        if (body.linkedWorkOrderId === undefined) mergedInput.linkedWorkOrderId = existing.linked_work_order_id;
        if (body.responsibleMasterId === undefined) mergedInput.responsibleMasterId = existing.responsible_master_id;
        mergedInput.incidentId = existing.incident_id;
        const item = validate.outage(mergedInput);

        if (item.status === 'cancelled' && existing.status !== 'cancelled') {
          return { status: 400, body: { error: 'Use the cancel outage action with a cancellation reason.' } };
        }
        const allowedNext = OUTAGE_TRANSITIONS[existing.status] || new Set();
        if (!allowedNext.has(item.status)) {
          return { status: 409, body: { error: `Cannot transition outage from ${existing.status} to ${item.status}.` } };
        }
        if (item.linkedWorkOrderId && !db.prepare(`
          SELECT id FROM work_orders WHERE id = ? AND organization_id = ?
        `).get(item.linkedWorkOrderId, req.user.organization_id)) {
          return { status: 400, body: { error: 'Linked work order does not belong to this organization.' } };
        }
        if (item.status === 'resolved') {
          const unrestored = db.prepare('SELECT COUNT(*) AS count FROM outage_addresses WHERE outage_id = ? AND restored_at IS NULL')
            .get(existing.id).count;
          if (unrestored > 0) {
            return { status: 409, body: { error: `Cannot mark outage resolved while ${unrestored} service address${unrestored === 1 ? '' : 'es'} remain unrestored.` } };
          }
        }
        const now = new Date().toISOString();
        const actualStartAt = item.status === 'active' ? (existing.actual_start_at || item.actualStartAt || now) : (item.actualStartAt || existing.actual_start_at || '');
        const actualRestoreAt = item.status === 'resolved' ? (existing.actual_restore_at || item.actualRestoreAt || now) : '';
        const update = db.prepare(`
          UPDATE outages SET title = ?, address = ?, canonical_address_key = ?, reason = ?, outage_type = ?, affected_service = ?,
            cause_category = ?, responsible_master_id = ?, water_tanker_required = ?,
            water_tanker_schedule = ?, public_notice = ?, polygon_json = ?,
            status = ?, impacted_customers = ?, start_at = ?, scheduled_start_at = ?, actual_start_at = ?,
            estimated_restore_at = ?, revised_restore_at = ?, actual_restore_at = ?,
            affected_districts = ?, linked_work_order_id = ?,
            latitude = ?, longitude = ?, updated_at = ?
          WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(
          item.title, item.address, canonicalAddressKey(item.address), item.reason, item.outageType, item.affectedService,
          item.causeCategory, item.responsibleMasterId, item.waterTankerRequired ? 1 : 0,
          item.waterTankerSchedule, item.publicNotice, item.polygon ? JSON.stringify(item.polygon) : '',
          item.status, item.impactedCustomers, item.startAt, item.scheduledStartAt, actualStartAt,
          item.estimatedRestoreAt, item.revisedRestoreAt, actualRestoreAt,
          JSON.stringify(item.affectedDistricts), item.linkedWorkOrderId,
          item.latitude, item.longitude, now, existing.id, req.user.organization_id, expectedRevision
        );
        if (update.changes !== 1) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before saving.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        if (Array.isArray(body.addresses) && body.addresses.length && !existing.incident_id && !['resolved', 'cancelled'].includes(item.status)) {
          insertOutageAddresses(existing.id, req.user.organization_id, body.addresses, []);
        }
        writeAudit('outage', existing.id, req.user.id, 'updated', { status: item.status, revisedRestoreAt: item.revisedRestoreAt });
        return { status: 200, notify: { id: existing.id, title: item.title, address: item.address, status: item.status, revisedRestoreAt: item.revisedRestoreAt } };
      });
      const outcome = tx.immediate();
      if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
      notifyResidentsForOutage(
        outcome.notify.id, `${outcome.notify.title} updated`, outcome.notify.address, 'updated',
        `Status: ${outcome.notify.status}${outcome.notify.revisedRestoreAt ? ` · Revised ETA ${outcome.notify.revisedRestoreAt}` : ''}`,
        req.user
      );
      res.json(fetchOutageWithDetails(outcome.notify.id, req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/outages/:id/addresses', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const districts = Array.isArray(body.districts) ? body.districts.map((d) => validate.optionalText(d, 120)).filter(Boolean) : [];
      const addresses = Array.isArray(body.addresses) ? body.addresses : [];
      if (!addresses.length && !districts.length) {
        return res.status(400).json({ error: 'Provide at least one address or district.' });
      }
      const outcome = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM outages WHERE id = ? AND organization_id = ?')
          .get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, body: { error: 'Outage not found.' } };
        if (existing.incident_id) {
          return { status: 409, body: { error: 'Manage affected addresses for incident-linked outages in the incident workspace.' } };
        }
        if (Number(existing.revision) !== expectedRevision) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before adding addresses.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        if (['resolved', 'cancelled'].includes(existing.status)) {
          return { status: 409, body: { error: 'Cannot add addresses to a completed or cancelled outage.' } };
        }
        const now = new Date().toISOString();
        const update = db.prepare('UPDATE outages SET updated_at = ? WHERE id = ? AND organization_id = ? AND revision = ?')
          .run(now, existing.id, req.user.organization_id, expectedRevision);
        if (update.changes !== 1) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before adding addresses.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        insertOutageAddresses(existing.id, req.user.organization_id, addresses, districts);
        writeAudit('outage', existing.id, req.user.id, 'addresses_added', { count: addresses.length, districts, expectedRevision });
        return { status: 201, id: existing.id };
      }).immediate();
      if (outcome.status !== 201) return res.status(outcome.status).json(outcome.body);
      res.status(201).json(fetchOutageWithDetails(outcome.id, req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/outages/:id/addresses/:addressId/restore', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const outcome = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM outages WHERE id = ? AND organization_id = ?')
          .get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, body: { error: 'Outage not found.' } };
        if (existing.incident_id) {
          return { status: 409, body: { error: 'Restore addresses on incident-linked outages through the incident workspace.' } };
        }
        if (Number(existing.revision) !== expectedRevision) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before restoring.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        if (existing.status === 'cancelled') {
          return { status: 409, body: { error: 'Cannot restore addresses on a cancelled outage.' } };
        }
        const address = db.prepare(`
          SELECT * FROM outage_addresses WHERE id = ? AND outage_id = ? AND restored_at IS NULL
        `).get(Number(req.params.addressId), existing.id);
        if (!address) return { status: 409, body: { error: 'Address is not awaiting restoration on this outage.' } };
        const now = new Date().toISOString();
        const addrUpdate = db.prepare(`
          UPDATE outage_addresses SET restored_at = ?, restored_by = ? WHERE id = ? AND outage_id = ? AND restored_at IS NULL
        `).run(now, req.user.id, address.id, existing.id);
        if (addrUpdate.changes !== 1) {
          return { status: 409, body: { error: 'Address was already restored.' } };
        }
        const remaining = db.prepare('SELECT COUNT(*) AS count FROM outage_addresses WHERE outage_id = ? AND restored_at IS NULL')
          .get(existing.id).count;
        const outageUpdate = db.prepare(`
          UPDATE outages SET updated_at = ?,
            actual_start_at = CASE WHEN actual_start_at = '' THEN ? ELSE actual_start_at END,
            status = CASE WHEN ? > 0 THEN 'active' ELSE 'resolved' END,
            actual_restore_at = CASE WHEN ? > 0 THEN actual_restore_at ELSE ? END
          WHERE id = ? AND organization_id = ? AND revision = ? AND status <> 'cancelled'
        `).run(now, now, remaining, remaining, now, existing.id, req.user.organization_id, expectedRevision);
        if (outageUpdate.changes !== 1) {
          const conflictErr = new Error('REVISION_CONFLICT');
          conflictErr.isRevisionConflict = true;
          conflictErr.outageId = existing.id;
          throw conflictErr;
        }
        writeAudit('outage', existing.id, req.user.id, 'address_restored', { addressId: address.id, address: address.address, remaining, expectedRevision });
        return { status: 200, existing, remaining };
      }).immediate();
      if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
      if (outcome.remaining === 0) {
        notifyResidentsForOutage(outcome.existing.id, `${outcome.existing.title} restored`, outcome.existing.address, 'restored', 'All affected addresses restored', req.user);
      }
      res.json(fetchOutageWithDetails(outcome.existing.id, req.user.organization_id));
    } catch (error) {
      if (error?.isRevisionConflict) {
        return res.status(409).json({
          error: 'Another operator updated this outage. Refresh before restoring.',
          code: 'REVISION_CONFLICT',
          current: fetchOutageWithDetails(error.outageId, req.user.organization_id)
        });
      }
      next(error);
    }
  });

  app.post('/api/outages/:id/cancel', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const expectedRevision = validate.requireRevision(body.expectedRevision);
      const reason = validate.text(body.reason || body.cancellationReason || '', 'Cancellation reason', 3, 500);
      const outcome = db.transaction(() => {
        const existing = db.prepare('SELECT * FROM outages WHERE id = ? AND organization_id = ?')
          .get(req.params.id, req.user.organization_id);
        if (!existing) return { status: 404, body: { error: 'Outage not found.' } };
        if (existing.incident_id) {
          return { status: 409, body: { error: 'Manage cancellation for incident-linked outages in the incident workspace.' } };
        }
        if (Number(existing.revision) !== expectedRevision) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before cancelling.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        if (existing.status === 'resolved' || existing.status === 'cancelled') {
          return { status: 409, body: { error: `Cannot cancel an outage that is already ${existing.status}.` } };
        }
        const now = new Date().toISOString();
        const upd = db.prepare(`
          UPDATE outages SET status = 'cancelled', cancelled_at = ?, cancellation_reason = ?, updated_at = ?
          WHERE id = ? AND organization_id = ? AND revision = ?
        `).run(now, reason, now, existing.id, req.user.organization_id, expectedRevision);
        if (upd.changes !== 1) {
          return {
            status: 409,
            body: {
              error: 'Another operator updated this outage. Refresh before cancelling.',
              code: 'REVISION_CONFLICT',
              current: fetchOutageWithDetails(existing.id, req.user.organization_id)
            }
          };
        }
        writeAudit('outage', existing.id, req.user.id, 'cancelled', { reason });
        return { status: 200, existing };
      }).immediate();
      if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
      notifyResidentsForOutage(outcome.existing.id, `${outcome.existing.title} cancelled`, outcome.existing.address, 'cancelled', reason, req.user);
      res.json(fetchOutageWithDetails(outcome.existing.id, req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });

  return { notifyResidentsForOutage };
}

module.exports = { registerOutageRoutes };
