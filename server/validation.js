const {
  MATERIAL_ROUGHNESS,
  NODE_STATUSES,
  NODE_TYPES,
  PIPE_CLASSES,
  PIPE_CONDITIONS,
  PIPE_MATERIALS,
  PIPE_STATUSES,
  VALVE_STATES,
  ZONE_TYPES
} = require('./gis/topology');

const WORK_ORDER_STATUSES = new Set(['new', 'triaged', 'assigned', 'en_route', 'on_site', 'resolved', 'closed']);
const PRIORITIES = new Set(['low', 'normal', 'high', 'critical']);
const OUTAGE_STATUSES = new Set(['scheduled', 'active', 'resolved', 'cancelled']);
const OUTAGE_TYPES = new Set(['emergency', 'planned']);
const SERVICE_DOMAINS = new Set(['water_supply', 'sewer', 'general']);
const WORK_TYPES = new Set([
  'emergency', 'routine', 'inspection', 'corrective', 'preventive', 'planned_repair', 'replacement', 'follow_up'
]);
const HOLD_REASONS = new Set([
  '', 'awaiting_parts', 'awaiting_equipment', 'awaiting_excavation_permit',
  'access_denied', 'weather', 'awaiting_shutoff', 'third_party_utility', 'other'
]);
const REVIEW_STATUSES = new Set(['not_required', 'pending', 'approved', 'rework_requested']);
const SOURCES = new Set(['mobile', 'phone', 'web', 'sensor', 'telegram', 'walk_in', 'manual']);
const AFFECTED_SERVICES = new Set(['cold_water', 'hot_water', 'sewer', 'both']);
const OUTAGE_CAUSES = new Set(['main_break', 'valve_repair', 'planned_maintenance', 'pump_failure', 'power_outage', 'sewer_blockage', 'other']);
const ASSET_TYPES = new Set([
  'pipe', 'water_main', 'sewer_line', 'valve', 'hydrant', 'manhole',
  'pump', 'pumping_station', 'reservoir', 'meter', 'sensor', 'other'
]);
const CRITICALITIES = new Set(['low', 'medium', 'high', 'critical']);
const BILLING_SOURCES = new Set(['unavailable', 'external_sync', 'demo_synthetic']);

