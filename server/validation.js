const WORK_ORDER_STATUSES = new Set(['new', 'triaged', 'assigned', 'en_route', 'on_site', 'resolved', 'closed']);
const PRIORITIES = new Set(['low', 'normal', 'high', 'critical']);
const OUTAGE_STATUSES = new Set(['scheduled', 'active', 'resolved', 'cancelled']);
const OUTAGE_TYPES = new Set(['emergency', 'planned']);
const CATEGORIES = new Set(['Leak', 'Low pressure', 'No water', 'Water quality', 'Meter issue', 'Street flooding', 'Other']);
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

function workOrder(input = {}) {
  const safe = input && typeof input === 'object' ? input : {};
  const rawRef = safe.reference === undefined || safe.reference === null ? '' : String(safe.reference).trim();
  return {
    reference: rawRef ? text(rawRef, 'Reference', 3, 40) : '',
    category: CATEGORIES.has(safe.category) ? safe.category : 'Other',
    description: text(safe.description, 'Description', 5, 2000),
    address: text(safe.address, 'Address', 3, 240),
    district: optionalText(safe.district, 120),
    reporterName: optionalText(safe.reporterName, 120),
    reporterPhone: optionalText(safe.reporterPhone, 40),
    priority: PRIORITIES.has(safe.priority) ? safe.priority : 'normal',
    status: WORK_ORDER_STATUSES.has(safe.status) ? safe.status : 'new',
    assignedCrewId: optionalText(safe.assignedCrewId, 80) || null,
    assignedDispatcherId: optionalText(safe.assignedDispatcherId, 80) || null,
    assetId: optionalText(safe.assetId, 80) || null,
    serviceAccountId: optionalText(safe.serviceAccountId, 80) || null,
    resolutionNotes: optionalText(safe.resolutionNotes, 2000),
    materialsUsed: optionalText(safe.materialsUsed, 1000),
    dueAt: optionalText(input.dueAt, 40),
    source: ['mobile', 'phone', 'web', 'sensor'].includes(input.source) ? input.source : 'web',
    ...location(input.location)
  };
}

function serviceAccount(input) {
  const customerType = ['household', 'business', 'government'].includes(input.customerType)
    ? input.customerType
    : 'household';
  const status = ['active', 'past_due', 'disconnected', 'closed'].includes(input.status)
    ? input.status
    : 'active';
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
  return {
    accountNumber: text(input.accountNumber, 'Account number', 2, 80),
    customerName: text(input.customerName, 'Customer name', 2, 160),
    customerType,
    status,
    serviceAddress: text(input.serviceAddress, 'Service address', 3, 240),
    district: optionalText(input.district, 120),
    phone: optionalText(input.phone, 40),
    email: optionalText(input.email, 160).toLowerCase(),
    contactUserId: optionalText(input.contactUserId, 80) || null,
    balanceCents,
    meterSerial: optionalText(input.meterSerial, 100),
    meterReading,
    lastReadAt: optionalText(input.lastReadAt, 40),
    ...location(input.location)
  };
}

function asset(input) {
  const type = ['pipe', 'valve', 'hydrant', 'pump', 'reservoir', 'meter', 'sensor', 'other'].includes(input.type)
    ? input.type
    : 'other';
  const status = ['operational', 'maintenance', 'out_of_service', 'retired'].includes(input.status)
    ? input.status
    : 'operational';
  const condition = ['unknown', 'good', 'fair', 'poor', 'critical'].includes(input.condition)
    ? input.condition
    : 'unknown';
  return {
    code: text(input.code, 'Asset code', 2, 80),
    type,
    name: text(input.name, 'Asset name', 2, 160),
    status,
    condition,
    address: optionalText(input.address, 240),
    installedAt: optionalText(input.installedAt, 40),
    lastInspectedAt: optionalText(input.lastInspectedAt, 40),
    nextServiceAt: optionalText(input.nextServiceAt, 40),
    notes: optionalText(input.notes, 2000),
    ...location(input.location)
  };
}

function assetEvent(input) {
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

function outage(input) {
  const outageType = OUTAGE_TYPES.has(input.outageType) ? input.outageType : (input.status === 'scheduled' ? 'planned' : 'emergency');
  const status = OUTAGE_STATUSES.has(input.status) ? input.status : (outageType === 'planned' ? 'scheduled' : 'active');
  const rawDistricts = Array.isArray(input.affectedDistricts)
    ? input.affectedDistricts
    : typeof input.affectedDistricts === 'string' && input.affectedDistricts.trim()
      ? input.affectedDistricts.split(',')
      : [];
  const affectedDistricts = [...new Set(rawDistricts.map((d) => optionalText(d, 120)).filter(Boolean))].slice(0, 50);
  return {
    title: text(input.title, 'Title', 3, 160),
    address: text(input.address, 'Affected area', 3, 240),
    reason: optionalText(input.reason, 1000),
    outageType,
    status,
    impactedCustomers: Math.max(0, Math.min(10_000_000, Number(input.impactedCustomers) || 0)),
    startAt: optionalText(input.startAt, 40) || new Date().toISOString(),
    scheduledStartAt: optionalText(input.scheduledStartAt, 40),
    actualStartAt: optionalText(input.actualStartAt, 40),
    estimatedRestoreAt: optionalText(input.estimatedRestoreAt, 40),
    revisedRestoreAt: optionalText(input.revisedRestoreAt, 40),
    actualRestoreAt: optionalText(input.actualRestoreAt, 40),
    affectedDistricts,
    incidentId: optionalText(input.incidentId, 80) || null,
    linkedWorkOrderId: optionalText(input.linkedWorkOrderId, 80) || null,
    cancellationReason: optionalText(input.cancellationReason, 500),
    ...location(input.location)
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
  CATEGORIES,
  INCIDENT_STATUSES,
  OUTAGE_STATUSES,
  OUTAGE_TYPES,
  PRIORITIES,
  WORK_ORDER_STATUSES,
  asset,
  assetEvent,
  location,
  message,
  operationalLocation,
  optionalText,
  outage,
  requireRevision,
  serviceAccount,
  text,
  workOrder
};
