import { appConfig } from './config.js';
import { apiFetch, apiFetchBlob, getSessionToken } from './auth-service.js';
import {
  demoAssets,
  demoCrews,
  demoLocations,
  demoMessages,
  demoOutages,
  demoServiceAccounts,
  demoWorkOrders
} from './demo-data.js';
import { normalizeOutage, normalizeWorkOrder } from './domain.js';

const deploymentKey = `${appConfig.city.name}:${appConfig.city.center.join(',')}`.toLowerCase();
const STORAGE_KEY = `aquaops.demo.v4:${deploymentKey}`;
const listeners = new Set();
const clone = (value) => JSON.parse(JSON.stringify(value));

function initialDemoIncidents() {
  const now = Date.now();
  return [
    {
      id: 'demo-inc-1',
      reference: 'INC-DEMO-001',
      title: 'Central main pressure drop & curb leak',
      description: 'Multiple resident reports along Central service district following valve cycling.',
      category: 'Leak',
      priority: 'critical',
      status: 'in_progress',
      allowedTransitions: ['awaiting_resources', 'resolved', 'assigned'],
      responsibleDispatcherId: 'demo-dispatcher',
      responsibleDispatcherName: 'Demo Dispatcher',
      address: demoWorkOrders[0]?.address || 'Central service district',
      district: 'Central',
      location: demoWorkOrders[0]?.location || null,
      revision: 2,
      createdAt: new Date(now - 95 * 60_000).toISOString(),
      updatedAt: new Date(now - 12 * 60_000).toISOString(),
      estimatedResolutionAt: new Date(now + 120 * 60_000).toISOString(),
      actualResolutionAt: null,
      closedAt: null,
      rootCause: 'Suspected joint gasket failure on 200mm main',
      resolutionSummary: '',
      work: demoWorkOrders.slice(0, 1).map((w) => ({
        id: w.id, reference: w.reference, category: w.category, priority: w.priority,
        address: w.address, status: w.status, crewId: w.assignedCrewId, crewName: 'Central repair',
        revision: w.revision || 1, location: w.location
      })),
      assets: demoAssets.slice(0, 1).map((a) => ({
        id: a.id, code: a.code, type: a.type, name: a.name, status: a.status, condition: a.condition, address: a.address
      })),
      reports: [
        { id: 'demo-rep-1', reference: demoWorkOrders[0]?.reference || 'WO-DEMO-1042', address: demoWorkOrders[0]?.address || 'Central service district', summary: 'Water surfacing near curb and flowing toward storm drain.', time: new Date(now - 45 * 60_000).toISOString() }
      ],
      handovers: [
        { id: 1, authorId: 'demo-supervisor', author: 'Operations Supervisor', body: 'Isolation valve V-104 partially throttled. Confirm full pressure recovery before closing.', time: new Date(now - 35 * 60_000).toISOString(), canAccept: true, acceptedBy: null, acceptedAt: null }
      ],
      outages: [
        {
          id: 'demo-out-inc-1',
          title: 'Central main isolation',
          outageType: 'emergency',
          status: 'active',
          startedAt: new Date(now - 70 * 60_000).toISOString(),
          estimatedRestoreAt: new Date(now + 90 * 60_000).toISOString(),
          addresses: [
            { id: 101, address: 'Central District, Building 12', district: 'Central', restoredAt: new Date(now - 15 * 60_000).toISOString(), restoredBy: 'Demo Dispatcher' },
            { id: 102, address: 'Central District, Building 14', district: 'Central', restoredAt: null, restoredBy: null },
            { id: 103, address: 'Central District, Building 16', district: 'Central', restoredAt: null, restoredBy: null }
          ],
          restorationProgress: { restored: 1, total: 3, remaining: 2, partial: true, percent: 33 }
        }
      ],
      affectedAddressesSummary: { total: 3, restored: 1, unrestored: 2 },
      timeline: [
        { id: 'ev-2', action: 'transition', details: { from: 'assigned', to: 'in_progress' }, actor: { displayName: 'Demo Dispatcher', role: 'dispatcher' }, createdAt: new Date(now - 50 * 60_000).toISOString() },
        { id: 'ev-1', action: 'opened', details: { reference: 'INC-DEMO-001', priority: 'critical' }, actor: { displayName: 'Demo Dispatcher', role: 'dispatcher' }, createdAt: new Date(now - 95 * 60_000).toISOString() }
      ]
    }
  ];
}

