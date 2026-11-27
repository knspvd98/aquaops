const { randomUUID, timingSafeEqual } = require('node:crypto');
const validate = require('../validation');

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function maskToken(token) {
  const str = String(token || '').trim();
  if (!str) return '';
  if (str.length <= 10) return '••••••';
  return `${str.slice(0, 6)}••••${str.slice(-4)}`;
}

async function callTelegramBotApi(botToken, method, body = {}) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) {
    const err = new Error(payload.description || `Telegram Bot API returned HTTP ${response.status}.`);
    err.status = payload.error_code || response.status || 503;
    err.retryAfter = Number(payload.parameters?.retry_after || 0);
    throw err;
  }
  return payload.result;
}

function serializeThread(row, linked = {}) {
  return {
    id: row.id,
    channel: row.channel,
    externalChatId: row.external_chat_id || '',
    participantName: row.participant_name,
    participantPhone: row.participant_phone || '',
    participantAddress: row.participant_address || '',
    linkedWorkOrderId: row.linked_work_order_id || '',
    linkedIncidentId: row.linked_incident_id || '',
    linkedOutageId: row.linked_outage_id || '',
    assignedStaffId: row.assigned_staff_id || '',
    assignedStaffName: row.assigned_staff_name || '',
    status: row.status,
    blocked: Boolean(row.blocked),
    unreadCount: Number(row.unread_count || 0),
    lastMessageBody: row.last_message_body || '',
    lastMessageSenderType: row.last_message_sender_type || '',
    lastMessageDelivery: row.last_message_delivery || '',
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...linked
  };
}

function serializeCommMessage(row) {
  let attachments = [];
  try { attachments = JSON.parse(row.attachments_json || '[]'); } catch { attachments = []; }
  return {
    id: row.id,
    threadId: row.thread_id,
    senderType: row.sender_type,
    senderId: row.sender_id || '',
    senderName: row.sender_name,
    body: row.body,
    visibility: row.visibility,
    deliveryStatus: row.delivery_status,
    deliveryError: row.delivery_error || '',
    externalMessageId: row.external_message_id || '',
    attachments,
    createdAt: row.created_at
  };
}

