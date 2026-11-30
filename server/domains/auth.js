const { randomUUID } = require('node:crypto');
const { DEFAULT_ORGANIZATION } = require('../db');
const { normalizeWorkspaceSettings } = require('../lib/context');
const { ensureDefaultCategories } = require('./categories');
const { ensureDefaultProviders } = require('./comm-providers');
const { hashPassword, verifyPassword } = require('../security');
const serialize = require('../serializers');
const validate = require('../validation');

const { version } = require('../package.json');

function registerAuthRoutes(app, ctx, policy) {
  const { db, authLimiter, authenticate, createSessionForUser, organizationPayload } = ctx;

  const configuredSignup = process.env.AQUAOPS_ALLOW_ORG_SIGNUP;
  const signup = policy || (configuredSignup === 'true' ? 'open' : configuredSignup === 'false' ? 'disabled' : 'first');
  const hasUsers = db.prepare('SELECT 1 FROM users LIMIT 1');
  const signupAllowed = () => signup === 'open' || (signup === 'first' && !hasUsers.get());

  app.get('/api/onboarding/status', (_req, res) => res.json({ allowed: signupAllowed() }));

  app.get('/health', (_req, res) => {
    const migration = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    db.prepare('SELECT 1 AS healthy').get();
    res.json({
      status: 'ok',
      storage: 'sqlite',
      apiVersion: 1,
      version,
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
      if (!signupAllowed()) {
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

      // Optional full first-run setup configuration (no code/DB edits needed!)
      const setup = req.body.setup && typeof req.body.setup === 'object' ? req.body.setup : req.body;
      const hasSetupSettings = Boolean(
        setup.city || setup.serviceArea || setup.country || setup.region || setup.timezone ||
        setup.currency || setup.center || setup.latitude !== undefined || setup.defaultLanguage ||
        setup.measurementSystem || setup.servicesEnabled || setup.workingHours || setup.tileUrl
      );
      const initialSettings = hasSetupSettings
        ? normalizeWorkspaceSettings({
            profile: setup.profile || 'custom',
            brandName: setup.brandName || name,
            name: setup.city || setup.serviceArea || name,
            country: setup.country || '',
            region: setup.region || '',
            center: Array.isArray(setup.center)
              ? setup.center
              : [Number(setup.latitude ?? 0), Number(setup.longitude ?? 0)],
            zoom: Number(setup.zoom ?? (setup.center || setup.latitude !== undefined ? 12 : 2)),
            timezone: setup.timezone || 'UTC',
            defaultLanguage: setup.defaultLanguage || 'en',
            currency: setup.currency || 'USD',
            measurementSystem: setup.measurementSystem || 'metric',
            addressFormat: setup.addressFormat || 'international',
            servicesEnabled: setup.servicesEnabled || ['water_supply', 'sewer'],
            workingHours: setup.workingHours,
            tileUrl: setup.tileUrl || setup.mapProvider?.tileUrl || '',
            tileAttribution: setup.tileAttribution || setup.mapProvider?.attribution || '',
            networkUrl: setup.networkUrl || '',
            networkSourceName: setup.networkSourceName || '',
            networkSourceUrl: setup.networkSourceUrl || '',
            savedViews: setup.savedViews || [],
            workflowPolicy: setup.workflowPolicy,
            onboardingCompleted: true,
            isDemo: false
          })
        : null;

      const initialTerritories = Array.isArray(setup.territories) ? setup.territories.slice(0, 25) : [];
      const initialCrews = Array.isArray(setup.crews) ? setup.crews.slice(0, 25) : [];
      const initialCategories = Array.isArray(setup.categories) ? setup.categories.slice(0, 30) : [];
      const enabledChannels = Array.isArray(setup.enabledChannels) ? setup.enabledChannels : null;

      db.transaction(() => {
        if (!signupAllowed()) {
          throw Object.assign(new Error('New organization sign-up is disabled.'), { httpStatus: 403 });
        }
        db.prepare(`
          INSERT INTO organizations (id, name, slug, status, plan, created_at, updated_at)
          VALUES (?, ?, ?, 'active', 'trial', ?, ?)
        `).run(organizationId, name, slug, now, now);
        db.prepare(`
          INSERT INTO users (
            id, email, password_hash, display_name, phone, role, preferred_language, organization_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '', 'admin', ?, ?, ?, ?)
        `).run(userId, email, passwordHash, displayName, '', organizationId, now, now);

        if (initialSettings) {
          db.prepare(`
            INSERT INTO organization_settings (organization_id, config_json, updated_by, updated_at)
            VALUES (?, ?, ?, ?)
          `).run(organizationId, JSON.stringify(initialSettings), userId, now);
        }

        // Initial service territories / branches / cities
        const terrInsert = db.prepare(`
          INSERT OR IGNORE INTO organization_territories (
            id, organization_id, name, code, territory_type, country, region, timezone,
            center_lat, center_lng, zoom, active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `);
        for (const t of initialTerritories) {
          const tName = validate.optionalText(t?.name || t, 120);
          if (!tName) continue;
          const tType = ['branch', 'department', 'dispatch_center', 'city', 'service_territory'].includes(t?.territoryType)
            ? t.territoryType : 'service_territory';
          const lat = Number.isFinite(Number(t?.center?.[0] ?? t?.lat)) ? Number(t?.center?.[0] ?? t?.lat) : (initialSettings?.center?.[0] ?? null);
          const lng = Number.isFinite(Number(t?.center?.[1] ?? t?.lng)) ? Number(t?.center?.[1] ?? t?.lng) : (initialSettings?.center?.[1] ?? null);
          terrInsert.run(
            randomUUID(), organizationId, tName, validate.optionalText(t?.code, 40).toUpperCase(),
            tType, validate.optionalText(t?.country, 80) || initialSettings?.country || '',
            validate.optionalText(t?.region, 120) || initialSettings?.region || '',
            validate.optionalText(t?.timezone, 60) || initialSettings?.timezone || '',
            lat, lng, Number(t?.zoom || initialSettings?.zoom || 13), now, now
          );
        }

        // Initial operational crews if requested during onboarding
        const crewInsert = db.prepare(`
          INSERT INTO crews (
            id, name, lead, specialization, vehicle, status, members, shift_name, shift_start, shift_end,
            home_district, updated_at, organization_id
          ) VALUES (?, ?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of initialCrews) {
          const cName = validate.optionalText(c?.name || c, 120);
          if (!cName) continue;
          const spec = ['water_supply', 'sewer', 'valve_hydrant', 'electrical_pump', 'metering', 'universal'].includes(c?.specialization)
            ? c.specialization : 'universal';
          crewInsert.run(
            randomUUID(), cName, validate.optionalText(c?.lead, 120), spec,
            validate.optionalText(c?.vehicle, 80), Math.max(0, Math.min(100, Number(c?.members ?? 3) || 3)),
            validate.optionalText(c?.shiftName, 80) || 'Day shift',
            initialSettings?.workingHours?.shiftStart || '08:00',
            initialSettings?.workingHours?.shiftEnd || '20:00',
            validate.optionalText(c?.homeDistrict, 120), now, organizationId
          );
        }

        // Initial categories (custom or universal water/wastewater defaults)
        if (initialCategories.length) {
          const catInsert = db.prepare(`
            INSERT INTO organization_categories (
              id, organization_id, service_domain, name_en, name_ru, subcategories_json,
              default_priority, sla_minutes, active, sort_order, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
          `);
          initialCategories.forEach((cat, idx) => {
            const nameEn = validate.optionalText(cat?.nameEn || cat?.name, 100);
            if (!nameEn) return;
            const domain = ['water_supply', 'sewer', 'general'].includes(cat?.serviceDomain) ? cat.serviceDomain : 'water_supply';
            const prio = ['low', 'normal', 'high', 'critical'].includes(cat?.defaultPriority) ? cat.defaultPriority : 'normal';
            const sla = Math.max(15, Math.min(43200, Number(cat?.slaMinutes ?? 240) || 240));
            catInsert.run(
              randomUUID(), organizationId, domain, nameEn,
              validate.optionalText(cat?.nameRu, 100) || nameEn,
              JSON.stringify(Array.isArray(cat?.subcategories) ? cat.subcategories.slice(0, 15) : []),
              prio, sla, idx, now
            );
          });
        } else if (setup.seedDefaultCategories !== false) {
          ensureDefaultCategories(db, organizationId);
        }

        // Communication providers (phone & mobile_app on by default; telegram/email/webhook off unless opted in)
        ensureDefaultProviders(db, organizationId, enabledChannels);
      }).immediate();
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
        organization: organizationPayload(user),
        settings: initialSettings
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
    res.json({
      user: { ...serialize.user(req.user), preferredLanguage: req.user.preferred_language || '' },
      organization: organizationPayload(req.user)
    });
  });

  app.patch('/api/auth/preferences', authenticate, (req, res) => {
    const lang = String(req.body?.preferredLanguage || '').trim().toLowerCase();
    if (lang && !['en', 'ru'].includes(lang)) {
      return res.status(400).json({ error: 'Supported languages are en and ru (or empty to follow organization default).' });
    }
    db.prepare('UPDATE users SET preferred_language = ?, updated_at = ? WHERE id = ?')
      .run(lang, new Date().toISOString(), req.user.id);
    res.json({ preferredLanguage: lang });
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