function initialDemoState() {
  const workOrders = clone(demoWorkOrders).map((w, idx) => ({
    ...w,
    revision: w.revision || 1,
    district: idx === 0 ? 'Central' : idx === 1 ? 'East' : 'North',
    incidentId: idx === 0 ? 'demo-inc-1' : '',
    checklistTotal: idx === 0 ? 3 : 0,
    checklistCompleted: idx === 0 ? 1 : 0,
    resolutionNotes: '',
    materialsUsed: ''
  }));
  const outages = clone(demoOutages).map((o) => ({
    ...o,
    revision: o.revision || 1,
    outageType: o.status === 'scheduled' ? 'planned' : 'emergency',
    affectedDistricts: ['Central'],
    restorationProgress: { restored: o.status === 'resolved' ? 1 : 0, total: 1, remaining: o.status === 'resolved' ? 0 : 1, partial: false, percent: o.status === 'resolved' ? 100 : 0 },
    addresses: [],
    notifications: []
  }));
  const crews = clone(demoCrews).map((c, idx) => ({
    ...c,
    shiftName: idx === 2 ? 'Night shift' : 'Day shift',
    shiftStart: idx === 2 ? '20:00' : '08:00',
    shiftEnd: idx === 2 ? '08:00' : '20:00',
    homeDistrict: idx === 0 ? 'North' : idx === 1 ? 'Central' : 'South'
  }));
  return {
    workOrders,
    incidents: initialDemoIncidents(),
    checklists: {
      [workOrders[0]?.id || 'wo-1']: [
        { id: 'chk-1', workOrderId: workOrders[0]?.id || 'wo-1', label: 'Isolate upstream gate valve', completed: true, completedByName: 'Central repair', completedAt: new Date(Date.now() - 25 * 60_000).toISOString() },
        { id: 'chk-2', workOrderId: workOrders[0]?.id || 'wo-1', label: 'Excavate and inspect main joint', completed: false },
        { id: 'chk-3', workOrderId: workOrders[0]?.id || 'wo-1', label: 'Flush line and verify static pressure', completed: false }
      ]
    },
    serviceAccounts: clone(demoServiceAccounts),
    assets: clone(demoAssets),
    outages,
    crews,
    locations: clone(demoLocations),
    messages: clone(demoMessages),
    supportThreads: [{
      id: 'demo-support-thread', status: 'open',
      resident: { id: 'demo-resident-support', displayName: 'Sam Rivera', email: 'sam@example.net', phone: '+1 555 0144' },
      assignedStaff: null, unreadCount: 1,
      lastMessage: {
        id: 'demo-support-message', threadId: 'demo-support-thread',
        author: { id: 'demo-resident-support', displayName: 'Sam Rivera', role: 'resident' },
        body: 'Can you confirm whether my building is inside the planned interruption area?',
        createdAt: new Date(Date.now() - 12 * 60_000).toISOString(), read: false
      },
      createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
      updatedAt: new Date(Date.now() - 12 * 60_000).toISOString()
    }],
    attachments: [],
    supportMessages: [{
      id: 'demo-support-message', threadId: 'demo-support-thread',
      author: { id: 'demo-resident-support', displayName: 'Sam Rivera', role: 'resident' },
      body: 'Can you confirm whether my building is inside the planned interruption area?',
      createdAt: new Date(Date.now() - 12 * 60_000).toISOString(), read: false
    }],
    assetEvents: [{
      id: 'demo-asset-event', assetId: 'asset-main-104', eventType: 'inspection',
      summary: 'Joint movement confirmed', details: 'Monitor until scheduled repair window.',
      performedAt: new Date(Date.now() - 42_000 * 60_000).toISOString(),
      author: { id: 'demo-supervisor', displayName: 'Operations Supervisor', role: 'supervisor' },
      createdAt: new Date(Date.now() - 42_000 * 60_000).toISOString()
    }]
  };
}

function demoConversations() {
  return demoState.workOrders.map((workOrder) => {
    const messages = demoState.messages
      .filter((message) => message.workOrderId === workOrder.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    return {
      workOrder,
      lastMessage: messages.at(-1) || null,
      unreadCount: messages.filter((message) => !message.read && message.author.role !== 'dispatcher').length
    };
  }).sort((a, b) => {
    const first = a.lastMessage?.createdAt || a.workOrder.updatedAt;
    const second = b.lastMessage?.createdAt || b.workOrder.updatedAt;
    return new Date(second) - new Date(first);
  });
}

function demoDispatchers() {
  return [
    { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', email: 'dispatcher@example.net', role: 'dispatcher', activeAssignments: demoState.workOrders.filter((item) => item.assignedDispatcherId === 'demo-dispatcher' && !['resolved', 'closed'].includes(item.status)).length, location: null, locationRecordedAt: '' },
    { id: 'demo-supervisor', displayName: 'Operations Supervisor', email: 'supervisor@example.net', role: 'supervisor', activeAssignments: demoState.workOrders.filter((item) => item.assignedDispatcherId === 'demo-supervisor' && !['resolved', 'closed'].includes(item.status)).length, location: null, locationRecordedAt: '' }
  ];
}

function workspaceSnapshot(value) {
  return {
    ...value,
    dispatchers: value.dispatchers || demoDispatchers(),
    conversations: value.conversations || demoConversations(),
    supportThreads: value.supportThreads || [],
    incidents: value.incidents || []
  };
}

function readDemoState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!Array.isArray(parsed?.workOrders) || !Array.isArray(parsed?.outages)) return initialDemoState();
    const initial = initialDemoState();
    return {
      ...initial,
      ...parsed,
      workOrders: parsed.workOrders.map((item) => ({
        ...(initial.workOrders.find((candidate) => candidate.id === item.id) || {}),
        ...item,
        revision: item.revision || 1
      }))
    };
  } catch {
    return initialDemoState();
  }
}

let demoState = readDemoState();
let pollTimer;

function persistDemoState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(demoState));
  for (const listener of listeners) listener(clone(workspaceSnapshot(demoState)));
}

async function fetchApiWorkspace() {
  const [workOrders, outages, crews, assets, dispatchers, locations, conversations, supportThreads, incidentPayload] = await Promise.all([
    apiFetch('/api/work-orders'),
    apiFetch('/api/outages'),
    apiFetch('/api/crews'),
    apiFetch('/api/assets'),
    apiFetch('/api/dispatchers'),
    apiFetch('/api/operations/locations'),
    apiFetch('/api/conversations'),
    apiFetch('/api/support/threads'),
    apiFetch('/api/incidents').catch(() => ({ items: [], districts: [] }))
  ]);
  return {
    workOrders,
    outages,
    crews,
    assets,
    dispatchers,
    locations,
    conversations,
    supportThreads,
    incidents: incidentPayload.items || [],
    districts: incidentPayload.districts || []
  };
}

async function loadApiWorkspace(callback, onError) {
  try {
    callback(await fetchApiWorkspace());
  } catch (error) {
    onError(error);
  }
}

export async function loadWorkspaceOnce() {
  if (!getSessionToken()) return clone(workspaceSnapshot(demoState));
  return fetchApiWorkspace();
}

function demoAccountWithReports(account) {
  const reports = demoState.workOrders.filter((item) => item.serviceAccountId === account.id);
  return {
    ...account,
    totalReports: reports.length,
    openReports: reports.filter((item) => !['resolved', 'closed'].includes(item.status)).length,
    lastReportAt: reports.sort((first, second) => new Date(second.updatedAt) - new Date(first.updatedAt))[0]?.updatedAt || ''
  };
}

