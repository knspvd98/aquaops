const { randomUUID } = require('node:crypto');

function registerNotificationRoutes(app, ctx) {
  const { db, authenticate } = ctx;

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
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const now = new Date().toISOString();
    const values = {
      outageAlerts: body.outageAlerts !== false,
      reportUpdates: body.reportUpdates !== false,
      messageAlerts: body.messageAlerts !== false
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
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const pushToken = String(body.pushToken || '').trim();
    if (!/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$/.test(pushToken)) {
      return res.status(400).json({ error: 'A valid Expo push token is required.' });
    }
    const existing = db.prepare(`
      SELECT organization_id, user_id FROM push_subscriptions WHERE push_token = ?
    `).get(pushToken);
    if (existing && (existing.organization_id !== req.user.organization_id || existing.user_id !== req.user.id)) {
      return res.status(409).json({ error: 'This push token is registered to another account. Sign out the previous account first.' });
    }
    const platform = ['ios', 'android'].includes(body.platform) ? body.platform : '';
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO push_subscriptions (
        id, organization_id, user_id, provider, push_token, platform, created_at, updated_at
      ) VALUES (?, ?, ?, 'expo', ?, ?, ?, ?)
      ON CONFLICT(push_token) DO UPDATE SET platform = excluded.platform, updated_at = excluded.updated_at
        WHERE push_subscriptions.organization_id = excluded.organization_id
          AND push_subscriptions.user_id = excluded.user_id
    `).run(randomUUID(), req.user.organization_id, req.user.id, pushToken, platform, now, now);
    res.json({ registered: true, updatedAt: now });
  });

  app.delete('/api/push-subscriptions', authenticate, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const pushToken = String(body.pushToken || '').trim();
    if (pushToken) {
      db.prepare('DELETE FROM push_subscriptions WHERE organization_id = ? AND user_id = ? AND push_token = ?')
        .run(req.user.organization_id, req.user.id, pushToken);
    } else {
      db.prepare('DELETE FROM push_subscriptions WHERE organization_id = ? AND user_id = ?')
        .run(req.user.organization_id, req.user.id);
    }
    res.sendStatus(204);
  });

  app.get('/api/notifications', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(req.user.id);
    res.json(rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      entityType: row.entity_type,
      entityId: row.entity_id,
      read: Boolean(row.read_at),
      readAt: row.read_at || '',
      createdAt: row.created_at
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
    db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ?')
      .run(new Date().toISOString(), req.user.id);
    res.sendStatus(204);
  });
}

module.exports = { registerNotificationRoutes };
