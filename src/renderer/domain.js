export const WORK_ORDER_STATUSES = Object.freeze([
  'new',
  'triaged',
  'assigned',
  'en_route',
  'on_site',
  'resolved',
  'closed'
]);

export const INCIDENT_STATUSES = Object.freeze([
  'reported',
  'verified',
  'assigned',
  'in_progress',
  'awaiting_resources',
  'resolved',
  'closed',
  'reopened',
  'cancelled'
]);

export const INCIDENT_STATUS_LABELS = Object.freeze({
  reported: 'Reported',
  verified: 'Verified',
  assigned: 'Assigned',
  in_progress: 'In progress',
  awaiting_resources: 'Awaiting resources',
  resolved: 'Resolved',
  closed: 'Closed',
  reopened: 'Reopened',
  cancelled: 'Cancelled'
});

export const PRIORITIES = Object.freeze(['low', 'normal', 'high', 'critical']);
export const SERVICE_DOMAINS = Object.freeze(['water_supply', 'sewer', 'general']);
export const WORK_TYPES = Object.freeze([
  'emergency', 'routine', 'inspection', 'corrective', 'preventive', 'planned_repair', 'replacement', 'follow_up'
]);
export const HOLD_REASONS = Object.freeze([
  '', 'awaiting_parts', 'awaiting_equipment', 'awaiting_excavation_permit',
  'access_denied', 'weather', 'awaiting_shutoff', 'third_party_utility', 'other'
]);
export const ASSET_TYPES = Object.freeze([
  'water_main', 'sewer_line', 'valve', 'hydrant', 'manhole', 'pumping_station', 'reservoir', 'meter', 'pipe', 'pump', 'sensor', 'other'
]);
export const WORK_ORDER_CATEGORIES = Object.freeze([
  'Water Main Break',
  'Leak',
  'No water',
  'Low pressure',
  'Water quality',
  'Valve / Hydrant Defect',
  'Sewer Blockage',
  'Sewer Overflow / Odor',
  'Manhole / Chamber Defect',
  'Meter issue',
  'Street flooding',
  'Planned Maintenance',
  'Inspection',
  'Other'
]);

export const STATUS_LABELS = Object.freeze({
  new: 'New',
  triaged: 'Triaged',
  assigned: 'Assigned',
  en_route: 'En route',
  on_site: 'On site',
  resolved: 'Resolved',
  closed: 'Closed'
});

export const PRIORITY_LABELS = Object.freeze({
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  critical: 'Critical'
});

export const OUTAGE_STATUS_LABELS = Object.freeze({
  scheduled: 'Scheduled',
  active: 'Active',
  resolved: 'Restored',
  cancelled: 'Cancelled'
});

export function createReference(date = new Date(), suffix = '') {
  const stamp = date.toISOString().slice(0, 10).replaceAll('-', '');
  const random = suffix || Math.random().toString(36).slice(2, 6).toUpperCase();
  return `WO-${stamp}-${random}`;
}