const CATEGORIES = new Set([
  'Leak', 'Low pressure', 'No water', 'Water quality', 'Meter issue', 'Street flooding', 'Other',
  'Water Main Break', 'Sewer Blockage', 'Sewer Overflow / Odor', 'Manhole / Chamber Defect',
  'Valve / Hydrant Defect', 'Planned Maintenance', 'Inspection'
]);
const INCIDENT_STATUSES = new Set([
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

function text(value, name, min, max) {
  const normalized = String(value || '').trim();
  if (normalized.length < min || normalized.length > max) {
    throw new Error(`${name} must contain between ${min} and ${max} characters.`);
  }
  return normalized;
}

function optionalText(value, max) {
  return String(value || '').trim().slice(0, max);
}

function location(value) {
  if (!value) return { latitude: null, longitude: null };
  const latitude = Number(value.lat);
  const longitude = Number(value.lng);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error('Location coordinates are invalid.');
  }
  return { latitude, longitude };
}

function message(input) {
  return {
    body: text(input.body, 'Message', 1, 2000),
    visibility: input.visibility === 'internal' ? 'internal' : 'shared'
  };
}

function operationalLocation(input) {
  const coordinates = location(input.location);
  if (coordinates.latitude === null) throw new Error('Location is required.');
  const accuracy = Number(input.accuracy);
  return {
    ...coordinates,
    accuracy: Number.isFinite(accuracy) ? Math.max(0, Math.min(10_000, accuracy)) : null,
    recordedAt: optionalText(input.recordedAt, 40) || new Date().toISOString()
  };
}

function inferServiceDomain(category, rawDomain) {
  if (SERVICE_DOMAINS.has(rawDomain)) return rawDomain;
  const cat = String(category || '').toLowerCase();
  if (cat.includes('sewer') || cat.includes('manhole') || cat.includes('канализ') || cat.includes('колод') || cat.includes('засор')) {
    return 'sewer';
  }
  return 'water_supply';
}

function workOrder(input = {}) {
  const safe = input && typeof input === 'object' ? input : {};
  const rawRef = safe.reference === undefined || safe.reference === null ? '' : String(safe.reference).trim();
  const rawCategory = optionalText(safe.category, 100);
  const category = CATEGORIES.has(rawCategory) ? rawCategory : (rawCategory.length >= 2 ? rawCategory : 'Other');
  return {
    reference: rawRef ? text(rawRef, 'Reference', 3, 40) : '',
    serviceDomain: inferServiceDomain(category, safe.serviceDomain),
    category,
    subcategory: optionalText(safe.subcategory, 120),
    workType: WORK_TYPES.has(safe.workType) ? safe.workType : 'emergency',
    description: text(safe.description, 'Description', 5, 2000),
    address: text(safe.address, 'Address', 3, 240),
    district: optionalText(safe.district, 120),
    reporterName: optionalText(safe.reporterName, 120),
    reporterPhone: optionalText(safe.reporterPhone, 40),
    priority: PRIORITIES.has(safe.priority) ? safe.priority : 'normal',
    status: WORK_ORDER_STATUSES.has(safe.status) ? safe.status : 'new',
    assignedCrewId: optionalText(safe.assignedCrewId, 80) || null,
    assignedDispatcherId: optionalText(safe.assignedDispatcherId, 80) || null,
    responsibleMasterId: optionalText(safe.responsibleMasterId, 80) || null,
    assetId: optionalText(safe.assetId, 80) || null,
    serviceAccountId: optionalText(safe.serviceAccountId, 80) || null,
    pipeId: optionalText(safe.pipeId, 80) || null,
    nodeId: optionalText(safe.nodeId, 80) || null,
    outageId: optionalText(safe.outageId, 80) || null,
    sourceChannelId: optionalText(safe.sourceChannelId, 120),
    resolutionNotes: optionalText(safe.resolutionNotes, 2000),
    materialsUsed: optionalText(safe.materialsUsed, 1000),
    equipmentRequired: optionalText(safe.equipmentRequired, 1000),
    fieldObservations: optionalText(safe.fieldObservations, 2000),
    holdReason: HOLD_REASONS.has(safe.holdReason || '') ? (safe.holdReason || '') : 'other',
    holdNotes: optionalText(safe.holdNotes, 1000),
    followUpRequired: Boolean(safe.followUpRequired),
    followUpNotes: optionalText(safe.followUpNotes, 1000),
    supervisorReviewStatus: REVIEW_STATUSES.has(safe.supervisorReviewStatus) ? safe.supervisorReviewStatus : 'not_required',
    supervisorReviewNotes: optionalText(safe.supervisorReviewNotes, 1000),
    plannedStartAt: optionalText(safe.plannedStartAt, 40),
    plannedEndAt: optionalText(safe.plannedEndAt, 40),
    actualStartAt: optionalText(safe.actualStartAt, 40),
    dueAt: optionalText(safe.dueAt, 40),
    source: SOURCES.has(safe.source) ? safe.source : 'web',
    ...location(safe.location)
  };
}

function serviceAccount(input = {}) {
  const customerType = ['household', 'business', 'government'].includes(input.customerType)
    ? input.customerType
    : 'household';
  const status = ['active', 'past_due', 'disconnected', 'closed'].includes(input.status)
    ? input.status
    : 'active';
  const billingSource = BILLING_SOURCES.has(input.billingSource) ? input.billingSource : 'unavailable';
  const balanceCents = Number(input.balanceCents ?? 0);
  const meterReading = input.meterReading === '' || input.meterReading === null || input.meterReading === undefined
    ? null
    : Number(input.meterReading);
  if (!Number.isSafeInteger(balanceCents) || Math.abs(balanceCents) > 1_000_000_000_00) {
    throw new Error('Balance must be a valid amount in minor currency units.');
  }
  if (meterReading !== null && (!Number.isFinite(meterReading) || meterReading < 0 || meterReading > 1_000_000_000)) {
    throw new Error('Meter reading must be a positive number.');
  }
  const rawServiceTypes = Array.isArray(input.serviceTypes)
    ? input.serviceTypes.filter((s) => ['cold_water', 'hot_water', 'sewer', 'fire_line'].includes(s))
    : ['cold_water', 'sewer'];
  const serviceTypes = rawServiceTypes.length ? [...new Set(rawServiceTypes)] : ['cold_water', 'sewer'];
  const rawPrefs = input.commPreferences && typeof input.commPreferences === 'object' ? input.commPreferences : {};
  const commPreferences = {
    sms: Boolean(rawPrefs.sms),
    telegram: rawPrefs.telegram !== undefined ? Boolean(rawPrefs.telegram) : true,
    app: rawPrefs.app !== undefined ? Boolean(rawPrefs.app) : true
  };
  const meterHistory = Array.isArray(input.meterHistory)
    ? input.meterHistory.slice(0, 60).map((entry) => ({
        reading: Number(entry.reading),
        recordedAt: optionalText(entry.recordedAt, 40) || new Date().toISOString(),
        source: optionalText(entry.source, 40) || 'manual'
      })).filter((entry) => Number.isFinite(entry.reading) && entry.reading >= 0)
    : [];
  return {
    accountNumber: text(input.accountNumber, 'Account number', 2, 80),
    customerName: text(input.customerName, 'Customer name', 2, 160),
    customerType,
    status,
    billingSource,
    serviceTypes,
    commPreferences,
    serviceAddress: text(input.serviceAddress, 'Service address', 3, 240),
    district: optionalText(input.district, 120),
    phone: optionalText(input.phone, 40),
    email: optionalText(input.email, 160).toLowerCase(),
    contactUserId: optionalText(input.contactUserId, 80) || null,
    balanceCents,
    meterSerial: optionalText(input.meterSerial, 100),
    meterReading,
    meterHistory,
    lastReadAt: optionalText(input.lastReadAt, 40),
    serviceNodeId: optionalText(input.serviceNodeId, 80) || null,
    notes: optionalText(input.notes, 2000),
    ...location(input.location)
  };
}

function asset(input = {}) {
  const type = ASSET_TYPES.has(input.type) ? input.type : 'other';
  const status = ['operational', 'maintenance', 'out_of_service', 'retired'].includes(input.status)
    ? input.status
    : 'operational';
  const condition = ['unknown', 'good', 'fair', 'poor', 'critical'].includes(input.condition)
    ? input.condition
    : 'unknown';
  const criticality = CRITICALITIES.has(input.criticality) ? input.criticality : 'medium';
  const replacementYear = input.replacementYear === '' || input.replacementYear === null || input.replacementYear === undefined
    ? null
    : Number.parseInt(input.replacementYear, 10);
  if (replacementYear !== null && (!Number.isInteger(replacementYear) || replacementYear < 1950 || replacementYear > 2150)) {
    throw new Error('Replacement year must be between 1950 and 2150.');
  }
  const specs = input.specs && typeof input.specs === 'object' && !Array.isArray(input.specs)
    ? Object.fromEntries(
        Object.entries(input.specs).slice(0, 30).map(([k, v]) => [
          String(k).slice(0, 60),
          typeof v === 'number' || typeof v === 'boolean' ? v : optionalText(v, 200)
        ])
      )
    : {};
  const geometry = input.geometry && typeof input.geometry === 'object' ? input.geometry : null;
  return {
    code: text(input.code, 'Asset code', 2, 80),
    type,
    name: text(input.name, 'Asset name', 2, 160),
    status,
    condition,
    criticality,
    address: optionalText(input.address, 240),
    district: optionalText(input.district, 120),
    manufacturer: optionalText(input.manufacturer, 120),
    model: optionalText(input.model, 120),
    specs,
    geometry,
    replacementYear,
    installedAt: optionalText(input.installedAt, 40),
    lastInspectedAt: optionalText(input.lastInspectedAt, 40),
    nextServiceAt: optionalText(input.nextServiceAt, 40),
    notes: optionalText(input.notes, 2000),
    ...location(input.location)
  };
}

function assetEvent(input = {}) {
  const eventType = ['inspection', 'maintenance', 'repair', 'replacement', 'incident', 'status_change', 'note'].includes(input.eventType)
    ? input.eventType
    : 'note';
  return {
    eventType,
    summary: text(input.summary, 'Summary', 2, 240),
    details: optionalText(input.details, 4000),
    performedAt: optionalText(input.performedAt, 40) || new Date().toISOString()
  };
}

function outage(input = {}) {
  const outageType = OUTAGE_TYPES.has(input.outageType) ? input.outageType : (input.status === 'scheduled' ? 'planned' : 'emergency');
  const status = OUTAGE_STATUSES.has(input.status) ? input.status : (outageType === 'planned' ? 'scheduled' : 'active');
  const rawDistricts = Array.isArray(input.affectedDistricts)
    ? input.affectedDistricts
    : typeof input.affectedDistricts === 'string' && input.affectedDistricts.trim()
      ? input.affectedDistricts.split(',')
      : [];
  const affectedDistricts = [...new Set(rawDistricts.map((d) => optionalText(d, 120)).filter(Boolean))].slice(0, 50);
  const polygon = Array.isArray(input.polygon) && input.polygon.length >= 3
    ? input.polygon.slice(0, 200).map((pt) => {
        const lat = Number(Array.isArray(pt) ? pt[0] : pt?.lat);
        const lng = Number(Array.isArray(pt) ? pt[1] : pt?.lng);
        return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
      }).filter(Boolean)
    : null;
  return {
    title: text(input.title, 'Title', 3, 160),
    address: text(input.address, 'Affected area', 3, 240),
    reason: optionalText(input.reason, 1000),
    outageType,
    affectedService: AFFECTED_SERVICES.has(input.affectedService) ? input.affectedService : 'cold_water',
    causeCategory: OUTAGE_CAUSES.has(input.causeCategory) ? input.causeCategory : 'main_break',
    responsibleMasterId: optionalText(input.responsibleMasterId, 80) || null,
    waterTankerRequired: Boolean(input.waterTankerRequired),
    waterTankerSchedule: optionalText(input.waterTankerSchedule, 500),
    publicNotice: optionalText(input.publicNotice, 1000),
    polygon: polygon && polygon.length >= 3 ? polygon : null,
    status,
    impactedCustomers: Math.max(0, Math.min(10_000_000, Number(input.impactedCustomers) || 0)),
    startAt: optionalText(input.startAt, 40) || new Date().toISOString(),
    scheduledStartAt: optionalText(input.scheduledStartAt, 40),
    actualStartAt: optionalText(input.actualStartAt, 40),
    estimatedRestoreAt: optionalText(input.estimatedRestoreAt, 40),
    revisedRestoreAt: optionalText(input.revisedRestoreAt, 40),
    actualRestoreAt: optionalText(input.actualRestoreAt, 40),
    affectedDistricts,
    affectedPipeIds: idArray(input.affectedPipeIds),
    closedValveIds: idArray(input.closedValveIds),
    affectedAccountIds: idArray(input.affectedAccountIds),
    incidentId: optionalText(input.incidentId, 80) || null,
    linkedWorkOrderId: optionalText(input.linkedWorkOrderId, 80) || null,
    cancellationReason: optionalText(input.cancellationReason, 500),
    ...location(input.location)
  };
}

function idArray(value, max = 5000) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => optionalText(item, 80)).filter(Boolean))].slice(0, max);
}

