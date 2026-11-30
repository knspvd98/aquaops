const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { hashPassword } = require('../security');
const { normalizeWorkspaceSettings } = require('../lib/context');
const serialize = require('../serializers');
const validate = require('../validation');

const CREW_SPECIALIZATIONS = new Set(['water_supply', 'sewer', 'valve_hydrant', 'electrical_pump', 'metering', 'universal']);

function sanitizeStringArray(raw, maxItems = 30, maxLen = 80) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string' && raw.trim()
      ? raw.split(',')
      : [];
  return [...new Set(list.map((v) => validate.optionalText(v, maxLen)).filter(Boolean))].slice(0, maxItems);
}

function registerAdminRoutes(app, ctx) {
  const { db, authenticate, requireAdmin, writeAudit } = ctx;

  app.get('/api/workspace-settings', authenticate, (req, res) => {
    const row = db.prepare(`
      SELECT * FROM organization_settings WHERE organization_id = ?
    `).get(req.user.organization_id);
    if (!row) return res.json(null);
    res.json({ ...JSON.parse(row.config_json), updatedAt: row.updated_at });
  });

  app.put('/api/admin/workspace-settings', authenticate, requireAdmin, (req, res, next) => {
    try {
      const current = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?')
        .get(req.user.organization_id);
      const previous = current ? JSON.parse(current.config_json) : {};
      const settings = normalizeWorkspaceSettings({ ...previous, ...req.body });
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO organization_settings (organization_id, config_json, updated_by, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET config_json = excluded.config_json,
          updated_by = excluded.updated_by, updated_at = excluded.updated_at
      `).run(req.user.organization_id, JSON.stringify(settings), req.user.id, now);
      writeAudit('workspace', 'settings', req.user.id, 'updated', { serviceArea: settings.name });
      res.json({ ...settings, updatedAt: now });
    } catch (error) {
      if (/required|must be|between|invalid/i.test(error.message)) return res.status(400).json({ error: error.message });
      next(error);
    }
  });

  app.post('/api/admin/crews', authenticate, requireAdmin, (req, res, next) => {
    try {
      const id = randomUUID();
      const name = validate.text(req.body.name, 'Crew name', 2, 120);
      const lead = validate.optionalText(req.body.lead, 120);
      const masterName = validate.optionalText(req.body.masterName, 120);
      const specialization = CREW_SPECIALIZATIONS.has(req.body.specialization) ? req.body.specialization : 'water_supply';
      const equipment = sanitizeStringArray(req.body.equipment, 25, 80);
      const skills = sanitizeStringArray(req.body.skills, 25, 80);
      const serviceDistricts = sanitizeStringArray(req.body.serviceDistricts, 40, 120);
      const vehicle = validate.optionalText(req.body.vehicle, 80);
      const status = ['available', 'assigned', 'en_route', 'on_site', 'offline'].includes(req.body.status)
        ? req.body.status
        : 'available';
      const members = Number(req.body.members ?? 0);
      if (!Number.isInteger(members) || members < 0 || members > 100) {
        return res.status(400).json({ error: 'Crew members must be a whole number between 0 and 100.' });
      }
      const shiftName = validate.optionalText(req.body.shiftName, 80) || 'Day shift';
      const shiftStart = validate.optionalText(req.body.shiftStart, 10) || '08:00';
      const shiftEnd = validate.optionalText(req.body.shiftEnd, 10) || '20:00';
      const homeDistrict = validate.optionalText(req.body.homeDistrict, 120);
      const territoryId = validate.optionalText(req.body.territoryId, 80) || null;
      const department = validate.optionalText(req.body.department, 100);
      if (territoryId) {
        const terr = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?')
          .get(territoryId, req.user.organization_id);
        if (!terr) return res.status(400).json({ error: 'Selected territory does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO crews (
          id, name, lead, master_name, specialization, equipment_json, service_districts_json,
          vehicle, status, members, shift_name, shift_start, shift_end, home_district, territory_id, department, updated_at, organization_id, skills_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, name, lead, masterName, specialization, JSON.stringify(equipment), JSON.stringify(serviceDistricts),
        vehicle, status, members, shiftName, shiftStart, shiftEnd, homeDistrict, territoryId, department, now, req.user.organization_id, JSON.stringify(skills)
      );
      writeAudit('crew', id, req.user.id, 'created', { name, vehicle, specialization });
      res.status(201).json(serialize.crew(db.prepare('SELECT * FROM crews WHERE id = ?').get(id)));
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/admin/crews/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM crews WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Crew not found.' });
      const name = req.body.name === undefined ? existing.name : validate.text(req.body.name, 'Crew name', 2, 120);
      const lead = req.body.lead === undefined ? existing.lead : validate.optionalText(req.body.lead, 120);
      const masterName = req.body.masterName === undefined ? (existing.master_name || '') : validate.optionalText(req.body.masterName, 120);
      const specialization = req.body.specialization === undefined
        ? (existing.specialization || 'water_supply')
        : (CREW_SPECIALIZATIONS.has(req.body.specialization) ? req.body.specialization : 'water_supply');
      const equipmentJson = req.body.equipment === undefined
        ? (existing.equipment_json || '[]')
        : JSON.stringify(sanitizeStringArray(req.body.equipment, 25, 80));
      const skillsJson = req.body.skills === undefined ? existing.skills_json : JSON.stringify(sanitizeStringArray(req.body.skills, 25, 80));
      const serviceDistrictsJson = req.body.serviceDistricts === undefined
        ? (existing.service_districts_json || '[]')
        : JSON.stringify(sanitizeStringArray(req.body.serviceDistricts, 40, 120));
      const vehicle = req.body.vehicle === undefined ? existing.vehicle : validate.optionalText(req.body.vehicle, 80);
      const status = req.body.status === undefined ? existing.status : req.body.status;
      if (!['available', 'assigned', 'en_route', 'on_site', 'offline'].includes(status)) {
        return res.status(400).json({ error: 'Crew status is invalid.' });
      }
      const members = req.body.members === undefined ? existing.members : Number(req.body.members);
      if (!Number.isInteger(members) || members < 0 || members > 100) {
        return res.status(400).json({ error: 'Crew members must be a whole number between 0 and 100.' });
      }
      const shiftName = req.body.shiftName === undefined ? (existing.shift_name || 'Day shift') : (validate.optionalText(req.body.shiftName, 80) || 'Day shift');
      const shiftStart = req.body.shiftStart === undefined ? (existing.shift_start || '08:00') : (validate.optionalText(req.body.shiftStart, 10) || '08:00');
      const shiftEnd = req.body.shiftEnd === undefined ? (existing.shift_end || '20:00') : (validate.optionalText(req.body.shiftEnd, 10) || '20:00');
      const homeDistrict = req.body.homeDistrict === undefined ? (existing.home_district || '') : validate.optionalText(req.body.homeDistrict, 120);
      const territoryId = req.body.territoryId === undefined ? (existing.territory_id || null) : (validate.optionalText(req.body.territoryId, 80) || null);
      const department = req.body.department === undefined ? (existing.department || '') : validate.optionalText(req.body.department, 100);
      if (territoryId) {
        const terr = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?')
          .get(territoryId, req.user.organization_id);
        if (!terr) return res.status(400).json({ error: 'Selected territory does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE crews SET name = ?, lead = ?, master_name = ?, specialization = ?,
          equipment_json = ?, service_districts_json = ?, skills_json = ?,
          vehicle = ?, status = ?, members = ?,
          shift_name = ?, shift_start = ?, shift_end = ?, home_district = ?, territory_id = ?, department = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        name, lead, masterName, specialization, equipmentJson, serviceDistrictsJson, skillsJson,
        vehicle, status, members, shiftName, shiftStart, shiftEnd, homeDistrict, territoryId, department, now, existing.id, req.user.organization_id
      );
      writeAudit('crew', existing.id, req.user.id, 'updated', { status, members, specialization });
      res.json(serialize.crew(db.prepare('SELECT * FROM crews WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/admin/users', authenticate, requireAdmin, (req, res) => {
    const rows = db.prepare(`
      SELECT users.*, crews.name AS crew_name,
        (SELECT COUNT(*) FROM sessions WHERE sessions.user_id = users.id AND sessions.expires_at > ?) AS active_sessions
      FROM users LEFT JOIN crews ON crews.id = users.crew_id
      WHERE users.organization_id = ?
      ORDER BY CASE users.role WHEN 'admin' THEN 0 WHEN 'supervisor' THEN 1 WHEN 'dispatcher' THEN 2 WHEN 'crew' THEN 3 ELSE 4 END,
        users.display_name COLLATE NOCASE
      LIMIT 2000
    `).all(new Date().toISOString(), req.user.organization_id);
    res.json(rows.map((row) => ({
      ...serialize.user(row),
      crewName: row.crew_name || '',
      activeSessions: Number(row.active_sessions || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    })));
  });

  app.post('/api/admin/users', authenticate, requireAdmin, (req, res, next) => {
    try {
      const email = validate.text(req.body.email, 'Email', 5, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'A valid email address is required.' });
      }
      const displayName = validate.text(req.body.displayName, 'Name', 2, 120);
      const phone = validate.optionalText(req.body.phone, 40);
      const role = ['crew', 'dispatcher', 'supervisor', 'admin'].includes(req.body.role)
        ? req.body.role
        : 'dispatcher';
      const crewId = role === 'crew' ? validate.optionalText(req.body.crewId, 80) : null;
      const territoryId = validate.optionalText(req.body.territoryId, 80) || null;
      const department = validate.optionalText(req.body.department, 100);
      if (territoryId) {
        const terr = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?')
          .get(territoryId, req.user.organization_id);
        if (!terr) return res.status(400).json({ error: 'Selected territory does not belong to this organization.' });
      }
      if (role === 'crew' && (!crewId || !db.prepare(`
        SELECT id FROM crews WHERE id = ? AND organization_id = ?
      `).get(crewId, req.user.organization_id))) {
        return res.status(400).json({ error: 'Crew accounts must be linked to an existing field crew.' });
      }
      const id = randomUUID();
      const temporaryPassword = `${randomBytes(18).toString('base64url')}!aA2`;
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO users (
          id, email, password_hash, display_name, phone, role, crew_id, territory_id, department,
          account_status, must_change_password, created_at, updated_at, organization_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)
      `).run(
        id, email, hashPassword(temporaryPassword), displayName, phone,
        role, crewId, territoryId, department, now, now, req.user.organization_id
      );
      writeAudit('user', id, req.user.id, 'created', { role, crewId });
      const created = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      res.status(201).json({ user: serialize.user(created), temporaryPassword });
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      next(error);
    }
  });

  app.patch('/api/admin/users/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare(`
      SELECT * FROM users WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'User not found.' });
    const accountStatus = ['active', 'blocked'].includes(req.body.accountStatus)
      ? req.body.accountStatus
      : existing.account_status || 'active';
    if (existing.id === req.user.id && accountStatus === 'blocked') {
      return res.status(409).json({ error: 'You cannot block your own administrator account.' });
    }
    const now = new Date().toISOString();
    const transaction = db.transaction(() => {
      db.prepare('UPDATE users SET account_status = ?, updated_at = ? WHERE id = ?')
        .run(accountStatus, now, existing.id);
      if (accountStatus === 'blocked') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    });
    transaction();
    writeAudit('user', existing.id, req.user.id, accountStatus === 'blocked' ? 'blocked' : 'activated');
    res.json(serialize.user(db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id)));
  });

  app.post('/api/admin/users/:id/reset-password', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare(`
      SELECT * FROM users WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'User not found.' });
    if (existing.id === req.user.id) {
      return res.status(409).json({ error: 'Use the account password screen to change your own password.' });
    }
    const temporaryPassword = `${randomBytes(18).toString('base64url')}!aA2`;
    const now = new Date().toISOString();
    const transaction = db.transaction(() => {
      db.prepare(`
        UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?
      `).run(hashPassword(temporaryPassword), now, existing.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    });
    transaction();
    writeAudit('user', existing.id, req.user.id, 'password_reset');
    res.json({ temporaryPassword });
  });

  // A SQLite image covers the whole deployment. Shared deployments back up from the host CLI.
  app.get('/api/admin/backup', authenticate, requireAdmin, async (req, res, next) => {
    const denied = () => res.status(403).json({
      code: 'HOST_BACKUP_REQUIRED',
      error: 'Database backups for this deployment are available to host operators through the backup CLI.'
    });
    const belongsToRequester = (database) => {
      const organizations = database.prepare('SELECT id FROM organizations LIMIT 2').all();
      return organizations.length === 1 && organizations[0].id === req.user.organization_id;
    };
    if (process.env.AQUAOPS_ALLOW_ADMIN_BACKUP !== 'true' || !belongsToRequester(db)) return denied();

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    let directory;
    try {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-backup-'));
      const tmpPath = path.join(directory, 'backup.sqlite');
      await db.backup(tmpPath);
      const snapshot = new Database(tmpPath);
      try {
        if (!belongsToRequester(snapshot)) return denied();
        // Discard free pages that may contain data from deleted records or tenants.
        snapshot.exec('VACUUM');
      } finally {
        snapshot.close();
      }
      const data = fs.readFileSync(tmpPath);
      writeAudit('workspace', 'backup', req.user.id, 'downloaded', { bytes: data.length });
      res.set({
        'Content-Type': 'application/x-sqlite3',
        'Content-Disposition': `attachment; filename="aquaops-backup-${stamp}.sqlite"`,
        'Content-Length': String(data.length)
      });
      res.send(data);
    } catch (error) {
      next(error);
    } finally {
      if (directory) fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

module.exports = { registerAdminRoutes };
