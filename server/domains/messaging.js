const { randomUUID } = require('node:crypto');
const { STAFF_ROLES } = require('../lib/context');
const serialize = require('../serializers');
const validate = require('../validation');

function registerMessagingRoutes(app, ctx, hooks = {}) {
  const {
    db,
    authenticate,
    requireStaff,
    messageLimiter,
    findAccessibleWorkOrder,
    findAccessibleSupportThread,
    serializeSupportThread,
    writeAudit,
    notifyUser
  } = ctx;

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
      if (workOrder.status === 'closed') {
        return res.status(409).json({ error: 'Cannot post messages to a closed work order.' });
      }
      const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
      const item = validate.message(rawBody);
      if (req.user.role === 'resident') item.visibility = 'shared';
      const rawIdempotency = req.get('Idempotency-Key') || rawBody.clientRequestId || '';
      let clientRequestId = null;
      if (String(rawIdempotency).trim()) {
        const key = String(rawIdempotency).trim();
        if (!/^[A-Za-z0-9._:-]{8,120}$/.test(key)) {
          return res.status(400).json({ error: 'Idempotency-Key must be 8-120 URL-safe characters.' });
        }
        clientRequestId = key;
      }
      const outcome = db.transaction(() => {
        if (clientRequestId) {
          const existing = db.prepare(`
            SELECT id FROM work_order_messages
            WHERE work_order_id = ? AND author_id = ? AND client_request_id = ?
          `).get(workOrder.id, req.user.id, clientRequestId);
          if (existing) return { replay: true, id: existing.id };
        }
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO work_order_messages (id, work_order_id, author_id, body, visibility, created_at, client_request_id)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, workOrder.id, req.user.id, item.body, item.visibility, now, clientRequestId);
        writeAudit('work_order', workOrder.id, req.user.id, 'message_sent', { visibility: item.visibility });
        return { replay: false, id };
      }).immediate();
      const row = db.prepare(`
        SELECT messages.*, users.display_name AS author_name, users.role AS author_role,
          NULL AS read_at, 1 AS is_own
        FROM work_order_messages AS messages JOIN users ON users.id = messages.author_id
        WHERE messages.id = ?
      `).get(outcome.id);
      if (outcome.replay) {
        res.set('Idempotent-Replay', 'true');
        return res.status(200).json(serialize.message(row));
      }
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
    const rows = db.prepare(`
      SELECT wo.*,
        (SELECT COUNT(*) FROM work_order_messages m
          WHERE m.work_order_id = wo.id AND m.author_id <> ?
            AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = ?)) AS unread_count,
        lm.id AS last_msg_id, lm.author_id AS last_author_id, lm.body AS last_msg_body,
        lm.visibility AS last_msg_visibility, lm.created_at AS last_msg_created_at,
        u.display_name AS last_author_name, u.role AS last_author_role,
        mr.read_at AS last_msg_read_at
      FROM work_orders wo
      LEFT JOIN work_order_messages lm ON lm.id = (
        SELECT m2.id FROM work_order_messages m2
        WHERE m2.work_order_id = wo.id ORDER BY m2.created_at DESC LIMIT 1
      )
      LEFT JOIN users u ON u.id = lm.author_id
      LEFT JOIN message_reads mr ON mr.message_id = lm.id AND mr.user_id = ?
      WHERE wo.organization_id = ?
      ORDER BY COALESCE(lm.created_at, wo.updated_at) DESC
      LIMIT 250
    `).all(req.user.id, req.user.id, req.user.id, req.user.organization_id);
    res.json(rows.map((row) => ({
      workOrder: serialize.workOrder(row),
      lastMessage: row.last_msg_id
        ? serialize.message({
            id: row.last_msg_id,
            work_order_id: row.id,
            author_id: row.last_author_id,
            author_name: row.last_author_name,
            author_role: row.last_author_role,
            body: row.last_msg_body,
            visibility: row.last_msg_visibility,
            read_at: row.last_msg_read_at,
            is_own: row.last_author_id === req.user.id ? 1 : 0,
            created_at: row.last_msg_created_at
          })
        : null,
      unreadCount: Number(row.unread_count || 0)
    })));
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
    const outcome = db.transaction(() => {
      const existing = db.prepare(`
        SELECT id FROM support_threads WHERE resident_id = ? AND organization_id = ?
      `).get(req.user.id, req.user.organization_id);
      if (existing) return { id: existing.id, created: false };
      const id = randomUUID();
      const now = new Date().toISOString();
      const ins = db.prepare(`
        INSERT OR IGNORE INTO support_threads (
          id, resident_id, status, created_at, updated_at, organization_id
        ) VALUES (?, ?, 'open', ?, ?, ?)
      `).run(id, req.user.id, now, now, req.user.organization_id);
      if (ins.changes === 1) {
        writeAudit('support_thread', id, req.user.id, 'created');
        return { id, created: true };
      }
      const raced = db.prepare(`
        SELECT id FROM support_threads WHERE resident_id = ? AND organization_id = ?
      `).get(req.user.id, req.user.organization_id);
      return { id: raced.id, created: false };
    }).immediate();
    if (outcome.created) res.status(201);
    const full = findAccessibleSupportThread(req.user, outcome.id);
    res.json(serializeSupportThread(full, req.user.id));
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
      if (typeof hooks.onSupportMessage === 'function') {
        hooks.onSupportMessage(req.user.organization_id);
      }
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
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const thread = findAccessibleSupportThread(req.user, req.params.id);
    if (thread === null) return res.status(404).json({ error: 'Support conversation not found.' });
    const status = body.status === 'closed' ? 'closed' : body.status === 'open' ? 'open' : thread.status;
    const assignedStaffId = body.assignedToMe === true ? req.user.id : thread.assigned_staff_id;
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE support_threads SET status = ?, assigned_staff_id = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(status, assignedStaffId, now, thread.id, req.user.organization_id);
    writeAudit('support_thread', thread.id, req.user.id, status === thread.status ? 'assigned' : status);
    const updated = findAccessibleSupportThread(req.user, thread.id);
    res.json(serializeSupportThread(updated, req.user.id));
  });
}

module.exports = { registerMessagingRoutes };