function optionalNumber(value, min, max, label) {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function pressureZone(input = {}) {
  const zoneType = ZONE_TYPES.includes(input.zoneType) ? input.zoneType : 'pressure_zone';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(input.color || '').trim())
    ? String(input.color).trim()
    : (zoneType === 'dma' ? '#2c6e91' : '#087e72');
  const polygon = Array.isArray(input.polygon)
    ? input.polygon
      .map((pair) => [Number(pair?.[0]), Number(pair?.[1])])
      .filter(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)
      .slice(0, 500)
    : [];
  return {
    code: text(input.code, 'Zone code', 2, 60),
    name: text(input.name, 'Zone name', 2, 160),
    zoneType,
    nominalPressureBar: optionalNumber(input.nominalPressureBar, 0, 40, 'Nominal pressure'),
    minPressureBar: optionalNumber(input.minPressureBar, 0, 40, 'Minimum pressure'),
    maxPressureBar: optionalNumber(input.maxPressureBar, 0, 40, 'Maximum pressure'),
    sourceHeadM: optionalNumber(input.sourceHeadM, -500, 10000, 'Source hydraulic head'),
    color,
    polygon,
    notes: optionalText(input.notes, 2000)
  };
}

function networkNode(input = {}) {
  const coordinates = location(input.location || { lat: input.latitude, lng: input.longitude });
  if (coordinates.latitude === null) throw new Error('Node latitude and longitude are required.');
  const type = NODE_TYPES.includes(input.type) ? input.type : 'junction';
  const status = NODE_STATUSES.includes(input.status) ? input.status : 'operational';
  const valveState = type === 'valve'
    ? (VALVE_STATES.includes(input.valveState) ? input.valveState : 'open')
    : null;
  return {
    code: text(input.code, 'Node code', 2, 80),
    type,
    name: text(input.name, 'Node name', 2, 160),
    status,
    valveState,
    elevationM: optionalNumber(input.elevationM, -500, 9000, 'Elevation'),
    depthM: optionalNumber(input.depthM, 0, 200, 'Depth'),
    pressureZoneId: optionalText(input.pressureZoneId, 80) || null,
    address: optionalText(input.address, 240),
    installedAt: optionalText(input.installedAt, 40),
    notes: optionalText(input.notes, 2000),
    assetId: optionalText(input.assetId, 80) || null,
    ...coordinates
  };
}

