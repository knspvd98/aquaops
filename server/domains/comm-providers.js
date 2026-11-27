const { randomUUID, timingSafeEqual } = require('node:crypto');
const validate = require('../validation');
const { encryptSecret, decryptSecret } = require('../lib/integration-secrets');
const { canonicalAddressKey } = require('../gis/address-match');

const PROVIDER_CATALOG = Object.freeze([
  { channel: 'phone', displayName: 'Telephone Intake', defaultEnabled: true, defaultMode: 'manual', allowedModes: ['disabled', 'manual', 'webhook'] },
  { channel: 'mobile_app', displayName: 'Resident Mobile App', defaultEnabled: true, defaultMode: 'api', allowedModes: ['disabled', 'api'] },
  { channel: 'telegram', displayName: 'Telegram Bot Adapter', defaultEnabled: false, defaultMode: 'disabled', allowedModes: ['disabled', 'demo', 'polling', 'webhook'] },
  { channel: 'email', displayName: 'Email Intake & Relay', defaultEnabled: false, defaultMode: 'disabled', allowedModes: ['disabled', 'webhook', 'smtp_relay'] },
  { channel: 'external_crm', displayName: 'External Customer Service / CRM', defaultEnabled: false, defaultMode: 'disabled', allowedModes: ['disabled', 'webhook', 'api'] },
  { channel: 'webhook', displayName: 'Custom Outbound / Inbound Webhook', defaultEnabled: false, defaultMode: 'disabled', allowedModes: ['disabled', 'webhook'] }
]);