export async function searchServiceAccounts({ query = '', status = 'all', attention = 'all', page = 1, pageSize = 25 } = {}) {
  if (getSessionToken()) {
    const parameters = new URLSearchParams({ q: query, status, attention, page: String(page), pageSize: String(pageSize) });
    return apiFetch(`/api/service-accounts?${parameters}`);
  }
  const normalizedQuery = query.trim().toLowerCase();
  const allAccounts = (demoState.serviceAccounts || demoServiceAccounts).map(demoAccountWithReports);
  const items = allAccounts.filter((item) => {
    const haystack = `${item.accountNumber} ${item.customerName} ${item.serviceAddress} ${item.phone} ${item.email} ${item.meterSerial}`.toLowerCase();
    const matchesQuery = !normalizedQuery || haystack.includes(normalizedQuery);
    const matchesStatus = status === 'all' || item.status === status;
    const matchesAttention = attention === 'all' ||
      (attention === 'balance' && item.balanceCents > 0) ||
      (attention === 'open_reports' && item.openReports > 0) ||
      (attention === 'missing_meter' && !item.meterSerial);
    return matchesQuery && matchesStatus && matchesAttention;
  });
  const start = (page - 1) * pageSize;
  return clone({
    items: items.slice(start, start + pageSize), total: items.length, page, pageSize,
    hasMore: start + pageSize < items.length,
    summary: {
      total: allAccounts.length,
      active: allAccounts.filter((item) => item.status === 'active').length,
      pastDue: allAccounts.filter((item) => item.status === 'past_due').length,
      disconnected: allAccounts.filter((item) => item.status === 'disconnected').length,
      outstandingCents: allAccounts.reduce((sum, item) => sum + Math.max(0, item.balanceCents || 0), 0)
    }
  });
}

export async function getServiceAccountDetails(id) {
  if (getSessionToken()) return apiFetch(`/api/service-accounts/${encodeURIComponent(id)}`);
  const account = (demoState.serviceAccounts || demoServiceAccounts).find((item) => item.id === id);
  if (!account) throw new Error('Service account not found.');
  return clone({
    ...demoAccountWithReports(account),
    recentReports: demoState.workOrders
      .filter((item) => item.serviceAccountId === id)
      .sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt))
  });
}

export function subscribeWorkspace(callback, onError = console.error) {
  if (!getSessionToken()) {
    listeners.add(callback);
    callback(clone(workspaceSnapshot(demoState)));
    return () => listeners.delete(callback);
  }
  loadApiWorkspace(callback, onError);
  pollTimer = setInterval(() => loadApiWorkspace(callback, onError), 5000);
  return () => clearInterval(pollTimer);
}

export async function saveWorkOrder(input, id = '') {
  const payload = normalizeWorkOrder(input);
  if (!getSessionToken()) {
    if (id) {
      const index = demoState.workOrders.findIndex((item) => item.id === id);
      if (index < 0) throw new Error('Work order not found.');
      const current = demoState.workOrders[index];
      payload.createdAt = current.createdAt;
      demoState.workOrders[index] = { ...current, ...payload, id, revision: (current.revision || 1) + 1 };
    } else {
      demoState.workOrders.unshift({ ...payload, id: crypto.randomUUID(), revision: 1 });
    }
    persistDemoState();
    return;
  }
  if (id) {
    payload.expectedRevision = Number(input.expectedRevision);
    if (!Object.hasOwn(input, 'serviceAccountId')) delete payload.serviceAccountId;
  }
  return apiFetch(id ? `/api/work-orders/${id}` : '/api/work-orders', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(payload),
    headers: id ? {} : { 'Idempotency-Key': payload.reference }
  });
}

export async function getWorkOrderChecklist(workOrderId) {
  if (!getSessionToken()) return clone(demoState.checklists?.[workOrderId] || []);
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/checklist`);
}

export async function addWorkOrderChecklistItem(workOrderId, label, expectedRevision) {
  if (!getSessionToken()) {
    demoState.checklists ??= {};
    demoState.checklists[workOrderId] ??= [];
    const item = { id: crypto.randomUUID(), workOrderId, label, completed: false, createdAt: new Date().toISOString() };
    demoState.checklists[workOrderId].push(item);
    const wo = demoState.workOrders.find((w) => w.id === workOrderId);
    if (wo) {
      wo.checklistTotal = demoState.checklists[workOrderId].length;
      wo.revision = (wo.revision || 1) + 1;
    }
    persistDemoState();
    return clone({ ...item, workOrderRevision: wo?.revision || 1 });
  }
  const rev = Number(expectedRevision);
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing work order revision. Refresh and try again.');
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/checklist`, {
    method: 'POST', body: JSON.stringify({ label, expectedRevision: rev })
  });
}

export async function toggleWorkOrderChecklistItem(workOrderId, itemId, completed, expectedRevision) {
  if (typeof completed !== 'boolean') throw new Error('Checklist completed value must be a boolean.');
  if (!getSessionToken()) {
    const list = demoState.checklists?.[workOrderId] || [];
    const item = list.find((entry) => entry.id === itemId);
    let nextRev = 1;
    if (item) {
      item.completed = completed;
      item.completedAt = completed ? new Date().toISOString() : '';
      const wo = demoState.workOrders.find((w) => w.id === workOrderId);
      if (wo) {
        wo.checklistCompleted = list.filter((entry) => entry.completed).length;
        wo.revision = (wo.revision || 1) + 1;
        nextRev = wo.revision;
      }
      persistDemoState();
    }
    return clone({ ...item, workOrderRevision: nextRev });
  }
  const rev = Number(expectedRevision);
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing work order revision. Refresh and try again.');
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/checklist/${encodeURIComponent(itemId)}`, {
    method: 'PATCH', body: JSON.stringify({ completed, expectedRevision: rev })
  });
}

export async function deleteWorkOrderChecklistItem(workOrderId, itemId, expectedRevision) {
  if (!getSessionToken()) {
    const list = demoState.checklists?.[workOrderId] || [];
    demoState.checklists[workOrderId] = list.filter((entry) => entry.id !== itemId);
    const wo = demoState.workOrders.find((w) => w.id === workOrderId);
    if (wo) {
      wo.checklistTotal = demoState.checklists[workOrderId].length;
      wo.checklistCompleted = demoState.checklists[workOrderId].filter((entry) => entry.completed).length;
      wo.revision = (wo.revision || 1) + 1;
    }
    persistDemoState();
    return { deleted: true, itemId, workOrderRevision: wo?.revision || 1 };
  }
  const rev = Number(expectedRevision);
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing work order revision. Refresh and try again.');
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/checklist/${encodeURIComponent(itemId)}`, {
    method: 'DELETE', body: JSON.stringify({ expectedRevision: rev })
  });
}

