const { randomUUID } = require('node:crypto');
const serialize = require('../serializers');
const validate = require('../validation');
const { canonicalAddressKey } = require('../gis/address-match');

function registerServiceAccountRoutes(app, ctx) {
  const { db, authenticate, requireStaff, requireAdmin, writeAudit } = ctx;

  app.get('/api/customers', authenticate, requireStaff, (req, res) => {
    const rows = db.prepare(`
      SELECT users.id, users.display_name, users.email, users.phone, users.account_status,
        users.created_at,
        COUNT(work_orders.id) AS total_reports,
        SUM(CASE WHEN work_orders.id IS NOT NULL AND work_orders.status NOT IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS open_reports,
        MAX(work_orders.updated_at) AS last_report_at,
        (SELECT COUNT(*) FROM support_threads
          WHERE support_threads.organization_id = users.organization_id
            AND support_threads.resident_id = users.id
            AND support_threads.status = 'open') AS open_support_threads
      FROM users
      LEFT JOIN work_orders ON work_orders.created_by = users.id
        AND work_orders.organization_id = users.organization_id
      WHERE users.organization_id = ? AND users.role = 'resident'
      GROUP BY users.id
      ORDER BY COALESCE(MAX(work_orders.updated_at), users.created_at) DESC
      LIMIT 500
    `).all(req.user.organization_id);
    res.json(rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      email: row.email,
      phone: row.phone || '',
      accountStatus: row.account_status || 'active',
      totalReports: Number(row.total_reports || 0),
      openReports: Number(row.open_reports || 0),
      openSupportThreads: Number(row.open_support_threads || 0),
      lastReportAt: row.last_report_at || '',
      createdAt: row.created_at
    })));
  });

  app.get('/api/service-accounts', authenticate, requireStaff, (req, res, next) => {
    try {
      const query = validate.optionalText(req.query.q, 160);
      const status = ['active', 'past_due', 'disconnected', 'closed'].includes(req.query.status)
        ? req.query.status
        : 'all';
      const attention = ['balance', 'open_reports', 'missing_meter'].includes(req.query.attention)
        ? req.query.attention
        : 'all';
      const page = Math.max(1, Math.min(10_000, Number.parseInt(req.query.page, 10) || 1));
      const pageSize = Math.max(10, Math.min(100, Number.parseInt(req.query.pageSize, 10) || 25));
      const conditions = ['accounts.organization_id = ?'];
      const parameters = [req.user.organization_id];

      if (query) {
        const tokens = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8) || [];
        if (tokens.length) {
          const searchExpression = tokens.map((token) => `"${token}"*`).join(' AND ');
          conditions.push(`accounts.id IN (
            SELECT account_id FROM service_account_search
            WHERE organization_id = ? AND service_account_search MATCH ?
          )`);
          parameters.push(req.user.organization_id, searchExpression);
        } else {
          conditions.push('0 = 1');
        }
      }
      if (status !== 'all') {
        conditions.push('accounts.status = ?');
        parameters.push(status);
      }
      if (attention === 'balance') conditions.push('accounts.balance_cents > 0');
      if (attention === 'missing_meter') conditions.push("accounts.meter_serial = ''");
      if (attention === 'open_reports') conditions.push(`EXISTS (
        SELECT 1 FROM work_orders
        WHERE work_orders.organization_id = accounts.organization_id
          AND work_orders.service_account_id = accounts.id
          AND work_orders.status NOT IN ('resolved', 'closed')
      )`);

      const where = conditions.join(' AND ');
      const total = db.prepare(`SELECT COUNT(*) AS count FROM service_accounts AS accounts WHERE ${where}`)
        .get(...parameters).count;
      const rows = db.prepare(`
        SELECT accounts.*, users.email AS contact_email, users.phone AS contact_phone,
          (SELECT COUNT(*) FROM work_orders
            WHERE work_orders.organization_id = accounts.organization_id
              AND work_orders.service_account_id = accounts.id) AS total_reports,
          (SELECT COUNT(*) FROM work_orders
            WHERE work_orders.organization_id = accounts.organization_id
              AND work_orders.service_account_id = accounts.id
              AND work_orders.status NOT IN ('resolved', 'closed')) AS open_reports,
          (SELECT MAX(updated_at) FROM work_orders
            WHERE work_orders.organization_id = accounts.organization_id
              AND work_orders.service_account_id = accounts.id) AS last_report_at
        FROM service_accounts AS accounts
        LEFT JOIN users ON users.id = accounts.contact_user_id
          AND users.organization_id = accounts.organization_id
        WHERE ${where}
        ORDER BY CASE accounts.status
          WHEN 'disconnected' THEN 0 WHEN 'past_due' THEN 1 WHEN 'active' THEN 2 ELSE 3 END,
          accounts.updated_at DESC, accounts.account_number
        LIMIT ? OFFSET ?
      `).all(...parameters, pageSize, (page - 1) * pageSize);
      const summary = db.prepare(`
        SELECT COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'past_due' THEN 1 ELSE 0 END) AS past_due,
          SUM(CASE WHEN status = 'disconnected' THEN 1 ELSE 0 END) AS disconnected,
          SUM(CASE WHEN billing_source = 'external_sync' THEN 1 ELSE 0 END) AS synced_billing,
          SUM(CASE WHEN balance_cents > 0 THEN balance_cents ELSE 0 END) AS outstanding_cents,
          SUM(CASE WHEN billing_source = 'external_sync' AND balance_cents > 0 THEN balance_cents ELSE 0 END) AS synced_outstanding_cents
        FROM service_accounts WHERE organization_id = ?
      `).get(req.user.organization_id);
      res.json({
        items: rows.map(serialize.serviceAccount),
        total: Number(total),
        page,
        pageSize,
        hasMore: page * pageSize < Number(total),
        billingIntegration: Number(summary.synced_billing || 0) > 0 ? 'external_sync' : 'unavailable',
        summary: {
          total: Number(summary.total || 0),
          active: Number(summary.active || 0),
          pastDue: Number(summary.past_due || 0),
          disconnected: Number(summary.disconnected || 0),
          outstandingCents: Number(summary.outstanding_cents || 0),
          syncedOutstandingCents: Number(summary.synced_outstanding_cents || 0)
        }
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/my/service-accounts', authenticate, (req, res) => {
    if (req.user.role !== 'resident') return res.json([]);
    const rows = db.prepare(`
      SELECT accounts.*,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id) AS total_reports,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS open_reports,
        (SELECT MAX(updated_at) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id) AS last_report_at
      FROM service_accounts AS accounts
      WHERE accounts.organization_id = ? AND accounts.contact_user_id = ?
      ORDER BY accounts.status, accounts.account_number
    `).all(req.user.organization_id, req.user.id);
    res.json(rows.map(serialize.serviceAccount));
  });

  app.get('/api/service-accounts/:id', authenticate, requireStaff, (req, res) => {
    const row = db.prepare(`
      SELECT accounts.*, users.email AS contact_email, users.phone AS contact_phone,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id) AS total_reports,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS open_reports,
        (SELECT MAX(updated_at) FROM work_orders
          WHERE work_orders.organization_id = accounts.organization_id
            AND work_orders.service_account_id = accounts.id) AS last_report_at
      FROM service_accounts AS accounts
      LEFT JOIN users ON users.id = accounts.contact_user_id
        AND users.organization_id = accounts.organization_id
      WHERE accounts.id = ? AND accounts.organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!row) return res.status(404).json({ error: 'Service account not found.' });
    const recentReports = db.prepare(`
      SELECT * FROM work_orders
      WHERE organization_id = ? AND service_account_id = ?
      ORDER BY created_at DESC LIMIT 20
    `).all(req.user.organization_id, row.id).map(serialize.workOrder);
    const canonKey = row.canonical_address_key || canonicalAddressKey(row.service_address);
    const affectedOutages = canonKey
      ? db.prepare(`
          SELECT DISTINCT o.*, oa.restored_at AS building_restored_at FROM outages o
          LEFT JOIN outage_addresses oa ON oa.outage_id = o.id AND oa.canonical_address_key = ?
          WHERE o.organization_id = ?
            AND (oa.id IS NOT NULL OR (o.canonical_address_key = ? AND NOT EXISTS (SELECT 1 FROM outage_addresses oa2 WHERE oa2.outage_id = o.id)))
          ORDER BY o.start_at DESC LIMIT 15
        `).all(canonKey, req.user.organization_id, canonKey)
          .map((o) => ({ ...serialize.outage(o), buildingRestoredAt: o.building_restored_at || '' }))
      : [];
    res.json({ ...serialize.serviceAccount(row), recentReports, affectedOutages });
  });

  app.post('/api/service-accounts/:id/meter-reading', authenticate, requireStaff, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM service_accounts WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Service account not found.' });
      const reading = Number(req.body?.reading);
      if (!Number.isFinite(reading) || reading < 0 || reading > 1_000_000_000) {
        return res.status(400).json({ error: 'Meter reading must be a non-negative number.' });
      }
      const now = new Date().toISOString();
      const recordedAt = validate.optionalText(req.body?.recordedAt, 40) || now;
      const source = validate.optionalText(req.body?.source, 40) || 'manual';
      const history = serialize.parseJsonArray(existing.meter_history_json);
      history.unshift({ reading, recordedAt, source, recordedBy: req.user.display_name });
      db.prepare(`
        UPDATE service_accounts SET meter_reading = ?, last_read_at = ?, meter_history_json = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(reading, recordedAt, JSON.stringify(history.slice(0, 60)), now, existing.id, req.user.organization_id);
      writeAudit('service_account', existing.id, req.user.id, 'meter_reading_recorded', { reading, source });
      res.json(serialize.serviceAccount(db.prepare('SELECT * FROM service_accounts WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/service-accounts', authenticate, requireAdmin, (req, res, next) => {
    try {
      const item = validate.serviceAccount(req.body);
      if (item.contactUserId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ? AND role = 'resident'
      `).get(item.contactUserId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked customer login does not belong to this organization.' });
      }
      if (item.serviceNodeId && !db.prepare(`
        SELECT id FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.serviceNodeId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked network node does not belong to this organization.' });
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO service_accounts (
          id, organization_id, account_number, customer_name, customer_type, status,
          billing_source, service_types_json, comm_preferences_json, meter_history_json, notes,
          service_address, canonical_address_key, district, phone, email, contact_user_id, balance_cents,
          meter_serial, meter_reading, last_read_at, service_node_id, latitude, longitude,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.accountNumber, item.customerName,
        item.customerType, item.status, item.billingSource, JSON.stringify(item.serviceTypes),
        JSON.stringify(item.commPreferences), JSON.stringify(item.meterHistory), item.notes,
        item.serviceAddress, canonicalAddressKey(item.serviceAddress), item.district, item.phone,
        item.email, item.contactUserId, item.balanceCents, item.meterSerial,
        item.meterReading, item.lastReadAt, item.serviceNodeId, item.latitude, item.longitude,
        req.user.id, now, now
      );
      writeAudit('service_account', id, req.user.id, 'created', { accountNumber: item.accountNumber, billingSource: item.billingSource });
      res.status(201).json(serialize.serviceAccount(db.prepare('SELECT * FROM service_accounts WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'That account number already exists in this organization.' });
      }
      next(error);
    }
  });

  app.patch('/api/admin/service-accounts/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM service_accounts WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Service account not found.' });
      const item = validate.serviceAccount({ ...serialize.serviceAccount(existing), ...req.body });
      if (item.contactUserId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ? AND role = 'resident'
      `).get(item.contactUserId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked customer login does not belong to this organization.' });
      }
      if (item.serviceNodeId && !db.prepare(`
        SELECT id FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.serviceNodeId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked network node does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE service_accounts SET account_number = ?, customer_name = ?, customer_type = ?,
          status = ?, billing_source = ?, service_types_json = ?, comm_preferences_json = ?,
          meter_history_json = ?, notes = ?,
          service_address = ?, canonical_address_key = ?, district = ?, phone = ?, email = ?,
          contact_user_id = ?, balance_cents = ?, meter_serial = ?, meter_reading = ?,
          last_read_at = ?, service_node_id = ?, latitude = ?, longitude = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.accountNumber, item.customerName, item.customerType, item.status,
        item.billingSource, JSON.stringify(item.serviceTypes), JSON.stringify(item.commPreferences),
        JSON.stringify(item.meterHistory), item.notes,
        item.serviceAddress, canonicalAddressKey(item.serviceAddress), item.district, item.phone, item.email, item.contactUserId,
        item.balanceCents, item.meterSerial, item.meterReading, item.lastReadAt, item.serviceNodeId,
        item.latitude, item.longitude, now, existing.id, req.user.organization_id
      );
      writeAudit('service_account', existing.id, req.user.id, 'updated', { status: item.status });
      res.json(serialize.serviceAccount(db.prepare('SELECT * FROM service_accounts WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'That account number already exists in this organization.' });
      }
      next(error);
    }
  });
}

module.exports = { registerServiceAccountRoutes };
