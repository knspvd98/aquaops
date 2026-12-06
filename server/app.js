const express = require('express');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { openDatabase } = require('./db');
const { version } = require('./package.json');
const { resolveIntegrationKey } = require('./lib/integration-secrets');
const { ATTACHMENT_TYPES, allowedOrigins, createContext, seedCrews } = require('./lib/context');
const { registerAddressRoutes } = require('./gis/routes');
const { registerReportLog } = require('./report-log');
const { registerAuthRoutes } = require('./domains/auth');
const { registerAdminRoutes } = require('./domains/admin');
const { registerServiceAccountRoutes } = require('./domains/service-accounts');
const { registerCrewRoutes } = require('./domains/crews');
const { registerAssetRoutes } = require('./domains/assets');
const { registerWorkOrderRoutes } = require('./domains/work-orders');
const { registerIncidents } = require('./domains/incidents');
const { registerOutageRoutes } = require('./domains/outages');
const { registerMessagingRoutes } = require('./domains/messaging');
const { registerNotificationRoutes } = require('./domains/notifications');
const { registerAnalyticsRoutes } = require('./domains/analytics');
const { registerTelegramAndCommunicationRoutes } = require('./domains/telegram');
const { registerShiftRoutes } = require('./domains/shifts');
const { registerCategoryAndAuditRoutes } = require('./domains/categories');
const { registerTerritoryAndWorkflowRoutes } = require('./domains/territories');
const { registerCommProviderRoutes } = require('./domains/comm-providers');
const { registerWorkflowQueue } = require('./domains/workflow-queue');
const { registerTopologyRoutes } = require('./domains/topology');

function createApp(options = {}) {
  const db = options.db || openDatabase(options.databasePath);
  const app = express();
  const localKey = options.desktopKey ? Buffer.from(options.desktopKey) : null;
  const origins = localKey ? new Set(['null']) : allowedOrigins();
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
  app.use((req, res, next) => {
    const incomingRequestId = String(req.get('X-Request-ID') || '');
    req.requestId = /^[A-Za-z0-9._:-]{8,120}$/.test(incomingRequestId) ? incomingRequestId : randomUUID();
    res.set('X-Request-ID', req.requestId);
    const startedAt = Date.now();
    if (process.env.AQUAOPS_LOG_REQUESTS === 'true') {
      res.on('finish', () => console.log(JSON.stringify({
        type: 'http_request',
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
        userId: req.user?.id || '',
        organizationId: req.user?.organization_id || ''
      })));
    }
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY'
    });
    const origin = req.get('Origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', [
        'Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-ID',
        ...(localKey ? ['X-AquaOps-Local-Key'] : [])
      ].join(', '));
      res.set('Access-Control-Expose-Headers', 'Idempotent-Replay, X-Request-ID');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !origins.has(origin)) return res.sendStatus(403);
      return res.sendStatus(204);
    }
    if (localKey) {
      const candidate = Buffer.from(req.get('X-AquaOps-Local-Key') || '');
      if ((origin && !origins.has(origin)) || candidate.length !== localKey.length ||
          !timingSafeEqual(candidate, localKey)) return res.sendStatus(403);
    }
    next();
  });

  const standardJsonParser = express.json({ limit: '256kb', strict: true });
  app.use((req, res, next) => {
    if (req.path === '/api/gis/import' || req.path === '/api/gis/import/preview' || req.path === '/api/admin/network/import') return next();
    return standardJsonParser(req, res, next);
  });

  const ctx = createContext(db, { attachmentDirectory, attachmentUpload });

  ctx.integrationKey = resolveIntegrationKey(db);

  registerAuthRoutes(app, ctx, options.organizationSignup);
  registerNotificationRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerCategoryAndAuditRoutes(app, ctx);
  registerTerritoryAndWorkflowRoutes(app, ctx);
  registerCommProviderRoutes(app, ctx);
  registerAddressRoutes(app, db, ctx.authenticate, ctx.requireStaff, ctx.requireAdmin);
  registerTopologyRoutes(app, ctx, { backupDirectory: options.backupDirectory });
  const { notifyResidentsForOutage } = registerOutageRoutes(app, ctx);
  registerIncidents(app, db, ctx.authenticate, ctx.requireStaff, ctx.writeAudit, notifyResidentsForOutage);
  registerReportLog(app, db, ctx.authenticate, ctx.requireStaff, ctx.writeAudit);
  registerCrewRoutes(app, ctx);
  registerServiceAccountRoutes(app, ctx);
  const pmService = registerAssetRoutes(app, ctx, {
    disableAutonomousPmScheduler: options.disableAutonomousPmScheduler
  });
  registerAnalyticsRoutes(app, ctx);
  registerWorkOrderRoutes(app, ctx);
  const workflowService = registerWorkflowQueue(app, ctx, { disabled: options.disableWorkflowScheduler });
  const telegramService = registerTelegramAndCommunicationRoutes(app, ctx, {
    telegramApi: options.telegramApi,
    telegramFileFetcher: options.telegramFileFetcher,
    disableAutonomousPolling: options.disableAutonomousPolling,
    allowLocalWebhookUrl: options.allowLocalWebhookUrl
  });
  registerMessagingRoutes(app, ctx, {
    onSupportMessage: (orgId) => telegramService.syncSupportThreadsForOrg(orgId)
  });
  registerShiftRoutes(app, ctx);

  const messageDelivery = db.prepare(`
    SELECT
      SUM(CASE WHEN delivery_status = 'queued' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN delivery_status = 'failed' THEN 1 ELSE 0 END) AS failed
    FROM comm_messages
    WHERE organization_id = ? AND sender_type = 'staff' AND visibility = 'external'
  `);
  const unacknowledged = db.prepare(`
    SELECT COUNT(*) AS count FROM work_order_escalations
    WHERE organization_id = ? AND acknowledged_at IS NULL
  `);
  app.get('/api/admin/diagnostics', ctx.authenticate, ctx.requireAdmin, (req, res) => {
    const organizationId = req.user.organization_id;
    const delivery = messageDelivery.get(organizationId);
    res.json({
      version,
      schemaVersion: db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version,
      storage: db.memory ? 'memory' : 'sqlite',
      maintenance: pmService.getStatus(),
      escalations: workflowService.getStatus(),
      unacknowledgedEscalations: unacknowledged.get(organizationId).count,
      delivery: { queued: delivery.queued || 0, failed: delivery.failed || 0 }
    });
  });

  app.use((req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  app.use((error, req, res, _next) => {
    if (error.httpStatus) return res.status(error.httpStatus).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON request body.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request payload exceeds size limit.' });
    if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Attachment must be 8 MB or smaller.' });
    if (error.code?.startsWith('LIMIT_')) return res.status(400).json({ error: 'Invalid attachment upload.' });
    const isValidation = !error.code && error instanceof Error && error.constructor === Error &&
      /must|invalid|required|expectedRevision|coordinates/i.test(error.message || '');
    if (isValidation) return res.status(400).json({ error: error.message });
    console.error(JSON.stringify({
      type: 'request_error',
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      message: error.message,
      code: error.code || ''
    }));
    res.status(500).json({ error: 'Internal server error.' });
  });

  app.locals.db = db;
  app.locals.telegramService = telegramService;
  app.locals.pmService = pmService;
  app.locals.workflowService = workflowService;
  app.locals.closeBackgroundWorkers = () => {
    pmService.stop();
    workflowService.stop();
    return telegramService.stop();
  };
  app.locals.closeDatabase = async () => {
    await app.locals.closeBackgroundWorkers();
    if (db.open) db.close();
  };
  return app;
}

module.exports = { createApp };