export async function getWorkOrderAudit(workOrderId) {
  if (!getSessionToken()) return [];
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/audit`);
}

export async function getAddressHistory(params) {
  if (!getSessionToken()) return { items: [], candidates: [] };
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return apiFetch(`/api/work-orders/address-history?${qs}`);
}

export async function getServerIntakeDraft(key = 'work-order') {
  if (!getSessionToken()) return { draft: null };
  return apiFetch(`/api/intake-drafts/${encodeURIComponent(key)}`);
}

export async function saveServerIntakeDraft(key = 'work-order', payload = {}, { keepalive = false } = {}) {
  if (!getSessionToken()) return { saved: false };
  return apiFetch(`/api/intake-drafts/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ payload }),
    keepalive
  });
}

export async function deleteServerIntakeDraft(key = 'work-order') {
  if (!getSessionToken()) return;
  await apiFetch(`/api/intake-drafts/${encodeURIComponent(key)}`, { method: 'DELETE' });
}

export async function getOutageDetails(id) {
  if (!getSessionToken()) {
    return clone(demoState.outages.find((o) => o.id === id) || null);
  }
  return apiFetch(`/api/outages/${encodeURIComponent(id)}`);
}

export async function saveOutage(input, id = '') {
  const payload = normalizeOutage(input);
  if (Array.isArray(input.addresses) && input.addresses.length) payload.addresses = input.addresses;
  if (!getSessionToken()) {
    const demoAddrs = (Array.isArray(input.addresses) ? input.addresses : []).map((addr, idx) => ({
      id: Date.now() + idx,
      address: typeof addr === 'string' ? addr : addr.address,
      district: typeof addr === 'object' ? (addr.district || '') : '',
      restoredAt: null
    }));
    if (id) {
      const index = demoState.outages.findIndex((item) => item.id === id);
      if (index < 0) throw new Error('Outage not found.');
      const cur = demoState.outages[index];
      payload.createdAt = cur.createdAt;
      const mergedAddresses = demoAddrs.length ? [...(cur.addresses || []), ...demoAddrs] : (cur.addresses || []);
      demoState.outages[index] = { ...cur, ...payload, addresses: mergedAddresses, id, revision: (cur.revision || 1) + 1 };
    } else {
      demoState.outages.unshift({ ...payload, id: crypto.randomUUID(), revision: 1, addresses: demoAddrs, notifications: [] });
    }
    persistDemoState();
    return;
  }
  if (id) {
    const rev = Number(input.expectedRevision);
    if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing outage revision. Refresh and try again.');
    payload.expectedRevision = rev;
    // Do not overwrite server-managed fields omitted from the edit form
    if (!input.scheduledStartAt) delete payload.scheduledStartAt;
    if (!input.actualStartAt) delete payload.actualStartAt;
    if (!input.actualRestoreAt) delete payload.actualRestoreAt;
    if (!input.linkedWorkOrderId) delete payload.linkedWorkOrderId;
    delete payload.incidentId;
  }
  return apiFetch(id ? `/api/outages/${id}` : '/api/outages', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(payload)
  });
}

export async function addOutageAddresses(outageId, { addresses = [], districts = [], expectedRevision }) {
  if (!getSessionToken()) throw new Error('Connect to the shared API to manage outage addresses.');
  const rev = Number(expectedRevision);
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing outage revision. Refresh and try again.');
  return apiFetch(`/api/outages/${encodeURIComponent(outageId)}/addresses`, {
    method: 'POST',
    body: JSON.stringify({ addresses, districts, expectedRevision: rev })
  });
}

export async function restoreOutageAddress(outageId, addressId, expectedRevision) {
  if (!getSessionToken()) throw new Error('Connect to the shared API to restore individual service addresses.');
  const rev = Number(expectedRevision);
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('Missing outage revision. Refresh and try again.');
  return apiFetch(`/api/outages/${encodeURIComponent(outageId)}/addresses/${encodeURIComponent(addressId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ expectedRevision: rev })
  });
}

export async function cancelOutage(outageId, reason, expectedRevision) {
  if (!getSessionToken()) {
    const item = demoState.outages.find((o) => o.id === outageId);
    if (item) {
      item.status = 'cancelled';
      item.cancellationReason = reason;
      persistDemoState();
    }
    return clone(item);
  }
  return apiFetch(`/api/outages/${encodeURIComponent(outageId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason, expectedRevision })
  });
}

export async function getIncidentsList(params = {}) {
  if (!getSessionToken()) {
    return {
      items: clone(demoState.incidents || []),
      districts: ['Central', 'East', 'North', 'South'],
      candidates: [],
      linked: null
    };
  }
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return apiFetch(`/api/incidents${qs.toString() ? `?${qs}` : ''}`);
}

export async function getIncidentDetail(id) {
  if (!getSessionToken()) {
    return clone((demoState.incidents || []).find((i) => i.id === id) || null);
  }
  return apiFetch(`/api/incidents/${encodeURIComponent(id)}`);
}

