const { randomUUID } = require('node:crypto');
const validate = require('../validation');
const { deadline } = require('./regional.mjs');

const REVIEW_ROLES = new Set(['supervisor', 'admin']);

function listFromJson(value) {
  const items = value ? JSON.parse(value) : [];
  return Array.isArray(items) ? items : [];
}

function listKey(value) {
  return value.normalize('NFC').trim().toLowerCase();
}

function textList(values, limit = 25, width = 180) {
  const unique = new Map();
  for (const item of Array.isArray(values) ? values : []) {
    if (typeof item !== 'string') continue;
    const value = validate.optionalText(item, width);
    if (value && !unique.has(listKey(value))) unique.set(listKey(value), value);
    if (unique.size === limit) break;
  }
  return [...unique.values()];
}

function missingSkills(order, crew) {
  const skills = new Set(listFromJson(crew.skills_json).map(listKey));
  return listFromJson(order.required_skills_json).filter((skill) => !skills.has(listKey(skill)));
}

function getRegionalSettings(db, orgId) {
  const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get(orgId);
  return row?.config_json ? JSON.parse(row.config_json) : {};
}

function findCategory(db, orgId, name, domain) {
  const key = listKey(name);
  const matches = db.prepare(`
    SELECT * FROM organization_categories WHERE organization_id = ? AND active = 1
    ORDER BY CASE WHEN service_domain = ? THEN 0 ELSE 1 END, sort_order, id
  `).all(orgId, domain);
  return matches.find((row) => listKey(row.name_en) === key || listKey(row.name_ru) === key);
}

function needsApproval(policy, priority, workType) {
  return (policy?.requireSupervisorApprovalFor || []).some((rule) => rule === priority || rule === workType);
}

function workflowDates(settings, category, priority, createdAt, escalationOverride) {
  const policy = settings.workflowPolicy;
  const calendar = policy?.slaClock === 'working' ? settings.workingCalendar : null;
  const dateFor = (minutes) => deadline(createdAt, Number(minutes) || 0, settings.timezone || 'UTC', calendar);
  const rules = policy?.escalationRules;
  return {
    dueAt: dateFor(category?.sla_minutes || policy?.prioritySlaMinutes?.[priority]),
    escalationDueAt: (rules || escalationOverride) && rules?.enabled !== false
      ? dateFor(escalationOverride || rules?.[priority + 'Minutes'])
      : ''
  };
}

function createWorkflowPlan(db, orgId, order, options = {}) {
  const settings = getRegionalSettings(db, orgId);
  const category = findCategory(db, orgId, order.category, order.serviceDomain);
  const template = options.templateId
    ? db.prepare('SELECT * FROM work_order_templates WHERE organization_id = ? AND id = ? AND active = 1').get(orgId, options.templateId)
    : (category && options.auto !== false
      ? db.prepare(`
        SELECT * FROM work_order_templates WHERE organization_id = ? AND category_id = ? AND automatic = 1 AND active = 1
      `).get(orgId, category.id)
      : null);
  if (options.templateId && !template) throw Object.assign(new Error('Workflow template not found.'), { httpStatus: 404 });
  if (template?.category_id && template.category_id !== category?.id) {
    throw new Error('Workflow template must match the selected service category.');
  }
  const priority = options.preservePriority || !template ? order.priority : template.default_priority;
  const workType = options.preserveType || !template ? order.workType : template.work_type;
  const escalationOverride = template?.escalation_minutes || 0;
  const dates = workflowDates(settings, category, priority, options.createdAt, escalationOverride);
  return {
    priority,
    workType,
    serviceDomain: options.preserveType ? order.serviceDomain
      : template?.service_domain || (options.useCategoryDomain ? category?.service_domain : '') || order.serviceDomain,
    equipmentRequired: textList([
      ...String(order.equipmentRequired || '').split('\n'), ...listFromJson(template?.required_equipment_json)
    ], 25, 200).join('\n').slice(0, 1000),
    templateId: template?.id || null,
    templateName: template?.name || '',
    templateApproval: Number(Boolean(template?.approval_required)),
    approvalRequired: Number(Boolean(template?.approval_required) || needsApproval(settings.workflowPolicy, priority, workType)),
    requiredSkills: listFromJson(template?.required_skills_json),
    requiredMaterials: listFromJson(template?.required_materials_json),
    checklist: textList([
      ...listFromJson(category?.default_checklist_json), ...listFromJson(template?.default_checklist_json),
      ...(Array.isArray(options.checklist) ? options.checklist.map((entry) => typeof entry === 'string' ? entry : entry?.label) : [])
    ], 75, 200),
    dueAt: order.dueAt || dates.dueAt,
    escalationDueAt: dates.escalationDueAt,
    escalationOverride,
    managed: Number(!order.dueAt)
  };
}

