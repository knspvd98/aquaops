const { randomUUID } = require('node:crypto');

function registerReportLog(app, db, authenticate, requireStaff, writeAudit) {
  const path = '/api/work-orders/:id/related-reports';
  const order = db.prepare('SELECT id,status FROM work_orders WHERE id=? AND organization_id=?');
  const columns = 'id,address,summary,created_at AS createdAt';
  app.get(path, authenticate, requireStaff, (req, res) => {
    if (!order.get(req.params.id, req.user.organization_id)) return res.status(404).json({error:'Work order not found.'});
    const rows = db.prepare(`SELECT ${columns} FROM resident_reports WHERE work_order_id=?
      ORDER BY created_at DESC, id DESC LIMIT 50`).all(req.params.id);
    const {total} = db.prepare('SELECT count(*) AS total FROM resident_reports WHERE work_order_id=?').get(req.params.id);
    res.json({total, items:rows});
  });
  const append = db.transaction((user, orderId, key, address, summary) => {
    const parent = order.get(orderId, user.organization_id);
    if (!parent) return [404, {error:'Work order not found.'}];
    const existing = db.prepare(`SELECT ${columns},work_order_id FROM resident_reports
      WHERE actor_id=? AND submission_key=?`).get(user.id, key);
    if (existing) {
      if (existing.work_order_id !== orderId || existing.address !== address || existing.summary !== summary) {
        return [409, {error:'Submission key already used for a different report.'}];
      }
      return [200, {id:existing.id}];
    }
    if (['closed','resolved'].includes(parent.status)) return [409, {error:'Work order is no longer active.'}];
    const id = randomUUID();
    db.prepare(`INSERT INTO resident_reports(id,work_order_id,actor_id,submission_key,address,summary,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, orderId, user.id, key, address, summary, new Date().toISOString());
    writeAudit('work_order', orderId, user.id, 'related_report_logged', {reportId:id});
    return [201, {id}];
  });
  app.post(path, authenticate, requireStaff, (req,res) => {
    const key = req.get('Idempotency-Key') || '';
    const {address,summary} = req.body || {};
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(key) || typeof address !== 'string' || !address.trim() || address.length > 240 ||
        typeof summary !== 'string' || !summary.trim() || summary.length > 2000) {
      return res.status(400).json({error:'Provide an address, report details and a valid submission key.'});
    }
    const [status, body] = append.immediate(req.user,req.params.id,key,address.trim(),summary.trim());
    res.status(status).json(body);
  });
}

module.exports = { registerReportLog };