export async function mutateIncident(id, body) {
  if (!getSessionToken()) {
    if (!id) {
      const created = {
        id: crypto.randomUUID(),
        reference: `INC-DEMO-${Math.floor(100 + Math.random() * 900)}`,
        title: body.title,
        description: body.description || '',
        category: body.category || 'Leak',
        priority: body.priority || 'normal',
        status: 'reported',
        allowedTransitions: ['verified', 'assigned', 'in_progress', 'cancelled'],
        responsibleDispatcherId: 'demo-dispatcher',
        responsibleDispatcherName: 'Demo Dispatcher',
        address: body.address || '',
        district: body.district || '',
        revision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        work: [], assets: [], reports: [], handovers: [], outages: [],
        affectedAddressesSummary: { total: 0, restored: 0, unrestored: 0 },
        timeline: [{ id: crypto.randomUUID(), action: 'opened', details: {}, actor: { displayName: 'Demo Dispatcher', role: 'dispatcher' }, createdAt: new Date().toISOString() }]
      };
      demoState.incidents ??= [];
      demoState.incidents.unshift(created);
      persistDemoState();
      return clone(created);
    }
    const inc = (demoState.incidents || []).find((i) => i.id === id);
    if (!inc) throw new Error('Incident not found.');
    if (body.action === 'transition') inc.status = body.status;
    if (body.action === 'handover') {
      inc.handovers.unshift({ id: Date.now(), authorId: 'demo-dispatcher', author: 'Demo Dispatcher', body: body.note, time: new Date().toISOString(), canAccept: false, acceptedBy: null });
    }
    inc.revision += 1;
    persistDemoState();
    return clone(inc);
  }
  return apiFetch(id ? `/api/incidents/${encodeURIComponent(id)}` : '/api/incidents', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export async function getCrewSchedule() {
  if (!getSessionToken()) {
    const crews = demoState.crews.map((crew) => {
      const assignments = demoState.workOrders.filter((wo) => wo.assignedCrewId === crew.id && !['resolved', 'closed'].includes(wo.status));
      const loc = demoState.locations.find((l) => l.crewId === crew.id);
      return {
        ...crew,
        assignments,
        activeCount: assignments.length,
        criticalCount: assignments.filter((w) => w.priority === 'critical').length,
        location: loc ? { ...loc.location, recordedAt: loc.recordedAt, ageMinutes: 5, freshness: 'fresh' } : null,
        conflicts: crew.status === 'offline' && assignments.length ? ['Assigned while offline'] : []
      };
    });
    const unassigned = demoState.workOrders.filter((wo) => !wo.assignedCrewId && !['resolved', 'closed'].includes(wo.status));
    return clone({ crews, unassigned });
  }
  return apiFetch('/api/crews/schedule');
}

export async function saveAsset(input, id = '') {
  const payload = {
    code: String(input.code || '').trim(),
    type: input.type,
    name: String(input.name || '').trim(),
    status: input.status,
    condition: input.condition,
    address: String(input.address || '').trim(),
    installedAt: input.installedAt || '',
    lastInspectedAt: input.lastInspectedAt || '',
    nextServiceAt: input.nextServiceAt || '',
    notes: String(input.notes || '').trim(),
    location: input.location || null
  };
  if (!getSessionToken()) {
    const now = new Date().toISOString();
    if (id) {
      const index = demoState.assets.findIndex((item) => item.id === id);
      if (index < 0) throw new Error('Asset not found.');
      demoState.assets[index] = { ...demoState.assets[index], ...payload, updatedAt: now };
    } else {
      demoState.assets.unshift({
        ...payload, id: crypto.randomUUID(), eventCount: 0,
        createdAt: now, updatedAt: now
      });
    }
    persistDemoState();
    return;
  }
  await apiFetch(id ? `/api/assets/${encodeURIComponent(id)}` : '/api/assets', {
    method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload)
  });
}

export async function getAssetEvents(assetId) {
  if (!getSessionToken()) {
    return clone(demoState.assetEvents.filter((item) => item.assetId === assetId)
      .sort((first, second) => new Date(second.performedAt) - new Date(first.performedAt)));
  }
  return apiFetch(`/api/assets/${encodeURIComponent(assetId)}/events`);
}

export async function addAssetEvent(assetId, input) {
  if (!getSessionToken()) {
    const event = {
      id: crypto.randomUUID(), assetId,
      eventType: input.eventType, summary: String(input.summary || '').trim(),
      details: String(input.details || '').trim(),
      performedAt: input.performedAt || new Date().toISOString(),
      author: { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', role: 'dispatcher' },
      createdAt: new Date().toISOString()
    };
    demoState.assetEvents.unshift(event);
    const asset = demoState.assets.find((item) => item.id === assetId);
    if (asset) {
      asset.eventCount = Number(asset.eventCount || 0) + 1;
      asset.updatedAt = event.createdAt;
      if (event.eventType === 'inspection') asset.lastInspectedAt = event.performedAt;
    }
    persistDemoState();
    return clone(event);
  }
  return apiFetch(`/api/assets/${encodeURIComponent(assetId)}/events`, {
    method: 'POST', body: JSON.stringify(input)
  });
}

export async function getWorkOrderMessages(workOrderId) {
  if (!getSessionToken()) {
    return clone(demoState.messages
      .filter((message) => message.workOrderId === workOrderId)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)));
  }
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/messages`);
}

export async function sendWorkOrderMessage(workOrderId, body, visibility = 'shared') {
  if (!getSessionToken()) {
    const message = {
      id: crypto.randomUUID(),
      workOrderId,
      author: { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', role: 'dispatcher' },
      body: String(body).trim(),
      visibility,
      createdAt: new Date().toISOString(),
      read: true
    };
    if (!message.body) throw new Error('Message cannot be empty.');
    demoState.messages.push(message);
    persistDemoState();
    return clone(message);
  }
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/messages`, {
    method: 'POST', body: JSON.stringify({ body, visibility })
  });
}