function networkPipe(input = {}) {
  const startNodeId = text(input.startNodeId, 'Start node', 2, 80);
  const endNodeId = text(input.endNodeId, 'End node', 2, 80);
  if (startNodeId === endNodeId) throw new Error('Pipe start node and end node must be different.');
  const diameterMm = Math.round(optionalNumber(input.diameterMm ?? 150, 10, 5000, 'Diameter (mm)'));
  const material = PIPE_MATERIALS.includes(input.material) ? input.material : 'unknown';
  const pipeClass = PIPE_CLASSES.includes(input.pipeClass) ? input.pipeClass : 'distribution';
  const status = PIPE_STATUSES.includes(input.status) ? input.status : 'operational';
  const condition = PIPE_CONDITIONS.includes(input.condition) ? input.condition : 'unknown';
  const installedYear = input.installedYear === '' || input.installedYear === null || input.installedYear === undefined
    ? null
    : Math.round(optionalNumber(input.installedYear, 1880, 2100, 'Installation year'));
  const coordinates = Array.isArray(input.coordinates)
    ? input.coordinates
      .map((pair) => [Number(pair?.[0]), Number(pair?.[1])])
      .filter(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)
      .slice(0, 1000)
    : [];
  const lengthM = optionalNumber(input.lengthM ?? 0, 0, 1_000_000, 'Pipe length') ?? 0;
  const roughness = optionalNumber(input.roughness, 10, 200, 'Roughness') ?? (MATERIAL_ROUGHNESS[material] ?? 110);
  const breakCount = Math.max(0, Math.round(optionalNumber(input.breakCount ?? 0, 0, 10000, 'Break count') ?? 0));
  return {
    code: text(input.code, 'Pipe code', 2, 80),
    name: optionalText(input.name, 160),
    startNodeId,
    endNodeId,
    diameterMm,
    material,
    pipeClass,
    status,
    condition,
    lengthM,
    roughness,
    depthM: optionalNumber(input.depthM, 0, 200, 'Depth'),
    installedYear,
    pressureZoneId: optionalText(input.pressureZoneId, 80) || null,
    coordinates,
    breakCount,
    notes: optionalText(input.notes, 2000),
    assetId: optionalText(input.assetId, 80) || null
  };
}

function requireRevision(value, label = 'expectedRevision') {
  if (value === undefined || value === null || value === '') {
    throw Object.assign(new Error(`${label} is required.`), { httpStatus: 400 });
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 1) {
    throw Object.assign(new Error(`Invalid ${label}.`), { httpStatus: 400 });
  }
  return num;
}

module.exports = {
  AFFECTED_SERVICES,
  ASSET_TYPES,
  BILLING_SOURCES,
  CATEGORIES,
  CRITICALITIES,
  HOLD_REASONS,
  INCIDENT_STATUSES,
  OUTAGE_CAUSES,
  OUTAGE_STATUSES,
  OUTAGE_TYPES,
  PRIORITIES,
  REVIEW_STATUSES,
  SERVICE_DOMAINS,
  SOURCES,
  WORK_ORDER_STATUSES,
  WORK_TYPES,
  asset,
  assetEvent,
  location,
  message,
  networkNode,
  networkPipe,
  operationalLocation,
  optionalText,
  outage,
  pressureZone,
  requireRevision,
  serviceAccount,
  text,
  workOrder
};
