const serialize = require('../serializers');
const validate = require('../validation');

function registerCrewRoutes(app, ctx) {
  const { db, authenticate, requireStaff, locationLimiter } = ctx;

  app.get('/api/crews', authenticate, (req, res) => {
    if (req.user.role === 'resident') return res.json([]);
    const rows = db.prepare('SELECT * FROM crews WHERE organization_id = ? ORDER BY name')
      .all(req.user.organization_id);
    res.json(rows.map(serialize.crew));
  });

  app.get('/api/crews/schedule', authenticate, requireStaff, (req, res) => {
    const crews = db.prepare('SELECT * FROM crews WHERE organization_id = ? ORDER BY name')
      .all(req.user.organization_id);
    const activeOrders = db.prepare(`
      SELECT * FROM work_orders
      WHERE organization_id = ? AND status NOT IN ('resolved', 'closed')
      ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at ASC
    `).all(req.user.organization_id);
    const locations = db.prepare(`
      SELECT user_locations.*, users.crew_id, users.display_name
      FROM user_locations JOIN users ON users.id = user_locations.user_id
      WHERE users.organization_id = ? AND users.crew_id IS NOT NULL
      ORDER BY user_locations.recorded_at DESC
    `).all(req.user.organization_id);

    const latestByCrew = new Map();
    for (const loc of locations) {
      if (!latestByCrew.has(loc.crew_id)) latestByCrew.set(loc.crew_id, loc);
    }

    const compactOrder = (wo) => ({
      id: wo.id,
      reference: wo.reference,
      category: wo.category,
      address: wo.address,
      district: wo.district || '',
      priority: wo.priority,
      status: wo.status,
      assignedCrewId: wo.assigned_crew_id,
      revision: Number(wo.revision || 1),
      location: Number.isFinite(wo.latitude) && Number.isFinite(wo.longitude) ? { lat: wo.latitude, lng: wo.longitude } : null,
      createdAt: wo.created_at
    });

    const nowMs = Date.now();
    const crewSchedules = crews.map((crew) => {
      const assigned = activeOrders.filter((wo) => wo.assigned_crew_id === crew.id).map(compactOrder);
      const loc = latestByCrew.get(crew.id);
      const ageMinutes = loc ? Math.round((nowMs - new Date(loc.recorded_at).getTime()) / 60_000) : null;
      const freshness = ageMinutes === null ? 'none' : ageMinutes <= 30 ? 'fresh' : ageMinutes <= 240 ? 'aging' : 'stale';
      const conflicts = [];
      if (crew.status === 'offline' && assigned.length > 0) {
        conflicts.push(`${assigned.length} active job${assigned.length === 1 ? '' : 's'} assigned while crew is offline`);
      }
      if (assigned.filter((wo) => wo.priority === 'critical').length > 1) {
        conflicts.push('Multiple concurrent critical assignments');
      }
      if (assigned.length >= 4) {
        conflicts.push(`High active workload (${assigned.length} open jobs)`);
      }
      if (assigned.filter((wo) => wo.status === 'on_site').length > 1) {
        conflicts.push('Simultaneously marked on site at multiple jobs');
      }
      return {
        ...serialize.crew(crew),
        assignments: assigned.slice(0, 50),
        activeCount: assigned.length,
        criticalCount: assigned.filter((wo) => wo.priority === 'critical').length,
        location: loc ? { lat: loc.latitude, lng: loc.longitude, accuracy: loc.accuracy, recordedAt: loc.recorded_at, ageMinutes, freshness } : null,
        conflicts
      };
    });

    const unassigned = activeOrders.filter((wo) => !wo.assigned_crew_id).slice(0, 100).map(compactOrder);
    res.json({ crews: crewSchedules, unassigned });
  });

  app.get('/api/dispatchers', authenticate, requireStaff, (req, res) => {
    const rows = db.prepare(`
      SELECT users.id, users.display_name, users.email, users.role,
        user_locations.latitude, user_locations.longitude, user_locations.recorded_at,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = users.organization_id
            AND work_orders.assigned_dispatcher_id = users.id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS active_assignments
      FROM users
      LEFT JOIN user_locations ON user_locations.user_id = users.id
      WHERE users.organization_id = ? AND users.role IN ('dispatcher', 'supervisor')
        AND users.account_status = 'active'
      ORDER BY users.display_name COLLATE NOCASE
    `).all(req.user.organization_id);
    res.json(rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      email: row.email,
      role: row.role,
      activeAssignments: Number(row.active_assignments || 0),
      location: Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
        ? { lat: row.latitude, lng: row.longitude }
        : null,
      locationRecordedAt: row.recorded_at || ''
    })));
  });

  app.put('/api/operations/location', authenticate, locationLimiter, (req, res, next) => {
    try {
      if (req.user.role === 'resident') return res.status(403).json({ error: 'Operational role required.' });
      const item = validate.operationalLocation(req.body);
      const recordedAt = new Date().toISOString();
      db.prepare(`
        INSERT INTO user_locations (user_id, latitude, longitude, accuracy, recorded_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET latitude = excluded.latitude,
          longitude = excluded.longitude, accuracy = excluded.accuracy, recorded_at = excluded.recorded_at
      `).run(req.user.id, item.latitude, item.longitude, item.accuracy, recordedAt);
      res.json({
        userId: req.user.id,
        location: { lat: item.latitude, lng: item.longitude },
        accuracy: item.accuracy,
        recordedAt
      });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/operations/location', authenticate, (req, res) => {
    if (req.user.role === 'resident') return res.status(403).json({ error: 'Operational role required.' });
    db.prepare('DELETE FROM user_locations WHERE user_id = ?').run(req.user.id);
    res.sendStatus(204);
  });

  app.get('/api/operations/locations', authenticate, requireStaff, (req, res) => {
    const configuredHours = Number(process.env.AQUAOPS_LOCATION_RETENTION_HOURS);
    const retentionHours = Number.isFinite(configuredHours) ? Math.max(1, Math.min(168, configuredHours)) : 24;
    const cutoff = new Date(Date.now() - retentionHours * 3_600_000).toISOString();
    db.prepare(`
      DELETE FROM user_locations
      WHERE recorded_at < ? AND user_id IN (SELECT id FROM users WHERE organization_id = ?)
    `).run(cutoff, req.user.organization_id);
    const rows = db.prepare(`
      SELECT user_locations.*, users.display_name, users.role, users.crew_id,
        crews.name AS crew_name, crews.status AS crew_status,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = users.organization_id
            AND work_orders.assigned_crew_id = users.crew_id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS active_assignments
      FROM user_locations
      JOIN users ON users.id = user_locations.user_id
      LEFT JOIN crews ON crews.id = users.crew_id AND crews.organization_id = users.organization_id
      WHERE users.organization_id = ? AND users.role <> 'resident'
        AND user_locations.recorded_at >= ?
      ORDER BY user_locations.recorded_at DESC
    `).all(req.user.organization_id, cutoff);
    res.json(rows.map(serialize.operationalLocation));
  });
}

module.exports = { registerCrewRoutes };