export async function markWorkOrderMessagesRead(workOrderId) {
  if (!getSessionToken()) {
    demoState.messages = demoState.messages.map((message) => message.workOrderId === workOrderId
      ? { ...message, read: true }
      : message);
    persistDemoState();
    return;
  }
  await apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/messages/read`, { method: 'POST' });
}

export async function getSupportMessages(threadId) {
  if (!getSessionToken()) {
    return clone(demoState.supportMessages
      .filter((message) => message.threadId === threadId)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)));
  }
  return apiFetch(`/api/support/threads/${encodeURIComponent(threadId)}/messages`);
}

export async function sendSupportMessage(threadId, body) {
  if (!getSessionToken()) {
    const thread = demoState.supportThreads.find((item) => item.id === threadId);
    if (!thread) throw new Error('Support conversation not found.');
    const message = {
      id: crypto.randomUUID(), threadId,
      author: { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', role: 'dispatcher' },
      body: String(body).trim(), createdAt: new Date().toISOString(), read: true
    };
    if (!message.body) throw new Error('Message cannot be empty.');
    demoState.supportMessages.push(message);
    Object.assign(thread, {
      status: 'open', assignedStaff: { id: 'demo-dispatcher', displayName: 'Demo Dispatcher' },
      lastMessage: message, unreadCount: 0, updatedAt: message.createdAt
    });
    persistDemoState();
    return clone(message);
  }
  return apiFetch(`/api/support/threads/${encodeURIComponent(threadId)}/messages`, {
    method: 'POST', body: JSON.stringify({ body })
  });
}

export async function markSupportMessagesRead(threadId) {
  if (!getSessionToken()) {
    demoState.supportMessages = demoState.supportMessages.map((message) => message.threadId === threadId
      ? { ...message, read: true }
      : message);
    const thread = demoState.supportThreads.find((item) => item.id === threadId);
    if (thread) thread.unreadCount = 0;
    persistDemoState();
    return;
  }
  await apiFetch(`/api/support/threads/${encodeURIComponent(threadId)}/messages/read`, { method: 'POST' });
}

export async function updateSupportThread(threadId, updates) {
  if (!getSessionToken()) {
    const thread = demoState.supportThreads.find((item) => item.id === threadId);
    if (!thread) throw new Error('Support conversation not found.');
    Object.assign(thread, updates, { updatedAt: new Date().toISOString() });
    persistDemoState();
    return clone(thread);
  }
  return apiFetch(`/api/support/threads/${encodeURIComponent(threadId)}`, {
    method: 'PATCH', body: JSON.stringify(updates)
  });
}

export async function getWorkOrderAttachments(workOrderId) {
  if (!getSessionToken()) {
    return clone(demoState.attachments.filter((item) => item.workOrderId === workOrderId));
  }
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/attachments`);
}

