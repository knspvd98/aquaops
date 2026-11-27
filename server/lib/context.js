const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { DEFAULT_ORGANIZATION } = require('../db');
const { createSessionToken, hashToken } = require('../security');
const serialize = require('../serializers');
const validate = require('../validation');
const { missingSkills } = require('./workflow');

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

function validTimezoneOrDefault(value, fallback = 'UTC') {
  const candidate = String(value || '').trim();
  if (!candidate) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    throw new Error(`Invalid IANA timezone: ${candidate}`);
  }
}

function normalizeSavedViews(raw) {
  if (!Array.isArray(raw)) return [];
  const views = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const label = validate.optionalText(item.label, 80);
    const lat = Number(item.center?.[0] ?? item.lat);
    const lng = Number(item.center?.[1] ?? item.lng);
    const zoom = Number(item.zoom ?? 13);
    if (!label || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    views.push({
      label,
      center: [lat, lng],
      zoom: Number.isFinite(zoom) ? Math.max(2, Math.min(20, Math.round(zoom))) : 13
    });
  }
  return views;
}

function normalizeWorkflowPolicy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowedPriorities = new Set(['low', 'normal', 'high', 'critical']);
  const allowedRoles = new Set(['dispatcher', 'supervisor', 'admin']);
  const allowedAssign = new Set(['manual', 'workload', 'territory_and_specialization']);
  const approvalList = Array.isArray(src.requireSupervisorApprovalFor)
    ? [...new Set(src.requireSupervisorApprovalFor.map((v) => String(v || '').trim()).filter((v) => allowedPriorities.has(v) || validate.WORK_TYPES.has(v)))]
    : [];
  const escRaw = src.escalationRules && typeof src.escalationRules === 'object' ? src.escalationRules : {};
  const minutes = (field, fallback, max) => {
    const value = Number(escRaw[field] ?? fallback);
    if (!Number.isInteger(value) || value < 0 || value > max) {
      throw new Error(`${field} must be a whole number from 0 to ${max}.`);
    }
    return value;
  };
  const slaRaw = src.prioritySlaMinutes && typeof src.prioritySlaMinutes === 'object' ? src.prioritySlaMinutes : {};
  return {
    requireSupervisorApprovalFor: approvalList,
    assignmentRule: allowedAssign.has(src.assignmentRule) ? src.assignmentRule : 'territory_and_specialization',
    escalationRules: {
      enabled: escRaw.enabled !== false,
      slaBreach: escRaw.slaBreach !== false,
      criticalMinutes: minutes('criticalMinutes', 60, 10080),
      highMinutes: minutes('highMinutes', 240, 20160),
      normalMinutes: minutes('normalMinutes', 0, 43200),
      lowMinutes: minutes('lowMinutes', 0, 86400),
      escalateToRole: allowedRoles.has(escRaw.escalateToRole) ? escRaw.escalateToRole : 'supervisor'
    },
    slaClock: src.slaClock === 'working' ? 'working' : 'elapsed',
    prioritySlaMinutes: {
      critical: Math.max(15, Math.min(10080, Number(slaRaw.critical ?? 60) || 60)),
      high: Math.max(30, Math.min(20160, Number(slaRaw.high ?? 240) || 240)),
      normal: Math.max(60, Math.min(43200, Number(slaRaw.normal ?? 1440) || 1440)),
      low: Math.max(120, Math.min(86400, Number(slaRaw.low ?? 2880) || 2880))
    }
  };
}

function normalizeWorkingCalendar(calendar) {
  const src = calendar && typeof calendar === 'object' ? calendar : {};
  const days = Array.isArray(src.days) ? [...new Set(src.days)] : [1, 2, 3, 4, 5];
  if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error('Working calendar must have at least one valid day.');
  }
  const start = src.start ?? '08:00';
  const end = src.end ?? '17:00';
  if (![start, end].every((time) => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new Error('Working calendar hours must use HH:mm.');
  }
  const closedDates = Array.isArray(src.closedDates) ? [...new Set(src.closedDates)] : [];
  if (closedDates.length > 366 || closedDates.some((day) => {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return true;
    const date = new Date(day + 'T00:00:00Z');
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day;
  })) {
    throw new Error('Calendar closures must contain up to 366 valid dates (YYYY-MM-DD).');
  }
  return { days: days.sort((a, b) => a - b), start, end, closedDates: closedDates.sort() };
}

