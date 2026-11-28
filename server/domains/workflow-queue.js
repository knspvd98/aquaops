const { randomUUID } = require('node:crypto');
const { REVIEW_ROLES } = require('../lib/workflow');
const validate = require('../validation');

function escalation(row) {
  return {
    id: row.id,
    workOrderId: row.work_order_id,
    reference: row.reference,
    category: row.category,
    status: row.status,
    stage: row.stage,
    targetRole: row.target_role,
    deadlineAt: row.deadline_at,
    raisedAt: row.raised_at,
    acknowledgedAt: row.acknowledged_at || '',
    acknowledgedBy: row.acknowledged_by || '',
    acknowledgedByName: row.acknowledged_by_name || '',
    acknowledgement: row.acknowledgement
  };
}

function registerWorkflowQueue(app, ctx, { disabled = false } = {}) {
  const { db, authenticate, requireStaff, notifyUser, writeAudit } = ctx;
  const details = `
    SELECT e.*, w.reference, w.category, w.status, u.display_name AS acknowledged_by_name
    FROM work_order_escalations e
    JOIN work_orders w ON w.id = e.work_order_id AND w.organization_id = e.organization_id
    LEFT JOIN users u ON u.id = e.acknowledged_by AND u.organization_id = e.organization_id
  `;

  function dispatchDue(asOf = new Date().toISOString()) {
    return db.transaction(() => {
      const select = (stage, column, condition) => db.prepare(`
        SELECT w.id, w.organization_id, w.reference, w.category, w.${column} AS deadline_at,
          COALESCE(json_extract(s.config_json, '$.workflowPolicy.escalationRules.escalateToRole'), 'supervisor') AS target_role
        FROM work_orders w
        JOIN organizations o ON o.id = w.organization_id AND o.status = 'active'
        LEFT JOIN organization_settings s ON s.organization_id = w.organization_id
        WHERE w.status NOT IN ('resolved', 'closed') AND w.${column} <> '' AND w.${column} <= ?
          AND COALESCE(json_extract(s.config_json, '$.workflowPolicy.escalationRules.enabled'), 1) = 1
          AND (${condition})
          AND NOT EXISTS (SELECT 1 FROM work_order_escalations e WHERE e.work_order_id = w.id AND e.stage = ?)
        ORDER BY w.${column}, w.id LIMIT 100
      `).all(asOf, stage);
      const insert = db.prepare(`
        INSERT INTO work_order_escalations (id, organization_id, work_order_id, stage, target_role, deadline_at, raised_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(work_order_id, stage) DO NOTHING
      `);
      let raised = 0;
      for (const [stage, orders] of [
        ['threshold', select('threshold', 'escalation_due_at', '1')],
        ['sla_breach', select('sla_breach', 'due_at', `
          COALESCE(json_extract(s.config_json, '$.workflowPolicy.escalationRules.slaBreach'), 1) = 1
          AND (json_type(s.config_json, '$.workflowPolicy.escalationRules') = 'object' OR w.escalation_minutes_override > 0)
        `)]
      ]) {
        for (const order of orders) {
          const role = ['dispatcher', 'supervisor', 'admin'].includes(order.target_role) ? order.target_role : 'supervisor';
          const { changes } = insert.run(randomUUID(), order.organization_id, order.id, stage, role, order.deadline_at, asOf);
          if (!changes) continue;
          raised += 1;
          const recipients = db.prepare(`
            SELECT id, role, preferred_language FROM users
            WHERE organization_id = ? AND account_status = 'active' AND (role = ? OR role = 'admin')
          `).all(order.organization_id, role);
          const targets = recipients.filter((user) => user.role === role);
          for (const user of targets.length ? targets : recipients) {
            const ru = user.preferred_language === 'ru';
            const title = stage === 'threshold'
              ? (ru ? 'Требуется эскалация' : 'Work order escalated')
              : (ru ? 'Нарушен срок SLA' : 'SLA deadline breached');
            notifyUser(user.id, 'escalation', `${title} · ${order.reference}`, order.category,
              'work_order', order.id, '', { push: false });
          }
        }
      }
      return raised;
    }).immediate();
  }

  app.get('/api/workflow-queue', authenticate, requireStaff, (req, res) => {
    const orgId = req.user.organization_id;
    const review = db.prepare(`
      SELECT id, reference, category, priority, revision, resolved_at
      FROM work_orders
      WHERE organization_id = ? AND status = 'resolved' AND supervisor_review_status = 'pending'
      ORDER BY resolved_at, id LIMIT 100
    `).all(orgId).map(({ resolved_at, ...item }) => ({ ...item, resolvedAt: resolved_at || '' }));
    const history = req.query.history === 'true';
    const escalations = db.prepare(`
      ${details} WHERE e.organization_id = ? ${history ? '' : 'AND e.acknowledged_at IS NULL'}
      ORDER BY e.raised_at DESC, e.id LIMIT 100
    `).all(orgId).map(escalation);
    res.json({ review, escalations, canReview: REVIEW_ROLES.has(req.user.role) });
  });

  app.get('/api/work-orders/:id/escalations', authenticate, requireStaff, (req, res) => {
    if (!db.prepare('SELECT 1 FROM work_orders WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id)) return res.status(404).json({ error: 'Work order not found.' });
    res.json(db.prepare(`
      ${details} WHERE e.organization_id = ? AND e.work_order_id = ? ORDER BY e.raised_at, e.id
    `).all(req.user.organization_id, req.params.id).map(escalation));
  });

  app.post('/api/workflow-queue/escalations/:id/acknowledge', authenticate, requireStaff, (req, res) => {
    const organizationId = req.user.organization_id;
    const query = db.prepare(`${details} WHERE e.organization_id = ? AND e.id = ?`);
    const row = query.get(organizationId, req.params.id);
    if (!row) return res.status(404).json({ error: 'Escalation not found.' });
    if (!REVIEW_ROLES.has(req.user.role) && row.target_role !== req.user.role) {
      return res.status(403).json({ error: 'Your role cannot acknowledge this escalation.' });
    }
    const note = validate.optionalText(req.body?.note, 500);
    const acknowledged = db.transaction(() => {
      const { changes } = db.prepare(`
        UPDATE work_order_escalations SET acknowledged_at = ?, acknowledged_by = ?, acknowledgement = ?
        WHERE organization_id = ? AND id = ? AND acknowledged_at IS NULL
      `).run(new Date().toISOString(), req.user.id, note, organizationId, row.id);
      if (changes) writeAudit('work_order', row.work_order_id, req.user.id, 'escalation_acknowledged', { escalationId: row.id, stage: row.stage });
      return query.get(organizationId, row.id);
    }).immediate();
    res.json(escalation(acknowledged));
  });

  let lastCheckAt = '';
  let failed = false;
  let timer = disabled ? null : setInterval(() => {
    lastCheckAt = new Date().toISOString();
    try {
      dispatchDue();
      failed = false;
    } catch {
      failed = true;
      console.error(JSON.stringify({ type: 'escalation_worker_failed' }));
    }
  }, 30_000);
  timer?.unref();
  return {
    dispatchDue,
    getStatus: () => ({ scheduled: Boolean(timer), lastCheckAt, failed }),
    stop: () => { clearInterval(timer); timer = null; }
  };
}

module.exports = { registerWorkflowQueue };