export async function uploadWorkOrderAttachment(workOrderId, file) {
  if (!getSessionToken()) {
    throw new Error('Connect to the shared API before uploading evidence files.');
  }
  const form = new FormData();
  form.append('file', file, file.name);
  return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/attachments`, {
    method: 'POST', body: form
  });
}

export async function openWorkOrderAttachment(attachment) {
  if (!getSessionToken()) throw new Error('This attachment is not available in demo mode.');
  const blob = await apiFetchBlob(`/api/attachments/${encodeURIComponent(attachment.id)}/content`);
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = attachment.name;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function deleteWorkOrderAttachment(attachmentId) {
  if (!getSessionToken()) throw new Error('This attachment is not available in demo mode.');
  await apiFetch(`/api/attachments/${encodeURIComponent(attachmentId)}`, { method: 'DELETE' });
}

export async function getAdminUsers() {
  if (!getSessionToken()) return [];
  return apiFetch('/api/admin/users');
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function demoAnalytics(days, filters = {}) {
  const now = new Date();
  const from = new Date(now.getTime() - days * 86_400_000);
  const targets = { critical: 60, high: 240, normal: 1440, low: 2880 };
  const allOrders = demoState.workOrders.filter((item) =>
    (!filters.priority || filters.priority === 'all' || item.priority === filters.priority) &&
    (!filters.category || filters.category === 'all' || item.category === filters.category)
  );
  const periodOrders = allOrders.filter((item) => new Date(item.createdAt) >= from);
  const resolvedInPeriod = allOrders.filter((item) =>
    ['resolved', 'closed'].includes(item.status) && new Date(item.updatedAt) >= from
  );
  const backlog = allOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
  const responseMinutes = periodOrders.flatMap((item) => {
    const response = demoState.messages
      .filter((message) => message.workOrderId === item.id && message.author.role !== 'resident')
      .sort((first, second) => new Date(first.createdAt) - new Date(second.createdAt))[0];
    return response ? [(new Date(response.createdAt) - new Date(item.createdAt)) / 60_000] : [];
  }).filter((value) => Number.isFinite(value) && value >= 0);
  const resolutionMinutes = resolvedInPeriod.map((item) =>
    (new Date(item.updatedAt) - new Date(item.createdAt)) / 60_000
  ).filter((value) => Number.isFinite(value) && value >= 0);
  const resolvedCohort = periodOrders.filter((item) => ['resolved', 'closed'].includes(item.status));
  const resolvedWithinTarget = resolvedCohort.filter((item) =>
    (new Date(item.updatedAt) - new Date(item.createdAt)) / 60_000 <= targets[item.priority]
  ).length;
  const daily = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
    daily.push({
      date,
      received: periodOrders.filter((item) => item.createdAt.slice(0, 10) === date).length,
      resolved: resolvedInPeriod.filter((item) => item.updatedAt.slice(0, 10) === date).length
    });
  }
  const categories = [...periodOrders.reduce((counts, item) => {
    counts.set(item.category, (counts.get(item.category) || 0) + 1);
    return counts;
  }, new Map())].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count);
  const districtMap = new Map();
  periodOrders.forEach((wo) => {
    const d = wo.district || 'Unassigned';
    const cur = districtMap.get(d) || { district: d, workOrders: 0, open: 0, critical: 0 };
    cur.workOrders += 1;
    if (!['resolved', 'closed'].includes(wo.status)) cur.open += 1;
    if (wo.priority === 'critical') cur.critical += 1;
    districtMap.set(d, cur);
  });
  return {
    range: { days, from: from.toISOString(), to: now.toISOString() },
    filters: { priority: filters.priority || 'all', category: filters.category || 'all', district: filters.district || 'all' },
    summary: {
      received: periodOrders.length,
      resolved: resolvedInPeriod.length,
      backlog: backlog.length,
      overdueWorkOrders: backlog.filter((w) => (now - new Date(w.createdAt)) / 60_000 > targets[w.priority]).length,
      unassigned: backlog.filter((item) => !item.assignedCrewId).length,
      activeIncidents: (demoState.incidents || []).filter((i) => !['closed', 'cancelled'].includes(i.status)).length,
      activeOutages: demoState.outages.filter((o) => o.status === 'active').length,
      cancelledOutages: demoState.outages.filter((o) => o.status === 'cancelled').length,
      medianResponseMinutes: median(responseMinutes),
      medianResolutionMinutes: median(resolutionMinutes),
      medianOutageRestorationMinutes: null,
      slaCompliance: resolvedCohort.length ? Math.round(resolvedWithinTarget / resolvedCohort.length * 100) : null
    },
    daily,
    priorities: ['critical', 'high', 'normal', 'low'].map((priority) => {
      const cohort = periodOrders.filter((item) => item.priority === priority);
      const completed = cohort.filter((item) => ['resolved', 'closed'].includes(item.status));
      const within = completed.filter((item) =>
        (new Date(item.updatedAt) - new Date(item.createdAt)) / 60_000 <= targets[priority]
      ).length;
      return {
        priority, targetMinutes: targets[priority], received: cohort.length,
        completed: completed.length, completedWithinTarget: within,
        openBreaches: backlog.filter((item) => item.priority === priority &&
          (now - new Date(item.createdAt)) / 60_000 > targets[priority]).length,
        compliance: completed.length ? Math.round(within / completed.length * 100) : null
      };
    }),
    categories,
    repeatedFailures: [],
    geographicDistribution: [...districtMap.values()],
    maintenance: {
      totalAssets: demoState.assets.length,
      criticalAssets: demoState.assets.filter((a) => a.condition === 'critical').length,
      poorAssets: demoState.assets.filter((a) => a.condition === 'poor').length,
      overdueServices: 0,
      eventsInPeriod: demoState.assetEvents.length
    },
    crewWorkload: demoState.crews.map((crew) => ({
      id: crew.id, name: crew.name, status: crew.status, shiftName: crew.shiftName || 'Day shift',
      active: backlog.filter((item) => item.assignedCrewId === crew.id).length,
      resolved: resolvedInPeriod.filter((item) => item.assignedCrewId === crew.id).length
    }))
  };
}

export async function getOperationsAnalytics(days = 30, filters = {}) {
  const safeDays = [1, 7, 30, 90].includes(Number(days)) ? Number(days) : 30;
  if (!getSessionToken()) return clone(demoAnalytics(safeDays, filters));
  const qs = new URLSearchParams({ days: String(safeDays) });
  if (filters.priority && filters.priority !== 'all') qs.set('priority', filters.priority);
  if (filters.category && filters.category !== 'all') qs.set('category', filters.category);
  if (filters.district && filters.district !== 'all') qs.set('district', filters.district);
  return apiFetch(`/api/analytics?${qs}`);
}

export async function exportOperationsAnalytics(format = 'csv', days = 30, filters = {}) {
  if (!getSessionToken()) {
    const data = demoAnalytics(days, filters);
    const text = format === 'json' ? JSON.stringify(data, null, 2) : `Metric,Value\nActive Incidents,${data.summary.activeIncidents}\nReceived,${data.summary.received}\nResolved,${data.summary.resolved}\nBacklog,${data.summary.backlog}\n`;
    const blob = new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aquaops-report-demo.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return;
  }
  const qs = new URLSearchParams({ format, days: String(days) });
  if (filters.priority && filters.priority !== 'all') qs.set('priority', filters.priority);
  if (filters.category && filters.category !== 'all') qs.set('category', filters.category);
  if (filters.district && filters.district !== 'all') qs.set('district', filters.district);
  const blob = await apiFetchBlob(`/api/analytics/export?${qs}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aquaops-report-${new Date().toISOString().slice(0, 10)}.${format}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function getNotificationPreferences() {
  if (!getSessionToken()) return { outageAlerts: true, reportUpdates: true, messageAlerts: true, updatedAt: '' };
  return apiFetch('/api/notification-preferences');
}

export async function saveNotificationPreferences(preferences) {
  if (!getSessionToken()) throw new Error('Sign in to synchronize notification preferences.');
  return apiFetch('/api/notification-preferences', {
    method: 'PUT', body: JSON.stringify(preferences)
  });
}

export async function getWorkspaceSettings() {
  if (!getSessionToken()) return null;
  return apiFetch('/api/workspace-settings');
}

export async function saveWorkspaceSettings(settings) {
  if (!getSessionToken()) throw new Error('Sign in with an administrator account first.');
  return apiFetch('/api/admin/workspace-settings', {
    method: 'PUT', body: JSON.stringify(settings)
  });
}

export async function createAdminUser(input) {
  if (!getSessionToken()) throw new Error('Connect with an administrator account first.');
  return apiFetch('/api/admin/users', { method: 'POST', body: JSON.stringify(input) });
}

export async function setAdminUserStatus(userId, accountStatus) {
  if (!getSessionToken()) throw new Error('Connect with an administrator account first.');
  return apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH', body: JSON.stringify({ accountStatus })
  });
}

export async function resetAdminUserPassword(userId) {
  if (!getSessionToken()) throw new Error('Connect with an administrator account first.');
  return apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, { method: 'POST' });
}

