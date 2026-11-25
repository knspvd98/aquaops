const { randomUUID } = require('node:crypto');
const { DEFAULT_ORGANIZATION } = require('../db');
const { hashPassword, verifyPassword } = require('../security');
const serialize = require('../serializers');
const validate = require('../validation');

function registerAuthRoutes(app, ctx) {
  const { db, authLimiter, authenticate, createSessionForUser, organizationPayload } = ctx;

  app.get('/health', (_req, res) => {
    const migration = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    db.prepare('SELECT 1 AS healthy').get();
    res.json({
      status: 'ok',
      storage: 'sqlite',
      schemaVersion: Number(migration.version || 0),
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString()
    });
  });

  app.get('/api/organizations/:slug', authLimiter, (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const organization = db.prepare(`
      SELECT name, slug, status FROM organizations WHERE slug = ?
    `).get(slug);
    if (!organization || organization.status !== 'active') {
      return res.status(404).json({ error: 'Organization not found.' });
    }
    res.json({ slug: organization.slug, name: organization.name });
  });

  app.post('/api/onboarding/organizations', authLimiter, (req, res, next) => {
    try {
      if (process.env.AQUAOPS_ALLOW_ORG_SIGNUP === 'false') {
        return res.status(403).json({ error: 'New organization sign-up is disabled.' });
      }
      const name = validate.text(req.body.organizationName, 'Organization name', 2, 120);
      const slug = String(req.body.organizationSlug || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{2,48}$/.test(slug)) {
        return res.status(400).json({ error: 'Workspace ID must use 3–49 lowercase letters, numbers, or hyphens.' });
      }
      const displayName = validate.text(req.body.displayName, 'Administrator name', 2, 120);
      const email = validate.text(req.body.email, 'Email', 5, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'A valid email address is required.' });
      }
      const passwordHash = hashPassword(req.body.password);
      const now = new Date().toISOString();
      const organizationId = randomUUID();
      const userId = randomUUID();
      db.transaction(() => {
        db.prepare(`
          INSERT INTO organizations (id, name, slug, status, plan, created_at, updated_at)
          VALUES (?, ?, ?, 'active', 'trial', ?, ?)
        `).run(organizationId, name, slug, now, now);
        db.prepare(`
          INSERT INTO users (
            id, email, password_hash, display_name, phone, role, organization_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '', 'admin', ?, ?, ?)
        `).run(userId, email, passwordHash, displayName, organizationId, now, now);
      })();
      const user = db.prepare(`
        SELECT users.*, organizations.name AS organization_name,
          organizations.slug AS organization_slug, organizations.status AS organization_status,
          organizations.plan AS organization_plan
        FROM users JOIN organizations ON organizations.id = users.organization_id
        WHERE users.id = ?
      `).get(userId);
      const session = createSessionForUser(user);
      res.status(201).json({
        ...session,
        user: serialize.user(user),
        organization: organizationPayload(user)
      });
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'That email or workspace ID is already in use.' });
      }
      next(error);
    }
  });

  app.post('/api/auth/register', authLimiter, (req, res, next) => {
    try {
      if (process.env.AQUAOPS_ALLOW_REGISTRATION === 'false') {
        return res.status(403).json({ error: 'Resident registration is disabled.' });
      }
      const email = validate.text(req.body.email, 'Email', 5, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'A valid email address is required.' });
      }
      const displayName = validate.text(req.body.displayName, 'Name', 2, 120);
      const phone = validate.optionalText(req.body.phone, 40);
      const passwordHash = hashPassword(req.body.password);
      const organizationSlug = String(
        req.body.organizationSlug || process.env.AQUAOPS_DEFAULT_ORG_SLUG || DEFAULT_ORGANIZATION.slug
      ).trim().toLowerCase();
      const organization = db.prepare(`
        SELECT * FROM organizations WHERE slug = ? AND status = 'active'
      `).get(organizationSlug);
      if (!organization) return res.status(404).json({ error: 'Organization not found.' });
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare(`
        INSERT INTO users (
          id, email, password_hash, display_name, phone, role, organization_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'resident', ?, ?, ?)
      `).run(id, email, passwordHash, displayName, phone, organization.id, now, now);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      res.status(201).json({ user: serialize.user(user) });
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      next(error);
    }
  });

  app.post('/api/auth/login', authLimiter, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const row = db.prepare(`
      SELECT users.*, organizations.name AS organization_name,
        organizations.slug AS organization_slug, organizations.status AS organization_status,
        organizations.plan AS organization_plan
      FROM users JOIN organizations ON organizations.id = users.organization_id
      WHERE users.email = ?
    `).get(email);
    const placeholderHash = 'scrypt:00000000000000000000000000000000:' + '00'.repeat(64);
    if (!verifyPassword(password, row?.password_hash || placeholderHash)) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    if ((row.account_status || 'active') !== 'active') {
      return res.status(403).json({ error: 'This account is not active.' });
    }
    if (row.organization_status !== 'active') {
      return res.status(403).json({ error: 'This organization is suspended.' });
    }
    const session = createSessionForUser(row);
    res.json({ ...session, user: serialize.user(row), organization: organizationPayload(row) });
  });

  app.get('/api/auth/me', authenticate, (req, res) => {
    res.json({ user: serialize.user(req.user), organization: organizationPayload(req.user) });
  });

  app.post('/api/auth/logout', authenticate, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionHash);
    res.sendStatus(204);
  });

  app.post('/api/auth/change-password', authenticate, authLimiter, (req, res, next) => {
    try {
      if (!verifyPassword(String(req.body.currentPassword || ''), req.user.password_hash)) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
      const passwordHash = hashPassword(req.body.newPassword);
      const transaction = db.transaction(() => {
        db.prepare(`
          UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?
        `).run(passwordHash, new Date().toISOString(), req.user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(req.user.id, req.sessionHash);
      });
      transaction();
      res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { registerAuthRoutes };