function normalizeWorkspaceSettings(input) {
  const latitude = Number(input.center?.[0] ?? input.latitude);
  const longitude = Number(input.center?.[1] ?? input.longitude);
  const zoom = Number(input.zoom ?? 12);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('Latitude must be between -90 and 90.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('Longitude must be between -180 and 180.');
  if (!Number.isFinite(zoom) || zoom < 2 || zoom > 20) throw new Error('Map zoom must be between 2 and 20.');
  const networkUrl = optionalHttpsUrl(input.networkUrl, 'Network layer URL');
  const tileUrl = optionalHttpsUrl(input.tileUrl || input.mapProvider?.tileUrl, 'Map tile URL') || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const currency = String(input.currency || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must use a three-letter ISO code.');
  const timezone = validTimezoneOrDefault(input.timezone, 'UTC');
  const defaultLanguage = ['en', 'ru'].includes(String(input.defaultLanguage || '').toLowerCase())
    ? String(input.defaultLanguage).toLowerCase()
    : 'en';
  const measurementSystem = ['metric', 'imperial'].includes(String(input.measurementSystem || '').toLowerCase())
    ? String(input.measurementSystem).toLowerCase()
    : 'metric';
  const addressFormat = ['international', 'number_first', 'street_first'].includes(String(input.addressFormat || '').toLowerCase())
    ? String(input.addressFormat).toLowerCase()
    : 'international';
  const servicesEnabled = Array.isArray(input.servicesEnabled) && input.servicesEnabled.length
    ? [...new Set(input.servicesEnabled.filter((s) => ['water_supply', 'sewer', 'stormwater', 'reclaimed'].includes(s)))]
    : ['water_supply', 'sewer'];
  const workingHours = input.workingHours && typeof input.workingHours === 'object'
    ? {
        shiftStart: validate.optionalText(input.workingHours.shiftStart, 10) || '08:00',
        shiftEnd: validate.optionalText(input.workingHours.shiftEnd, 10) || '20:00',
        shiftPattern: validate.optionalText(input.workingHours.shiftPattern, 40) || '12h_2shift'
      }
    : { shiftStart: '08:00', shiftEnd: '20:00', shiftPattern: '12h_2shift' };
  const terminologyRaw = input.terminology && typeof input.terminology === 'object' ? input.terminology : {};
  const terminology = {
    workOrderLabel: validate.optionalText(terminologyRaw.workOrderLabel, 60) || '',
    districtLabel: validate.optionalText(terminologyRaw.districtLabel, 60) || '',
    crewLabel: validate.optionalText(terminologyRaw.crewLabel, 60) || '',
    waterServiceLabel: validate.optionalText(terminologyRaw.waterServiceLabel, 60) || '',
    sewerServiceLabel: validate.optionalText(terminologyRaw.sewerServiceLabel, 60) || ''
  };

  return {
    profile: validate.optionalText(input.profile, 40) || 'custom',
    brandName: validate.optionalText(input.brandName, 120) || '',
    name: validate.text(input.name, 'Service area', 1, 80),
    country: validate.optionalText(input.country, 80) || '',
    region: validate.optionalText(input.region, 120),
    center: [latitude, longitude],
    zoom,
    bounds: Array.isArray(input.bounds) && input.bounds.length === 2 ? input.bounds : null,
    timezone,
    defaultLanguage,
    currency,
    measurementSystem,
    addressFormat,
    servicesEnabled,
    workingHours,
    workingCalendar: normalizeWorkingCalendar(input.workingCalendar),
    terminology,
    tileUrl,
    tileAttribution: validate.optionalText(input.tileAttribution || input.mapProvider?.attribution, 200) || '© OpenStreetMap contributors',
    networkUrl,
    networkSourceName: validate.optionalText(input.networkSourceName, 120) || (networkUrl ? 'Utility network layer' : 'Organization GIS catalog'),
    networkSourceUrl: optionalHttpsUrl(input.networkSourceUrl, 'Source documentation URL'),
    savedViews: normalizeSavedViews(input.savedViews),
    workflowPolicy: normalizeWorkflowPolicy(input.workflowPolicy),
    onboardingCompleted: input.onboardingCompleted !== false,
    isDemo: Boolean(input.isDemo)
  };
}

function seedCrews(db, organizationId = DEFAULT_ORGANIZATION.id) {
  const transaction = db.transaction(() => {
    const count = db.prepare('SELECT COUNT(*) AS count FROM crews WHERE organization_id = ?').get(organizationId).count;
    if (count) return;
    const now = new Date().toISOString();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO crews (id, name, lead, vehicle, status, members, updated_at, organization_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const ids = organizationId === DEFAULT_ORGANIZATION.id
      ? ['crew-north', 'crew-central', 'crew-south']
      : [randomUUID(), randomUUID(), randomUUID()];
    insert.run(ids[0], 'North response', 'Unassigned', 'Unit 12', 'available', 3, now, organizationId);
    insert.run(ids[1], 'Central repair', 'Unassigned', 'Unit 07', 'available', 4, now, organizationId);
    insert.run(ids[2], 'South response', 'Unassigned', 'Unit 18', 'offline', 2, now, organizationId);
  });
  transaction.immediate();
}

function allowedOrigins() {
  // Production deployments must set AQUAOPS_ALLOWED_ORIGINS explicitly; local default permits Vite dev + packaged Electron file:// origin.
  const localDefault = (process.env.AQUAOPS_HOST || '127.0.0.1') === '127.0.0.1'
    ? 'http://127.0.0.1:5173,null'
    : 'http://127.0.0.1:5173';
  return new Set(
    (process.env.AQUAOPS_ALLOWED_ORIGINS || localDefault)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  );
}

function createRateLimiter({ windowMs, maximum, maxKeys = 5000 }) {
  const attempts = new Map();
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    if (attempts.size >= maxKeys) {
      for (const [k, v] of attempts) {
        if (v.resetAt <= now) attempts.delete(k);
      }
      if (attempts.size >= maxKeys) attempts.clear();
    }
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

function createContext(db, { attachmentDirectory, attachmentUpload }) {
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
      body: JSON.stringify(messages.slice(0, 100)),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    }).then((response) => response.ok ? response.json() : null)
      .then((result) => {
        if (!db.open) return;
        const tickets = Array.isArray(result?.data) ? result.data : [];
        tickets.forEach((ticket, index) => {
          if (ticket?.details?.error === 'DeviceNotRegistered' && subscriptions[index]) {
            db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(subscriptions[index].id);
          }
        });
      }).catch(() => {});
  }

  function notifyUser(userId, kind, title, body, entityType = '', entityId = '', actorId = '', { push = true } = {}) {
    if (!userId || userId === actorId) return false;
    const user = db.prepare('SELECT account_status FROM users WHERE id = ?').get(userId);
    if (!user || (user.account_status || 'active') !== 'active') return false;
    const preferences = db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?').get(userId);
    const preference = notificationPreferenceColumn(kind);
    if (preferences && !preferences[preference]) return false;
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
    if (push) dispatchPushNotifications(userId, title, body, entityType, entityId);
    return true;
  }

  function notifyStaff(kind, title, body, entityType, entityId, actorId) {
    const organizationId = db.prepare('SELECT organization_id FROM users WHERE id = ?').get(actorId)?.organization_id;
    if (!organizationId) return 0;
    const rows = db.prepare(`
      SELECT id FROM users
      WHERE organization_id = ? AND role IN ('dispatcher', 'supervisor', 'admin')
        AND account_status = 'active'
    `).all(organizationId);
    let sent = 0;
    rows.forEach((user) => {
      if (notifyUser(user.id, kind, title, body, entityType, entityId, actorId)) sent += 1;
    });
    return sent;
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

  function getConfiguredWorkflowPolicy(organizationId) {
    const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get(organizationId);
    return row?.config_json ? JSON.parse(row.config_json).workflowPolicy : null;
  }

  function recommendCrew(workOrder) {
    const rule = getConfiguredWorkflowPolicy(workOrder.organization_id)?.assignmentRule;
    if (rule === 'manual') return { recommended: null, candidates: [], reason: 'manual_policy' };
    const crews = db.prepare(`
      SELECT * FROM crews WHERE organization_id = ? AND status <> 'offline' ORDER BY name
    `).all(workOrder.organization_id);
    const statusPenalty = { available: 0, assigned: 12, en_route: 24, on_site: 38 };
    const woDomain = workOrder.service_domain || (/sewer|канализ|засор|люк/i.test(`${workOrder.category} ${workOrder.description}`) ? 'sewer' : 'water_supply');
    const woDistrict = String(workOrder.district || '').trim().toLowerCase();
    const candidates = crews.filter((crew) => !missingSkills(workOrder, crew).length).map((crew) => {
      const activeAssignments = db.prepare(`
        SELECT COUNT(*) AS count FROM work_orders
        WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('resolved', 'closed')
      `).get(workOrder.organization_id, crew.id).count;
      const location = db.prepare(`
        SELECT user_locations.latitude, user_locations.longitude, user_locations.recorded_at
        FROM user_locations JOIN users ON users.id = user_locations.user_id
        WHERE users.organization_id = ? AND users.role = 'crew' AND users.crew_id = ?
        ORDER BY user_locations.recorded_at DESC LIMIT 1
      `).get(workOrder.organization_id, crew.id);
      const freshLocation = location && (Date.now() - new Date(location.recorded_at).getTime() <= 4 * 3_600_000);
      const distanceKm = freshLocation
        ? distanceKilometers(workOrder.latitude, workOrder.longitude, location.latitude, location.longitude)
        : null;
      const spec = crew.specialization || 'water_supply';
      const specPenalty = spec === 'universal' || spec === woDomain ? 0 : 18;
      let serviceDistricts = [];
      try { serviceDistricts = JSON.parse(crew.service_districts_json || '[]'); } catch { serviceDistricts = []; }
      const districtMatch = woDistrict && (
        String(crew.home_district || '').trim().toLowerCase() === woDistrict ||
        serviceDistricts.some((d) => String(d).trim().toLowerCase() === woDistrict)
      );
      const districtBonus = districtMatch ? -8 : 0;
      // Never depend on GPS availability: distance is only a gentle tiebreaker when fresh opt-in GPS exists
      const proximityTerm = distanceKm === null ? 0 : Math.min(distanceKm, 20) * 0.5;
      const score = Math.max(0, activeAssignments * 25 + (statusPenalty[crew.status] ?? 50) + specPenalty + districtBonus + proximityTerm);
      const reasons = [];
      if (crew.status === 'available') reasons.push('available');
      if (spec === woDomain || spec === 'universal') reasons.push(`specialization:${spec}`);
      else reasons.push(`cross-domain:${spec}`);
      if (districtMatch) reasons.push('district match');
      if (activeAssignments > 0) reasons.push(`${activeAssignments} open`);
      if (distanceKm !== null) reasons.push(`${distanceKm.toFixed(1)} km (opt-in GPS)`);
      return {
        crew: serialize.crew(crew),
        activeAssignments,
        distanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(1)),
        locationRecordedAt: freshLocation ? location.recorded_at : '',
        reasons,
        score: Number(score.toFixed(1))
      };
    }).sort((a, b) =>
      (rule === 'workload' ? a.activeAssignments - b.activeAssignments : 0) ||
      a.score - b.score || a.crew.name.localeCompare(b.crew.name)
    );
    return { recommended: candidates[0] || null, candidates };
  }

  function assignRecommendedCrew(workOrder, actorId, expectedRevision = null) {
    const tx = db.transaction(() => {
      const recommendation = recommendCrew(workOrder).recommended;
      if (!recommendation) return null;
      const crewRow = db.prepare(`
        SELECT status FROM crews WHERE id = ? AND organization_id = ?
      `).get(recommendation.crew.id, workOrder.organization_id);
      if (!crewRow || crewRow.status === 'offline') return null;
      const nextStatus = ['new', 'triaged'].includes(workOrder.status) ? 'assigned' : workOrder.status;
      const now = new Date().toISOString();
      const rev = expectedRevision ?? workOrder.revision;
      const result = db.prepare(`
        UPDATE work_orders SET
          crew_accepted_at = CASE WHEN assigned_crew_id IS ? THEN crew_accepted_at END,
          crew_accepted_by = CASE WHEN assigned_crew_id IS ? THEN crew_accepted_by END,
          assigned_crew_id = ?, status = ?, updated_at = ?
        WHERE id = ? AND organization_id = ? AND revision = ?
      `).run(recommendation.crew.id, recommendation.crew.id, recommendation.crew.id, nextStatus, now,
        workOrder.id, workOrder.organization_id, rev);
      if (result.changes !== 1) return { conflict: true };
      db.prepare(`
        UPDATE crews SET status = CASE WHEN status = 'available' THEN 'assigned' ELSE status END,
          updated_at = ? WHERE id = ? AND organization_id = ?
      `).run(now, recommendation.crew.id, workOrder.organization_id);
      if (workOrder.assigned_crew_id && workOrder.assigned_crew_id !== recommendation.crew.id) {
        const remaining = db.prepare(`
          SELECT COUNT(*) AS count FROM work_orders
          WHERE organization_id = ? AND assigned_crew_id = ? AND status NOT IN ('resolved', 'closed')
        `).get(workOrder.organization_id, workOrder.assigned_crew_id).count;
        if (!remaining) {
          db.prepare(`
            UPDATE crews SET status = CASE WHEN status = 'offline' THEN status ELSE 'available' END,
              updated_at = ? WHERE id = ? AND organization_id = ?
          `).run(now, workOrder.assigned_crew_id, workOrder.organization_id);
        }
      }
      writeAudit('work_order', workOrder.id, actorId, 'auto_assigned', {
        crewId: recommendation.crew.id,
        score: recommendation.score,
        distanceKm: recommendation.distanceKm,
        activeAssignments: recommendation.activeAssignments
      });
      return recommendation;
    });
    const recommendation = tx.immediate();
    if (recommendation && !recommendation.conflict) {
      db.prepare(`
        SELECT id FROM users WHERE organization_id = ? AND role = 'crew'
          AND crew_id = ? AND account_status = 'active'
      `).all(workOrder.organization_id, recommendation.crew.id)
        .forEach((user) => notifyUser(
          user.id, 'report', `New assignment ${workOrder.reference}`,
          `${workOrder.category} · ${workOrder.address}`, 'work_order', workOrder.id, actorId
        ));
    }
    return recommendation;
  }

  function recommendDispatcher(workOrder) {
    // Dispatchers work at fixed control-room desks — rank purely by workload & role (never GPS)
    const rows = db.prepare(`
      SELECT users.id, users.display_name, users.email, users.role,
        (SELECT COUNT(*) FROM work_orders
          WHERE work_orders.organization_id = users.organization_id
            AND work_orders.assigned_dispatcher_id = users.id
            AND work_orders.status NOT IN ('resolved', 'closed')) AS active_assignments
      FROM users
      WHERE users.organization_id = ? AND users.role IN ('dispatcher', 'supervisor')
        AND users.account_status = 'active' AND users.must_change_password = 0
      ORDER BY users.display_name COLLATE NOCASE
    `).all(workOrder.organization_id);
    const candidates = rows.map((user) => {
      const activeAssignments = Number(user.active_assignments || 0);
      const score = activeAssignments * 30 + (user.role === 'supervisor' ? 8 : 0);
      return {
        user: { id: user.id, displayName: user.display_name, email: user.email, role: user.role },
        activeAssignments,
        score: Number(score.toFixed(1))
      };
    }).sort((first, second) => first.score - second.score || first.user.displayName.localeCompare(second.user.displayName));
    return { recommended: candidates[0] || null, candidates };
  }

  function routeToRecommendedDispatcher(workOrder, actorId, expectedRevision = null) {
    const tx = db.transaction(() => {
      const recommendation = recommendDispatcher(workOrder).recommended;
      if (!recommendation) return null;
      const now = new Date().toISOString();
      const rev = expectedRevision ?? workOrder.revision;
      const result = db.prepare(`
        UPDATE work_orders SET assigned_dispatcher_id = ?, updated_at = ?
        WHERE id = ? AND organization_id = ? AND revision = ?
      `).run(recommendation.user.id, now, workOrder.id, workOrder.organization_id, rev);
      if (result.changes !== 1) return { conflict: true };
      writeAudit('work_order', workOrder.id, actorId, 'dispatcher_auto_routed', {
        dispatcherId: recommendation.user.id,
        score: recommendation.score,
        activeAssignments: recommendation.activeAssignments
      });
      return recommendation;
    });
    const recommendation = tx.immediate();
    if (recommendation && !recommendation.conflict) {
      notifyUser(
        recommendation.user.id, 'report', `Report routed to you: ${workOrder.reference}`,
        `${workOrder.category} · ${workOrder.address}`, 'work_order', workOrder.id, actorId
      );
    }
    return recommendation;
  }

  const authLimiter = createRateLimiter({ windowMs: 15 * 60_000, maximum: 10 });
  const messageLimiter = createRateLimiter({ windowMs: 60_000, maximum: 60 });
  const locationLimiter = createRateLimiter({ windowMs: 60_000, maximum: 120 });

  return {
    db,
    attachmentDirectory,
    attachmentUpload,
    authLimiter,
    messageLimiter,
    locationLimiter,
    authenticate,
    requireStaff,
    requireAdmin,
    requireOperationalRole,
    createSessionForUser,
    organizationPayload,
    findAccessibleWorkOrder,
    attachmentPayload,
    writeAudit,
    notifyUser,
    notifyStaff,
    findAccessibleSupportThread,
    serializeSupportThread,
    getConfiguredWorkflowPolicy,
    recommendCrew,
    assignRecommendedCrew,
    recommendDispatcher,
    routeToRecommendedDispatcher
  };
}

module.exports = {
  ATTACHMENT_TYPES,
  STAFF_ROLES,
  allowedOrigins,
  createContext,
  createRateLimiter,
  distanceKilometers,
  median,
  normalizeWorkflowPolicy,
  normalizeWorkingCalendar,
  normalizeWorkspaceSettings,
  safeDownloadName,
  seedCrews,
  validTimezoneOrDefault
};