export async function saveAdminCrew(input, id = '') {
  if (!getSessionToken()) throw new Error('Connect with an administrator account first.');
  return apiFetch(id ? `/api/admin/crews/${encodeURIComponent(id)}` : '/api/admin/crews', {
    method: id ? 'PATCH' : 'POST', body: JSON.stringify(input)
  });
}

export async function getAssignmentSuggestion(workOrderId) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/assignment-suggestion`);
  }
  const workOrder = demoState.workOrders.find((item) => item.id === workOrderId);
  if (!workOrder) throw new Error('Work order not found.');
  const statusPenalty = { available: 0, assigned: 10, en_route: 22, on_site: 35, offline: 1000 };
  const candidates = demoState.crews.map((crew) => {
    const activeAssignments = demoState.workOrders.filter((item) => item.assignedCrewId === crew.id && !['resolved', 'closed'].includes(item.status)).length;
    const location = demoState.locations.find((item) => item.crewId === crew.id);
    const latDelta = location && workOrder.location ? (location.location.lat - workOrder.location.lat) * 111 : null;
    const lngDelta = location && workOrder.location ? (location.location.lng - workOrder.location.lng) * 75 : null;
    const distanceKm = latDelta === null ? null : Math.sqrt(latDelta ** 2 + lngDelta ** 2);
    const score = activeAssignments * 25 + (statusPenalty[crew.status] ?? 50) + (distanceKm === null ? 30 : Math.min(distanceKm, 100));
    return { crew, activeAssignments, distanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(1)), score: Number(score.toFixed(1)) };
  }).sort((a, b) => a.score - b.score);
  return { recommended: candidates[0] || null, candidates };
}

export async function autoAssignWorkOrder(workOrderId, expectedRevision) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/auto-assign`, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision })
    });
  }
  const suggestion = await getAssignmentSuggestion(workOrderId);
  if (!suggestion.recommended) throw new Error('No available field crew was found.');
  const item = demoState.workOrders.find((workOrder) => workOrder.id === workOrderId);
  item.assignedCrewId = suggestion.recommended.crew.id;
  if (['new', 'triaged'].includes(item.status)) item.status = 'assigned';
  item.revision = (item.revision || 1) + 1;
  item.updatedAt = new Date().toISOString();
  persistDemoState();
  return { workOrder: clone(item), recommendation: clone(suggestion.recommended) };
}

export async function assignWorkOrderToCrew(workOrderId, crewId, expectedRevision) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/assign-crew`, {
      method: 'POST',
      body: JSON.stringify({ crewId, expectedRevision })
    });
  }
  const workOrder = demoState.workOrders.find((item) => item.id === workOrderId);
  const crew = demoState.crews.find((item) => item.id === crewId);
  if (!workOrder) throw new Error('Work order not found.');
  if (!crew) throw new Error('Field crew not found.');
  if (crew.status === 'offline') throw new Error('An offline crew cannot receive a new assignment.');
  workOrder.assignedCrewId = crew.id;
  if (['new', 'triaged'].includes(workOrder.status)) workOrder.status = 'assigned';
  workOrder.revision = (workOrder.revision || 1) + 1;
  workOrder.updatedAt = new Date().toISOString();
  if (crew.status === 'available') crew.status = 'assigned';
  persistDemoState();
  return clone(workOrder);
}

export async function getDispatcherSuggestion(workOrderId) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/dispatcher-suggestion`);
  }
  const candidates = demoDispatchers().map((user) => ({
    user,
    activeAssignments: user.activeAssignments,
    distanceKm: null,
    locationRecordedAt: '',
    score: user.activeAssignments * 30 + (user.role === 'supervisor' ? 8 : 0)
  })).sort((first, second) => first.score - second.score);
  return { recommended: candidates[0] || null, candidates };
}

export async function autoRouteWorkOrder(workOrderId, expectedRevision) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/auto-route`, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision })
    });
  }
  const suggestion = await getDispatcherSuggestion(workOrderId);
  if (!suggestion.recommended) throw new Error('No eligible dispatcher is currently available.');
  const item = demoState.workOrders.find((workOrder) => workOrder.id === workOrderId);
  if (!item) throw new Error('Work order not found.');
  item.assignedDispatcherId = suggestion.recommended.user.id;
  item.revision = (item.revision || 1) + 1;
  item.updatedAt = new Date().toISOString();
  persistDemoState();
  return { workOrder: clone(item), recommendation: suggestion.recommended };
}

export async function saveOperationalLocation(location, accuracy) {
  if (!getSessionToken()) throw new Error('Connect to the shared API before sharing an operational location.');
  return apiFetch('/api/operations/location', {
    method: 'PUT', body: JSON.stringify({ location, accuracy })
  });
}

export async function removeOperationalLocation() {
  if (!getSessionToken()) return;
  await apiFetch('/api/operations/location', { method: 'DELETE' });
}

export function resetDemoData() {
  if (!appConfig.demoMode || getSessionToken()) return;
  demoState = initialDemoState();
  persistDemoState();
}

export async function getRelatedReports(orderId) {
  if (getSessionToken()) return apiFetch(`/api/work-orders/${encodeURIComponent(orderId)}/related-reports`);
  const items = demoState.workOrders.find((order) => order.id === orderId)?.relatedReports || [];
  return { total: items.length, items: items.slice(0, 50) };
}

export async function logRelatedReport(orderId, values, submissionKey) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(orderId)}/related-reports`, {
      method: 'POST',
      headers: { 'Idempotency-Key': submissionKey },
      body: JSON.stringify(values)
    });
  }
  const order = demoState.workOrders.find((row) => row.id === orderId);
  if (!order || ['closed', 'resolved'].includes(order.status)) throw new Error('Work order is no longer active.');
  order.relatedReports ??= [];
  if (!order.relatedReports.some((row) => row.id === submissionKey)) {
    order.relatedReports.unshift({ ...values, id: submissionKey, createdAt: new Date().toISOString() });
    persistDemoState();
  }
}
