const { randomUUID } = require('node:crypto');
const validate = require('../validation');
const { textList, listFromJson } = require('../lib/workflow');

const DEFAULT_CATEGORIES = Object.freeze([
  { serviceDomain: 'water_supply', nameEn: 'Leak', nameRu: 'Порыв / течь водопровода', subcategories: ['Main break', 'Service connection leak', 'Yard hydrant leak', 'Basement leak'], defaultPriority: 'critical', slaMinutes: 60 },
  { serviceDomain: 'water_supply', nameEn: 'No water', nameRu: 'Нет холодной воды (ХВС)', subcategories: ['Whole building', 'Single riser', 'Private house', 'Valve closed'], defaultPriority: 'high', slaMinutes: 120 },
  { serviceDomain: 'water_supply', nameEn: 'Low pressure', nameRu: 'Слабый напор ХВС', subcategories: ['Upper floors', 'Entire building', 'Booster pump issue'], defaultPriority: 'high', slaMinutes: 240 },
  { serviceDomain: 'water_supply', nameEn: 'Water quality', nameRu: 'Качество / мутность воды', subcategories: ['Rust / turbidity', 'Odor', 'Post-repair flushing'], defaultPriority: 'high', slaMinutes: 240 },
  { serviceDomain: 'water_supply', nameEn: 'Valve / hydrant fault', nameRu: 'Неисправность задвижки / гидранта', subcategories: ['Leaking valve', 'Broken hydrant', 'Stuck gate valve'], defaultPriority: 'high', slaMinutes: 240 },
  { serviceDomain: 'water_supply', nameEn: 'Meter issue', nameRu: 'Прибор учёта / ввод', subcategories: ['Damaged pit lid', 'Meter seal check', 'Meter leak'], defaultPriority: 'normal', slaMinutes: 1440 },
  { serviceDomain: 'sewer', nameEn: 'Sewer blockage', nameRu: 'Засор канализации / подпор', subcategories: ['Yard sewer line', 'Main collector', 'Manhole backup'], defaultPriority: 'high', slaMinutes: 120 },
  { serviceDomain: 'sewer', nameEn: 'Open / damaged manhole', nameRu: 'Открытый / повреждённый люк', subcategories: ['Missing cover', 'Broken ring', 'Sunken hatch'], defaultPriority: 'critical', slaMinutes: 60 },
  { serviceDomain: 'sewer', nameEn: 'Street flooding', nameRu: 'Выход стоков / подтопление улицы', subcategories: ['Sewage overflow', 'Water main flooding', 'Ice buildup'], defaultPriority: 'critical', slaMinutes: 90 },
  { serviceDomain: 'sewer', nameEn: 'Pumping station fault', nameRu: 'Неисправность КНС / НС', subcategories: ['Pump trip', 'High wet-well level', 'Power alarm'], defaultPriority: 'critical', slaMinutes: 60 },
  { serviceDomain: 'general', nameEn: 'Excavation restoration', nameRu: 'Благоустройство после раскопок', subcategories: ['Asphalt reinstatement', 'Backfill settlement', 'Fence removal'], defaultPriority: 'low', slaMinutes: 2880 },
  { serviceDomain: 'general', nameEn: 'Planned maintenance', nameRu: 'Плановый осмотр / ППР', subcategories: ['Valve exercising', 'Hydrant flushing', 'Scheduled inspection'], defaultPriority: 'normal', slaMinutes: 2880 },
  { serviceDomain: 'general', nameEn: 'Other', nameRu: 'Прочее обращение', subcategories: ['General enquiry', 'Technical consultation'], defaultPriority: 'normal', slaMinutes: 1440 }
]);

function ensureDefaultCategories(db, organizationId) {
  const count = db.prepare('SELECT COUNT(*) AS count FROM organization_categories WHERE organization_id = ?').get(organizationId).count;
  if (count > 0) return;
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO organization_categories (
      id, organization_id, service_domain, name_en, name_ru, subcategories_json,
      default_priority, sla_minutes, active, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  db.transaction(() => {
    DEFAULT_CATEGORIES.forEach((cat, idx) => {
      insert.run(
        randomUUID(), organizationId, cat.serviceDomain, cat.nameEn, cat.nameRu,
        JSON.stringify(cat.subcategories), cat.defaultPriority, cat.slaMinutes, idx, now
      );
    });
  }).immediate();
}

function serializeCategory(row) {
  let subcategories = [];
  try { subcategories = JSON.parse(row.subcategories_json || '[]'); } catch { subcategories = []; }
  return {
    id: row.id,
    serviceDomain: row.service_domain,
    nameEn: row.name_en,
    nameRu: row.name_ru,
    subcategories,
    defaultChecklist: listFromJson(row.default_checklist_json),
    defaultPriority: row.default_priority,
    slaMinutes: Number(row.sla_minutes || 1440),
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order || 0),
    updatedAt: row.updated_at
  };
}

