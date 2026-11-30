const { initializeInsertedOrder } = require('../lib/workflow');
const {
  randomUUID,
  timingSafeEqual
} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const validate = require('../validation');
const { encryptSecret, decryptSecret } = require('../lib/integration-secrets');
const { canonicalAddressKey } = require('../gis/address-match');
const { getExternalThreadProvider, relayEnabled } = require('./comm-providers');

const MAX_OUTBOX_ATTEMPTS = 8;
const CLAIM_LEASE_MS = 60_000;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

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

function detectAllowedMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return '';
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('ascii', 0, 4) === '%PDF') return 'application/pdf';
  return '';
}

function safeDownloadName(name) {
  return String(name || 'attachment').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'attachment';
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

async function fetchTelegramFileBuffer(botToken, filePath) {
  const safePath = String(filePath || '').replace(/^\/+/, '');
  const response = await fetch(`https://api.telegram.org/file/bot${botToken}/${safePath}`, {
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined
  });
  if (!response.ok) {
    throw new Error(`Telegram file download failed (HTTP ${response.status}).`);
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new Error('Telegram attachment exceeds 8 MB limit.');
  }
  return buf;
}

function serializeThread(row, linked = {}) {
  return {
    id: row.id,
    channel: row.channel,
    externalChatId: row.external_chat_id || '',
    externalProvider: getExternalThreadProvider(row),
    supportThreadId: row.support_thread_id || '',
    residentUserId: row.resident_user_id || '',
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
    lastMessagePreview: row.last_message_body || '',
    lastMessageBody: row.last_message_body || '',
    lastMessageSenderType: row.last_message_sender_type || '',
    lastMessageDelivery: row.last_message_delivery || '',
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...linked
  };
}

function serializeCommMessage(row, storedAttachments = []) {
  let rawAttachments = [];
  try { rawAttachments = JSON.parse(row.attachments_json || '[]'); } catch { rawAttachments = []; }
  const attachments = storedAttachments.length
    ? storedAttachments.map((a) => ({
        id: a.id,
        fileName: a.file_name,
        mimeType: a.mime_type,
        byteSize: Number(a.byte_size || 0),
        downloadStatus: a.download_status,
        downloadError: a.download_error || '',
        contentUrl: a.download_status === 'ready' ? `/api/communications/attachments/${a.id}/content` : ''
      }))
    : rawAttachments;
  return {
    id: row.id,
    threadId: row.thread_id,
    senderType: row.sender_type,
    senderId: row.sender_id || '',
    senderName: row.sender_name,
    body: row.body,
    visibility: row.visibility,
    deliveryStatus: row.delivery_status,
    deliveryPhase: row.delivery_phase || row.delivery_status,
    deliveryError: row.delivery_error || '',
    attemptCount: Number(row.attempt_count || 0),
    nextRetryAt: row.next_retry_at || '',
    sentAt: row.sent_at || '',
    externalMessageId: row.external_message_id || '',
    attachments,
    createdAt: row.created_at
  };
}

function registerTelegramAndCommunicationRoutes(app, ctx, options = {}) {
  const { db, authenticate, requireStaff, requireAdmin, writeAudit, notifyStaff, notifyUser, attachmentDirectory, integrationKey: keyInfo } = ctx;
  const telegramApi = options.telegramApi || callTelegramBotApi;
  const telegramFileFetcher = options.telegramFileFetcher || fetchTelegramFileBuffer;
  const commAttachDir = path.join(attachmentDirectory || path.join(path.dirname(db.name || '.'), 'attachments'), 'comm');
  fs.mkdirSync(commAttachDir, { recursive: true, mode: 0o700 });

  const workerId = `tg-worker-${randomUUID().slice(0, 8)}`;
  const activePolls = new Set();
  const activeOutboxFlushes = new Set();
  const pollTimers = new Map();
  const backgroundTasks = new Set();
  let outboxSweepTimer = null;
  let stopped = false;

  function getConfigRow(organizationId) {
    return db.prepare('SELECT * FROM telegram_configs WHERE organization_id = ?').get(organizationId);
  }

  function readBotToken(row) {
    if (!row || !keyInfo.key) return '';
    if (row.bot_token_enc) return decryptSecret(row.bot_token_enc, keyInfo.key);
    return String(row.bot_token || '').trim();
  }

  function serializeConfig(row, organizationId) {
    const token = readBotToken(row);
    const pendingOutbound = db.prepare(`
      SELECT COUNT(*) AS count FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external' AND m.delivery_status = 'queued'
    `).get(organizationId).count;
    const retryingOutbound = db.prepare(`
      SELECT COUNT(*) AS count FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external'
        AND m.delivery_status = 'queued' AND m.delivery_phase = 'retry_scheduled'
    `).get(organizationId).count;
    const failedOutbound = db.prepare(`
      SELECT COUNT(*) AS count FROM comm_messages m
      JOIN comm_threads t ON t.id = m.thread_id
      WHERE m.organization_id = ? AND t.channel = 'telegram'
        AND m.sender_type = 'staff' AND m.visibility = 'external' AND m.delivery_status = 'failed'
    `).get(organizationId).count;
    const mode = row?.mode || 'disabled';
    const configured = (mode === 'polling' || mode === 'webhook') && Boolean(token);
    const channelHealth = mode === 'disabled'
      ? 'disabled'
      : mode === 'demo'
        ? 'demo'
        : !configured
          ? 'disconnected'
          : row?.last_error || Number(row?.consecutive_errors || 0) > 0
            ? 'degraded'
            : 'connected';
    return {
      mode,
      status: channelHealth,
      configured,
      channelHealth,
      pollingWorkerActive: mode === 'polling' && pollTimers.has(organizationId),
      deliveryGuarantee: 'at_least_once_external_api',
      tokenEncrypted: Boolean(row?.bot_token_enc),
      tokenStorageSecurity: keyInfo.source,
      botUsername: row?.bot_username || '',
      botId: row?.bot_id || '',
      hasToken: Boolean(token),
      maskedToken: maskToken(token),
      webhookUrl: row?.webhook_url || '',
      hasWebhookSecret: Boolean(row?.webhook_secret),
      pollIntervalMs: Number(row?.poll_interval_ms || 5000),
      lastUpdateId: Number(row?.last_update_id || 0),
      lastPollAt: row?.last_poll_at || '',
      lastPollOkAt: row?.last_poll_ok_at || '',
      lastWebhookAt: row?.last_webhook_at || '',
      consecutiveErrors: Number(row?.consecutive_errors || 0),
      backoffUntil: row?.backoff_until || '',
      lastError: row?.last_error || '',
      pendingOutbound: Number(pendingOutbound || 0),
      retryingOutbound: Number(retryingOutbound || 0),
      failedOutbound: Number(failedOutbound || 0),
      updatedAt: row?.updated_at || ''
    };
  }

  /**
   * Sync mobile resident support threads into unified comm_threads so staff
   * can view and reply to all channels in one Communication Center.
   */
  function syncSupportThreadsForOrg(organizationId) {
    const supportThreads = db.prepare(`
      SELECT st.*, u.display_name AS resident_name, u.phone AS resident_phone,
        (SELECT sa.service_address FROM service_accounts sa
          WHERE sa.organization_id = st.organization_id AND sa.contact_user_id = st.resident_id
          ORDER BY sa.updated_at DESC LIMIT 1) AS resident_address
      FROM support_threads st
      JOIN users u ON u.id = st.resident_id
      WHERE st.organization_id = ?
      ORDER BY st.updated_at DESC LIMIT 200
    `).all(organizationId);

    for (const st of supportThreads) {
      let commThread = db.prepare(`
        SELECT id FROM comm_threads WHERE organization_id = ? AND support_thread_id = ?
      `).get(organizationId, st.id);
      const addr = st.resident_address || '';
      if (!commThread) {
        const tid = randomUUID();
        db.prepare(`
          INSERT INTO comm_threads (
            id, organization_id, channel, external_chat_id, support_thread_id, resident_user_id,
            participant_name, participant_phone, participant_address, canonical_address_key,
            assigned_staff_id, status, blocked, unread_count, last_message_at, created_at, updated_at
          ) VALUES (?, ?, 'mobile', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
        `).run(
          tid, organizationId, `mobile-support:${st.id}`, st.id, st.resident_id,
          st.resident_name || 'Resident', st.resident_phone || '', addr, canonicalAddressKey(addr),
          st.assigned_staff_id || null, st.status === 'closed' ? 'closed' : 'open',
          st.updated_at, st.created_at, st.updated_at
        );
        commThread = { id: tid };
      }

      const missingMsgs = db.prepare(`
        SELECT sm.*, u.display_name AS author_name, u.role AS author_role
        FROM support_messages sm
        JOIN users u ON u.id = sm.author_id
        WHERE sm.thread_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM comm_messages cm
            WHERE cm.thread_id = ? AND cm.support_message_id = sm.id
          )
        ORDER BY sm.created_at ASC
      `).all(st.id, commThread.id);

      let addedResident = 0;
      let latestAt = null;
      for (const sm of missingMsgs) {
        const isResident = sm.author_role === 'resident';
        db.prepare(`
          INSERT INTO comm_messages (
            id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
            visibility, delivery_status, delivery_phase, support_message_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'external', ?, ?, ?, ?)
        `).run(
          randomUUID(), organizationId, commThread.id,
          isResident ? 'resident' : 'staff', sm.author_id, sm.author_name || 'User',
          sm.body, isResident ? 'received' : 'delivered',
          isResident ? 'received' : 'delivered_in_app',
          sm.id, sm.created_at
        );
        if (isResident) addedResident += 1;
        latestAt = sm.created_at;
      }
      if (missingMsgs.length) {
        db.prepare(`
          UPDATE comm_threads
          SET status = CASE WHEN ? > 0 THEN 'open' ELSE status END,
            unread_count = unread_count + ?,
            last_message_at = CASE WHEN ? > last_message_at THEN ? ELSE last_message_at END,
            updated_at = ?
          WHERE id = ?
        `).run(addedResident, addedResident, latestAt, latestAt, new Date().toISOString(), commThread.id);
      }
    }
  }

  async function downloadPendingAttachments(organizationId, attachmentRows) {
    const cfg = getConfigRow(organizationId);
    const botToken = readBotToken(cfg);
    if (!botToken || !attachmentRows.length) return;
    for (const att of attachmentRows) {
      if (!att.externalFileId) continue;
      try {
        const fileInfo = await telegramApi(botToken, 'getFile', { file_id: att.externalFileId });
        if (!fileInfo?.file_path) throw new Error('Telegram getFile did not return file_path.');
        const buffer = await telegramFileFetcher(botToken, fileInfo.file_path);
        const detectedMime = detectAllowedMime(buffer);
        if (!detectedMime) {
          throw new Error('Attachment type not permitted (only JPEG, PNG, WebP, PDF allowed).');
        }
        const storageName = `${att.id}.bin`;
        fs.writeFileSync(path.join(commAttachDir, storageName), buffer, { mode: 0o600 });
        db.prepare(`
          UPDATE comm_attachments
          SET mime_type = ?, byte_size = ?, storage_name = ?, download_status = 'ready', download_error = ''
          WHERE id = ?
        `).run(detectedMime, buffer.length, storageName, att.id);
      } catch (err) {
        db.prepare(`
          UPDATE comm_attachments SET download_status = 'failed', download_error = ? WHERE id = ?
        `).run(String(err.message || 'Download failed').slice(0, 300), att.id);
      }
    }
  }

  function ingestTelegramUpdates(organizationId, updates, actorId = null) {
    if (!Array.isArray(updates) || !updates.length) return { ingested: 0, duplicates: 0, maxUpdateId: null, attachmentsToFetch: [] };
    const attachmentsToFetch = [];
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
          attachments.push({ type: 'photo', fileId: largest.file_id, fileName: `telegram-photo-${updateId}.jpg`, mimeType: 'image/jpeg', width: largest.width, height: largest.height });
        }
        if (msg.document?.file_id) {
          attachments.push({ type: 'document', fileId: msg.document.file_id, fileName: safeDownloadName(msg.document.file_name || `telegram-doc-${updateId}`), mimeType: msg.document.mime_type || 'application/octet-stream' });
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
            visibility, delivery_status, delivery_phase, external_message_id, external_update_id, attachments_json, created_at
          ) VALUES (?, ?, ?, 'resident', ?, ?, ?, 'external', 'received', 'received', ?, ?, ?, ?)
        `).run(
          msgId, organizationId, thread.id, chatId, participantName,
          (text || '[Attachment]').slice(0, 4000),
          msg.message_id ? String(msg.message_id) : '',
          updateId,
          JSON.stringify(attachments),
          msgTime
        );

        for (const att of attachments) {
          const attId = randomUUID();
          db.prepare(`
            INSERT INTO comm_attachments (
              id, organization_id, thread_id, message_id, external_file_id,
              file_name, mime_type, download_status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
          `).run(attId, organizationId, thread.id, msgId, att.fileId || '', att.fileName || 'attachment', att.mimeType || 'application/octet-stream', msgTime);
          attachmentsToFetch.push({ id: attId, externalFileId: att.fileId });
        }

        ingested += 1;
        if (actorId) {
          notifyStaff('message', `Telegram: ${participantName}`, (text || 'Attachment received').slice(0, 200), 'comm_thread', thread.id, '');
        }
      }

      if (cfg && maxUpdateId > Number(cfg.last_update_id || 0)) {
        db.prepare('UPDATE telegram_configs SET last_update_id = ?, last_poll_at = ?, last_error = ? WHERE organization_id = ?')
          .run(maxUpdateId, new Date().toISOString(), '', organizationId);
      }
      return { ingested, duplicates, maxUpdateId, attachmentsToFetch };
    });
    return tx.immediate();
  }

  /**
   * Persistent outbound processor with DB lease claiming, concurrent-send mutex,
   * Telegram 429 retry_after handling, and bounded exponential backoff.
   */
  async function dispatchQueuedTelegramOutbound(organizationId, { ignoreBackoff = false } = {}) {
    if (activeOutboxFlushes.has(organizationId)) {
      return { dispatched: 0, failed: 0, retrying: 0, skipped: true, reason: 'already_in_flight' };
    }
    const cfg = getConfigRow(organizationId);
    const botToken = readBotToken(cfg);
    if (!cfg || !['polling', 'webhook'].includes(cfg.mode) || !botToken) {
      return { dispatched: 0, failed: 0, retrying: 0, skipped: true, reason: 'not_live_mode' };
    }
    const nowMs = Date.now();
    if (!ignoreBackoff && cfg.backoff_until && new Date(cfg.backoff_until).getTime() > nowMs) {
      return { dispatched: 0, failed: 0, retrying: 0, skipped: true, reason: 'backoff_active' };
    }

    activeOutboxFlushes.add(organizationId);
    try {
      const nowIso = new Date(nowMs).toISOString();
      const staleClaimIso = new Date(nowMs - CLAIM_LEASE_MS).toISOString();

      // Atomically claim due messages so concurrent workers cannot double-send
      const claimed = db.transaction(() => {
        const candidates = db.prepare(`
          SELECT m.id, m.body, m.attempt_count, t.external_chat_id, t.blocked
          FROM comm_messages m
          JOIN comm_threads t ON t.id = m.thread_id
          WHERE m.organization_id = ? AND t.channel = 'telegram'
            AND m.sender_type = 'staff' AND m.visibility = 'external'
            AND m.delivery_status = 'queued'
            AND (m.next_retry_at IS NULL OR m.next_retry_at <= ? OR ? = 1)
            AND (m.claimed_at IS NULL OR m.claimed_at <= ?)
          ORDER BY m.created_at ASC LIMIT 20
        `).all(organizationId, nowIso, ignoreBackoff ? 1 : 0, staleClaimIso);

        const claimStmt = db.prepare(`
          UPDATE comm_messages
          SET claimed_by = ?, claimed_at = ?, delivery_phase = 'sending'
          WHERE id = ? AND delivery_status = 'queued' AND (claimed_at IS NULL OR claimed_at <= ?)
        `);
        const locked = [];
        for (const item of candidates) {
          const r = claimStmt.run(workerId, nowIso, item.id, staleClaimIso);
          if (r.changes === 1) locked.push(item);
        }
        return locked;
      }).immediate();

      let dispatched = 0;
      let failed = 0;
      let retrying = 0;

      for (const item of claimed) {
        if (item.blocked || !item.external_chat_id) {
          db.prepare(`
            UPDATE comm_messages
            SET delivery_status = 'failed', delivery_phase = 'failed',
              delivery_error = ?, claimed_by = '', claimed_at = NULL
            WHERE id = ?
          `).run(item.blocked ? 'Participant is blocked.' : 'Missing Telegram chat_id.', item.id);
          failed += 1;
          continue;
        }
        const nextAttempt = Number(item.attempt_count || 0) + 1;
        try {
          const sent = await telegramApi(botToken, 'sendMessage', {
            chat_id: item.external_chat_id,
            text: item.body
          });
          const sentIso = new Date().toISOString();
          db.prepare(`
            UPDATE comm_messages
            SET delivery_status = 'sent', delivery_phase = 'sent_at_least_once',
              delivery_error = '', attempt_count = ?, next_retry_at = NULL,
              claimed_by = '', claimed_at = NULL, sent_at = ?, external_message_id = ?
            WHERE id = ?
          `).run(nextAttempt, sentIso, sent?.message_id ? String(sent.message_id) : '', item.id);
          db.prepare('UPDATE telegram_configs SET consecutive_errors = 0, backoff_until = NULL, last_error = ? WHERE organization_id = ?')
            .run('', organizationId);
          dispatched += 1;
        } catch (err) {
          const status = Number(err.status || 503);
          const permanent = status === 400 || status === 401 || status === 403 || nextAttempt >= MAX_OUTBOX_ATTEMPTS;
          if (permanent) {
            db.prepare(`
              UPDATE comm_messages
              SET delivery_status = 'failed', delivery_phase = 'failed',
                delivery_error = ?, attempt_count = ?, next_retry_at = NULL,
                claimed_by = '', claimed_at = NULL
              WHERE id = ?
            `).run(String(err.message || 'Permanent Telegram delivery failure').slice(0, 300), nextAttempt, item.id);
            failed += 1;
          } else {
            const backoffMs = status === 429 && Number(err.retryAfter) > 0
              ? Math.min(300_000, Number(err.retryAfter) * 1000)
              : Math.min(300_000, 2000 * (2 ** Math.min(6, nextAttempt - 1)));
            const retryIso = new Date(Date.now() + backoffMs).toISOString();
            db.prepare(`
              UPDATE comm_messages
              SET delivery_status = 'queued', delivery_phase = 'retry_scheduled',
                delivery_error = ?, attempt_count = ?, next_retry_at = ?,
                claimed_by = '', claimed_at = NULL
              WHERE id = ?
            `).run(String(err.message || 'Temporary delivery error').slice(0, 300), nextAttempt, retryIso, item.id);
            db.prepare(`
              UPDATE telegram_configs
              SET consecutive_errors = consecutive_errors + 1, backoff_until = ?, last_error = ?
              WHERE organization_id = ?
            `).run(retryIso, String(err.message || '').slice(0, 300), organizationId);
            retrying += 1;
            // Respect rate limit / outage for this org rather than hammering remaining messages
            break;
          }
        }
      }
      return { dispatched, failed, retrying, skipped: false };
    } finally {
      activeOutboxFlushes.delete(organizationId);
    }
  }

  /**
   * Poll cycle for a single organization in polling mode (mutually exclusive with webhook mode).
   */
  async function runPollCycle(organizationId, actorId = 'telegram-poller') {
    if (activePolls.has(organizationId)) {
      return { skipped: true, reason: 'poll_in_flight' };
    }
    const cfg = getConfigRow(organizationId);
    const botToken = readBotToken(cfg);
    if (!cfg || cfg.mode !== 'polling' || !botToken) {
      return { skipped: true, reason: 'not_polling_mode' };
    }
    activePolls.add(organizationId);
    try {
      const outbound = await dispatchQueuedTelegramOutbound(organizationId);
      const offset = Number(cfg.last_update_id || 0) ? Number(cfg.last_update_id) + 1 : 0;
      const updates = await telegramApi(botToken, 'getUpdates', {
        offset,
        timeout: 0,
        allowed_updates: ['message', 'edited_message']
      });
      const inbound = ingestTelegramUpdates(organizationId, updates, actorId);
      if (inbound.attachmentsToFetch?.length) {
        await downloadPendingAttachments(organizationId, inbound.attachmentsToFetch);
      }
      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE telegram_configs
        SET last_poll_at = ?, last_poll_ok_at = ?, consecutive_errors = 0, backoff_until = NULL, last_error = ''
        WHERE organization_id = ?
      `).run(nowIso, nowIso, organizationId);
      return {
        inbound: { ingested: inbound.ingested, duplicates: inbound.duplicates, maxUpdateId: inbound.maxUpdateId },
        outbound,
        skipped: false
      };
    } catch (error) {
      const status = Number(error.status || 503);
      const nextErrs = Number(cfg.consecutive_errors || 0) + 1;
      const backoffMs = status === 429 && Number(error.retryAfter) > 0
        ? Math.min(300_000, Number(error.retryAfter) * 1000)
        : Math.min(120_000, 2000 * (2 ** Math.min(6, nextErrs - 1)));
      const retryIso = new Date(Date.now() + backoffMs).toISOString();
      db.prepare(`
        UPDATE telegram_configs
        SET last_poll_at = ?, consecutive_errors = ?, backoff_until = ?, last_error = ?
        WHERE organization_id = ?
      `).run(new Date().toISOString(), nextErrs, retryIso, String(error.message || 'Poll failed').slice(0, 300), organizationId);
      throw error;
    } finally {
      activePolls.delete(organizationId);
    }
  }

  function stopPollingForOrg(organizationId) {
    const t = pollTimers.get(organizationId);
    if (t) {
      clearTimeout(t);
      pollTimers.delete(organizationId);
    }
  }

  function schedulePollingForOrg(organizationId) {
    stopPollingForOrg(organizationId);
    if (stopped || options.disableAutonomousPolling) return;
    const cfg = getConfigRow(organizationId);
    if (!cfg || cfg.mode !== 'polling' || !readBotToken(cfg)) return;
    const interval = Math.max(2000, Math.min(60_000, Number(cfg.poll_interval_ms || 5000)));
    const backoffDelay = cfg.backoff_until ? Math.max(0, new Date(cfg.backoff_until).getTime() - Date.now()) : 0;
    const delay = Math.max(interval, backoffDelay);
    const timer = setTimeout(async () => {
      pollTimers.delete(organizationId);
      if (stopped) return;
      const task = runPollCycle(organizationId, 'telegram-poller');
      backgroundTasks.add(task);
      try {
        await task;
      } catch {
        // Error recorded in telegram_configs.last_error & backoff_until.
      } finally {
        backgroundTasks.delete(task);
        if (!stopped) schedulePollingForOrg(organizationId);
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    pollTimers.set(organizationId, timer);
  }

  function startAutonomousWorkers() {
    if (stopped || options.disableAutonomousPolling) return;
    const rows = db.prepare("SELECT organization_id FROM telegram_configs WHERE mode = 'polling'").all();
    for (const r of rows) schedulePollingForOrg(r.organization_id);
    if (!outboxSweepTimer) {
      outboxSweepTimer = setInterval(() => {
        if (stopped) return;
        const liveOrgs = db.prepare("SELECT organization_id FROM telegram_configs WHERE mode IN ('polling', 'webhook')").all();
        for (const r of liveOrgs) {
          const task = dispatchQueuedTelegramOutbound(r.organization_id);
          backgroundTasks.add(task);
          void task.then(
            () => backgroundTasks.delete(task),
            () => backgroundTasks.delete(task)
          );
        }
      }, 5000);
      if (typeof outboxSweepTimer.unref === 'function') outboxSweepTimer.unref();
    }
  }

  function stopAutonomousWorkers() {
    stopped = true;
    for (const orgId of [...pollTimers.keys()]) stopPollingForOrg(orgId);
    if (outboxSweepTimer) {
      clearInterval(outboxSweepTimer);
      outboxSweepTimer = null;
    }
    return Promise.allSettled(backgroundTasks);
  }

  // Start autonomous workers for any orgs already configured in polling/webhook mode
  startAutonomousWorkers();

  app.get('/api/integrations/telegram', authenticate, requireStaff, (req, res) => {
    res.json(serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id));
  });

  app.put('/api/admin/integrations/telegram', authenticate, requireAdmin, async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const existing = getConfigRow(req.user.organization_id);
      const mode = ['disabled', 'demo', 'polling', 'webhook'].includes(body.mode) ? body.mode : (existing?.mode || 'disabled');
      const incomingToken = body.botToken !== undefined
        ? String(body.botToken || '').trim()
        : readBotToken(existing);
      const webhookSecret = body.webhookSecret !== undefined
        ? validate.optionalText(body.webhookSecret, 128)
        : (existing?.webhook_secret || '');
      const webhookUrl = body.webhookUrl !== undefined
        ? validate.optionalText(body.webhookUrl, 300)
        : (existing?.webhook_url || '');
      const pollIntervalMs = body.pollIntervalMs !== undefined
        ? Math.max(1000, Math.min(60_000, Number.parseInt(body.pollIntervalMs, 10) || 5000))
        : Number(existing?.poll_interval_ms || 5000);

      let botUsername = existing?.bot_username || '';
      let botId = existing?.bot_id || '';
      let lastError = '';

      if (!keyInfo.key && (incomingToken || mode === 'polling' || mode === 'webhook')) {
        return res.status(503).json({ error: 'Integration encryption is unavailable. Configure AQUAOPS_INTEGRATION_SECRET or restore the private key file.' });
      }
      if ((mode === 'polling' || mode === 'webhook') && !incomingToken) {
        return res.status(400).json({ error: 'A Telegram Bot API token is required when enabling polling or webhook mode.' });
      }
      if (incomingToken && !/^\d+:[A-Za-z0-9_-]{20,}$/.test(incomingToken)) {
        return res.status(400).json({ error: 'Telegram bot token format is invalid.' });
      }
      if (mode === 'webhook') {
        if (!webhookSecret || webhookSecret.length < 12) {
          return res.status(400).json({ error: 'Webhook mode requires a webhook secret of at least 12 characters.' });
        }
        if (webhookUrl && !/^https:\/\//i.test(webhookUrl) && !(options.allowLocalWebhookUrl && /^http:\/\/(127\.0\.0\.1|localhost)/i.test(webhookUrl))) {
          return res.status(400).json({ error: 'Telegram webhookUrl must use HTTPS.' });
        }
      }

      if ((mode === 'polling' || mode === 'webhook') && body.verifyConnection !== false && incomingToken) {
        try {
          const me = await telegramApi(incomingToken, 'getMe', {});
          botUsername = me?.username || botUsername;
          botId = me?.id ? String(me.id) : botId;
          // Enforce mutual exclusion on Telegram's side!
          if (mode === 'polling') {
            await telegramApi(incomingToken, 'deleteWebhook', { drop_pending_updates: false });
          } else if (mode === 'webhook' && webhookUrl) {
            await telegramApi(incomingToken, 'setWebhook', {
              url: webhookUrl,
              secret_token: webhookSecret,
              allowed_updates: ['message', 'edited_message']
            });
          }
        } catch (err) {
          lastError = err.message || 'Could not reach Telegram Bot API.';
          if (body.strictVerify) return res.status(502).json({ error: lastError });
        }
      } else if ((mode === 'disabled' || mode === 'demo') && existing?.mode === 'webhook' && incomingToken && body.verifyConnection !== false) {
        await telegramApi(incomingToken, 'deleteWebhook', { drop_pending_updates: false }).catch(() => {});
      }

      const encryptedToken = incomingToken
        ? encryptSecret(incomingToken, keyInfo.key)
        : (body.botToken === undefined ? existing?.bot_token_enc || '' : '');
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO telegram_configs (
          organization_id, mode, bot_token, bot_token_enc, bot_username, bot_id,
          webhook_secret, webhook_url, poll_interval_ms,
          last_update_id, last_poll_at, last_error, consecutive_errors, backoff_until, updated_by, updated_at
        ) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET
          mode = excluded.mode,
          bot_token = '',
          bot_token_enc = excluded.bot_token_enc,
          bot_username = excluded.bot_username,
          bot_id = excluded.bot_id,
          webhook_secret = excluded.webhook_secret,
          webhook_url = excluded.webhook_url,
          poll_interval_ms = excluded.poll_interval_ms,
          last_error = excluded.last_error,
          consecutive_errors = 0,
          backoff_until = NULL,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).run(
        req.user.organization_id, mode, encryptedToken, botUsername, botId,
        webhookSecret, webhookUrl, pollIntervalMs,
        Number(existing?.last_update_id || 0), existing?.last_poll_at || null, lastError, req.user.id, now
      );

      // Mutual exclusion of background poll loop
      if (mode === 'polling') schedulePollingForOrg(req.user.organization_id);
      else stopPollingForOrg(req.user.organization_id);

      writeAudit('integration', 'telegram', req.user.id, 'configured', { mode, botUsername, tokenEncrypted: Boolean(encryptedToken) });
      res.json(serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });

  // Mutual exclusion enforced: manual poll works ONLY in polling mode; webhook mode rejects polling!
  app.post('/api/integrations/telegram/poll', authenticate, requireStaff, async (req, res) => {
    try {
      const cfg = getConfigRow(req.user.organization_id);
      const token = readBotToken(cfg);
      if (!cfg || !token) {
        return res.status(409).json({
          error: 'Telegram live integration is not configured for this organization.',
          config: serializeConfig(cfg, req.user.organization_id)
        });
      }
      if (cfg.mode === 'webhook') {
        return res.status(409).json({
          error: 'Polling is mutually exclusive with webhook delivery. Switch to polling mode or use /flush-outbox for outbound retries.',
          code: 'WEBHOOK_POLLING_CONFLICT',
          config: serializeConfig(cfg, req.user.organization_id)
        });
      }
      if (cfg.mode !== 'polling') {
        return res.status(409).json({
          error: `Telegram polling requires polling mode (current mode: ${cfg.mode}).`,
          config: serializeConfig(cfg, req.user.organization_id)
        });
      }
      const result = await runPollCycle(req.user.organization_id, req.user.id);
      res.json({
        ...result,
        config: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
      });
    } catch (error) {
      res.status(502).json({
        error: error.message || 'Telegram sync failed.',
        config: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
      });
    }
  });

  app.post('/api/integrations/telegram/flush-outbox', authenticate, requireStaff, async (req, res) => {
    const result = await dispatchQueuedTelegramOutbound(req.user.organization_id, { ignoreBackoff: true });
    res.json({
      outbound: result,
      config: serializeConfig(getConfigRow(req.user.organization_id), req.user.organization_id)
    });
  });

  app.post('/api/integrations/telegram/webhook/:slug', async (req, res) => {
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
    db.prepare('UPDATE telegram_configs SET last_webhook_at = ?, last_error = ? WHERE organization_id = ?')
      .run(new Date().toISOString(), '', org.id);
    if (result.attachmentsToFetch?.length) {
      await downloadPendingAttachments(org.id, result.attachmentsToFetch);
    }
    res.json({ ok: true, ingested: result.ingested, duplicates: result.duplicates, maxUpdateId: result.maxUpdateId });
  });

  app.get('/api/communications/attachments/:id/content', authenticate, requireStaff, (req, res) => {
    const att = db.prepare(`
      SELECT * FROM comm_attachments WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!att || att.download_status !== 'ready' || !att.storage_name) {
      return res.status(404).json({ error: 'Attachment not available.' });
    }
    const fullPath = path.join(commAttachDir, path.basename(att.storage_name));
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Attachment file is missing.' });
    }
    res.set({
      'Content-Type': att.mime_type || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${safeDownloadName(att.file_name)}"`,
      'X-Content-Type-Options': 'nosniff'
    });
    res.sendFile(fullPath);
  });

  app.get('/api/communications/threads', authenticate, requireStaff, (req, res) => {
    // Keep mobile resident support threads unified with Communication Center
    syncSupportThreadsForOrg(req.user.organization_id);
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
      LEFT JOIN users staff ON staff.id = t.assigned_staff_id AND staff.organization_id = t.organization_id
      LEFT JOIN comm_messages lm ON lm.id = (
        SELECT m2.id FROM comm_messages m2 WHERE m2.thread_id = t.id ORDER BY m2.created_at DESC LIMIT 1
      )
      LEFT JOIN work_orders wo ON wo.id = t.linked_work_order_id AND wo.organization_id = t.organization_id
      LEFT JOIN incidents inc ON inc.id = t.linked_incident_id AND inc.organization_id = t.organization_id
      LEFT JOIN outages outg ON outg.id = t.linked_outage_id AND outg.organization_id = t.organization_id
      WHERE t.organization_id = ?
      ORDER BY t.unread_count DESC, t.last_message_at DESC
      LIMIT 300
    `).all(req.user.organization_id);

    const filtered = rows.filter((r) => {
      if (channel && channel !== 'all' && (getExternalThreadProvider(r) || r.channel) !== channel) return false;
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
      if (getExternalThreadProvider({ channel, external_chat_id: externalChatId })) {
        return res.status(400).json({ error: 'Relay identities must come from a connected provider.' });
      }
      const now = new Date().toISOString();
      const threadId = randomUUID();

      db.transaction(() => {
        db.prepare(`
          INSERT INTO comm_threads (
            id, organization_id, channel, external_chat_id, participant_name, participant_phone,
            participant_address, canonical_address_key, assigned_staff_id, status, unread_count, last_message_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
        `).run(
          threadId, req.user.organization_id, channel, externalChatId, participantName,
          participantPhone, participantAddress, canonicalAddressKey(participantAddress),
          req.user.id, initialBody ? 1 : 0, now, now, now
        );
        if (initialBody) {
          db.prepare(`
            INSERT INTO comm_messages (
              id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
              visibility, delivery_status, delivery_phase, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'external', 'received', 'received', ?)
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
    if (thread.support_thread_id) syncSupportThreadsForOrg(req.user.organization_id);
    const rows = db.prepare(`
      SELECT * FROM comm_messages WHERE thread_id = ? AND organization_id = ? ORDER BY created_at ASC LIMIT 1000
    `).all(thread.id, req.user.organization_id);
    const attRows = db.prepare(`
      SELECT * FROM comm_attachments WHERE thread_id = ? AND organization_id = ? ORDER BY created_at ASC
    `).all(thread.id, req.user.organization_id);
    const attByMsg = new Map();
    for (const a of attRows) {
      if (!attByMsg.has(a.message_id)) attByMsg.set(a.message_id, []);
      attByMsg.get(a.message_id).push(a);
    }
    res.json(rows.map((r) => serializeCommMessage(r, attByMsg.get(r.id) || [])));
  });

  function deliverStaffReplyToResidentChannel(thread, text, visibility, actor, now) {
    let deliveryStatus = visibility === 'internal' ? 'delivered' : 'sent';
    let deliveryPhase = visibility === 'internal' ? 'internal_only' : 'logged_manual';
    let deliveryError = '';
    let supportMessageId = '';
    let workOrderMessageId = '';
    let shouldFlushTelegram = false;

    if (visibility === 'external') {
      const providerChannel = getExternalThreadProvider(thread);
      if (thread.channel === 'telegram') {
        const cfg = getConfigRow(actor.organization_id);
        const token = readBotToken(cfg);
        if (cfg && ['polling', 'webhook'].includes(cfg.mode) && token && thread.external_chat_id) {
          deliveryStatus = 'queued';
          deliveryPhase = 'queued';
          shouldFlushTelegram = true;
        } else if (cfg?.mode === 'demo') {
          deliveryStatus = 'delivered';
          deliveryPhase = 'demo_simulated';
        } else {
          deliveryStatus = 'queued';
          deliveryPhase = 'local_only';
          deliveryError = 'Telegram bot token not configured; reply queued locally until connected.';
        }
      } else if (providerChannel) {
        const provider = db.prepare('SELECT * FROM communication_providers WHERE organization_id = ? AND channel = ?')
          .get(actor.organization_id, providerChannel);
        const ready = relayEnabled(provider) && Boolean(provider.secret_enc);
        deliveryStatus = ready ? 'queued' : 'failed';
        deliveryPhase = ready ? 'queued' : 'failed';
        deliveryError = ready ? '' : 'Configure this provider’s delivery relay to send the reply.';
      } else if (thread.support_thread_id) {
        // Real delivery to resident mobile app via support_messages!
        supportMessageId = randomUUID();
        db.prepare(`
          INSERT INTO support_messages (id, thread_id, author_id, body, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(supportMessageId, thread.support_thread_id, actor.id, text, now);
        db.prepare(`
          UPDATE support_threads SET status = 'open', assigned_staff_id = COALESCE(assigned_staff_id, ?), updated_at = ?
          WHERE id = ?
        `).run(actor.id, now, thread.support_thread_id);
        if (thread.resident_user_id && notifyUser) {
          notifyUser(thread.resident_user_id, 'support', 'Reply from dispatch', `${actor.display_name}: ${text}`, 'support_thread', thread.support_thread_id, actor.id);
        }
        deliveryStatus = 'delivered';
        deliveryPhase = 'delivered_in_app';
      } else if (thread.linked_work_order_id && (thread.channel === 'mobile' || thread.channel === 'work_order')) {
        // Deliver directly into work_order_messages so resident sees it on their report in mobile app!
        workOrderMessageId = randomUUID();
        db.prepare(`
          INSERT INTO work_order_messages (id, work_order_id, author_id, body, visibility, created_at)
          VALUES (?, ?, ?, ?, 'shared', ?)
        `).run(workOrderMessageId, thread.linked_work_order_id, actor.id, text, now);
        const wo = db.prepare('SELECT reference, created_by FROM work_orders WHERE id = ?').get(thread.linked_work_order_id);
        if (wo?.created_by && notifyUser) {
          notifyUser(wo.created_by, 'message', `Message on ${wo.reference}`, `${actor.display_name}: ${text}`, 'work_order', thread.linked_work_order_id, actor.id);
        }
        deliveryStatus = 'delivered';
        deliveryPhase = 'delivered_in_app';
      }
    }

    return { deliveryStatus, deliveryPhase, deliveryError, supportMessageId, workOrderMessageId, shouldFlushTelegram };
  }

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

      let shouldFlushTelegram = false;
      db.transaction(() => {
        const delivery = deliverStaffReplyToResidentChannel(thread, text, visibility, req.user, now);
        shouldFlushTelegram = delivery.shouldFlushTelegram;
        db.prepare(`
          INSERT INTO comm_messages (
            id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
            visibility, delivery_status, delivery_phase, delivery_error,
            support_message_id, work_order_message_id, created_at
          ) VALUES (?, ?, ?, 'staff', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, req.user.organization_id, thread.id, req.user.id, req.user.display_name, text,
          visibility, delivery.deliveryStatus, delivery.deliveryPhase, delivery.deliveryError,
          delivery.supportMessageId, delivery.workOrderMessageId, now
        );
        db.prepare(`
          UPDATE comm_threads SET assigned_staff_id = COALESCE(assigned_staff_id, ?),
            last_message_at = ?, updated_at = ?, unread_count = 0
          WHERE id = ?
        `).run(req.user.id, now, now, thread.id);
      }).immediate();

      if (shouldFlushTelegram) {
        await dispatchQueuedTelegramOutbound(req.user.organization_id).catch(() => {});
      }

      const saved = db.prepare('SELECT * FROM comm_messages WHERE id = ?').get(id);
      writeAudit('comm_thread', thread.id, req.user.id, visibility === 'internal' ? 'internal_note' : 'reply_sent', {
        channel: thread.channel,
        deliveryStatus: saved.delivery_status,
        deliveryPhase: saved.delivery_phase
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
    const orgId = req.user.organization_id;
    for (const [field, table, id] of [
      ['assignedStaffId', 'users', assignedStaffId], ['linkedWorkOrderId', 'work_orders', linkedWorkOrderId],
      ['linkedIncidentId', 'incidents', linkedIncidentId], ['linkedOutageId', 'outages', linkedOutageId]
    ]) {
      if (body[field] !== undefined && id && !db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND organization_id = ?`).get(id, orgId)) {
        return res.status(404).json({ error: 'Linked record not found.' });
      }
    }
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE comm_threads SET status = ?, blocked = ?, assigned_staff_id = ?, participant_address = ?,
        canonical_address_key = ?, linked_work_order_id = ?, linked_incident_id = ?, linked_outage_id = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(
      status, blocked, assignedStaffId, participantAddress, canonicalAddressKey(participantAddress),
      linkedWorkOrderId, linkedIncidentId, linkedOutageId, now, existing.id, req.user.organization_id
    );
    if (existing.support_thread_id && (status === 'closed' || status === 'open')) {
      db.prepare('UPDATE support_threads SET status = ?, updated_at = ? WHERE id = ?')
        .run(status === 'closed' ? 'closed' : 'open', now, existing.support_thread_id);
    }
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
      const ref = `WO-${now.slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const source = thread.channel === 'telegram' ? 'telegram' : thread.channel === 'mobile' ? 'mobile' : 'phone';

      db.transaction(() => {
        db.prepare(`
          INSERT INTO work_orders (
            id, reference, category, service_domain, description, address, canonical_address_key, district,
            reporter_name, reporter_phone, priority, status, source, source_channel_id,
            latitude, longitude, created_by, created_at, updated_at, organization_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'triaged', ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          woId, ref, category, serviceDomain, description, address, canonicalAddressKey(address), district,
          thread.participant_name, thread.participant_phone, priority, source, thread.id,
          coords.latitude, coords.longitude, req.user.id, now, now, req.user.organization_id
        );
        initializeInsertedOrder(db, req.user.organization_id, woId, {
          preservePriority: body.priority !== undefined
        });
        db.prepare(`
          UPDATE comm_threads SET linked_work_order_id = ?, participant_address = ?, canonical_address_key = ?, updated_at = ?
          WHERE id = ?
        `).run(woId, address, canonicalAddressKey(address), now, thread.id);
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
      let replyMsgId = '';
      let shouldFlushTelegram = false;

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
          const delivery = deliverStaffReplyToResidentChannel(thread, replyText, 'external', req.user, now);
          shouldFlushTelegram = delivery.shouldFlushTelegram;
          replyMsgId = randomUUID();
          db.prepare(`
            INSERT INTO comm_messages (
              id, organization_id, thread_id, sender_type, sender_id, sender_name, body,
              visibility, delivery_status, delivery_phase, delivery_error,
              support_message_id, work_order_message_id, created_at
            ) VALUES (?, ?, ?, 'staff', ?, ?, ?, 'external', ?, ?, ?, ?, ?, ?)
          `).run(
            replyMsgId, req.user.organization_id, thread.id, req.user.id, req.user.display_name, replyText,
            delivery.deliveryStatus, delivery.deliveryPhase, delivery.deliveryError,
            delivery.supportMessageId, delivery.workOrderMessageId, now
          );
          db.prepare('UPDATE comm_threads SET last_message_at = ?, updated_at = ?, unread_count = 0 WHERE id = ?')
            .run(now, now, thread.id);
        }
        writeAudit('outage', outage.id, req.user.id, 'enquiry_linked', { enquiryId, threadId: thread.id, channel: thread.channel });
      }).immediate();

      if (shouldFlushTelegram) {
        await dispatchQueuedTelegramOutbound(req.user.organization_id).catch(() => {});
      }
      const replyMessage = replyMsgId
        ? serializeCommMessage(db.prepare('SELECT * FROM comm_messages WHERE id = ?').get(replyMsgId))
        : null;
      res.status(201).json({ enquiryId, outageId: outage.id, threadId: thread.id, replyMessage });
    } catch (error) {
      next(error);
    }
  });

  return {
    stop: stopAutonomousWorkers,
    start: startAutonomousWorkers,
    pollOrganizationNow: runPollCycle,
    flushOutboxForOrganization: dispatchQueuedTelegramOutbound,
    syncSupportThreadsForOrg
  };
}

module.exports = {
  registerTelegramAndCommunicationRoutes,
  encryptSecret,
  decryptSecret
};
