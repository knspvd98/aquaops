const WORK_ORDER_STATUSES = new Set(['new', 'triaged', 'assigned', 'en_route', 'on_site', 'resolved', 'closed']);
const PRIORITIES = new Set(['low', 'normal', 'high', 'critical']);
const OUTAGE_STATUSES = new Set(['scheduled', 'active', 'resolved']);
const CATEGORIES = new Set(['Leak', 'Low pressure', 'No water', 'Water quality', 'Meter issue', 'Street flooding', 'Other']);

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

function workOrder(input) {
  return {
    reference: text(input.reference, 'Reference', 3, 40),
    category: CATEGORIES.has(input.category) ? input.category : 'Other',
    description: text(input.description, 'Description', 5, 2000),
    address: text(input.address, 'Address', 3, 240),
    reporterName: optionalText(input.reporterName, 120),
    reporterPhone: optionalText(input.reporterPhone, 40),
    priority: PRIORITIES.has(input.priority) ? input.priority : 'normal',
    status: WORK_ORDER_STATUSES.has(input.status) ? input.status : 'new',
    assignedCrewId: optionalText(input.assignedCrewId, 80) || null,
    assignedDispatcherId: optionalText(input.assignedDispatcherId, 80) || null,
    assetId: optionalText(input.assetId, 80) || null,
    serviceAccountId: optionalText(input.serviceAccountId, 80) || null,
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
  return {
    title: text(input.title, 'Title', 3, 160),
    address: text(input.address, 'Affected area', 3, 240),
    reason: optionalText(input.reason, 1000),
    status: OUTAGE_STATUSES.has(input.status) ? input.status : 'active',
    impactedCustomers: Math.max(0, Math.min(10_000_000, Number(input.impactedCustomers) || 0)),
    startAt: optionalText(input.startAt, 40) || new Date().toISOString(),
    estimatedRestoreAt: optionalText(input.estimatedRestoreAt, 40),
    ...location(input.location)
  };
}

module.exports = { asset, assetEvent, message, operationalLocation, outage, optionalText, serviceAccount, text, workOrder };