function registerCategoryAndAuditRoutes(app, ctx) {
  const { db, authenticate, requireAdmin, writeAudit } = ctx;

  app.get('/api/categories', authenticate, (req, res) => {
    ensureDefaultCategories(db, req.user.organization_id);
    const includeInactive = req.user.role === 'admin' && req.query.all === 'true';
    const rows = db.prepare(`
      SELECT * FROM organization_categories
      WHERE organization_id = ? ${includeInactive ? '' : 'AND active = 1'}
      ORDER BY sort_order ASC, name_en COLLATE NOCASE
    `).all(req.user.organization_id);
    res.json(rows.map(serializeCategory));
  });

  app.post('/api/admin/categories', authenticate, requireAdmin, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const serviceDomain = ['water_supply', 'sewer', 'general'].includes(body.serviceDomain) ? body.serviceDomain : 'water_supply';
      const nameEn = validate.text(body.nameEn, 'Category name (EN)', 2, 100);
      const nameRu = validate.text(body.nameRu || body.nameEn, 'Category name (RU)', 2, 100);
      const defaultPriority = ['low', 'normal', 'high', 'critical'].includes(body.defaultPriority) ? body.defaultPriority : 'normal';
      const slaMinutes = Number(body.slaMinutes ?? 1440);
      if (!Number.isInteger(slaMinutes) || slaMinutes < 15 || slaMinutes > 43200) {
        return res.status(400).json({ error: 'SLA minutes must be a whole number between 15 and 43200.' });
      }
      const subcategories = Array.isArray(body.subcategories)
        ? body.subcategories.map((s) => validate.optionalText(s, 80)).filter(Boolean).slice(0, 20)
        : [];
      const id = randomUUID();
      const now = new Date().toISOString();
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM organization_categories WHERE organization_id = ?').get(req.user.organization_id).m;
      db.prepare(`
        INSERT INTO organization_categories (
          id, organization_id, service_domain, name_en, name_ru, subcategories_json,
          default_priority, sla_minutes, active, sort_order, updated_at, default_checklist_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(id, req.user.organization_id, serviceDomain, nameEn, nameRu, JSON.stringify(subcategories),
        defaultPriority, slaMinutes, maxSort + 1, now, JSON.stringify(textList(body.defaultChecklist)));
      writeAudit('category', id, req.user.id, 'created', { nameEn, serviceDomain, slaMinutes });
      res.status(201).json(serializeCategory(db.prepare('SELECT * FROM organization_categories WHERE id = ?').get(id)));
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/admin/categories/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM organization_categories WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Category not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const serviceDomain = ['water_supply', 'sewer', 'general'].includes(body.serviceDomain) ? body.serviceDomain : existing.service_domain;
      const nameEn = body.nameEn !== undefined ? validate.text(body.nameEn, 'Category name (EN)', 2, 100) : existing.name_en;
      const nameRu = body.nameRu !== undefined ? validate.text(body.nameRu, 'Category name (RU)', 2, 100) : existing.name_ru;
      const defaultPriority = ['low', 'normal', 'high', 'critical'].includes(body.defaultPriority) ? body.defaultPriority : existing.default_priority;
      const slaMinutes = body.slaMinutes !== undefined ? Number(body.slaMinutes) : Number(existing.sla_minutes);
      if (!Number.isInteger(slaMinutes) || slaMinutes < 15 || slaMinutes > 43200) {
        return res.status(400).json({ error: 'SLA minutes must be a whole number between 15 and 43200.' });
      }
      const subcategories = body.subcategories !== undefined
        ? (Array.isArray(body.subcategories) ? body.subcategories.map((s) => validate.optionalText(s, 80)).filter(Boolean).slice(0, 20) : [])
        : JSON.parse(existing.subcategories_json || '[]');
      const active = body.active !== undefined ? Number(Boolean(body.active)) : existing.active;
      const checklist = body.defaultChecklist === undefined ? existing.default_checklist_json : JSON.stringify(textList(body.defaultChecklist));
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE organization_categories SET service_domain = ?, name_en = ?, name_ru = ?,
          subcategories_json = ?, default_priority = ?, sla_minutes = ?, active = ?, updated_at = ?, default_checklist_json = ?
        WHERE id = ? AND organization_id = ?
      `).run(serviceDomain, nameEn, nameRu, JSON.stringify(subcategories), defaultPriority, slaMinutes, active, now,
        checklist, existing.id, req.user.organization_id);
      writeAudit('category', existing.id, req.user.id, 'updated', { nameEn, slaMinutes, active: Boolean(active) });
      res.json(serializeCategory(db.prepare('SELECT * FROM organization_categories WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/admin/categories/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id, name_en FROM organization_categories WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Category not found.' });
    db.prepare('DELETE FROM organization_categories WHERE id = ? AND organization_id = ?')
      .run(existing.id, req.user.organization_id);
    writeAudit('category', existing.id, req.user.id, 'deleted', { nameEn: existing.name_en });
    res.sendStatus(204);
  });

  app.get('/api/admin/audit-logs', authenticate, requireAdmin, (req, res) => {
    const entityType = validate.optionalText(req.query.entityType, 60);
    const q = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.max(10, Math.min(500, Number.parseInt(req.query.limit, 10) || 150));
    const rows = db.prepare(`
      SELECT a.*, u.display_name AS actor_name, u.role AS actor_role
      FROM audit_events a JOIN users u ON u.id = a.actor_id
      WHERE a.organization_id = ? ${entityType ? 'AND a.entity_type = ?' : ''}
      ORDER BY a.created_at DESC LIMIT ?
    `).all(...(entityType ? [req.user.organization_id, entityType, limit] : [req.user.organization_id, limit]));
    const items = rows.map((row) => {
      let details = {};
      try { details = JSON.parse(row.details_json || '{}'); } catch { details = {}; }
      return {
        id: row.id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        action: row.action,
        actor: { id: row.actor_id, displayName: row.actor_name, role: row.actor_role },
        details,
        createdAt: row.created_at
      };
    }).filter((item) => !q || `${item.entityType} ${item.action} ${item.actor.displayName} ${JSON.stringify(item.details)}`.toLowerCase().includes(q));
    res.json(items);
  });
}

module.exports = { DEFAULT_CATEGORIES, ensureDefaultCategories, registerCategoryAndAuditRoutes };