export function normalizeLocation(location) {
  if (!location) return null;
  const lat = Number(location.lat);
  const lng = Number(location.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

/** Return a small, explicit payload instead of accepting arbitrary form keys. */
export function normalizeWorkOrder(input, now = new Date()) {
  const description = String(input.description || '').trim();
  const address = String(input.address || '').trim();
  if (description.length < 5) throw new Error('Description must contain at least 5 characters.');
  if (address.length < 3) throw new Error('Address is required.');

  const status = WORK_ORDER_STATUSES.includes(input.status) ? input.status : 'new';
  const priority = PRIORITIES.includes(input.priority) ? input.priority : 'normal';
  const timestamp = now.toISOString();
  const rawCategory = String(input.category || '').trim();

  return {
    reference: String(input.reference || createReference(now)).slice(0, 40),
    serviceDomain: SERVICE_DOMAINS.includes(input.serviceDomain) ? input.serviceDomain : 'water_supply',
    category: rawCategory.length >= 2 ? rawCategory.slice(0, 100) : 'Other',
    subcategory: String(input.subcategory || '').trim().slice(0, 120),
    workType: WORK_TYPES.includes(input.workType) ? input.workType : 'emergency',
    description: description.slice(0, 2000),
    address: address.slice(0, 240),
    district: String(input.district || '').trim().slice(0, 120),
    reporterName: String(input.reporterName || '').trim().slice(0, 120),
    reporterPhone: String(input.reporterPhone || '').trim().slice(0, 40),
    priority,
    status,
    assignedCrewId: String(input.assignedCrewId || '').trim().slice(0, 80),
    assignedDispatcherId: String(input.assignedDispatcherId || '').trim().slice(0, 80),
    responsibleMasterId: String(input.responsibleMasterId || '').trim().slice(0, 80),
    assetId: String(input.assetId || '').trim().slice(0, 80),
    outageId: String(input.outageId || '').trim().slice(0, 80),
    serviceAccountId: String(input.serviceAccountId || '').trim().slice(0, 80),
    resolutionNotes: String(input.resolutionNotes || '').trim().slice(0, 2000),
    materialsUsed: String(input.materialsUsed || '').trim().slice(0, 1000),
    equipmentRequired: String(input.equipmentRequired || '').trim().slice(0, 1000),
    fieldObservations: String(input.fieldObservations || '').trim().slice(0, 2000),
    holdReason: HOLD_REASONS.includes(input.holdReason || '') ? (input.holdReason || '') : '',
    holdNotes: String(input.holdNotes || '').trim().slice(0, 1000),
    followUpRequired: Boolean(input.followUpRequired),
    followUpNotes: String(input.followUpNotes || '').trim().slice(0, 1000),
    plannedStartAt: String(input.plannedStartAt || '').trim().slice(0, 40),
    plannedEndAt: String(input.plannedEndAt || '').trim().slice(0, 40),
    dueAt: String(input.dueAt || '').trim().slice(0, 40),
    source: ['mobile', 'phone', 'web', 'sensor', 'telegram', 'walk_in', 'manual'].includes(input.source) ? input.source : 'web',
    location: normalizeLocation(input.location),
    createdBy: String(input.createdBy || 'dispatcher').slice(0, 128),
    createdAt: input.createdAt || timestamp,
    updatedAt: timestamp
  };
}

export function normalizeOutage(input, now = new Date()) {
  const title = String(input.title || '').trim();
  const address = String(input.address || '').trim();
  if (title.length < 3 || address.length < 3) {
    throw new Error('Outage title and affected area are required.');
  }

  return {
    title: title.slice(0, 160),
    address: address.slice(0, 240),
    reason: String(input.reason || '').trim().slice(0, 1000),
    outageType: input.outageType === 'planned' ? 'planned' : 'emergency',
    affectedService: ['cold_water', 'hot_water', 'sewer', 'both'].includes(input.affectedService) ? input.affectedService : 'cold_water',
    causeCategory: String(input.causeCategory || 'main_break').trim().slice(0, 60),
    responsibleMasterId: String(input.responsibleMasterId || '').trim().slice(0, 80) || '',
    waterTankerRequired: Boolean(input.waterTankerRequired),
    waterTankerSchedule: String(input.waterTankerSchedule || '').trim().slice(0, 500),
    publicNotice: String(input.publicNotice || '').trim().slice(0, 1000),
    polygon: Array.isArray(input.polygon) ? input.polygon : null,
    status: ['scheduled', 'active', 'resolved', 'cancelled'].includes(input.status) ? input.status : 'active',
    impactedCustomers: Math.max(0, Number(input.impactedCustomers) || 0),
    startAt: input.startAt || now.toISOString(),
    scheduledStartAt: input.scheduledStartAt || '',
    actualStartAt: input.actualStartAt || '',
    estimatedRestoreAt: input.estimatedRestoreAt || '',
    revisedRestoreAt: input.revisedRestoreAt || '',
    actualRestoreAt: input.actualRestoreAt || '',
    affectedDistricts: Array.isArray(input.affectedDistricts) ? input.affectedDistricts : [],
    incidentId: String(input.incidentId || '').trim().slice(0, 80) || '',
    linkedWorkOrderId: String(input.linkedWorkOrderId || '').trim().slice(0, 80) || '',
    location: normalizeLocation(input.location),
    createdAt: input.createdAt || now.toISOString(),
    updatedAt: now.toISOString()
  };
}

export function formatRelativeTime(value, now = Date.now(), lang = 'en') {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return lang === 'ru' ? 'Неизвестно' : 'Unknown time';
  const minutes = Math.round((date.getTime() - now) / 60_000);
  const formatter = new Intl.RelativeTimeFormat(lang === 'ru' ? 'ru' : 'en', { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, 'hour');
  return formatter.format(Math.round(hours / 24), 'day');
}
