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
            AND asset_events.organization_id = network_assets.organization_id) AS event_count
      FROM network_assets WHERE organization_id = ?
      ORDER BY CASE condition WHEN 'critical' THEN 0 WHEN 'poor' THEN 1 ELSE 2 END,
        asset_code COLLATE NOCASE LIMIT 5000
    `).all(req.user.organization_id);
    const search = String(req.query.search || '').trim().toLowerCase();
    const type = String(req.query.type || '').trim();
    const status = String(req.query.status || '').trim();
    const filtered = rows.filter((item) =>
      (!type || item.type === type) &&
      (!status || item.status === status) &&
      (!search || [item.asset_code, item.name, item.address].some((value) => String(value).toLowerCase().includes(search)))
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
          id, organization_id, asset_code, type, name, status, condition, address,
          latitude, longitude, installed_at, last_inspected_at, next_service_at,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.type, item.name, item.status,
        item.condition, item.address, item.latitude, item.longitude, item.installedAt,
        item.lastInspectedAt, item.nextServiceAt, item.notes, req.user.id, now, now
      );
      writeAudit('asset', id, req.user.id, 'created', { code: item.code, type: item.type });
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
          address = ?, latitude = ?, longitude = ?, installed_at = ?, last_inspected_at = ?,
          next_service_at = ?, notes = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.type, item.name, item.status, item.condition, item.address,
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
}

module.exports = { registerAssetRoutes };
