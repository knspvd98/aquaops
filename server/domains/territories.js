const { randomUUID } = require('node:crypto');
const validate = require('../validation');
const { textList, listFromJson } = require('../lib/workflow');
const { normalizeWorkflowPolicy, normalizeWorkingCalendar, validTimezoneOrDefault } = require('../lib/context');

const TERRITORY_TYPES = new Set(['branch', 'department', 'dispatch_center', 'city', 'service_territory']);
const WORK_TYPES = new Set(['emergency', 'routine', 'inspection', 'corrective', 'preventive', 'planned_repair', 'replacement', 'follow_up']);

function serializeTerritory(row) {
  let bounds = null;
  try { bounds = row.bounds_json ? JSON.parse(row.bounds_json) : null; } catch { bounds = null; }
  return {
    id: row.id,
    parentId: row.parent_id || '',
    name: row.name,
    code: row.code || '',
    territoryType: row.territory_type,
    country: row.country || '',
    region: row.region || '',
    timezone: row.timezone || '',
    center: Number.isFinite(row.center_lat) && Number.isFinite(row.center_lng)
      ? [Number(row.center_lat), Number(row.center_lng)]
      : null,
    zoom: Number(row.zoom || 13),
    bounds,
    active: Boolean(row.active),
    crewCount: Number(row.crew_count || 0),
    assetCount: Number(row.asset_count || 0),
    addressCount: Number(row.address_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeTemplate(row) {
  let defaultChecklist = [];
  let requiredEquipment = [];
  try { defaultChecklist = JSON.parse(row.default_checklist_json || '[]'); } catch { defaultChecklist = []; }
  try { requiredEquipment = JSON.parse(row.required_equipment_json || '[]'); } catch { requiredEquipment = []; }
  return {
    id: row.id,
    name: row.name,
    categoryId: row.category_id || '',
    serviceDomain: row.service_domain,
    workType: row.work_type,
    defaultPriority: row.default_priority,
    defaultChecklist,
    requiredEquipment,
    requiredSkills: listFromJson(row.required_skills_json),
    requiredMaterials: listFromJson(row.required_materials_json),
    automatic: Boolean(row.automatic),
    approvalRequired: Boolean(row.approval_required),
    escalationMinutes: Number(row.escalation_minutes || 0),
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function registerTerritoryAndWorkflowRoutes(app, ctx) {
  const { db, authenticate, requireStaff, requireAdmin, writeAudit } = ctx;

  // --- Multi-city / multi-territory organization subdivisions ---
  app.get('/api/territories', authenticate, (req, res) => {
    const includeInactive = req.user.role === 'admin' && req.query.all === 'true';
    const rows = db.prepare(`
      SELECT t.*,
        (SELECT COUNT(*) FROM crews c WHERE c.organization_id = t.organization_id AND c.territory_id = t.id) AS crew_count,
        (SELECT COUNT(*) FROM network_assets a WHERE a.organization_id = t.organization_id AND a.territory_id = t.id) AS asset_count,
        (SELECT COUNT(*) FROM gis_addresses g WHERE g.organization_id = t.organization_id AND g.territory_id = t.id) AS address_count
      FROM organization_territories t
      WHERE t.organization_id = ? ${includeInactive ? '' : 'AND t.active = 1'}
      ORDER BY CASE t.territory_type
        WHEN 'branch' THEN 0 WHEN 'city' THEN 1 WHEN 'dispatch_center' THEN 2 WHEN 'department' THEN 3 ELSE 4 END,
        t.name COLLATE NOCASE
    `).all(req.user.organization_id);
    res.json(rows.map(serializeTerritory));
  });

  app.post('/api/admin/territories', authenticate, requireAdmin, (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const name = validate.text(body.name, 'Territory name', 2, 120);
      const code = validate.optionalText(body.code, 40).toUpperCase();
      const territoryType = TERRITORY_TYPES.has(body.territoryType) ? body.territoryType : 'service_territory';
      const parentId = validate.optionalText(body.parentId, 80) || null;
      if (parentId) {
        const parent = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?')
          .get(parentId, req.user.organization_id);
        if (!parent) return res.status(400).json({ error: 'Parent territory does not belong to this organization.' });
      }
      const country = validate.optionalText(body.country, 80);
      const region = validate.optionalText(body.region, 120);
      const timezone = body.timezone ? validTimezoneOrDefault(body.timezone, '') : '';
      const lat = body.center?.[0] ?? body.lat ?? body.latitude;
      const lng = body.center?.[1] ?? body.lng ?? body.longitude;
      const centerLat = lat !== undefined && lat !== '' && lat !== null ? Number(lat) : null;
      const centerLng = lng !== undefined && lng !== '' && lng !== null ? Number(lng) : null;
      if ((centerLat !== null || centerLng !== null) && (
        !Number.isFinite(centerLat) || centerLat < -90 || centerLat > 90 ||
        !Number.isFinite(centerLng) || centerLng < -180 || centerLng > 180
      )) {
        return res.status(400).json({ error: 'Territory center coordinates must be valid latitude/longitude.' });
      }
      const zoom = Number.isFinite(Number(body.zoom)) ? Math.max(2, Math.min(20, Math.round(Number(body.zoom)))) : 13;
      const boundsJson = Array.isArray(body.bounds) && body.bounds.length === 2 ? JSON.stringify(body.bounds) : '';
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO organization_territories (
          id, organization_id, parent_id, name, code, territory_type,
          country, region, timezone, center_lat, center_lng, zoom, bounds_json,
          active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        id, req.user.organization_id, parentId, name, code, territoryType,
        country, region, timezone, centerLat, centerLng, zoom, boundsJson, now, now
      );
      writeAudit('territory', id, req.user.id, 'created', { name, territoryType, code });
      res.status(201).json(serializeTerritory(db.prepare('SELECT * FROM organization_territories WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A territory with that name and type already exists in this organization.' });
      }
      if (/Invalid IANA timezone/i.test(error.message || '')) return res.status(400).json({ error: error.message });
      next(error);
    }
  });

  app.patch('/api/admin/territories/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM organization_territories WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Territory not found.' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const name = body.name !== undefined ? validate.text(body.name, 'Territory name', 2, 120) : existing.name;
      const code = body.code !== undefined ? validate.optionalText(body.code, 40).toUpperCase() : existing.code;
      const territoryType = body.territoryType !== undefined && TERRITORY_TYPES.has(body.territoryType)
        ? body.territoryType : existing.territory_type;
      const parentId = body.parentId !== undefined ? (validate.optionalText(body.parentId, 80) || null) : existing.parent_id;
      if (parentId === existing.id) return res.status(400).json({ error: 'A territory cannot be its own parent.' });
      if (parentId) {
        const parent = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?')
          .get(parentId, req.user.organization_id);
        if (!parent) return res.status(400).json({ error: 'Parent territory does not belong to this organization.' });
      }
      const country = body.country !== undefined ? validate.optionalText(body.country, 80) : existing.country;
      const region = body.region !== undefined ? validate.optionalText(body.region, 120) : existing.region;
      const timezone = body.timezone !== undefined
        ? (body.timezone ? validTimezoneOrDefault(body.timezone, '') : '')
        : existing.timezone;
      const active = body.active !== undefined ? Number(Boolean(body.active)) : existing.active;
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE organization_territories
        SET parent_id = ?, name = ?, code = ?, territory_type = ?, country = ?, region = ?,
          timezone = ?, active = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(parentId, name, code, territoryType, country, region, timezone, active, now, existing.id, req.user.organization_id);
      writeAudit('territory', existing.id, req.user.id, 'updated', { name, territoryType, active: Boolean(active) });
      res.json(serializeTerritory(db.prepare('SELECT * FROM organization_territories WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (/Invalid IANA timezone/i.test(error.message || '')) return res.status(400).json({ error: error.message });
      next(error);
    }
  });

  app.delete('/api/admin/territories/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id, name FROM organization_territories WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Territory not found.' });
    db.prepare('DELETE FROM organization_territories WHERE id = ? AND organization_id = ?')
      .run(existing.id, req.user.organization_id);
    writeAudit('territory', existing.id, req.user.id, 'deleted', { name: existing.name });
    res.sendStatus(204);
  });

  // --- Configurable Work-Order Templates & Controlled Workflow Policies ---
  app.get('/api/workflow-templates', authenticate, requireStaff, (req, res) => {
    const includeInactive = req.user.role === 'admin' && req.query.all === 'true';
    const rows = db.prepare(`
      SELECT * FROM work_order_templates
      WHERE organization_id = ? ${includeInactive ? '' : 'AND active = 1'}
      ORDER BY name COLLATE NOCASE
    `).all(req.user.organization_id);
    res.json(rows.map(serializeTemplate));
  });

  function writeTemplate(req, res, next) {
    try {
      const orgId = req.user.organization_id;
      const existing = req.params.id && db.prepare('SELECT * FROM work_order_templates WHERE id = ? AND organization_id = ?')
        .get(req.params.id, orgId);
      if (req.params.id && !existing) return res.status(404).json({ error: 'Workflow template not found.' });
      const current = existing ? serializeTemplate(existing) : {};
      const body = { ...current, ...req.body };
      const name = validate.text(body.name, 'Template name', 2, 120);
      const serviceDomain = ['water_supply', 'sewer', 'general'].includes(body.serviceDomain) ? body.serviceDomain : 'water_supply';
      const workType = WORK_TYPES.has(body.workType) ? body.workType : 'emergency';
      const priority = ['low', 'normal', 'high', 'critical'].includes(body.defaultPriority) ? body.defaultPriority : 'normal';
      const categoryId = validate.optionalText(body.categoryId, 80) || null;
      const active = Number(body.active !== false);
      const automatic = Number(body.automatic === true);
      if (!categoryId && automatic && active) throw new Error('An automatic template requires a service category.');
      if (categoryId && !db.prepare('SELECT 1 FROM organization_categories WHERE organization_id = ? AND id = ?').get(orgId, categoryId)) {
        throw new Error('Template category must belong to this organization.');
      }
      const escalation = Number(body.escalationMinutes ?? 0);
      if (!Number.isInteger(escalation) || escalation < 0 || escalation > 43200) {
        throw new Error('Escalation minutes must be a whole number from 0 to 43200.');
      }
      const id = existing?.id || randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO work_order_templates (
          id, organization_id, name, category_id, service_domain, work_type, default_priority,
          default_checklist_json, required_equipment_json, required_skills_json, required_materials_json,
          automatic, approval_required, escalation_minutes, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, category_id = excluded.category_id, service_domain = excluded.service_domain,
          work_type = excluded.work_type, default_priority = excluded.default_priority,
          default_checklist_json = excluded.default_checklist_json, required_equipment_json = excluded.required_equipment_json,
          required_skills_json = excluded.required_skills_json, required_materials_json = excluded.required_materials_json,
          automatic = excluded.automatic, approval_required = excluded.approval_required,
          escalation_minutes = excluded.escalation_minutes, active = excluded.active, updated_at = excluded.updated_at
        WHERE work_order_templates.organization_id = excluded.organization_id
      `).run(id, orgId, name, categoryId, serviceDomain, workType, priority, JSON.stringify(textList(body.defaultChecklist)),
        JSON.stringify(textList(body.requiredEquipment, 20, 80)), JSON.stringify(textList(body.requiredSkills, 20, 80)),
        JSON.stringify(textList(body.requiredMaterials, 20, 100)), automatic, Number(body.approvalRequired === true),
        escalation, active, existing?.created_at || now, now);
      writeAudit('workflow_template', id, req.user.id, existing ? 'updated' : 'created', { name, automatic: Boolean(automatic), active: Boolean(active) });
      res.status(existing ? 200 : 201).json(serializeTemplate(db.prepare(
        'SELECT * FROM work_order_templates WHERE id = ? AND organization_id = ?'
      ).get(id, orgId)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'This category already has an active automatic template.' });
      }
      next(error);
    }
  }

  app.post('/api/admin/workflow-templates', authenticate, requireAdmin, writeTemplate);
  app.patch('/api/admin/workflow-templates/:id', authenticate, requireAdmin, writeTemplate);

  app.delete('/api/admin/workflow-templates/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id, name FROM work_order_templates WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Workflow template not found.' });
    db.prepare('DELETE FROM work_order_templates WHERE id = ? AND organization_id = ?').run(existing.id, req.user.organization_id);
    writeAudit('workflow_template', existing.id, req.user.id, 'deleted', { name: existing.name });
    res.sendStatus(204);
  });

  app.get('/api/admin/workflow-policy', authenticate, requireStaff, (req, res) => {
    const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?')
      .get(req.user.organization_id);
    const parsed = row?.config_json ? JSON.parse(row.config_json) : {};
    res.json({ ...normalizeWorkflowPolicy(parsed.workflowPolicy), workingCalendar: normalizeWorkingCalendar(parsed.workingCalendar) });
  });

  app.put('/api/admin/workflow-policy', authenticate, requireAdmin, (req, res, next) => {
    try {
      const body = req.body || {};
      const existing = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?')
        .get(req.user.organization_id);
      const parsed = existing?.config_json ? JSON.parse(existing.config_json) : {
        profile: 'custom',
        name: req.user.organization_name || 'Utility Operations',
        center: [0, 0],
        zoom: 12,
        currency: 'USD',
        timezone: 'UTC',
        defaultLanguage: 'en'
      };
      const previous = parsed.workflowPolicy || {};
      const policy = normalizeWorkflowPolicy({
        ...previous, ...body,
        escalationRules: { ...previous.escalationRules, ...body.escalationRules },
        prioritySlaMinutes: { ...previous.prioritySlaMinutes, ...body.prioritySlaMinutes }
      });
      const workingCalendar = normalizeWorkingCalendar(body.workingCalendar ?? parsed.workingCalendar);
      parsed.workflowPolicy = policy;
      parsed.workingCalendar = workingCalendar;
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO organization_settings (organization_id, config_json, updated_by, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET config_json = excluded.config_json,
          updated_by = excluded.updated_by, updated_at = excluded.updated_at
      `).run(req.user.organization_id, JSON.stringify(parsed), req.user.id, now);
      writeAudit('workflow_policy', req.user.organization_id, req.user.id, 'updated', policy);
      res.json({ ...policy, workingCalendar });
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { registerTerritoryAndWorkflowRoutes };