function appendChecklist(db, orgId, orderId, labels, now) {
  if (!labels.length) return;
  const current = db.prepare(`
    SELECT label, sort_order FROM work_order_checklist WHERE organization_id = ? AND work_order_id = ? ORDER BY sort_order
  `).all(orgId, orderId);
  const known = new Set(current.map(({ label }) => listKey(label)));
  const add = db.prepare(`
    INSERT INTO work_order_checklist (id, work_order_id, organization_id, label, completed, sort_order, created_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `);
  let position = (current.at(-1)?.sort_order ?? -1) + 1;
  for (const label of labels) {
    const key = listKey(label);
    if (known.has(key)) continue;
    add.run(randomUUID(), orderId, orgId, label, position++, now);
    known.add(key);
  }
}

function initializeInsertedOrder(db, orgId, orderId, options = {}) {
  const row = db.prepare('SELECT * FROM work_orders WHERE organization_id = ? AND id = ?').get(orgId, orderId);
  const plan = createWorkflowPlan(db, orgId, {
    category: row.category, serviceDomain: row.service_domain, workType: row.work_type,
    priority: row.priority, dueAt: row.due_at, equipmentRequired: row.equipment_required
  }, { createdAt: row.created_at, ...options });
  const crew = row.assigned_crew_id && db.prepare('SELECT * FROM crews WHERE organization_id = ? AND id = ?')
    .get(orgId, row.assigned_crew_id);
  const missing = crew ? missingSkills({ required_skills_json: JSON.stringify(plan.requiredSkills) }, crew) : [];
  if (missing.length && !options.allowUnassigned) {
    throw Object.assign(new Error(`Crew is missing required skills: ${missing.join(', ')}.`), { httpStatus: 409 });
  }
  if (plan.templateId || plan.approvalRequired || plan.escalationDueAt || plan.dueAt !== (row.due_at || '')) {
    db.prepare(`
      UPDATE work_orders SET workflow_template_id = ?, workflow_template_name = ?, work_type = ?, service_domain = ?,
        priority = ?, equipment_required = ?, required_skills_json = ?, required_materials_json = ?,
        workflow_approval_required = ?, template_approval_required = ?, workflow_sla_managed = ?,
        escalation_minutes_override = ?, escalation_due_at = ?, due_at = ?,
        assigned_crew_id = CASE WHEN ? THEN NULL ELSE assigned_crew_id END,
        status = CASE WHEN ? THEN 'new' ELSE status END
      WHERE organization_id = ? AND id = ?
    `).run(plan.templateId, plan.templateName, plan.workType, plan.serviceDomain, plan.priority, plan.equipmentRequired,
      JSON.stringify(plan.requiredSkills), JSON.stringify(plan.requiredMaterials), plan.approvalRequired,
      plan.templateApproval, plan.managed, plan.escalationOverride, plan.escalationDueAt, plan.dueAt,
      Number(Boolean(missing.length)), Number(Boolean(missing.length)), orgId, orderId);
  }
  appendChecklist(db, orgId, orderId, plan.checklist, row.created_at);
}

module.exports = {
  REVIEW_ROLES, listFromJson, textList, missingSkills, getRegionalSettings,
  findCategory, needsApproval, workflowDates, createWorkflowPlan, appendChecklist, initializeInsertedOrder
};