function registerTelegramAndCommunicationRoutes(app, ctx, options = {}) {
  const { db, authenticate, requireStaff, requireAdmin, writeAudit, notifyStaff } = ctx;
  const telegramApi = options.telegramApi || callTelegramBotApi;

  function getConfigRow(organizationId) {
    return db.prepare('SELECT * FROM telegram_configs WHERE organization_id = ?').get(organizationId);
  }

  function serializeConfig(row, organizationId) {
    const pendingOutbound = db.prepare(`
      SELECT COUNT(*) AS count FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external' AND m.delivery_status = 'queued'
    `).get(organizationId).count;
    const failedOutbound = db.prepare(`
      SELECT COUNT(*) AS count FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external' AND m.delivery_status = 'failed'
    `).get(organizationId).count;
    const mode = row?.mode || 'disabled';
    const configured = (mode === 'polling' || mode === 'webhook') && Boolean(row?.bot_token);
    const channelHealth = mode === 'disabled'
      ? 'disabled'
      : mode === 'demo'
        ? 'demo'
        : !configured
          ? 'disconnected'
          : row?.last_error
            ? 'degraded'
            : 'connected';
    return {
      mode,
      configured,
      channelHealth,
      botUsername: row?.bot_username || '',
      botId: row?.bot_id || '',
      maskedToken: maskToken(row?.bot_token),
      hasWebhookSecret: Boolean(row?.webhook_secret),
      lastUpdateId: Number(row?.last_update_id || 0),
      lastPollAt: row?.last_poll_at || '',
      lastError: row?.last_error || '',
      pendingOutbound: Number(pendingOutbound || 0),
      failedOutbound: Number(failedOutbound || 0),
      updatedAt: row?.updated_at || ''
    };
  }

  function ingestTelegramUpdates(organizationId, updates, actorId = null) {
    if (!Array.isArray(updates) || !updates.length) return { ingested: 0, duplicates: 0, maxUpdateId: null };
    const tx = db.transaction(() => {
      const cfg = getConfigRow(organizationId);
      let maxUpdateId = Number(cfg?.last_update_id || 0);
      let ingested = 0;
      let duplicates = 0;
      const sorted = [...updates].sort((a, b) => Number(a.update_id || 0) - Number(b.update_id || 0));

      for (const update of sorted) {
        const updateId = Number(update?.update_id);
        if (!Number.isSafeInteger(updateId)) continue;
        if (updateId >= maxUpdateId) maxUpdateId = updateId;

        const existingMsg = db.prepare(`
          SELECT id FROM comm_messages WHERE organization_id = ? AND external_update_id = ?
        `).get(organizationId, updateId);
        if (existingMsg) {
          duplicates += 1;
          continue;
        }

        const msg = update.message || update.edited_message;
        if (!msg || !msg.chat) continue;
        if (msg.chat.type && msg.chat.type !== 'private') continue;
        const text = String(msg.text || msg.caption || '').trim();
        const attachments = [];
        if (Array.isArray(msg.photo) && msg.photo.length) {
          const largest = msg.photo[msg.photo.length - 1];
          attachments.push({ type: 'photo', fileId: largest.file_id, width: largest.width, height: largest.height });
        }
        if (msg.document?.file_id) {
          attachments.push({ type: 'document', fileId: msg.document.file_id, fileName: msg.document.file_name || 'attachment', mimeType: msg.document.mime_type || '' });
        }
        if ((!text || text.startsWith('/')) && !attachments.length) continue;

        const chatId = String(msg.chat.id);
        const participantName = [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ').trim() ||
          (msg.chat.username ? `@${msg.chat.username}` : `Telegram #${chatId}`);
        const msgTime = msg.date ? new Date(Number(msg.date) * 1000).toISOString() : new Date().toISOString();

        let thread = db.prepare(`
          SELECT * FROM comm_threads WHERE organization_id = ? AND channel = 'telegram' AND external_chat_id = ?
        `).get(organizationId, chatId);
        if (thread?.blocked) continue;

        if (!thread) {
          const threadId = randomUUID();
          db.prepare(`
            INSERT INTO comm_threads (
              id, organization_id, channel, external_chat_id, participant_name,
              status, blocked, unread_count, last_message_at, created_at, updated_at
            ) VALUES (?, ?, 'telegram', ?, ?, 'open', 0, 1, ?, ?, ?)
          `).run(threadId, organizationId, chatId, participantName, msgTime, msgTime, msgTime);
          thread = { id: threadId };
        } else {
          db.prepare(`
            UPDATE comm_threads SET status = 'open', participant_name = ?,
              unread_count = unread_count + 1, last_message_at = ?, updated_at = ?
            WHERE id = ?
          `).run(participantName, msgTime, new Date().toISOString(), thread.id);
        }

        const msgId = randomUUID();
        db.prepare(`
          INSERT INTO comm_messages (
            id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
            visibility, delivery_status, external_message_id, external_update_id, attachments_json, created_at
          ) VALUES (?, ?, ?, 'resident', ?, ?, ?, 'external', 'received', ?, ?, ?, ?)
        `).run(
          msgId, organizationId, thread.id, chatId, participantName,
          (text || '[Attachment]').slice(0, 4000),
          msg.message_id ? String(msg.message_id) : '',
          updateId,
          JSON.stringify(attachments),
          msgTime
        );
        ingested += 1;
        if (actorId) {
          notifyStaff('message', `Telegram: ${participantName}`, (text || 'Attachment received').slice(0, 200), 'comm_thread', thread.id, '');
        }
      }

      if (cfg && maxUpdateId > Number(cfg.last_update_id || 0)) {
        db.prepare('UPDATE telegram_configs SET last_update_id = ?, last_poll_at = ?, last_error = ? WHERE organization_id = ?')
          .run(maxUpdateId, new Date().toISOString(), '', organizationId);
      }
      return { ingested, duplicates, maxUpdateId };
    });
    return tx.immediate();
  }

  async function dispatchQueuedTelegramOutbound(organizationId) {
    const cfg = getConfigRow(organizationId);
    if (!cfg || !['polling', 'webhook'].includes(cfg.mode) || !cfg.bot_token) {
      return { dispatched: 0, failed: 0, skipped: true };
    }
    const pending = db.prepare(`
      SELECT m.id, m.body, t.external_chat_id, t.blocked
      FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external' AND m.delivery_status = 'queued'
      ORDER BY m.created_at ASC LIMIT 25
    `).all(organizationId);
    let dispatched = 0;
    let failed = 0;
    for (const item of pending) {
      if (item.blocked || !item.external_chat_id) {
        db.prepare("UPDATE comm_messages SET delivery_status = 'failed', delivery_error = ? WHERE id = ?")
          .run(item.blocked ? 'Participant is blocked.' : 'Missing Telegram chat_id.', item.id);
        failed += 1;
        continue;
      }
      try {
        const sent = await telegramApi(cfg.bot_token, 'sendMessage', {
          chat_id: item.external_chat_id,
          text: item.body
        });
        db.prepare("UPDATE comm_messages SET delivery_status = 'sent', delivery_error = '', external_message_id = ? WHERE id = ?")
          .run(sent?.message_id ? String(sent.message_id) : '', item.id);
        dispatched += 1;
      } catch (err) {
        const permanent = err.status === 400 || err.status === 403;
        db.prepare('UPDATE comm_messages SET delivery_status = ?, delivery_error = ? WHERE id = ?')
          .run(permanent ? 'failed' : 'queued', String(err.message || 'Delivery error').slice(0, 300), item.id);
        if (permanent) failed += 1;
        else {
          db.prepare('UPDATE telegram_configs SET last_error = ? WHERE organization_id = ?')
            .run(String(err.message || '').slice(0, 300), organizationId);
          break;
        }
      }
    }
    return { dispatched, failed, skipped: false };
  }

  app.get('/api/integrations/telegram', authenticate, requireStaff, (req, res) => {
    res.json(serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id));
  });

  app.put('/api/admin/integrations/telegram', authenticate, requireAdmin, async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const existing = getConfigRow(req.user.organization_id);
      const mode = ['disabled', 'demo', 'polling', 'webhook'].includes(body.mode) ? body.mode : (existing?.mode || 'disabled');
      const incomingToken = body.botToken !== undefined ? String(body.botToken || '').trim() : (existing?.bot_token || '');
      const webhookSecret = body.webhookSecret !== undefined
        ? validate.optionalText(body.webhookSecret, 128)
        : (existing?.webhook_secret || '');

      let botUsername = existing?.bot_username || '';
      let botId = existing?.bot_id || '';
      let lastError = '';

      if ((mode === 'polling' || mode === 'webhook') && !incomingToken) {
        return res.status(400).json({ error: 'A Telegram Bot API token is required when enabling polling or webhook mode.' });
      }
      if (incomingToken && !/^\d+:[A-Za-z0-9_-]{20,}$/.test(incomingToken)) {
        return res.status(400).json({ error: 'Telegram bot token format is invalid.' });
      }
      if ((mode === 'polling' || mode === 'webhook') && body.verifyConnection !== false && incomingToken) {
        try {
          const me = await telegramApi(incomingToken, 'getMe', {});
          botUsername = me?.username || botUsername;
          botId = me?.id ? String(me.id) : botId;
        } catch (err) {
          lastError = err.message || 'Could not reach Telegram Bot API.';
          if (body.strictVerify) return res.status(502).json({ error: lastError });
        }
      }

      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO telegram_configs (
          organization_id, mode, bot_token, bot_username, bot_id, webhook_secret,
          last_update_id, last_poll_at, last_error, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET
          mode = excluded.mode,
          bot_token = excluded.bot_token,
          bot_username = excluded.bot_username,
          bot_id = excluded.bot_id,
          webhook_secret = excluded.webhook_secret,
          last_error = excluded.last_error,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).run(
        req.user.organization_id, mode, incomingToken, botUsername, botId, webhookSecret,
        Number(existing?.last_update_id || 0), existing?.last_poll_at || null, lastError, req.user.id, now
      );
      writeAudit('integration', 'telegram', req.user.id, 'configured', { mode, botUsername });
      res.json(serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/integrations/telegram/poll', authenticate, requireStaff, async (req, res) => {
    try {
      const cfg = getConfigRow(req.user.organization_id);
      if (!cfg || !['polling', 'webhook'].includes(cfg.mode) || !cfg.bot_token) {
        return res.status(409).json({
          error: 'Telegram live integration is not configured for this organization.',
          config: serializeConfig(cfg, req.user.organization_id)
        });
      }
      const outbound = await dispatchQueuedTelegramOutbound(req.user.organization_id);
      const offset = Number(cfg.last_update_id || 0) ? Number(cfg.last_update_id) + 1 : 0;
      const updates = await telegramApi(cfg.bot_token, 'getUpdates', {
        offset,
        timeout: 0,
        allowed_updates: ['message', 'edited_message']
      });
      const inbound = ingestTelegramUpdates(req.user.organization_id, updates, req.user.id);
      db.prepare('UPDATE telegram_configs SET last_poll_at = ?, last_error = ? WHERE organization_id = ?')
        .run(new Date().toISOString(), '', req.user.organization_id);
      res.json({
        inbound,
        outbound,
        config: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
      });
    } catch (error) {
      db.prepare('UPDATE telegram_configs SET last_error = ? WHERE organization_id = ?')
        .run(String(error.message || 'Poll failed').slice(0, 300), req.user.organization_id);
      res.status(502).json({
        error: error.message || 'Telegram sync failed.',
        config: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
      });
    }
  });

  app.post('/api/integrations/telegram/webhook/:slug', (req, res) => {
    const slug = String(req.params.slug || '').trim().toLowerCase();
    const org = db.prepare("SELECT id FROM organizations WHERE slug = ? AND status = 'active'").get(slug);
    if (!org) return res.status(404).json({ error: 'Organization not found.' });
    const cfg = getConfigRow(org.id);
    if (!cfg || cfg.mode !== 'webhook' || !cfg.webhook_secret) {
      return res.status(403).json({ error: 'Telegram webhook is not enabled for this organization.' });
    }
    if (!safeCompare(req.get('X-Telegram-Bot-Api-Secret-Token') || '', cfg.webhook_secret)) {
      return res.status(401).json({ error: 'Invalid webhook secret.' });
    }
    const update = req.body && typeof req.body === 'object' ? req.body : null;
    if (!update || !Number.isSafeInteger(Number(update.update_id))) {
      return res.status(400).json({ error: 'Valid Telegram update payload is required.' });
    }
    const result = ingestTelegramUpdates(org.id, [update], 'webhook');
    res.json({ ok: true, ...result });
  });

  app.get('/api/communications/threads', authenticate, requireStaff, (req, res) => {
    const channel = String(req.query.channel || '').trim();
    const status = String(req.query.status || '').trim();
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = db.prepare(`
      SELECT t.*,
        staff.display_name AS assigned_staff_name,
        lm.body AS last_message_body,
        lm.sender_type AS last_message_sender_type,
        lm.delivery_status AS last_message_delivery,
        wo.reference AS linked_wo_ref, wo.status AS linked_wo_status,
        inc.reference AS linked_inc_ref, inc.status AS linked_inc_status,
        outg.title AS linked_outage_title, outg.status AS linked_outage_status, outg.estimated_restore_at AS linked_outage_eta
      FROM comm_threads t
      LEFT JOIN users staff ON staff.id = t.assigned_staff_id
      LEFT JOIN comm_messages lm ON lm.id = (
        SELECT m2.id FROM comm_messages m2 WHERE m2.thread_id = t.id ORDER BY m2.created_at DESC LIMIT 1
      )
      LEFT JOIN work_orders wo ON wo.id = t.linked_work_order_id
      LEFT JOIN incidents inc ON inc.id = t.linked_incident_id
      LEFT JOIN outages outg ON outg.id = t.linked_outage_id
      WHERE t.organization_id = ?
      ORDER BY t.unread_count DESC, t.last_message_at DESC
      LIMIT 300
    `).all(req.user.organization_id);

    const filtered = rows.filter((r) => {
      if (channel && channel !== 'all' && r.channel !== channel) return false;
      if (status && status !== 'all' && r.status !== status) return false;
      if (q && ![r.participant_name, r.participant_address, r.participant_phone, r.last_message_body, r.linked_wo_ref, r.linked_inc_ref]
        .some((v) => String(v || '').toLowerCase().includes(q))) return false;
      return true;
    });

    res.json({
      threads: filtered.map((r) => serializeThread(r, {
        linkedWorkOrder: r.linked_work_order_id ? { id: r.linked_work_order_id, reference: r.linked_wo_ref || '', status: r.linked_wo_status || '' } : null,
        linkedIncident: r.linked_incident_id ? { id: r.linked_incident_id, reference: r.linked_inc_ref || '', status: r.linked_inc_status || '' } : null,
        linkedOutage: r.linked_outage_id ? { id: r.linked_outage_id, title: r.linked_outage_title || '', status: r.linked_outage_status || '', estimatedRestoreAt: r.linked_outage_eta || '' } : null
      })),
      telegram: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
    });
  });

  app.post('/api/communications/threads', authenticate, requireStaff, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const channel = ['telegram', 'mobile', 'phone', 'internal', 'work_order', 'incident'].includes(body.channel)
        ? body.channel
        : 'phone';
      const participantName = validate.text(body.participantName, 'Participant name', 2, 120);
      const participantPhone = validate.optionalText(body.participantPhone, 40);
      const participantAddress = validate.optionalText(body.participantAddress, 240);
      const initialBody = validate.optionalText(body.initialMessage, 4000);
      const externalChatId = validate.optionalText(body.externalChatId, 80);
      const now = new Date().toISOString();
      const threadId = randomUUID();

      db.transaction(() => {
        db.prepare(`
          INSERT INTO comm_threads (
            id, organization_id, channel, external_chat_id, participant_name, participant_phone,
            participant_address, assigned_staff_id, status, unread_count, last_message_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
        `).run(
          threadId, req.user.organization_id, channel, externalChatId, participantName,
          participantPhone, participantAddress, req.user.id, initialBody ? 1 : 0, now, now, now
        );
        if (initialBody) {
          db.prepare(`
            INSERT INTO comm_messages (
              id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
              visibility, delivery_status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'external', 'received', ?)
          `).run(
            randomUUID(), req.user.organization_id, threadId,
            body.senderType === 'staff' ? 'staff' : 'resident',
            body.senderType === 'staff' ? req.user.id : externalChatId,
            body.senderType === 'staff' ? req.user.display_name : participantName,
            initialBody, now
          );
        }
      }).immediate();
      writeAudit('comm_thread', threadId, req.user.id, 'created', { channel, participantName });
      const row = db.prepare('SELECT * FROM comm_threads WHERE id = ?').get(threadId);
      res.status(201).json(serializeThread(row));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/communications/threads/:id/messages', authenticate, requireStaff, (req, res) => {
    const thread = db.prepare('SELECT * FROM comm_threads WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!thread) return res.status(404).json({ error: 'Conversation thread not found.' });
    const rows = db.prepare(`
      SELECT * FROM comm_messages WHERE thread_id = ? AND organization_id = ? ORDER BY created_at ASC LIMIT 1000
    `).all(thread.id, req.user.organization_id);
    res.json(rows.map(serializeCommMessage));
  });

  app.post('/api/communications/threads/:id/messages', authenticate, requireStaff, async (req, res, next) => {
    try {
      const thread = db.prepare('SELECT * FROM comm_threads WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!thread) return res.status(404).json({ error: 'Conversation thread not found.' });
      if (thread.blocked) return res.status(409).json({ error: 'This participant is blocked.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const text = validate.text(body.body, 'Message', 1, 4000);
      const visibility = body.visibility === 'internal' ? 'internal' : 'external';
      const now = new Date().toISOString();
      const id = randomUUID();
      const cfg = getConfigRow(req.user.organization_id);

      let deliveryStatus = visibility === 'internal' ? 'delivered' : 'sent';
      let deliveryError = '';
      if (visibility === 'external' && thread.channel === 'telegram') {
        if (cfg && ['polling', 'webhook'].includes(cfg.mode) && cfg.bot_token && thread.external_chat_id) {
          deliveryStatus = 'queued';
        } else if (cfg?.mode === 'demo') {
          deliveryStatus = 'delivered';
        } else {
          deliveryStatus = 'queued';
          deliveryError = 'Telegram bot token not configured; reply queued locally.';
        }
      }

      db.transaction(() => {
        db.prepare(`
          INSERT INTO comm_messages (
            id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
            visibility, delivery_status, delivery_error, created_at
          ) VALUES (?, ?, ?, 'staff', ?, ?, ?, ?, ?, ?, ?)
        `).run(id, req.user.organization_id, thread.id, req.user.id, req.user.display_name, text, visibility, deliveryStatus, deliveryError, now);
        db.prepare(`
          UPDATE comm_threads SET assigned_staff_id = COALESCE(assigned_staff_id, ?),
            last_message_at = ?, updated_at = ?, unread_count = 0
          WHERE id = ?
        `).run(req.user.id, now, now, thread.id);
      }).immediate();

      if (deliveryStatus === 'queued' && thread.channel === 'telegram' && cfg?.bot_token && thread.external_chat_id) {
        await dispatchQueuedTelegramOutbound(req.user.organization_id).catch(() => {});
      }

      const saved = db.prepare('SELECT * FROM comm_messages WHERE id = ?').get(id);
      writeAudit('comm_thread', thread.id, req.user.id, visibility === 'internal' ? 'internal_note' : 'reply_sent', {
        channel: thread.channel,
        deliveryStatus: saved.delivery_status
      });
      res.status(201).json(serializeCommMessage(saved));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/communications/threads/:id/read', authenticate, requireStaff, (req, res) => {
    const result = db.prepare('UPDATE comm_threads SET unread_count = 0 WHERE id = ? AND organization_id = ?')
      .run(req.params.id, req.user.organization_id);
    if (!result.changes) return res.status(404).json({ error: 'Conversation thread not found.' });
    res.sendStatus(204);
  });

  app.patch('/api/communications/threads/:id', authenticate, requireStaff, (req, res) => {
    const existing = db.prepare('SELECT * FROM comm_threads WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Conversation thread not found.' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const status = ['open', 'pending', 'resolved', 'closed'].includes(body.status) ? body.status : existing.status;
    const blocked = body.blocked !== undefined ? Number(Boolean(body.blocked)) : existing.blocked;
    const assignedStaffId = body.assignedStaffId !== undefined ? (validate.optionalText(body.assignedStaffId, 80) || null) : existing.assigned_staff_id;
    const participantAddress = body.participantAddress !== undefined ? validate.optionalText(body.participantAddress, 240) : existing.participant_address;
    const linkedWorkOrderId = body.linkedWorkOrderId !== undefined ? (validate.optionalText(body.linkedWorkOrderId, 80) || null) : existing.linked_work_order_id;
    const linkedIncidentId = body.linkedIncidentId !== undefined ? (validate.optionalText(body.linkedIncidentId, 80) || null) : existing.linked_incident_id;
    const linkedOutageId = body.linkedOutageId !== undefined ? (validate.optionalText(body.linkedOutageId, 80) || null) : existing.linked_outage_id;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE comm_threads SET status = ?, blocked = ?, assigned_staff_id = ?, participant_address = ?,
        linked_work_order_id = ?, linked_incident_id = ?, linked_outage_id = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(status, blocked, assignedStaffId, participantAddress, linkedWorkOrderId, linkedIncidentId, linkedOutageId, now, existing.id, req.user.organization_id);
    writeAudit('comm_thread', existing.id, req.user.id, 'updated', { status, blocked: Boolean(blocked), linkedWorkOrderId, linkedOutageId });
    res.json(serializeThread(db.prepare('SELECT * FROM comm_threads WHERE id = ?').get(existing.id)));
  });

  app.post('/api/communications/threads/:id/create-request', authenticate, requireStaff, (req, res, next) => {
    try {
      const thread = db.prepare('SELECT * FROM comm_threads WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!thread) return res.status(404).json({ error: 'Conversation thread not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const lastResidentMsg = db.prepare(`
        SELECT body FROM comm_messages WHERE thread_id = ? AND sender_type = 'resident' ORDER BY created_at DESC LIMIT 1
      `).get(thread.id);
      const address = validate.text(body.address || thread.participant_address, 'Address', 3, 240);
      const description = validate.text(body.description || lastResidentMsg?.body || '', 'Description', 5, 2000);
      const category = validate.optionalText(body.category, 80) || 'Leak';
      const serviceDomain = ['water_supply', 'sewer', 'general'].includes(body.serviceDomain) ? body.serviceDomain : 'water_supply';
      const priority = ['low', 'normal', 'high', 'critical'].includes(body.priority) ? body.priority : 'high';
      const district = validate.optionalText(body.district, 120);
      const coords = validate.location(body.location);
      const woId = randomUUID();
      const now = new Date().toISOString();
      const ref = `WO-${now.slice(0, 10).replaceAll('-', '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const source = thread.channel === 'telegram' ? 'telegram' : thread.channel === 'mobile' ? 'mobile' : 'phone';

      db.transaction(() => {
        db.prepare(`
          INSERT INTO work_orders (
            id, reference, category, service_domain, description, address, district,
            reporter_name, reporter_phone, priority, status, source, source_channel_id,
            latitude, longitude, created_by, created_at, updated_at, organization_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'triaged', ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          woId, ref, category, serviceDomain, description, address, district,
          thread.participant_name, thread.participant_phone, priority, source, thread.id,
          coords.latitude, coords.longitude, req.user.id, now, now, req.user.organization_id
        );
        db.prepare(`
          UPDATE comm_threads SET linked_work_order_id = ?, participant_address = ?, updated_at = ?
          WHERE id = ?
        `).run(woId, address, now, thread.id);
        writeAudit('work_order', woId, req.user.id, 'created_from_communication', { threadId: thread.id, channel: thread.channel });
      }).immediate();

      res.status(201).json({
        workOrderId: woId,
        reference: ref,
        threadId: thread.id
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/communications/threads/:id/link-outage', authenticate, requireStaff, async (req, res, next) => {
    try {
      const thread = db.prepare('SELECT * FROM comm_threads WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!thread) return res.status(404).json({ error: 'Conversation thread not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const outage = db.prepare('SELECT * FROM outages WHERE id = ? AND organization_id = ?')
        .get(body.outageId, req.user.organization_id);
      if (!outage) return res.status(404).json({ error: 'Outage not found.' });

      const now = new Date().toISOString();
      const enquiryId = randomUUID();
      const replyText = validate.optionalText(body.replyBody, 2000);

      db.transaction(() => {
        db.prepare(`
          INSERT INTO outage_enquiries (
            id, organization_id, outage_id, source, caller_name, caller_phone, address, note, thread_id, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          enquiryId, req.user.organization_id, outage.id, thread.channel,
          thread.participant_name, thread.participant_phone,
          validate.optionalText(body.address || thread.participant_address || outage.address, 240),
          validate.optionalText(body.note || 'Linked resident enquiry to active outage', 1000),
          thread.id, req.user.id, now
        );
        db.prepare('UPDATE comm_threads SET linked_outage_id = ?, updated_at = ? WHERE id = ?')
          .run(outage.id, now, thread.id);
        if (replyText) {
          db.prepare(`
            INSERT INTO comm_messages (
              id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
              visibility, delivery_status, created_at
            ) VALUES (?, ?, ?, 'staff', ?, ?, ?, 'external', 'queued', ?)
          `).run(randomUUID(), req.user.organization_id, thread.id, req.user.id, req.user.display_name, replyText, now);
        }
        writeAudit('outage', outage.id, req.user.id, 'enquiry_linked', { enquiryId, threadId: thread.id, channel: thread.channel });
      }).immediate();

      if (replyText && thread.channel === 'telegram') {
        await dispatchQueuedTelegramOutbound(req.user.organization_id).catch(() => {});
      }
      res.status(201).json({ enquiryId, outageId: outage.id, threadId: thread.id });
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { registerTelegramAndCommunicationRoutes };
