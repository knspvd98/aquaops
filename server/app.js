const express = require('express');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { DEFAULT_ORGANIZATION, openDatabase } = require('./db');
const { createSessionToken, hashPassword, hashToken, verifyPassword } = require('./security');
const serialize = require('./serializers');
const validate = require('./validation');

const STAFF_ROLES = new Set(['dispatcher', 'supervisor', 'admin']);
const SESSION_HOURS = 12;
const ATTACHMENT_TYPES = new Map([
  ['image/jpeg', (buffer) => buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff],
  ['image/png', (buffer) => buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/webp', (buffer) => buffer.length > 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP'],
  ['application/pdf', (buffer) => buffer.length > 5 && buffer.subarray(0, 5).toString() === '%PDF-']
]);

function safeDownloadName(value) {
  return path.basename(String(value || 'attachment'))
    .split('')
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 || character === '"' || character === '\\' ? '_' : character;
    })
    .join('')
    .slice(0, 160) || 'attachment';
}

function distanceKilometers(firstLat, firstLng, secondLat, secondLng) {
  if (![firstLat, firstLng, secondLat, secondLng].every(Number.isFinite)) return null;
  const radians = (value) => value * Math.PI / 180;
  const earthRadius = 6371;
  const latDelta = radians(secondLat - firstLat);
  const lngDelta = radians(secondLng - firstLng);
  const a = Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(firstLat)) * Math.cos(radians(secondLat)) * Math.sin(lngDelta / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function optionalHttpsUrl(value, label) {
  const candidate = String(value || '').trim();
  if (!candidate) return '';
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
  const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if ((!localHttp && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error(`${label} must use HTTPS.`);
  }
  return candidate.replace(/\/$/, '');
}

function normalizeWorkspaceSettings(input) {
  const latitude = Number(input.center?.[0] ?? input.latitude);
  const longitude = Number(input.center?.[1] ?? input.longitude);
  const zoom = Number(input.zoom);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('Latitude must be between -90 and 90.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('Longitude must be between -180 and 180.');
  if (!Number.isFinite(zoom) || zoom < 2 || zoom > 20) throw new Error('Map zoom must be between 2 and 20.');
  const networkUrl = optionalHttpsUrl(input.networkUrl, 'Network layer URL');
  const currency = String(input.currency || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must use a three-letter ISO code.');
  return {
    profile: validate.optionalText(input.profile, 40) || 'custom',
    name: validate.text(input.name, 'Service area', 1, 80),
    region: validate.optionalText(input.region, 120),
    center: [latitude, longitude],
    zoom,
    currency,
    networkUrl,
    networkSourceName: validate.optionalText(input.networkSourceName, 120) || (networkUrl ? 'Utility network' : 'No utility network configured'),
    networkSourceUrl: optionalHttpsUrl(input.networkSourceUrl, 'Source documentation URL')
  };
}

function seedCrews(db, organizationId = DEFAULT_ORGANIZATION.id) {
  const count = db.prepare('SELECT COUNT(*) AS count FROM crews WHERE organization_id = ?').get(organizationId).count;
  if (count) return;
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO crews (id, name, lead, vehicle, status, members, updated_at, organization_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const transaction = db.transaction(() => {
    const ids = organizationId === DEFAULT_ORGANIZATION.id
      ? ['crew-north', 'crew-central', 'crew-south']
      : [randomUUID(), randomUUID(), randomUUID()];
    insert.run(ids[0], 'North response', 'Unassigned', 'Unit 12', 'available', 3, now, organizationId);
    insert.run(ids[1], 'Central repair', 'Unassigned', 'Unit 07', 'available', 4, now, organizationId);
    insert.run(ids[2], 'South response', 'Unassigned', 'Unit 18', 'offline', 2, now, organizationId);
  });
  transaction();
}

function allowedOrigins() {
  return new Set(
    (process.env.AQUAOPS_ALLOWED_ORIGINS || 'http://127.0.0.1:5173,null')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  );
}

function createRateLimiter({ windowMs, maximum }) {
  const attempts = new Map();
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = attempts.get(key);
    if (!entry || entry.resetAt <= now) {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > maximum) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ error: 'Too many attempts. Try again later.' });
      return;
    }
    next();
  };
}

function createApp(options = {}) {
  const db = options.db || openDatabase(options.databasePath);
  const app = express();
  const origins = allowedOrigins();
  const attachmentDirectory = path.resolve(
    options.attachmentPath || process.env.AQUAOPS_ATTACHMENT_PATH || path.join(path.dirname(db.name), 'attachments')
  );
  fs.mkdirSync(attachmentDirectory, { recursive: true, mode: 0o700 });
  const attachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 0 },
    fileFilter: (_req, file, callback) => callback(null, ATTACHMENT_TYPES.has(file.mimetype))
  });
  seedCrews(db);

  app.disable('x-powered-by');
  app.set('trust proxy', process.env.AQUAOPS_TRUST_PROXY === 'true' ? 1 : false);
  app.use(express.json({ limit: '128kb', strict: true }));

  app.use((req, res, next) => {
    const incomingRequestId = String(req.get('X-Request-ID') || '');
    req.requestId = /^[A-Za-z0-9._:-]{8,120}$/.test(incomingRequestId) ? incomingRequestId : randomUUID();
    res.set('X-Request-ID', req.requestId);
    const startedAt = Date.now();
    if (process.env.AQUAOPS_LOG_REQUESTS === 'true') {
      res.on('finish', () => console.log(JSON.stringify({
        type: 'http_request', requestId: req.requestId, method: req.method,
        path: req.path, status: res.statusCode, durationMs: Date.now() - startedAt,
        userId: req.user?.id || '', organizationId: req.user?.organization_id || ''
      })));
    }
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY'
    });
    const origin = req.get('Origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Request-ID');
      res.set('Access-Control-Expose-Headers', 'Idempotent-Replay, X-Request-ID');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !origins.has(origin)) return res.sendStatus(403);
      return res.sendStatus(204);
    }
    next();
  });

  function authenticate(req, res, next) {
    const match = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') || '');
    if (!match) return res.status(401).json({ error: 'Authentication required.' });
    const row = db.prepare(`
      SELECT users.*, sessions.expires_at,
        organizations.name AS organization_name,
        organizations.slug AS organization_slug,
        organizations.status AS organization_status,
        organizations.plan AS organization_plan
      FROM sessions JOIN users ON users.id = sessions.user_id
      JOIN organizations ON organizations.id = users.organization_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(hashToken(match[1]), new Date().toISOString());
    if (!row) return res.status(401).json({ error: 'Session is invalid or expired.' });
    if ((row.account_status || 'active') !== 'active') {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
      return res.status(403).json({ error: 'This account is not active.' });
    }
    if (row.organization_status !== 'active') {
      return res.status(403).json({ error: 'This organization is suspended.' });
    }
    req.user = row;
    req.sessionHash = hashToken(match[1]);
    if (row.must_change_password && ![
      '/api/auth/me', '/api/auth/change-password', '/api/auth/logout'
    ].includes(req.path)) {
      return res.status(428).json({ error: 'Password change required before continuing.' });
    }
    next();
  }

  function requireStaff(req, res, next) {
    if (!STAFF_ROLES.has(req.user.role)) return res.status(403).json({ error: 'Staff role required.' });
    next();
  }

  function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrator role required.' });
    next();
  }

  function requireOperationalRole(req, res, next) {
    if (req.user.role === 'resident') return res.status(403).json({ error: 'Operational role required.' });
    next();
  }

  function createSessionForUser(user) {
    const token = createSessionToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3_600_000).toISOString();
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
      VALUES (?, ?, ?, ?)
    `).run(hashToken(token), user.id, expiresAt, now.toISOString());
    return { token, expiresAt };
  }

  function organizationPayload(row) {
    return {
      id: row.organization_id || row.id,
      name: row.organization_name || row.name,
      slug: row.organization_slug || row.slug,
      status: row.organization_status || row.status,
      plan: row.organization_plan || row.plan
    };
  }

  function findAccessibleWorkOrder(user, id) {
    const row = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
    if (!row) return null;
    if (row.organization_id !== user.organization_id) return null;
    if (STAFF_ROLES.has(user.role)) return row;
    if (user.role === 'resident' && row.created_by === user.id) return row;
    if (user.role === 'crew' && row.assigned_crew_id && row.assigned_crew_id === user.crew_id) return row;
    return false;
  }

  function attachmentPayload(row) {
    return {
      id: row.id,
      workOrderId: row.work_order_id,
      name: row.original_name,
      mimeType: row.mime_type,
      size: Number(row.byte_size),
      author: {
        id: row.author_id,
        displayName: row.author_name || 'AquaOps user',
        role: row.author_role || 'resident'
      },
      createdAt: row.created_at
    };
  }

  function writeAudit(entityType, entityId, actorId, action, details = {}) {
    const organizationId = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(actorId)?.organization_id;
    if (!organizationId) return;
    db.prepare(`
      INSERT INTO audit_events (
        id, entity_type, entity_id, actor_id, action, details_json, created_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), entityType, entityId, actorId, action,
      JSON.stringify(details), new Date().toISOString(), organizationId
    );
  }

  function notificationPreferenceColumn(kind) {
    if (kind === 'outage') return 'outage_alerts';
    if (kind === 'message' || kind === 'support') return 'message_alerts';
    return 'report_updates';
  }

  function dispatchPushNotifications(userId, title, body, entityType, entityId) {
    if (process.env.AQUAOPS_PUSH_ENABLED === 'false') return;
    const subscriptions = db.prepare(`
      SELECT id, push_token FROM push_subscriptions WHERE user_id = ? AND provider = 'expo'
    `).all(userId);
    if (!subscriptions.length) return;
    const messages = subscriptions.map((subscription) => ({
      to: subscription.push_token,
      sound: 'default',
      title,
      body,
      data: { entityType, entityId },
      channelId: 'operations'
    }));
    fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(messages)
    }).then((response) => response.ok ? response.json() : null)
      .then((result) => {
        const tickets = Array.isArray(result?.data) ? result.data : [];
        tickets.forEach((ticket, index) => {
          if (ticket?.details?.error === 'DeviceNotRegistered' && subscriptions[index]) {
            db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(subscriptions[index].id);
          }
        });
      }).catch(() => {});
  }

  function notifyUser(userId, kind, title, body, entityType = '', entityId = '', actorId = '') {
    if (!userId || userId === actorId) return;
    const user = db.prepare('SELECT account_status FROM users WHERE id = ?').get(userId);
    if (!user || (user.account_status || 'active') !== 'active') return;
    const preferences = db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?').get(userId);
    const preference = notificationPreferenceColumn(kind);
    if (preferences && !preferences[preference]) return;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO notifications (id, user_id, kind, title, body, entity_type, entity_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), userId, kind,
      String(title).slice(0, 160), String(body).slice(0, 500), entityType, entityId, now
    );
    db.prepare(`
      DELETE FROM notifications WHERE user_id = ? AND id NOT IN (
        SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 500
      )
    `).run(userId, userId);
    dispatchPushNotifications(userId, title, body, entityType, entityId);
  }

  function notifyStaff(kind, title, body, entityType, entityId, actorId) {
    const organizationId = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(actorId)?.organization_id;
    if (!organizationId) return;
    const rows = db.prepare(`
      SELECT id FROM users
      WHERE organization_id = ? AND role IN ('dispatcher', 'supervisor', 'admin')
        AND account_status = 'active'
    `).all(organizationId);
    rows.forEach((user) => notifyUser(user.id, kind, title, body, entityType, entityId, actorId));
  }

  function findAccessibleSupportThread(user, id) {
    const row = db.prepare(`
      SELECT threads.*, residents.display_name AS resident_name,
        residents.email AS resident_email, residents.phone AS resident_phone,
        staff.display_name AS assigned_staff_name
      FROM support_threads AS threads
      JOIN users AS residents ON residents.id = threads.resident_id
      LEFT JOIN users AS staff ON staff.id = threads.assigned_staff_id
      WHERE threads.id = ? AND threads.organization_id = ?
    `).get(id, user.organization_id);
    if (!row) return null;
    if (STAFF_ROLES.has(user.role)) return row;
    if (user.role === 'resident' && row.resident_id === user.id) return row;
    return false;
  }

  function serializeSupportThread(row, viewerId) {
    const last = db.prepare(`
      SELECT messages.id AS last_message_id, messages.author_id AS last_author_id,
        messages.body AS last_message_body, messages.created_at AS last_message_at,
        users.display_name AS last_author_name, users.role AS last_author_role,
        reads.read_at AS last_message_read_at
      FROM support_messages AS messages
      JOIN users ON users.id = messages.author_id
      LEFT JOIN support_message_reads AS reads
        ON reads.message_id = messages.id AND reads.user_id = ?
      WHERE messages.thread_id = ? ORDER BY messages.created_at DESC LIMIT 1
    `).get(viewerId, row.id) || {};
    const unread = db.prepare(`
      SELECT COUNT(*) AS count FROM support_messages AS messages
      WHERE messages.thread_id = ? AND messages.author_id <> ?
        AND NOT EXISTS (
          SELECT 1 FROM support_message_reads
          WHERE message_id = messages.id AND user_id = ?
        )
    `).get(row.id, viewerId, viewerId).count;
    return serialize.supportThread({
      ...row,
      ...last,
      current_user_id: viewerId,
      unread_count: unread
    });
  }

  function recommendCrew(workOrder) {
    const crews = db.prepare(`
      SELECT * FROM crews WHERE organization_id = ? AND status <> 'offline' ORDER BY name
    `).all(workOrder.organization_id);
    const statusPenalty = { available: 0, assigned: 10, en_route: 22, on_site: 35 };
    const candidates = crews.map((crew) => {
      const activeAssignments = db.prepare(`
        SELECT COUNT(*) AS count FROM work_orders
        WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('resolved', 'closed')
      `).get(workOrder.organization_id, crew.id).count;
      const location = db.prepare(`
        SELECT user_locations.latitude, user_locations.longitude, user_locations.recorded_at
        FROM user_locations JOIN users ON users.id = user_locations.user_id
        WHERE users.organization_id = ? AND users.crew_id = ?
        ORDER BY user_locations.recorded_at DESC LIMIT 1
      `).get(workOrder.organization_id, crew.id);
      const distanceKm = location
        ? distanceKilometers(workOrder.latitude, workOrder.longitude, location.latitude, location.longitude)
        : null;
      const staleLocation = location && Date.now() - new Date(location.recorded_at).getTime() > 4 * 3_600_000;
      const score = activeAssignments * 25 + (statusPenalty[crew.status] ?? 50) +
        (distanceKm === null ? 30 : Math.min(distanceKm, 100)) + (staleLocation ? 20 : 0);
      return {
        crew: serialize.crew(crew),
        activeAssignments,
        distanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(1)),
        locationRecordedAt: location?.recorded_at || '',
        score: Number(score.toFixed(1))
      };
    }).sort((a, b) => a.score - b.score || a.crew.name.localeCompare(b.crew.name));
    return { recommended: candidates[0] || null, candidates };
  }

  function assignRecommendedCrew(workOrder, actorId) {
    const recommendation = recommendCrew(workOrder).recommended;
    if (!recommendation) return null;
    const nextStatus = ['new', 'triaged'].includes(workOrder.status) ? 'assigned' : workOrder.status;
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE work_orders SET assigned_crew_id = ?, status = ?, updated_at = ? WHERE id = ?
    `).run(recommendation.crew.id, nextStatus, now, workOrder.id);
    db.prepare(`
      UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END,
        updated_at = ? WHERE id = ? AND organization_id = ?
    `).run(now, recommendation.crew.id, workOrder.organization_id);
    writeAudit('work_order', workOrder.id, actorId, 'auto_assigned', {
      crewId: recommendation.crew.id,
      score: recommendation.score,
      distanceKm: recommendation.distanceKm,
      activeAssignments: recommendation.activeAssignments
    });
    db.prepare(`
      SELECT id FROM users WHERE organization_id = ? AND role = 'crew'
        AND crew_id = ? AND account_status = 'active'
    `).all(workOrder.organization_id, recommendation.crew.id)
      .forEach((user) => notifyUser(
        user.id, 'report', `New assignment ${workOrder.reference}`,
        `${workOrder.category} · ${workOrder.address}`, 'work_order', workOrder.id, actorId
      ));
    return recommendation;
  }

  function recommendDispatcher(workOrder) {
    // Queue ownership is ranked independently from the physical crew so the
    // responsible dispatcher remains stable while field resources can change.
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
        AND users.account_status = 'active' AND users.must_change_password = 0
      ORDER BY users.display_name COLLATE NOCASE
    `).all(workOrder.organization_id);
    const candidates = rows.map((user) => {
      const distanceKm = distanceKilometers(
        workOrder.latitude, workOrder.longitude, user.latitude, user.longitude
      );
      const staleLocation = user.recorded_at && Date.now() - new Date(user.recorded_at).getTime() > 4 * 3_600_000;
      const score = Number(user.active_assignments || 0) * 30 +
        (distanceKm === null ? 12 : Math.min(distanceKm, 50) * .2) +
        (staleLocation ? 6 : 0) + (user.role === 'supervisor' ? 8 : 0);
      return {
        user: { id: user.id, displayName: user.display_name, email: user.email, role: user.role },
        activeAssignments: Number(user.active_assignments || 0),
        distanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(1)),
        locationRecordedAt: user.recorded_at || '',
        score: Number(score.toFixed(1))
      };
    }).sort((first, second) => first.score - second.score || first.user.displayName.localeCompare(second.user.displayName));
    return { recommended: candidates[0] || null, candidates };
  }

  function routeToRecommendedDispatcher(workOrder, actorId) {
    const recommendation = recommendDispatcher(workOrder).recommended;
    if (!recommendation) return null;
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE work_orders SET assigned_dispatcher_id = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(recommendation.user.id, now, workOrder.id, workOrder.organization_id);
    writeAudit('work_order', workOrder.id, actorId, 'dispatcher_auto_routed', {
      dispatcherId: recommendation.user.id,
      score: recommendation.score,
      activeAssignments: recommendation.activeAssignments,
      distanceKm: recommendation.distanceKm
    });
    notifyUser(
      recommendation.user.id, 'report', `Report routed to you: ${workOrder.reference}`,
      `${workOrder.category} · ${workOrder.address}`, 'work_order', workOrder.id, actorId
    );
    return recommendation;
  }

  const authLimiter = createRateLimiter({ windowMs: 15 * 60_000, maximum: 10 });
  const messageLimiter = createRateLimiter({ windowMs: 60_000, maximum: 60 });
  const locationLimiter = createRateLimiter({ windowMs: 60_000, maximum: 120 });

  app.get('/health', (_req, res) => {
    const migration = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    db.prepare('SELECT 1 AS healthy').get();
    res.json({
      status: 'ok', storage: 'sqlite', schemaVersion: Number(migration.version || 0),
      uptimeSeconds: Math.round(process.uptime()), time: new Date().toISOString()
    });
  });

  app.get('/api/organizations/:slug', (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const organization = db.prepare(`
      SELECT id, name, slug, status, plan FROM organizations WHERE slug = ?
    `).get(slug);
    if (!organization || organization.status !== 'active') {
      return res.status(404).json({ error: 'Organization not found.' });
    }
    res.json(organizationPayload(organization));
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
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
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

  app.get('/api/notification-preferences', authenticate, (req, res) => {
    const row = db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?').get(req.user.id);
    res.json({
      outageAlerts: row ? Boolean(row.outage_alerts) : true,
      reportUpdates: row ? Boolean(row.report_updates) : true,
      messageAlerts: row ? Boolean(row.message_alerts) : true,
      updatedAt: row?.updated_at || ''
    });
  });

  app.put('/api/notification-preferences', authenticate, (req, res) => {
    const now = new Date().toISOString();
    const values = {
      outageAlerts: req.body.outageAlerts !== false,
      reportUpdates: req.body.reportUpdates !== false,
      messageAlerts: req.body.messageAlerts !== false
    };
    db.prepare(`
      INSERT INTO notification_preferences (user_id, outage_alerts, report_updates, message_alerts, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET outage_alerts = excluded.outage_alerts,
        report_updates = excluded.report_updates, message_alerts = excluded.message_alerts,
        updated_at = excluded.updated_at
    `).run(req.user.id, Number(values.outageAlerts), Number(values.reportUpdates), Number(values.messageAlerts), now);
    res.json({ ...values, updatedAt: now });
  });

  app.put('/api/push-subscriptions', authenticate, (req, res) => {
    const pushToken = String(req.body.pushToken || '').trim();
    if (!/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$/.test(pushToken)) {
      return res.status(400).json({ error: 'A valid Expo push token is required.' });
    }
    const platform = ['ios', 'android'].includes(req.body.platform) ? req.body.platform : '';
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO push_subscriptions (
        id, organization_id, user_id, provider, push_token, platform, created_at, updated_at
      ) VALUES (?, ?, ?, 'expo', ?, ?, ?, ?)
      ON CONFLICT(push_token) DO UPDATE SET organization_id = excluded.organization_id,
        user_id = excluded.user_id, platform = excluded.platform, updated_at = excluded.updated_at
    `).run(randomUUID(), req.user.organization_id, req.user.id, pushToken, platform, now, now);
    res.json({ registered: true, updatedAt: now });
  });

  app.delete('/api/push-subscriptions', authenticate, (req, res) => {
    const pushToken = String(req.body.pushToken || '').trim();
    if (pushToken) {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND push_token = ?')
        .run(req.user.id, pushToken);
    } else {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(req.user.id);
    }
    res.sendStatus(204);
  });

  app.get('/api/notifications', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(req.user.id);
    res.json(rows.map((row) => ({
      id: row.id, kind: row.kind, title: row.title, body: row.body,
      entityType: row.entity_type, entityId: row.entity_id,
      read: Boolean(row.read_at), readAt: row.read_at || '', createdAt: row.created_at
    })));
  });

  app.post('/api/notifications/:id/read', authenticate, (req, res) => {
    const result = db.prepare(`
      UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?
    `).run(new Date().toISOString(), req.params.id, req.user.id);
    if (!result.changes) return res.status(404).json({ error: 'Notification not found.' });
    res.sendStatus(204);
  });

  app.post('/api/notifications/read-all', authenticate, (req, res) => {
    db.prepare(`UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ?`)
      .run(new Date().toISOString(), req.user.id);
    res.sendStatus(204);
  });

  app.get('/api/workspace-settings', authenticate, (req, res) => {
    const row = db.prepare(`
      SELECT * FROM organization_settings WHERE organization_id = ?
    `).get(req.user.organization_id);
    if (!row) return res.json(null);
    res.json({ ...JSON.parse(row.config_json), updatedAt: row.updated_at });
  });

  app.put('/api/admin/workspace-settings', authenticate, requireAdmin, (req, res, next) => {
    try {
      const settings = normalizeWorkspaceSettings(req.body);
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
      if (/required|must be|between/i.test(error.message)) return res.status(400).json({ error: error.message });
      next(error);
    }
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

  require('./gis/routes').registerAddressRoutes(app, db, authenticate, requireStaff);
  require('./incidents/routes').registerIncidents(app, db, authenticate, requireStaff, writeAudit);
  require('./report-log').registerReportLog(app, db, authenticate, requireStaff, writeAudit);

  app.get('/api/crews', authenticate, (req, res) => {
    if (req.user.role === 'resident') return res.json([]);
    const rows = db.prepare('SELECT * FROM crews WHERE organization_id = ? ORDER BY name')
      .all(req.user.organization_id);
    res.json(rows.map(serialize.crew));
  });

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
          SUM(CASE WHEN balance_cents > 0 THEN balance_cents ELSE 0 END) AS outstanding_cents
        FROM service_accounts WHERE organization_id = ?
      `).get(req.user.organization_id);
      res.json({
        items: rows.map(serialize.serviceAccount),
        total: Number(total), page, pageSize,
        hasMore: page * pageSize < Number(total),
        summary: {
          total: Number(summary.total || 0),
          active: Number(summary.active || 0),
          pastDue: Number(summary.past_due || 0),
          disconnected: Number(summary.disconnected || 0),
          outstandingCents: Number(summary.outstanding_cents || 0)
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
    res.json({ ...serialize.serviceAccount(row), recentReports });
  });

  app.post('/api/admin/service-accounts', authenticate, requireAdmin, (req, res, next) => {
    try {
      const item = validate.serviceAccount(req.body);
      if (item.contactUserId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ? AND role = 'resident'
      `).get(item.contactUserId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked customer login does not belong to this organization.' });
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO service_accounts (
          id, organization_id, account_number, customer_name, customer_type, status,
          service_address, district, phone, email, contact_user_id, balance_cents,
          meter_serial, meter_reading, last_read_at, latitude, longitude,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.accountNumber, item.customerName,
        item.customerType, item.status, item.serviceAddress, item.district, item.phone,
        item.email, item.contactUserId, item.balanceCents, item.meterSerial,
        item.meterReading, item.lastReadAt, item.latitude, item.longitude,
        req.user.id, now, now
      );
      writeAudit('service_account', id, req.user.id, 'created', { accountNumber: item.accountNumber });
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
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE service_accounts SET account_number = ?, customer_name = ?, customer_type = ?,
          status = ?, service_address = ?, district = ?, phone = ?, email = ?,
          contact_user_id = ?, balance_cents = ?, meter_serial = ?, meter_reading = ?,
          last_read_at = ?, latitude = ?, longitude = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.accountNumber, item.customerName, item.customerType, item.status,
        item.serviceAddress, item.district, item.phone, item.email, item.contactUserId,
        item.balanceCents, item.meterSerial, item.meterReading, item.lastReadAt,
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

  app.post('/api/admin/crews', authenticate, requireAdmin, (req, res, next) => {
    try {
      const id = randomUUID();
      const name = validate.text(req.body.name, 'Crew name', 2, 120);
      const lead = validate.optionalText(req.body.lead, 120);
      const vehicle = validate.optionalText(req.body.vehicle, 80);
      const status = ['available', 'assigned', 'en_route', 'on_site', 'offline'].includes(req.body.status)
        ? req.body.status
        : 'available';
      const members = Number(req.body.members ?? 0);
      if (!Number.isInteger(members) || members < 0 || members > 100) {
        return res.status(400).json({ error: 'Crew members must be a whole number between 0 and 100.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO crews (id, name, lead, vehicle, status, members, updated_at, organization_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, name, lead, vehicle, status, members, now, req.user.organization_id);
      writeAudit('crew', id, req.user.id, 'created', { name, vehicle });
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
      const vehicle = req.body.vehicle === undefined ? existing.vehicle : validate.optionalText(req.body.vehicle, 80);
      const status = req.body.status === undefined ? existing.status : req.body.status;
      if (!['available', 'assigned', 'en_route', 'on_site', 'offline'].includes(status)) {
        return res.status(400).json({ error: 'Crew status is invalid.' });
      }
      const members = req.body.members === undefined ? existing.members : Number(req.body.members);
      if (!Number.isInteger(members) || members < 0 || members > 100) {
        return res.status(400).json({ error: 'Crew members must be a whole number between 0 and 100.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE crews SET name = ?, lead = ?, vehicle = ?, status = ?, members = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(name, lead, vehicle, status, members, now, existing.id, req.user.organization_id);
      writeAudit('crew', existing.id, req.user.id, 'updated', { status, members });
      res.json(serialize.crew(db.prepare('SELECT * FROM crews WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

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
        previousStatus: existing.status, status: item.status,
        previousCondition: existing.condition, condition: item.condition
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
        id, assetId: asset.id, eventType: item.eventType, summary: item.summary,
        details: item.details, performedAt: item.performedAt,
        author: { id: req.user.id, displayName: req.user.display_name, role: req.user.role },
        createdAt: now
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/analytics', authenticate, requireStaff, (req, res) => {
    const allowedDays = new Set([1, 7, 30, 90]);
    const requestedDays = Number(req.query.days);
    const days = allowedDays.has(requestedDays) ? requestedDays : 30;
    const now = new Date();
    const from = new Date(now.getTime() - days * 86_400_000);
    const fromIso = from.toISOString();
    const nowIso = now.toISOString();
    const slaTargets = { critical: 60, high: 240, normal: 1440, low: 2880 };
    const allOrders = db.prepare(`
      SELECT work_orders.*,
        (SELECT MIN(created_at) FROM audit_events
          WHERE entity_type = 'work_order' AND entity_id = work_orders.id
            AND organization_id = work_orders.organization_id
            AND action IN ('updated', 'auto_assigned')) AS first_response_at
      FROM work_orders
      WHERE work_orders.organization_id = ?
    `).all(req.user.organization_id);
    const periodOrders = allOrders.filter((item) => item.created_at >= fromIso && item.created_at <= nowIso);
    const resolvedInPeriod = allOrders.filter((item) =>
      ['resolved', 'closed'].includes(item.status) && item.updated_at >= fromIso && item.updated_at <= nowIso
    );
    const backlog = allOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
    const responseMinutes = periodOrders
      .filter((item) => item.first_response_at)
      .map((item) => (new Date(item.first_response_at) - new Date(item.created_at)) / 60_000)
      .filter((value) => Number.isFinite(value) && value >= 0);
    const resolutionMinutes = resolvedInPeriod
      .map((item) => (new Date(item.updated_at) - new Date(item.created_at)) / 60_000)
      .filter((value) => Number.isFinite(value) && value >= 0);
    const resolvedCohort = periodOrders.filter((item) => ['resolved', 'closed'].includes(item.status));
    const resolvedWithinSla = resolvedCohort.filter((item) => {
      const elapsed = (new Date(item.updated_at) - new Date(item.created_at)) / 60_000;
      return elapsed <= slaTargets[item.priority];
    }).length;

    const dailyMap = new Map();
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const date = new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
      dailyMap.set(date, { date, received: 0, resolved: 0 });
    }
    periodOrders.forEach((item) => {
      const bucket = dailyMap.get(item.created_at.slice(0, 10));
      if (bucket) bucket.received += 1;
    });
    resolvedInPeriod.forEach((item) => {
      const bucket = dailyMap.get(item.updated_at.slice(0, 10));
      if (bucket) bucket.resolved += 1;
    });

    const priorities = ['critical', 'high', 'normal', 'low'].map((priority) => {
      const cohort = periodOrders.filter((item) => item.priority === priority);
      const completed = cohort.filter((item) => ['resolved', 'closed'].includes(item.status));
      const within = completed.filter((item) =>
        (new Date(item.updated_at) - new Date(item.created_at)) / 60_000 <= slaTargets[priority]
      ).length;
      const openBreaches = backlog.filter((item) =>
        item.priority === priority && (now - new Date(item.created_at)) / 60_000 > slaTargets[priority]
      ).length;
      return {
        priority,
        targetMinutes: slaTargets[priority],
        received: cohort.length,
        completed: completed.length,
        completedWithinTarget: within,
        openBreaches,
        compliance: completed.length ? Math.round(within / completed.length * 100) : null
      };
    });

    const categoryCounts = new Map();
    periodOrders.forEach((item) => categoryCounts.set(item.category, (categoryCounts.get(item.category) || 0) + 1));
    const crewWorkload = db.prepare(`
      SELECT id, name, status FROM crews WHERE organization_id = ? ORDER BY name
    `).all(req.user.organization_id).map((crew) => ({
      id: crew.id,
      name: crew.name,
      status: crew.status,
      active: backlog.filter((item) => item.assigned_crew_id === crew.id).length,
      resolved: resolvedInPeriod.filter((item) => item.assigned_crew_id === crew.id).length
    }));

    res.json({
      range: { days, from: fromIso, to: nowIso },
      summary: {
        received: periodOrders.length,
        resolved: resolvedInPeriod.length,
        backlog: backlog.length,
        unassigned: backlog.filter((item) => !item.assigned_crew_id).length,
        medianResponseMinutes: median(responseMinutes),
        medianResolutionMinutes: median(resolutionMinutes),
        slaCompliance: resolvedCohort.length ? Math.round(resolvedWithinSla / resolvedCohort.length * 100) : null
      },
      daily: [...dailyMap.values()],
      priorities,
      categories: [...categoryCounts.entries()]
        .map(([category, count]) => ({ category, count }))
        .sort((first, second) => second.count - first.count),
      crewWorkload
    });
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
          id, email, password_hash, display_name, phone, role, crew_id,
          account_status, must_change_password, created_at, updated_at, organization_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)
      `).run(
        id, email, hashPassword(temporaryPassword), displayName, phone,
        role, crewId, now, now, req.user.organization_id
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

  app.get('/api/support/threads', authenticate, (req, res) => {
    if (req.user.role === 'crew') {
      return res.status(403).json({ error: 'Support conversations are available to residents and staff.' });
    }
    const baseQuery = `
      SELECT threads.*, residents.display_name AS resident_name,
        residents.email AS resident_email, residents.phone AS resident_phone,
        staff.display_name AS assigned_staff_name
      FROM support_threads AS threads
      JOIN users AS residents ON residents.id = threads.resident_id
      LEFT JOIN users AS staff ON staff.id = threads.assigned_staff_id
    `;
    const rows = req.user.role === 'resident'
      ? db.prepare(`${baseQuery} WHERE threads.resident_id = ? AND threads.organization_id = ? ORDER BY threads.updated_at DESC`)
        .all(req.user.id, req.user.organization_id)
      : db.prepare(`${baseQuery} WHERE threads.organization_id = ? ORDER BY CASE threads.status WHEN 'open' THEN 0 ELSE 1 END, threads.updated_at DESC LIMIT 500`)
        .all(req.user.organization_id);
    res.json(rows.map((row) => serializeSupportThread(row, req.user.id)));
  });

  app.post('/api/support/threads', authenticate, (req, res) => {
    if (req.user.role !== 'resident') {
      return res.status(403).json({ error: 'Only residents can start a support conversation.' });
    }
    let row = db.prepare(`
      SELECT * FROM support_threads WHERE resident_id = ? AND organization_id = ?
    `).get(req.user.id, req.user.organization_id);
    if (!row) {
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO support_threads (
          id, resident_id, status, created_at, updated_at, organization_id
        ) VALUES (?, ?, 'open', ?, ?, ?)
      `).run(id, req.user.id, now, now, req.user.organization_id);
      writeAudit('support_thread', id, req.user.id, 'created');
      row = db.prepare('SELECT * FROM support_threads WHERE id = ?').get(id);
      res.status(201);
    }
    const hydrated = {
      ...row,
      resident_name: req.user.display_name,
      resident_email: req.user.email,
      resident_phone: req.user.phone,
      assigned_staff_name: ''
    };
    res.json(serializeSupportThread(hydrated, req.user.id));
  });

  app.get('/api/support/threads/:id/messages', authenticate, (req, res) => {
    const thread = findAccessibleSupportThread(req.user, req.params.id);
    if (thread === null) return res.status(404).json({ error: 'Support conversation not found.' });
    if (thread === false) return res.status(403).json({ error: 'You cannot access this support conversation.' });
    const rows = db.prepare(`
      SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
        reads.read_at, CASE WHEN messages.author_id = ? THEN 1 ELSE 0 END AS is_own
      FROM support_messages AS messages
      JOIN users ON users.id = messages.author_id
      LEFT JOIN support_message_reads AS reads
        ON reads.message_id = messages.id AND reads.user_id = ?
      WHERE messages.thread_id = ? ORDER BY messages.created_at ASC LIMIT 1000
    `).all(req.user.id, req.user.id, thread.id);
    res.json(rows.map(serialize.supportMessage));
  });

  app.post('/api/support/threads/:id/messages', authenticate, messageLimiter, (req, res, next) => {
    try {
      const thread = findAccessibleSupportThread(req.user, req.params.id);
      if (thread === null) return res.status(404).json({ error: 'Support conversation not found.' });
      if (thread === false) return res.status(403).json({ error: 'You cannot access this support conversation.' });
      if (req.user.role === 'crew') return res.status(403).json({ error: 'Crew accounts cannot use resident support.' });
      const body = validate.message(req.body).body;
      const id = randomUUID();
      const now = new Date().toISOString();
      const assignedStaffId = STAFF_ROLES.has(req.user.role)
        ? (thread.assigned_staff_id || req.user.id)
        : thread.assigned_staff_id;
      const transaction = db.transaction(() => {
        db.prepare(`
          INSERT INTO support_messages (id, thread_id, author_id, body, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(id, thread.id, req.user.id, body, now);
        db.prepare(`
          UPDATE support_threads SET status = 'open', assigned_staff_id = ?, updated_at = ? WHERE id = ?
        `).run(assignedStaffId, now, thread.id);
      });
      transaction();
      writeAudit('support_thread', thread.id, req.user.id, 'message_sent');
      const supportTargets = new Set([thread.resident_id]);
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ?
          AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
      `).all(req.user.organization_id).forEach((user) => supportTargets.add(user.id));
      supportTargets.forEach((userId) => notifyUser(
        userId, 'support', 'General support message',
        `${req.user.display_name}: ${body}`, 'support_thread', thread.id, req.user.id
      ));
      const row = db.prepare(`
        SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
          NULL AS read_at, 1 AS is_own
        FROM support_messages AS messages JOIN users ON users.id = messages.author_id
        WHERE messages.id = ?
      `).get(id);
      res.status(201).json(serialize.supportMessage(row));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/support/threads/:id/messages/read', authenticate, (req, res) => {
    const thread = findAccessibleSupportThread(req.user, req.params.id);
    if (thread === null) return res.status(404).json({ error: 'Support conversation not found.' });
    if (thread === false) return res.status(403).json({ error: 'You cannot access this support conversation.' });
    const unread = db.prepare(`
      SELECT id FROM support_messages WHERE thread_id = ? AND author_id <> ?
    `).all(thread.id, req.user.id);
    const insert = db.prepare(`
      INSERT OR IGNORE INTO support_message_reads (message_id, user_id, read_at) VALUES (?, ?, ?)
    `);
    const now = new Date().toISOString();
    db.transaction(() => unread.forEach((message) => insert.run(message.id, req.user.id, now)))();
    res.sendStatus(204);
  });

  app.patch('/api/support/threads/:id', authenticate, requireStaff, (req, res) => {
    const thread = findAccessibleSupportThread(req.user, req.params.id);
    if (thread === null) return res.status(404).json({ error: 'Support conversation not found.' });
    const status = req.body.status === 'closed' ? 'closed' : req.body.status === 'open' ? 'open' : thread.status;
    const assignedStaffId = req.body.assignedToMe === true ? req.user.id : thread.assigned_staff_id;
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE support_threads SET status = ?, assigned_staff_id = ?, updated_at = ? WHERE id = ?
    `).run(status, assignedStaffId, now, thread.id);
    writeAudit('support_thread', thread.id, req.user.id, status === thread.status ? 'assigned' : status);
    const updated = findAccessibleSupportThread(req.user, thread.id);
    res.json(serializeSupportThread(updated, req.user.id));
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
    db.prepare('DELETE FROM user_locations WHERE recorded_at < ?').run(cutoff);
    const rows = db.prepare(`
      SELECT user_locations.*, users.display_name, users.role, users.crew_id,
        crews.name AS crew_name, crews.status AS crew_status,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = users.organization_id
            AND work_orders.assigned_crew_id = users.crew_id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS active_assignments
      FROM user_locations
      JOIN users ON users.id = user_locations.user_id
      LEFT JOIN crews ON crews.id = users.crew_id
      WHERE users.organization_id = ? AND users.role <> 'resident'
        AND user_locations.recorded_at >= ?
      ORDER BY user_locations.recorded_at DESC
    `).all(req.user.organization_id, cutoff);
    res.json(rows.map(serialize.operationalLocation));
  });

  app.get('/api/work-orders', authenticate, (req, res) => {
    let rows;
    if (req.user.role === 'resident') {
      rows = db.prepare(`
        SELECT work_orders.*,
          (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = work_orders.id) AS attachment_count
        FROM work_orders WHERE organization_id = ? AND created_by = ? ORDER BY created_at DESC
      `).all(req.user.organization_id, req.user.id);
    } else if (req.user.role === 'crew') {
      rows = db.prepare(`
        SELECT work_orders.*,
          (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = work_orders.id) AS attachment_count
        FROM work_orders
        WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('closed')
        ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 ELSE 3 END, created_at
      `).all(req.user.organization_id, req.user.crew_id || '');
    } else {
      rows = db.prepare(`
        SELECT work_orders.*,
          (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = work_orders.id) AS attachment_count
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
          return res.json(serialize.workOrder(replay));
        }
      }
      const item = validate.workOrder(req.body);
      item.reference = `WO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
      if (req.user.role === 'resident') {
        item.status = 'new';
        item.priority = 'normal';
        item.assignedCrewId = null;
        item.assignedDispatcherId = null;
        item.assetId = null;
        item.source = 'mobile';
        item.reporterName = req.user.display_name;
        item.reporterPhone = req.user.phone;
      } else if (req.user.role === 'crew') {
        return res.status(403).json({ error: 'Crew accounts cannot create dispatcher work orders.' });
      }
      if (item.assignedCrewId && !db.prepare(`
        SELECT id FROM crews WHERE id = ? AND organization_id = ?
      `).get(item.assignedCrewId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
      }
      if (item.assetId && !db.prepare(`
        SELECT id FROM network_assets WHERE id = ? AND organization_id = ?
      `).get(item.assetId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked asset does not belong to this organization.' });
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
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare(`
        INSERT INTO work_orders (
          id, reference, category, description, address, reporter_name, reporter_phone,
          priority, status, assigned_crew_id, source, latitude, longitude, created_by,
          created_at, updated_at, organization_id, asset_id, assigned_dispatcher_id,
          client_request_id, service_account_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, item.reference, item.category, item.description, item.address,
        item.reporterName, item.reporterPhone, item.priority, item.status,
        item.assignedCrewId, item.source, item.latitude, item.longitude,
        req.user.id, now, now, req.user.organization_id, item.assetId,
        item.assignedDispatcherId, clientRequestId || null, item.serviceAccountId
      );
      writeAudit('work_order', id, req.user.id, 'created', { source: item.source, priority: item.priority });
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
      res.status(201).json(serialize.workOrder(created));
    } catch (error) {
      if (clientRequestId && String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        const replay = db.prepare(`
          SELECT * FROM work_orders
          WHERE organization_id = ? AND created_by = ? AND client_request_id = ?
        `).get(req.user.organization_id, req.user.id, clientRequestId);
        if (replay) {
          res.set('Idempotent-Replay', 'true');
          return res.json(serialize.workOrder(replay));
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

  app.post('/api/work-orders/:id/auto-assign', authenticate, requireStaff, (req, res) => {
    const workOrder = db.prepare(`
      SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
    if (['resolved', 'closed'].includes(workOrder.status)) {
      return res.status(409).json({ error: 'Closed work orders cannot be assigned.' });
    }
    const recommendation = assignRecommendedCrew(workOrder, req.user.id);
    if (!recommendation) return res.status(409).json({ error: 'No available field crew was found.' });
    res.json({
      workOrder: serialize.workOrder(db.prepare('SELECT * FROM work_orders WHERE id = ?').get(workOrder.id)),
      recommendation
    });
  });

  app.post('/api/work-orders/:id/assign-crew', authenticate, requireStaff, (req, res, next) => {
    try {
      const workOrder = db.prepare(`
        SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
      if (['resolved', 'closed'].includes(workOrder.status)) {
        return res.status(409).json({ error: 'Closed work orders cannot be dispatched.' });
      }
      const crewId = validate.text(req.body.crewId, 'Crew', 2, 80);
      const crew = db.prepare(`
        SELECT * FROM crews WHERE id = ? AND organization_id = ?
      `).get(crewId, req.user.organization_id);
      if (!crew) return res.status(404).json({ error: 'Field crew not found.' });
      if (crew.status === 'offline') {
        return res.status(409).json({ error: 'An offline crew cannot receive a new assignment.' });
      }
      const previousCrewId = workOrder.assigned_crew_id;
      const nextStatus = ['new', 'triaged'].includes(workOrder.status) ? 'assigned' : workOrder.status;
      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(`
          UPDATE work_orders SET assigned_crew_id = ?, status = ?, updated_at = ?
          WHERE id = ? AND organization_id = ?
        `).run(crew.id, nextStatus, now, workOrder.id, req.user.organization_id);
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
          if (!remaining) db.prepare(`
            UPDATE crews SET status = CASE WHEN status = 'offline' THEN status ELSE 'available' END,
              updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(now, previousCrewId, req.user.organization_id);
        }
      })();
      writeAudit('work_order', workOrder.id, req.user.id, 'crew_dispatched', {
        previousCrewId, crewId: crew.id, source: 'dispatch_board'
      });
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
      res.json(serialize.workOrder(db.prepare('SELECT * FROM work_orders WHERE id = ?').get(workOrder.id)));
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

  app.post('/api/work-orders/:id/auto-route', authenticate, requireStaff, (req, res) => {
    const workOrder = db.prepare(`
      SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!workOrder) return res.status(404).json({ error: 'Work order not found.' });
    if (['resolved', 'closed'].includes(workOrder.status)) {
      return res.status(409).json({ error: 'Closed work orders cannot be routed.' });
    }
    const recommendation = routeToRecommendedDispatcher(workOrder, req.user.id);
    if (!recommendation) return res.status(409).json({ error: 'No eligible dispatcher is currently available.' });
    res.json({
      workOrder: serialize.workOrder(db.prepare('SELECT * FROM work_orders WHERE id = ?').get(workOrder.id)),
      recommendation
    });
  });

  app.patch('/api/work-orders/:id', authenticate, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM work_orders WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Work order not found.' });
      if (req.user.role === 'resident') {
        if (existing.created_by !== req.user.id || existing.status !== 'new') {
          return res.status(403).json({ error: 'This work order can no longer be edited.' });
        }
      }
      if (req.user.role === 'crew' && existing.assigned_crew_id !== req.user.crew_id) {
        return res.status(403).json({ error: 'Work order is assigned to another crew.' });
      }

      const updateInput = req.user.role === 'crew'
        ? { ...serialize.workOrder(existing), status: req.body.status }
        : { ...serialize.workOrder(existing), ...req.body };
      const merged = validate.workOrder(updateInput);
      if (merged.assignedCrewId && !db.prepare(`
        SELECT id FROM crews WHERE id = ? AND organization_id = ?
      `).get(merged.assignedCrewId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Assigned crew does not belong to this organization.' });
      }
      if (merged.assetId && !db.prepare(`
        SELECT id FROM network_assets WHERE id = ? AND organization_id = ?
      `).get(merged.assetId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked asset does not belong to this organization.' });
      }
      if (merged.serviceAccountId && !db.prepare(`
        SELECT id FROM service_accounts WHERE id = ? AND organization_id = ?
      `).get(merged.serviceAccountId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Linked service account does not belong to this organization.' });
      }
      if (merged.assignedDispatcherId && !db.prepare(`
        SELECT id FROM users WHERE id = ? AND organization_id = ?
          AND role IN ('dispatcher', 'supervisor') AND account_status = 'active'
      `).get(merged.assignedDispatcherId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Responsible dispatcher does not belong to this organization.' });
      }
      if (req.user.role === 'resident') {
        merged.status = existing.status;
        merged.priority = existing.priority;
        merged.assignedCrewId = existing.assigned_crew_id;
        merged.assetId = existing.asset_id;
        merged.serviceAccountId = existing.service_account_id;
        merged.assignedDispatcherId = existing.assigned_dispatcher_id;
      }
      if (req.user.role === 'crew') {
        const allowedTransitions = { assigned: 'en_route', en_route: 'on_site', on_site: 'resolved' };
        if (allowedTransitions[existing.status] !== merged.status) {
          return res.status(403).json({ error: 'Crew status changes must follow the assigned → en route → on site → resolved workflow.' });
        }
        merged.priority = existing.priority;
        merged.assignedCrewId = existing.assigned_crew_id;
        merged.assetId = existing.asset_id;
        merged.serviceAccountId = existing.service_account_id;
        merged.assignedDispatcherId = existing.assigned_dispatcher_id;
      }
      const expected = req.body.expectedRevision;
      if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1)) {
        return res.status(400).json({error:'Invalid work order revision.'});
      }
      const now = new Date().toISOString();
      const update = db.prepare(`
        UPDATE work_orders SET category = ?, description = ?, address = ?, reporter_name = ?,
          reporter_phone = ?, priority = ?, status = ?, assigned_crew_id = ?, source = ?,
          latitude = ?, longitude = ?, asset_id = ?, service_account_id = ?,
          assigned_dispatcher_id = ?, updated_at = ? WHERE id = ? AND revision = ?
      `).run(
        merged.category, merged.description, merged.address, merged.reporterName,
        merged.reporterPhone, merged.priority, merged.status, merged.assignedCrewId,
        merged.source, merged.latitude, merged.longitude, merged.assetId,
        merged.serviceAccountId, merged.assignedDispatcherId, now, existing.id, expected ?? existing.revision
      );
      if (update.changes !== 1) {
        return res.status(409).json({error:'Another operator updated this order. Your edits are still in the form. Reopen the latest record before saving.'});
      }
      if (merged.assignedCrewId && !['resolved', 'closed'].includes(merged.status)) {
        db.prepare(`
          UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END,
            updated_at = ? WHERE id = ? AND organization_id = ?
        `).run(now, merged.assignedCrewId, req.user.organization_id);
      }
      if (merged.assignedCrewId && ['resolved', 'closed'].includes(merged.status)) {
        const remaining = db.prepare(`
          SELECT COUNT(*) AS count FROM work_orders
          WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('resolved', 'closed')
        `).get(req.user.organization_id, merged.assignedCrewId).count;
        if (!remaining) db.prepare(`
          UPDATE crews SET status = 'available', updated_at = ? WHERE id = ? AND organization_id = ?
        `).run(now, merged.assignedCrewId, req.user.organization_id);
      }
      writeAudit('work_order', existing.id, req.user.id, 'updated', {
        previousStatus: existing.status,
        status: merged.status,
        previousCrewId: existing.assigned_crew_id,
        crewId: merged.assignedCrewId,
        previousDispatcherId: existing.assigned_dispatcher_id,
        dispatcherId: merged.assignedDispatcherId
      });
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
      res.json(serialize.workOrder(db.prepare('SELECT * FROM work_orders WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/work-orders/:id/attachments', authenticate, (req, res) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access these attachments.' });
    const rows = db.prepare(`
      SELECT attachments.*, users.display_name AS author_name, users.role AS author_role
      FROM work_order_attachments AS attachments
      JOIN users ON users.id = attachments.author_id
      WHERE attachments.work_order_id = ? ORDER BY attachments.created_at ASC
    `).all(workOrder.id);
    res.json(rows.map(attachmentPayload));
  });

  app.post('/api/work-orders/:id/attachments', authenticate, attachmentUpload.single('file'), (req, res, next) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot add an attachment to this work order.' });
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
      db.prepare(`
        INSERT INTO work_order_attachments (
          id, work_order_id, author_id, original_name, stored_name, mime_type, byte_size, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, workOrder.id, req.user.id, originalName, storedName, req.file.mimetype, req.file.size, createdAt);
      writeAudit('work_order', workOrder.id, req.user.id, 'attachment_added', {
        attachmentId: id, mimeType: req.file.mimetype, size: req.file.size
      });
      const row = db.prepare(`
        SELECT attachments.*, users.display_name AS author_name, users.role AS author_role
        FROM work_order_attachments AS attachments JOIN users ON users.id = attachments.author_id
        WHERE attachments.id = ?
      `).get(id);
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
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access this attachment.' });
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    const filename = safeDownloadName(row.original_name);
    const source = path.join(attachmentDirectory, row.stored_name);
    if (!fs.existsSync(source)) return res.status(410).json({ error: 'Attachment content is no longer available.' });
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': row.mime_type,
      'Content-Length': String(row.byte_size),
      'Content-Disposition': `inline; filename="attachment"; filename*=UTF-8''${encodeURIComponent(filename)}`
    });
    res.sendFile(source);
  });

  app.delete('/api/attachments/:id', authenticate, (req, res) => {
    const row = db.prepare('SELECT * FROM work_order_attachments WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Attachment not found.' });
    const workOrder = findAccessibleWorkOrder(req.user, row.work_order_id);
    if (workOrder === null) return res.status(404).json({ error: 'Attachment not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot delete this attachment.' });
    const mayDelete = STAFF_ROLES.has(req.user.role) || row.author_id === req.user.id;
    if (!mayDelete) return res.status(403).json({ error: 'Only the attachment author or staff can delete it.' });
    db.prepare('DELETE FROM work_order_attachments WHERE id = ?').run(row.id);
    fs.rmSync(path.join(attachmentDirectory, row.stored_name), { force: true });
    writeAudit('work_order', row.work_order_id, req.user.id, 'attachment_deleted', { attachmentId: row.id });
    res.sendStatus(204);
  });

  app.get('/api/work-orders/:id/messages', authenticate, (req, res) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access this conversation.' });
    const visibility = req.user.role === 'resident' ? "AND messages.visibility = 'shared'" : '';
    const rows = db.prepare(`
      SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
        message_reads.read_at,
        CASE WHEN messages.author_id = ? THEN 1 ELSE 0 END AS is_own
      FROM work_order_messages AS messages
      JOIN users ON users.id = messages.author_id
      LEFT JOIN message_reads ON message_reads.message_id = messages.id AND message_reads.user_id = ?
      WHERE messages.work_order_id = ? ${visibility}
      ORDER BY messages.created_at ASC LIMIT 500
    `).all(req.user.id, req.user.id, workOrder.id);
    res.json(rows.map(serialize.message));
  });

  app.post('/api/work-orders/:id/messages', authenticate, messageLimiter, (req, res, next) => {
    try {
      const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
      if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
      if (workOrder === false) return res.status(403).json({ error: 'You cannot access this conversation.' });
      const item = validate.message(req.body);
      if (req.user.role === 'resident') item.visibility = 'shared';
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO work_order_messages (id, work_order_id, author_id, body, visibility, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, workOrder.id, req.user.id, item.body, item.visibility, now);
      writeAudit('work_order', workOrder.id, req.user.id, 'message_sent', { visibility: item.visibility });
      // Internal field notes must never generate a resident-facing notification.
      const messageTargets = new Set();
      if (item.visibility === 'shared') messageTargets.add(workOrder.created_by);
      if (workOrder.assigned_crew_id) {
        db.prepare(`
          SELECT id FROM users WHERE organization_id = ? AND role = 'crew'
            AND crew_id = ? AND account_status = 'active'
        `).all(req.user.organization_id, workOrder.assigned_crew_id)
          .forEach((user) => messageTargets.add(user.id));
      }
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ?
          AND role IN ('dispatcher', 'supervisor', 'admin') AND account_status = 'active'
      `).all(req.user.organization_id).forEach((user) => messageTargets.add(user.id));
      messageTargets.forEach((userId) => notifyUser(
        userId, 'message', `Message on ${workOrder.reference}`,
        `${req.user.display_name}: ${item.body}`, 'work_order', workOrder.id, req.user.id
      ));
      const row = db.prepare(`
        SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
          NULL AS read_at, 1 AS is_own
        FROM work_order_messages AS messages JOIN users ON users.id = messages.author_id
        WHERE messages.id = ?
      `).get(id);
      res.status(201).json(serialize.message(row));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/work-orders/:id/messages/read', authenticate, (req, res) => {
    const workOrder = findAccessibleWorkOrder(req.user, req.params.id);
    if (workOrder === null) return res.status(404).json({ error: 'Work order not found.' });
    if (workOrder === false) return res.status(403).json({ error: 'You cannot access this conversation.' });
    const visibility = req.user.role === 'resident' ? "AND visibility = 'shared'" : '';
    const unread = db.prepare(`
      SELECT id FROM work_order_messages
      WHERE work_order_id = ? AND author_id <> ? ${visibility}
    `).all(workOrder.id, req.user.id);
    const insert = db.prepare('INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?, ?, ?)');
    const now = new Date().toISOString();
    db.transaction(() => unread.forEach((message) => insert.run(message.id, req.user.id, now)))();
    res.sendStatus(204);
  });

  app.get('/api/conversations', authenticate, requireStaff, (req, res) => {
    const workOrders = db.prepare(`
      SELECT * FROM work_orders WHERE organization_id = ? ORDER BY updated_at DESC LIMIT 250
    `).all(req.user.organization_id);
    const conversations = workOrders.map((workOrder) => {
      const last = db.prepare(`
        SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
          message_reads.read_at,
          CASE WHEN messages.author_id = ? THEN 1 ELSE 0 END AS is_own
        FROM work_order_messages AS messages
        JOIN users ON users.id = messages.author_id
        LEFT JOIN message_reads ON message_reads.message_id = messages.id AND message_reads.user_id = ?
        WHERE messages.work_order_id = ? ORDER BY messages.created_at DESC LIMIT 1
      `).get(req.user.id, req.user.id, workOrder.id);
      const unreadCount = db.prepare(`
        SELECT COUNT(*) AS count FROM work_order_messages AS messages
        WHERE messages.work_order_id = ? AND messages.author_id <> ?
          AND NOT EXISTS (SELECT 1 FROM message_reads WHERE message_id = messages.id AND user_id = ?)
      `).get(workOrder.id, req.user.id, req.user.id).count;
      return {
        workOrder: serialize.workOrder(workOrder),
        lastMessage: last ? serialize.message(last) : null,
        unreadCount
      };
    });
    res.json(conversations);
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
    res.json(rows.map((row) => ({
      id: row.id,
      action: row.action,
      actor: { id: row.actor_id, displayName: row.actor_name, role: row.actor_role },
      details: JSON.parse(row.details_json || '{}'),
      createdAt: row.created_at
    })));
  });

  app.get('/api/outages', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT * FROM outages WHERE organization_id = ? ORDER BY start_at DESC LIMIT 1000
    `).all(req.user.organization_id);
    res.json(rows.map(serialize.outage));
  });

  app.post('/api/outages', authenticate, requireStaff, (req, res, next) => {
    try {
      const item = validate.outage(req.body);
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare(`
        INSERT INTO outages (
          id, title, address, reason, status, impacted_customers, start_at,
          estimated_restore_at, latitude, longitude, created_by, created_at, updated_at, organization_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, item.title, item.address, item.reason, item.status, item.impactedCustomers,
        item.startAt, item.estimatedRestoreAt, item.latitude, item.longitude,
        req.user.id, now, now, req.user.organization_id
      );
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ? AND role = 'resident' AND account_status = 'active'
      `).all(req.user.organization_id).forEach((user) => notifyUser(
          user.id, 'outage', item.title,
          `${item.address}${item.estimatedRestoreAt ? ` · Estimated restoration ${item.estimatedRestoreAt}` : ''}`,
          'outage', id, req.user.id
        ));
      res.status(201).json(serialize.outage(db.prepare('SELECT * FROM outages WHERE id = ?').get(id)));
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/outages/:id', authenticate, requireStaff, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM outages WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Outage not found.' });
      if (existing.incident_id && (req.body.status !== undefined && req.body.status !== existing.status ||
          req.body.address !== undefined && req.body.address !== existing.address)) {
        return res.status(409).json({error: 'Manage restoration and affected addresses in the incident register.'});
      }
      const item = validate.outage({ ...serialize.outage(existing), ...req.body });
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE outages SET title = ?, address = ?, reason = ?, status = ?, impacted_customers = ?,
          start_at = ?, estimated_restore_at = ?, latitude = ?, longitude = ?, updated_at = ?
        WHERE id = ?
      `).run(
        item.title, item.address, item.reason, item.status, item.impactedCustomers,
        item.startAt, item.estimatedRestoreAt, item.latitude, item.longitude, now, existing.id
      );
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ? AND role = 'resident' AND account_status = 'active'
      `).all(req.user.organization_id).forEach((user) => notifyUser(
          user.id, 'outage', `${item.title} updated`,
          `${item.address} · Status: ${item.status}`,
          'outage', existing.id, req.user.id
        ));
      res.json(serialize.outage(db.prepare('SELECT * FROM outages WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.use((req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  app.use((error, req, res, _next) => {
    if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Attachment must be 8 MB or smaller.' });
    if (error.code?.startsWith('LIMIT_')) return res.status(400).json({ error: 'Invalid attachment upload.' });
    const isValidation = !error.code && /must|invalid|required/i.test(error.message || '');
    if (isValidation) return res.status(400).json({ error: error.message });
    console.error(JSON.stringify({
      type: 'request_error', requestId: req.requestId, method: req.method,
      path: req.path, message: error.message, code: error.code || ''
    }));
    res.status(500).json({ error: 'Internal server error.' });
  });

  app.locals.db = db;
  return app;
}

module.exports = { createApp };