const PROVIDER_MAP = new Map(PROVIDER_CATALOG.map((p) => [p.channel, p]));

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function ensureDefaultProviders(db, organizationId, enabledChannels = null) {
  const now = new Date().toISOString();
  const enabledSet = Array.isArray(enabledChannels)
    ? new Set(enabledChannels.map((c) => String(c || '').trim()))
    : null;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO communication_providers (
      id, organization_id, channel, display_name, enabled, mode, config_json, secret_enc,
      health_status, last_error, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, '{}', '', 'idle', '', ?)
  `);
  for (const spec of PROVIDER_CATALOG) {
    const enabled = enabledSet ? enabledSet.has(spec.channel) : spec.defaultEnabled;
    const mode = enabled
      ? (spec.defaultMode !== 'disabled' ? spec.defaultMode : spec.allowedModes.find((m) => m !== 'disabled') || 'webhook')
      : 'disabled';
    insert.run(randomUUID(), organizationId, spec.channel, spec.displayName, Number(enabled), mode, now);
  }
}

function sanitizeProviderConfig(channel, raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  if (channel === 'email') {
    return {
      inboundAddress: validate.optionalText(src.inboundAddress, 180),
      outboundFrom: validate.optionalText(src.outboundFrom, 180),
      relayHost: validate.optionalText(src.relayHost, 180)
    };
  }
  if (channel === 'external_crm' || channel === 'webhook') {
    const endpointUrl = String(src.endpointUrl || '').trim();
    if (endpointUrl) {
      let parsed;
      try { parsed = new URL(endpointUrl); } catch { throw new Error('Provider endpointUrl must be a valid URL.'); }
      const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
      if ((!localHttp && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
        throw new Error('Provider endpointUrl must use HTTPS.');
      }
    }
    return {
      endpointUrl: endpointUrl.slice(0, 300),
      systemName: validate.optionalText(src.systemName, 80)
    };
  }
  if (channel === 'phone') {
    return {
      hotlineNumber: validate.optionalText(src.hotlineNumber, 40),
      pbxWebhookEnabled: Boolean(src.pbxWebhookEnabled)
    };
  }
  return {
    notes: validate.optionalText(src.notes, 200)
  };
}

function registerCommProviderRoutes(app, ctx) {
  const { db, authenticate, requireStaff, requireAdmin, writeAudit, integrationKey } = ctx;

  function serializeProvider(row, orgSlug) {
    let config = {};
    try { config = JSON.parse(row.config_json || '{}'); } catch { config = {}; }
    const spec = PROVIDER_MAP.get(row.channel) || {};
    return {
      id: row.id,
      channel: row.channel,
      displayName: row.display_name,
      enabled: Boolean(row.enabled),
      mode: row.mode,
      allowedModes: spec.allowedModes || ['disabled', 'webhook'],
      config,
      hasSecret: Boolean(row.secret_enc),
      webhookPath: ['email', 'external_crm', 'webhook', 'phone'].includes(row.channel)
        ? `/api/webhooks/comm/${orgSlug}/${row.channel}`
        : (row.channel === 'telegram' ? `/api/webhooks/telegram/${orgSlug}` : ''),
      healthStatus: row.enabled ? (row.health_status || 'healthy') : 'disabled',
      lastError: row.last_error || '',
      lastActivityAt: row.last_activity_at || '',
      updatedAt: row.updated_at
    };
  }

  app.get('/api/communications/providers', authenticate, requireStaff, (req, res) => {
    ensureDefaultProviders(db, req.user.organization_id);
    // Sync telegram status from telegram_configs if configured
    const tg = db.prepare('SELECT mode, last_error, last_poll_at FROM telegram_configs WHERE organization_id = ?')
      .get(req.user.organization_id);
    if (tg) {
      db.prepare(`
        UPDATE communication_providers
        SET enabled = ?, mode = ?, health_status = ?, last_error = ?, last_activity_at = COALESCE(?, last_activity_at)
        WHERE organization_id = ? AND channel = 'telegram'
      `).run(Number(tg.mode !== 'disabled'), tg.mode, tg.last_error ? 'degraded' : (tg.mode === 'disabled' ? 'disabled' : 'healthy'), tg.last_error || '', tg.last_poll_at, req.user.organization_id);
    }
    const rows = db.prepare(`
      SELECT * FROM communication_providers WHERE organization_id = ?
      ORDER BY CASE channel
        WHEN 'phone' THEN 0 WHEN 'mobile_app' THEN 1 WHEN 'telegram' THEN 2
        WHEN 'email' THEN 3 WHEN 'external_crm' THEN 4 ELSE 5 END
    `).all(req.user.organization_id);
    res.json(rows.map((r) => serializeProvider(r, req.user.organization_slug)));
  });

  app.put('/api/admin/communications/providers/:channel', authenticate, requireAdmin, (req, res, next) => {
    try {
      const channel = String(req.params.channel || '').trim();
      const spec = PROVIDER_MAP.get(channel);
      if (!spec) return res.status(400).json({ error: `Unsupported communication provider: ${channel}` });
      ensureDefaultProviders(db, req.user.organization_id);
      const existing = db.prepare('SELECT * FROM communication_providers WHERE organization_id = ? AND channel = ?')
        .get(req.user.organization_id, channel);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(existing.enabled);
      let mode = body.mode ? String(body.mode).trim() : existing.mode;
      if (!enabled) {
        mode = 'disabled';
      } else if (!spec.allowedModes.includes(mode) || mode === 'disabled') {
        mode = spec.allowedModes.find((m) => m !== 'disabled') || 'webhook';
      }
      const displayName = body.displayName ? validate.text(body.displayName, 'Provider name', 2, 80) : existing.display_name;
      const config = body.config !== undefined ? sanitizeProviderConfig(channel, body.config) : JSON.parse(existing.config_json || '{}');
      let secretEnc = existing.secret_enc || '';
      if (body.clearSecret) {
        secretEnc = '';
      } else if (typeof body.secret === 'string' && body.secret.trim()) {
        if (body.secret.trim().length < 12) {
          return res.status(400).json({ error: 'Provider webhook/API secret must be at least 12 characters.' });
        }
        if (!integrationKey.key) {
          return res.status(503).json({ error: 'Integration encryption is unavailable. Configure AQUAOPS_INTEGRATION_SECRET or restore the private key file.' });
        }
        secretEnc = encryptSecret(body.secret.trim(), integrationKey.key);
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE communication_providers
        SET display_name = ?, enabled = ?, mode = ?, config_json = ?, secret_enc = ?,
          health_status = ?, last_error = '', updated_by = ?, updated_at = ?
        WHERE organization_id = ? AND channel = ?
      `).run(
        displayName, Number(enabled), mode, JSON.stringify(config), secretEnc,
        enabled ? 'healthy' : 'disabled', req.user.id, now, req.user.organization_id, channel
      );

      // Keep telegram_configs consistent when toggling Telegram through the universal providers API
      if (channel === 'telegram' && !enabled) {
        db.prepare(`
          UPDATE telegram_configs SET mode = 'disabled', updated_at = ?
          WHERE organization_id = ?
        `).run(now, req.user.organization_id);
      }

      writeAudit('comm_provider', channel, req.user.id, enabled ? 'enabled' : 'disabled', { channel, mode });
      const updated = db.prepare('SELECT * FROM communication_providers WHERE organization_id = ? AND channel = ?')
        .get(req.user.organization_id, channel);
      res.json(serializeProvider(updated, req.user.organization_slug));
    } catch (error) {
      if (/must use HTTPS|valid URL|at least/i.test(error.message || '')) return res.status(400).json({ error: error.message });
      next(error);
    }
  });

  // Standardized secret-verified inbound webhook for Email / External CRM / Generic Webhooks / PBX
  app.post('/api/webhooks/comm/:orgSlug/:channel', (req, res, next) => {
    try {
      const orgSlug = String(req.params.orgSlug || '').trim().toLowerCase();
      const channel = String(req.params.channel || '').trim();
      if (!['email', 'external_crm', 'webhook', 'phone'].includes(channel)) {
        return res.status(400).json({ error: 'Unsupported inbound webhook channel.' });
      }
      const org = db.prepare('SELECT id, slug, status FROM organizations WHERE slug = ? AND status = \'active\'').get(orgSlug);
      if (!org) return res.status(404).json({ error: 'Organization not found.' });

      const provider = db.prepare('SELECT * FROM communication_providers WHERE organization_id = ? AND channel = ?')
        .get(org.id, channel);
      if (!provider || !provider.enabled) {
        return res.status(403).json({ error: `Communication channel '${channel}' is disabled for this organization.`, code: 'CHANNEL_DISABLED' });
      }
      const expectedSecret = decryptSecret(provider.secret_enc, integrationKey.key);
      const providedSecret = String(req.get('X-AquaOps-Webhook-Secret') || req.get('X-Webhook-Secret') || '');
      if (!expectedSecret || !safeCompare(providedSecret, expectedSecret)) {
        return res.status(401).json({ error: 'Invalid or missing webhook secret.' });
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const externalEventId = validate.optionalText(body.eventId || body.messageId, 120);
      const externalThreadKey = validate.text(body.threadId || body.senderAddress || body.senderEmail || body.senderPhone || `ext-${randomUUID()}`, 'threadId', 2, 120);
      const senderName = validate.text(body.senderName || body.from || 'External Contact', 'senderName', 1, 120);
      const senderPhone = validate.optionalText(body.senderPhone, 40);
      const address = validate.optionalText(body.address, 240);
      const text = validate.text(body.text || body.body, 'Message text', 1, 4000);
      const now = new Date().toISOString();

      // Deduplicate by external_update_id
      if (externalEventId) {
        const dup = db.prepare('SELECT id, thread_id FROM comm_messages WHERE organization_id = ? AND external_update_id = ?')
          .get(org.id, `${channel}:${externalEventId}`);
        if (dup) return res.json({ duplicate: true, threadId: dup.thread_id, messageId: dup.id });
      }

      // Map inbound provider into comm_threads schema preserving provider provenance in external_chat_id & participant_name
      const threadChannel = 'phone';
      const scopedChatKey = `${channel}:${externalThreadKey}`;
      const labeledSender = channel === 'phone' ? senderName : `${senderName} [${channel}]`.slice(0, 120);
      let thread = db.prepare('SELECT * FROM comm_threads WHERE organization_id = ? AND external_chat_id = ?')
        .get(org.id, scopedChatKey);
      const messageId = randomUUID();

      db.transaction(() => {
        if (!thread) {
          const threadId = randomUUID();
          db.prepare(`
            INSERT INTO comm_threads (
              id, organization_id, channel, external_chat_id, participant_name,
              participant_phone, participant_address, canonical_address_key, status, unread_count,
              last_message_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, ?)
          `).run(
            threadId, org.id, threadChannel, scopedChatKey, labeledSender,
            senderPhone, address, canonicalAddressKey(address), now, now, now
          );
          thread = db.prepare('SELECT * FROM comm_threads WHERE id = ?').get(threadId);
        } else {
          db.prepare(`
            UPDATE comm_threads
            SET unread_count = unread_count + 1, last_message_at = ?,
              participant_address = CASE WHEN ? <> '' THEN ? ELSE participant_address END,
              canonical_address_key = CASE WHEN ? <> '' THEN ? ELSE canonical_address_key END,
              updated_at = ?
            WHERE id = ?
          `).run(now, address, address, address, canonicalAddressKey(address), now, thread.id);
        }

        db.prepare(`
          INSERT INTO comm_messages (
            id, organization_id, thread_id, sender_type, sender_name, body, visibility,
            external_update_id, delivery_status, delivery_phase, created_at
          ) VALUES (?, ?, ?, 'resident', ?, ?, 'external', ?, 'received', 'received_webhook', ?)
        `).run(messageId, org.id, thread.id, labeledSender, text, externalEventId ? `${channel}:${externalEventId}` : '', now);

        db.prepare(`
          UPDATE communication_providers SET last_activity_at = ?, health_status = 'healthy', last_error = ''
          WHERE organization_id = ? AND channel = ?
        `).run(now, org.id, channel);
      })();

      res.status(201).json({ threadId: thread.id, messageId, channel, receivedAt: now });
    } catch (error) {
      next(error);
    }
  });
}

module.exports = {
  PROVIDER_CATALOG,
  ensureDefaultProviders,
  registerCommProviderRoutes
};
