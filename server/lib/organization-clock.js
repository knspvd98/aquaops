const { localDateTime } = require('./regional.mjs');

function getOrgTimezone(db, organizationId) {
  try {
    const row = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get(organizationId);
    const timeZone = String(JSON.parse(row?.config_json || '{}').timezone || 'UTC').trim();
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

function organizationDate(db, organizationId, instant = new Date()) {
  return localDateTime(instant, getOrgTimezone(db, organizationId)).slice(0, 10);
}

module.exports = { getOrgTimezone, organizationDate };
