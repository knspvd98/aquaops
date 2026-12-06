import { getLang } from './i18n.js';
import { appConfig } from './config.js';
import {
  computePipeRisk,
  estimateStaticPressures,
  exportEpanetInp,
  exportGeoJson,
  generateStarterCityNetwork,
  traceComplaints,
  traceIsolation,
  validateTopology
} from './topology-engine.js';
import { apiFetch, apiFetchBlob, getSessionToken } from './auth-service.js';
import {
  demoAssets,
  demoCommThreads,
  demoCrews,
  demoLocations,
  demoMessages,
  demoOutages,
  demoPmSchedules,
  demoRudnyAddresses,
  demoServiceAccounts,
  demoShifts,
  demoWorkOrders
} from './demo-data.js';
import { normalizeOutage, normalizeWorkOrder } from './domain.js';

const deploymentKey = `${appConfig.city.name}:${appConfig.city.center.join(',')}`.toLowerCase();
const STORAGE_KEY = `aquaops.demo.v5:${deploymentKey}`;
const listeners = new Set();
const clone = (value) => JSON.parse(JSON.stringify(value));

function initialDemoIncidents() {
  const now = Date.now();
  return [
    {
      id: 'inc-rudny-lenina-107',
      reference: 'INC-2026-0412',
      title: 'Порыв магистрального водовода ДУ250 — ул. Ленина, 107 (1-й мкр.)',
      description: 'Выход воды на проезжую часть у камеры ВК-14. Перекрыта задвижка на вводе в квартал, организован подвоз воды.',
      category: 'Water Main Break',
      priority: 'critical',
      status: 'in_progress',
      allowedTransitions: ['awaiting_resources', 'resolved', 'assigned'],
      responsibleDispatcherId: 'demo-dispatcher',
      responsibleDispatcherName: 'Айгуль Смагулова (АДС)',
      address: 'улица Ленина, 107',
      district: '1-й микрорайон',
      location: { lat: 52.96863, lng: 63.13384 },
      revision: 2,
      createdAt: new Date(now - 145 * 60_000).toISOString(),
      updatedAt: new Date(now - 12 * 60_000).toISOString(),
      estimatedResolutionAt: new Date(now + 180 * 60_000).toISOString(),
      actualResolutionAt: null,
      closedAt: null,
      rootCause: 'Коррозийный продольный свищ 18 см на стальном водоводе ДУ250',
      resolutionSummary: '',
      work: demoWorkOrders.slice(0, 1).map((w) => ({
        id: w.id, reference: w.reference, category: w.category, priority: w.priority,
        address: w.address, status: w.status, crewId: w.assignedCrewId, crewName: 'АВР-1 Водоснабжение (Центр)',
        revision: w.revision || 1, location: w.location
      })),
      assets: demoAssets.slice(0, 1).map((a) => ({
        id: a.id, code: a.code, type: a.type, name: a.name, status: a.status, condition: a.condition, address: a.address
      })),
      reports: [
        { id: 'demo-rep-1', reference: 'WO-RUD-2026-1001', address: 'улица Ленина, 107', summary: 'Выход воды на проезжую часть у ВК-14.', time: new Date(now - 140 * 60_000).toISOString() }
      ],
      handovers: [
        { id: 1, authorId: 'demo-supervisor', author: 'Елена Соколова (Нач. АДС)', body: 'Задвижка ВК-14 перекрыта, автоцистерна АЦ-40 направлена во двор дома 107.', time: new Date(now - 35 * 60_000).toISOString(), canAccept: true, acceptedBy: null, acceptedAt: null }
      ],
      outages: [
        {
          id: 'out-rudny-lenina-107',
          title: 'Аварийное отключение ХВС — ул. Ленина, 105–111',
          outageType: 'emergency',
          status: 'active',
          startedAt: new Date(now - 130 * 60_000).toISOString(),
          estimatedRestoreAt: new Date(now + 180 * 60_000).toISOString(),
          addresses: demoOutages[0].addresses,
          restorationProgress: { restored: 1, total: 4, remaining: 3, partial: true, percent: 25 }
        }
      ],
      affectedAddressesSummary: { total: 4, restored: 1, unrestored: 3 },
      timeline: [
        { id: 'ev-2', action: 'transition', details: { from: 'assigned', to: 'in_progress' }, actor: { displayName: 'Айгуль Смагулова (АДС)', role: 'dispatcher' }, createdAt: new Date(now - 95 * 60_000).toISOString() },
        { id: 'ev-1', action: 'opened', details: { reference: 'INC-2026-0412', priority: 'critical' }, actor: { displayName: 'Айгуль Смагулова (АДС)', role: 'dispatcher' }, createdAt: new Date(now - 145 * 60_000).toISOString() }
      ]
    }
  ];
}

function initialDemoState() {
  const workOrders = clone(demoWorkOrders).map((w, idx) => ({
    ...w,
    revision: w.revision || 1,
    checklistTotal: idx === 0 ? 4 : 0,
    checklistCompleted: idx === 0 ? 2 : 0
  }));
  const outages = clone(demoOutages).map((o) => {
    const addrs = o.addresses || [];
    const restored = addrs.filter((a) => a.restoredAt).length;
    return {
      ...o,
      revision: o.revision || 1,
      restorationProgress: {
        restored,
        total: addrs.length,
        remaining: Math.max(0, addrs.length - restored),
        partial: restored > 0 && restored < addrs.length,
        percent: addrs.length ? Math.round((restored / addrs.length) * 100) : 0
      },
      notifications: []
    };
  });
  const crews = clone(demoCrews);
  return {
    workOrders,
    incidents: initialDemoIncidents(),
    checklists: {
      'wo-rudny-1001': [
        { id: 'chk-1', workOrderId: 'wo-rudny-1001', label: 'Перекрыть задвижки в камерах ВК-14 и ВК-16', completed: true, completedByName: 'Серик Касымов (АВР-1)', completedAt: new Date(Date.now() - 110 * 60_000).toISOString() },
        { id: 'chk-2', workOrderId: 'wo-rudny-1001', label: 'Откачать воду и оградить котлован', completed: true, completedByName: 'Серик Касымов (АВР-1)', completedAt: new Date(Date.now() - 75 * 60_000).toISOString() },
        { id: 'chk-3', workOrderId: 'wo-rudny-1001', label: 'Смонтировать ремонтный хомут ДУ250 и опрессовать', completed: false },
        { id: 'chk-4', workOrderId: 'wo-rudny-1001', label: 'Промыть линию и открыть подачу на дома 107–111', completed: false }
      ]
    },
    serviceAccounts: clone(demoServiceAccounts),
    assets: clone(demoAssets),
    pmSchedules: clone(demoPmSchedules),
    outages,
    crews,
    locations: clone(demoLocations),
    messages: clone(demoMessages),
    commThreads: clone(demoCommThreads),
    telegramConfig: { mode: 'demo', status: 'demo', botUsername: 'rudny_vodokanal_ads_bot', hasToken: false, hasWebhookSecret: false, lastError: '' },
    shifts: clone(demoShifts),
    supportThreads: [{
      id: 'demo-support-thread', status: 'open',
      resident: { id: 'usr-rudny-res1', displayName: 'Марат Байжанов', email: 'resident@rudny.kz', phone: '+7 701 555-01-07' },
      assignedStaff: null, unreadCount: 1,
      lastMessage: {
        id: 'demo-support-message', threadId: 'demo-support-thread',
        author: { id: 'usr-rudny-res1', displayName: 'Марат Байжанов', role: 'resident' },
        body: 'Подскажите, до какого часа будет стоять автоцистерна во дворе ул. Ленина 107?',
        createdAt: new Date(Date.now() - 12 * 60_000).toISOString(), read: false
      },
      createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
      updatedAt: new Date(Date.now() - 12 * 60_000).toISOString()
    }],
    attachments: [],
    supportMessages: [{
      id: 'demo-support-message', threadId: 'demo-support-thread',
      author: { id: 'usr-rudny-res1', displayName: 'Марат Байжанов', role: 'resident' },
      body: 'Подскажите, до какого часа будет стоять автоцистерна во дворе ул. Ленина 107?',
      createdAt: new Date(Date.now() - 12 * 60_000).toISOString(), read: false
    }],
    assetEvents: [{
      id: 'demo-asset-event', assetId: 'ast-rudny-wm-107', eventType: 'inspection',
      summary: 'Зафиксирована коррозия стенки в камере ВК-14', details: 'Требуется установка ремонтного хомута ДУ250 и плановая замена участка.',
      performedAt: new Date(Date.now() - 42_000 * 60_000).toISOString(),
      author: { id: 'demo-supervisor', displayName: 'Елена Соколова (Нач. АДС)', role: 'supervisor' },
      createdAt: new Date(Date.now() - 42_000 * 60_000).toISOString()
    }],
    categories: [
      { id: 'cat-1', serviceDomain: 'water_supply', nameEn: 'Water Main Break', nameRu: 'Порыв магистрального водовода', defaultPriority: 'critical', slaMinutes: 60, active: true, subcategories: ['Pipe burst', 'Joint leak'] },
      { id: 'cat-2', serviceDomain: 'water_supply', nameEn: 'No water', nameRu: 'Отсутствие ХВС', defaultPriority: 'high', slaMinutes: 180, active: true, subcategories: ['Full building', 'Single riser'] },
      { id: 'cat-3', serviceDomain: 'sewer', nameEn: 'Sewer Blockage', nameRu: 'Засор канализации', defaultPriority: 'high', slaMinutes: 240, active: true, subcategories: ['Yard collector', 'Building outlet'] },
      { id: 'cat-4', serviceDomain: 'water_supply', nameEn: 'Valve / Hydrant Defect', nameRu: 'Неисправность задвижки / ПГ', defaultPriority: 'normal', slaMinutes: 720, active: true, subcategories: ['Valve stem', 'Hydrant leak'] }
    ]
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
    ...(input.specs && { specs: input.specs }),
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
  const lang = getLang();
  const qs = new URLSearchParams({ format, days: String(days), lang });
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


// --- v17 Comprehensive Operations API & Demo-Mode Store ---

function demoPointInPoly(lat, lng, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = ((yi > lng) !== (yj > lng)) && (lat < ((xj - xi) * (lng - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export async function getGisStats() {
  if (getSessionToken()) return apiFetch('/api/gis/stats');
  const dists = new Set(demoRudnyAddresses.map((a) => a.district));
  return { addressCount: demoRudnyAddresses.length, districtCount: dists.size, streetCount: 6, bundledRudnyAvailable: true, sources: ['© OpenStreetMap contributors (ODbL 1.0)'] };
}

export async function importRudnyCatalog() {
  if (!getSessionToken()) return { imported: demoRudnyAddresses.length, districts: 7, attribution: '© OpenStreetMap contributors (ODbL 1.0)', city: 'Rudny' };
  return apiFetch('/api/gis/import-rudny', { method: 'POST' });
}

export async function getGisDistricts() {
  if (getSessionToken()) return apiFetch('/api/gis/districts');
  const map = new Map();
  for (const a of demoRudnyAddresses) {
    const cur = map.get(a.district) || { district: a.district, addressCount: 0, latSum: 0, lngSum: 0 };
    cur.addressCount += 1;
    cur.latSum += a.lat;
    cur.lngSum += a.lng;
    map.set(a.district, cur);
  }
  return [...map.values()].map((d) => ({
    district: d.district,
    addressCount: d.addressCount,
    center: { lat: d.latSum / d.addressCount, lng: d.lngSum / d.addressCount }
  }));
}

export async function getGisAddressesBbox(bbox, district = '') {
  if (getSessionToken()) {
    const qs = new URLSearchParams({ bbox, limit: '200' });
    if (district) qs.set('district', district);
    return apiFetch(`/api/gis/addresses?${qs}`);
  }
  const [s, w, n, e] = bbox.split(',').map(Number);
  return clone(demoRudnyAddresses.filter((a) =>
    a.lat >= s && a.lat <= n && a.lng >= w && a.lng <= e && (!district || a.district === district)
  ));
}

export async function queryPolygonAddresses(polygon) {
  if (getSessionToken()) {
    return apiFetch('/api/gis/polygon-addresses', { method: 'POST', body: JSON.stringify({ polygon }) });
  }
  const matched = demoRudnyAddresses.filter((a) => demoPointInPoly(a.lat, a.lng, polygon));
  return { count: matched.length, addresses: clone(matched) };
}

function demoCanonKey(raw) {
  const generic = new Set(['улица', 'ул', 'проспект', 'пр', 'просп', 'переулок', 'пер', 'бульвар', 'д', 'дом', 'street', 'ave']);
  const tokens = String(raw || '').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+(?:\/[\p{L}\p{N}]+)?/gu) || [];
  return tokens.filter((t) => !generic.has(t)).join(' ');
}

export async function getGisAddressContext({ address = '', lat = '', lng = '', district = '', gisAddressId = '' } = {}) {
  if (getSessionToken()) {
    const qs = new URLSearchParams();
    if (address) qs.set('address', address);
    if (gisAddressId) qs.set('gisAddressId', gisAddressId);
    if (lat !== '') qs.set('lat', String(lat));
    if (lng !== '') qs.set('lng', String(lng));
    if (district) qs.set('district', district);
    return apiFetch(`/api/gis/address-context?${qs}`);
  }
  const canon = demoCanonKey(address);
  const catalogMatch = demoRudnyAddresses.find((a) => (gisAddressId && a.externalId === gisAddressId) || (canon && demoCanonKey(a.address) === canon)) || null;
  const effCanon = catalogMatch ? demoCanonKey(catalogMatch.address) : canon;
  const effDist = catalogMatch?.district || district;
  const activeOutages = [];
  const restoredOutages = [];
  for (const o of demoState.outages) {
    if (!['active', 'scheduled'].includes(o.status)) continue;
    const addrMatch = (o.addresses || []).find((a) => demoCanonKey(a.address) === effCanon);
    if (addrMatch) {
      if (addrMatch.restoredAt) restoredOutages.push({ ...o, buildingRestored: true, buildingRestoredAt: addrMatch.restoredAt });
      else activeOutages.push({ ...o, matchScope: 'exact_building', buildingRestored: false });
    } else if (!(o.addresses || []).length && demoCanonKey(o.address) === effCanon) {
      activeOutages.push({ ...o, matchScope: 'exact_building', buildingRestored: false });
    }
  }
  const matchingOrders = demoState.workOrders.filter((w) => effCanon && demoCanonKey(w.address) === effCanon);
  const incidents = (demoState.incidents || []).filter((i) => (effCanon && demoCanonKey(i.address) === effCanon) || (effDist && i.district === effDist));
  const nearbyAssets = demoState.assets.filter((a) => (effCanon && demoCanonKey(a.address) === effCanon) || (effDist && a.district === effDist));
  const serviceAccounts = demoState.serviceAccounts.filter((a) => effCanon && demoCanonKey(a.serviceAddress) === effCanon);
  return clone({
    query: address,
    matchType: catalogMatch ? 'exact_building' : 'unmatched',
    ambiguous: false,
    ambiguousMatches: [],
    catalogAddress: catalogMatch,
    location: catalogMatch ? { lat: catalogMatch.lat, lng: catalogMatch.lng } : null,
    district: effDist,
    currentlyWithoutWater: activeOutages.some((o) => o.status === 'active'),
    activeOutages,
    restoredOutages,
    activeWorkOrders: matchingOrders.filter((w) => !['resolved', 'closed'].includes(w.status)),
    recentComplaints: matchingOrders,
    historical: { workOrders: matchingOrders.filter((w) => ['resolved', 'closed'].includes(w.status)), totalWorkOrders: matchingOrders.filter((w) => ['resolved', 'closed'].includes(w.status)).length, outages: restoredOutages, incidents: [] },
    incidents,
    nearbyAssets,
    serviceAccounts,
    communications: (demoState.commThreads || []).filter((t) => effCanon && demoCanonKey(t.participantAddress) === effCanon)
  });
}

export async function logOutageEnquiry(outageId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/outages/${encodeURIComponent(outageId)}/enquiries`, {
      method: 'POST', body: JSON.stringify(payload)
    });
  }
  const outage = demoState.outages.find((o) => o.id === outageId);
  if (!outage) throw new Error('Outage not found.');
  outage.enquiries ??= [];
  const item = { id: crypto.randomUUID(), ...payload, createdAt: new Date().toISOString() };
  outage.enquiries.unshift(item);
  outage.enquiryCount = outage.enquiries.length;
  persistDemoState();
  return clone(item);
}

export async function getCommThreads({ channel = 'all', status = 'all', q = '' } = {}) {
  if (getSessionToken()) {
    const qs = new URLSearchParams();
    if (channel && channel !== 'all') qs.set('channel', channel);
    if (status && status !== 'all') qs.set('status', status);
    if (q) qs.set('q', q);
    return apiFetch(`/api/communications/threads?${qs}`);
  }
  const needle = q.toLowerCase();
  const threads = (demoState.commThreads || []).filter((t) =>
    (channel === 'all' || (t.externalProvider || t.channel) === channel) &&
    (status === 'all' || t.status === status) &&
    (!needle || `${t.participantName} ${t.participantAddress} ${t.lastMessagePreview}`.toLowerCase().includes(needle))
  );
  return clone({ threads, telegram: demoState.telegramConfig });
}

export async function getCommMessages(threadId) {
  if (getSessionToken()) return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}/messages`);
  const thr = (demoState.commThreads || []).find((t) => t.id === threadId);
  if (thr) {
    thr.unreadCount = 0;
    persistDemoState();
  }
  return clone(thr?.messages || []);
}

export async function sendCommMessage(threadId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST', body: JSON.stringify(payload)
    });
  }
  const thr = (demoState.commThreads || []).find((t) => t.id === threadId);
  if (!thr) throw new Error('Conversation thread not found.');
  const msg = {
    id: crypto.randomUUID(),
    senderType: 'staff',
    senderName: 'Айгуль Смагулова (АДС)',
    body: payload.body,
    visibility: payload.visibility || 'external',
    deliveryStatus: payload.visibility === 'internal' ? 'sent' : 'delivered',
    createdAt: new Date().toISOString()
  };
  thr.messages.push(msg);
  thr.lastMessagePreview = msg.body;
  thr.lastMessageAt = msg.createdAt;
  persistDemoState();
  return clone(msg);
}

export async function markCommThreadRead(threadId) {
  if (getSessionToken()) return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST' });
  const thread = (demoState.commThreads || []).find((item) => item.id === threadId);
  if (thread) {
    thread.unreadCount = 0;
    persistDemoState();
  }
}

export async function updateCommThread(threadId, updates) {
  if (getSessionToken()) {
    return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}`, {
      method: 'PATCH', body: JSON.stringify(updates)
    });
  }
  const thr = (demoState.commThreads || []).find((t) => t.id === threadId);
  if (thr) { Object.assign(thr, updates); persistDemoState(); }
  return clone(thr);
}

export async function createRequestFromCommThread(threadId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}/create-request`, {
      method: 'POST', body: JSON.stringify(payload)
    });
  }
  const thr = (demoState.commThreads || []).find((t) => t.id === threadId);
  if (!thr) throw new Error('Thread not found.');
  const woId = crypto.randomUUID();
  const ref = `WO-RUD-${Math.floor(1000 + Math.random() * 9000)}`;
  demoState.workOrders.unshift({
    id: woId, reference: ref, revision: 1,
    serviceDomain: payload.serviceDomain || 'water_supply',
    category: payload.category || 'Leak', workType: 'emergency',
    description: payload.description || thr.lastMessagePreview || 'Incoming resident request',
    address: payload.address || thr.participantAddress || 'улица Мира, 34',
    district: '3-й микрорайон', reporterName: thr.participantName, reporterPhone: thr.participantPhone,
    priority: payload.priority || 'high', status: 'triaged', source: thr.channel,
    location: { lat: 52.97045, lng: 63.12690 }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  thr.linkedWorkOrder = { id: woId, reference: ref, status: 'triaged' };
  persistDemoState();
  return { workOrderId: woId, reference: ref, threadId };
}

export async function linkOutageToCommThread(threadId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/communications/threads/${encodeURIComponent(threadId)}/link-outage`, {
      method: 'POST', body: JSON.stringify(payload)
    });
  }
  const thr = (demoState.commThreads || []).find((t) => t.id === threadId);
  const outage = demoState.outages.find((o) => o.id === payload.outageId);
  if (!thr || !outage) throw new Error('Thread or outage not found.');
  thr.linkedOutage = { id: outage.id, title: outage.title, status: outage.status, estimatedRestoreAt: outage.estimatedRestoreAt };
  if (payload.replyBody) await sendCommMessage(threadId, { body: payload.replyBody, visibility: 'external' });
  await logOutageEnquiry(outage.id, { source: thr.channel, callerName: thr.participantName, callerPhone: thr.participantPhone, address: thr.participantAddress, note: 'Linked from comm center' });
  return { enquiryId: crypto.randomUUID(), outageId: outage.id, threadId };
}

export async function getTelegramConfig() {
  if (getSessionToken()) return apiFetch('/api/integrations/telegram');
  return clone(demoState.telegramConfig);
}

export async function saveTelegramConfig(payload) {
  if (getSessionToken()) {
    return apiFetch('/api/admin/integrations/telegram', { method: 'PUT', body: JSON.stringify(payload) });
  }
  demoState.telegramConfig = { ...demoState.telegramConfig, ...payload, status: payload.mode };
  persistDemoState();
  return clone(demoState.telegramConfig);
}

export async function pollTelegramNow() {
  if (getSessionToken()) return apiFetch('/api/integrations/telegram/poll', { method: 'POST' });
  return { ingested: 0, message: 'Telegram is in local Demo mode. Configure a Bot API token in Administration to poll live updates.' };
}

export async function flushTelegramOutbox() {
  if (getSessionToken()) return apiFetch('/api/integrations/telegram/flush-outbox', { method: 'POST' });
  return { outbound: { dispatched: 0, failed: 0, retrying: 0, skipped: true } };
}

export async function fetchCommAttachmentBlob(attachmentId) {
  return apiFetchBlob(`/api/communications/attachments/${encodeURIComponent(attachmentId)}/content`);
}

export async function getCurrentShift() {
  if (getSessionToken()) return apiFetch('/api/shifts/current');
  const activeOutages = demoState.outages.filter((o) => ['active', 'scheduled'].includes(o.status));
  const openWos = demoState.workOrders.filter((w) => !['resolved', 'closed'].includes(w.status));
  return clone({
    shift: demoState.shifts.current,
    pendingHandover: demoState.shifts.handovers.find((h) => h.status === 'submitted') || null,
    snapshot: {
      counts: {
        activeIncidents: (demoState.incidents || []).filter((i) => !['closed', 'cancelled'].includes(i.status)).length,
        activeOutages: demoState.outages.filter((o) => o.status === 'active').length,
        scheduledOutages: demoState.outages.filter((o) => o.status === 'scheduled').length,
        overdueRestorations: 0,
        openWorkOrders: openWos.length,
        unassignedWorkOrders: openWos.filter((w) => !w.assignedCrewId).length,
        unreadCommunications: (demoState.commThreads || []).reduce((s, t) => s + (t.unreadCount || 0), 0),
        duePmSchedules: (demoState.pmSchedules || []).filter((p) => p.active).length
      },
      activeOutages,
      urgentWorkOrders: openWos.filter((w) => w.priority === 'critical' || w.priority === 'high' || !w.assignedCrewId)
    }
  });
}

export async function startNewShift(payload) {
  if (getSessionToken()) return apiFetch('/api/shifts/start', { method: 'POST', body: JSON.stringify(payload) });
  demoState.shifts.current = { id: crypto.randomUUID(), shiftName: payload.shiftName, startedAt: new Date().toISOString(), status: 'active', leadDispatcherName: 'Айгуль Смагулова (АДС)', summaryNotes: '' };
  persistDemoState();
  return clone(demoState.shifts.current);
}

export async function submitShiftHandover(payload) {
  if (getSessionToken()) return apiFetch('/api/shifts/handover', { method: 'POST', body: JSON.stringify(payload) });
  const snap = (await getCurrentShift()).snapshot;
  const h = { id: crypto.randomUUID(), outgoingUserName: 'Айгуль Смагулова (АДС)', incomingUserName: '', ...payload, snapshot: snap, status: 'submitted', submittedAt: new Date().toISOString() };
  demoState.shifts.handovers.unshift(h);
  persistDemoState();
  return clone(h);
}

export async function acknowledgeShiftHandover(id, payload = {}) {
  if (getSessionToken()) {
    return apiFetch(`/api/shifts/handovers/${encodeURIComponent(id)}/acknowledge`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }
  const h = demoState.shifts.handovers.find((item) => item.id === id);
  if (h) { h.status = 'acknowledged'; h.incomingUserName = 'Елена Соколова (Нач. АДС)'; h.acknowledgedAt = new Date().toISOString(); persistDemoState(); }
  return clone(h);
}

export async function getShiftHandovers() {
  if (getSessionToken()) return apiFetch('/api/shifts/handovers');
  return clone(demoState.shifts.handovers || []);
}

export async function exportShiftHandover(id, format = 'csv', lang = 'en') {
  if (getSessionToken()) {
    const blob = await apiFetchBlob(`/api/shifts/handovers/${encodeURIComponent(id)}/export?format=${format}&lang=${encodeURIComponent(lang)}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `shift-handover-${id.slice(0, 8)}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
  const h = demoState.shifts.handovers.find((item) => item.id === id);
  const text = format === 'json' ? JSON.stringify(h, null, 2) : `Submitted,Outgoing,Status,Notes\n"${h?.submittedAt}","${h?.outgoingUserName}","${h?.status}","${(h?.outgoingNotes || '').replaceAll('"', '""')}"\n`;
  const blob = new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `shift-handover-demo.${format}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function reviewWorkOrder(id, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify(payload) });
  }
  const wo = demoState.workOrders.find((w) => w.id === id);
  if (!wo) throw new Error('Work order not found.');
  wo.supervisorReviewStatus = payload.decision;
  wo.supervisorReviewNotes = payload.notes || '';
  if (payload.decision === 'approved' && wo.status === 'resolved') wo.status = 'closed';
  if (payload.decision === 'rework_requested') wo.status = 'assigned';
  wo.revision = (wo.revision || 1) + 1;
  persistDemoState();
  return clone(wo);
}

export async function createFollowUpWorkOrder(id, payload = {}) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(id)}/follow-up`, { method: 'POST', body: JSON.stringify(payload) });
  }
  const parent = demoState.workOrders.find((w) => w.id === id);
  if (!parent) throw new Error('Parent work order not found.');
  const created = {
    ...clone(parent),
    id: crypto.randomUUID(),
    reference: `WO-RUD-FU-${Math.floor(100 + Math.random() * 900)}`,
    revision: 1,
    workType: 'follow_up',
    status: payload.assignedCrewId ? 'assigned' : 'new',
    assignedCrewId: payload.assignedCrewId || '',
    description: payload.description || `Повторный выезд по ${parent.reference}: ${parent.followUpNotes || parent.description}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  demoState.workOrders.unshift(created);
  persistDemoState();
  return clone(created);
}

export async function getAssetHistory(assetId) {
  if (getSessionToken()) return apiFetch(`/api/assets/${encodeURIComponent(assetId)}/history`);
  const asset = demoState.assets.find((a) => a.id === assetId);
  return clone({
    asset,
    events: demoState.assetEvents.filter((e) => e.assetId === assetId),
    workOrders: demoState.workOrders.filter((w) => w.assetId === assetId),
    incidents: (demoState.incidents || []).filter((i) => (i.assets || []).some((a) => a.id === assetId)),
    pmSchedules: (demoState.pmSchedules || []).filter((p) => p.assetId === assetId)
  });
}

export async function getPmSchedules(status = 'all') {
  if (getSessionToken()) {
    const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return apiFetch(`/api/pm-schedules${qs}`);
  }
  return clone(demoState.pmSchedules || []);
}

export async function getPmCalendar(days = 60) {
  if (getSessionToken()) return apiFetch(`/api/pm-schedules/calendar?days=${encodeURIComponent(String(days))}`);
  const today = new Date().toISOString().slice(0, 10);
  const scheds = clone(demoState.pmSchedules || []);
  return {
    today,
    horizonEnd: new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10),
    summary: {
      totalSchedules: scheds.length,
      activeSchedules: scheds.filter((s) => s.active).length,
      pausedSchedules: scheds.filter((s) => !s.active).length,
      cancelledSchedules: 0,
      overdueCount: scheds.filter((s) => s.active && String(s.nextDueAt).slice(0, 10) < today).length,
      dueTodayCount: scheds.filter((s) => s.active && String(s.nextDueAt).slice(0, 10) === today).length,
      missedOccurrences: 0,
      completedOccurrences: 0
    },
    overdue: scheds.filter((s) => s.active && String(s.nextDueAt).slice(0, 10) < today),
    upcoming: scheds.filter((s) => s.active).map((s) => ({
      scheduleId: s.id, assetId: s.assetId, assetCode: s.assetCode, assetName: s.assetName,
      title: s.title, workType: s.workType || 'preventive', plannedDate: String(s.nextDueAt).slice(0, 10),
      isOverdue: String(s.nextDueAt).slice(0, 10) < today, isDueToday: String(s.nextDueAt).slice(0, 10) === today
    })),
    history: []
  };
}

export async function updatePmSchedule(scheduleId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/pm-schedules/${encodeURIComponent(scheduleId)}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }
  const sched = (demoState.pmSchedules || []).find((p) => p.id === scheduleId);
  if (!sched) throw new Error('PM schedule not found.');
  Object.assign(sched, payload);
  if (payload.status) sched.active = payload.status === 'active';
  persistDemoState();
  return clone(sched);
}

export async function deleteCategory(id) {
  if (getSessionToken()) {
    return apiFetch(`/api/admin/categories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  demoState.categories = (demoState.categories || []).filter((c) => c.id !== id);
  persistDemoState();
}

export async function createPmSchedule(assetId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/assets/${encodeURIComponent(assetId)}/pm-schedules`, { method: 'POST', body: JSON.stringify(payload) });
  }
  const asset = demoState.assets.find((a) => a.id === assetId);
  const sched = { id: crypto.randomUUID(), assetId, assetCode: asset?.code || '', assetName: asset?.name || '', ...payload, active: true };
  demoState.pmSchedules ??= [];
  demoState.pmSchedules.unshift(sched);
  persistDemoState();
  return clone(sched);
}

export async function generateDuePmWorkOrders(payload = {}) {
  if (getSessionToken()) {
    return apiFetch('/api/pm-schedules/generate-due', { method: 'POST', body: JSON.stringify(payload) });
  }
  const todayStr = new Date().toISOString().slice(0, 10);
  const due = (demoState.pmSchedules || []).filter((p) => p.active && (!payload.scheduleId || p.id === payload.scheduleId) && String(p.nextDueAt).slice(0, 10) <= todayStr);
  const generated = [];
  for (const sched of due) {
    const asset = demoState.assets.find((a) => a.id === sched.assetId);
    const woId = crypto.randomUUID();
    const ref = `PM-RUD-${Math.floor(1000 + Math.random() * 9000)}`;
    demoState.workOrders.unshift({
      id: woId, reference: ref, revision: 1, serviceDomain: asset?.type === 'pumping_station' ? 'sewer' : 'water_supply',
      category: 'Planned Maintenance', workType: sched.workType || 'preventive',
      description: `[PM ${sched.assetCode}] ${sched.title}`,
      address: asset?.address || 'Рудный', district: asset?.district || '',
      priority: 'normal', status: sched.assignedCrewId ? 'assigned' : 'new',
      assignedCrewId: sched.assignedCrewId || '', assetId: sched.assetId, source: 'manual',
      location: asset?.location || null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
    sched.nextDueAt = new Date(Date.now() + (sched.intervalDays || 90) * 86_400_000).toISOString().slice(0, 10);
    generated.push({ workOrderId: woId, reference: ref, assetCode: sched.assetCode, title: sched.title, nextDueAt: sched.nextDueAt });
  }
  persistDemoState();
  return { generatedCount: generated.length, generated };
}

export async function recordMeterReading(accountId, payload) {
  if (getSessionToken()) {
    return apiFetch(`/api/service-accounts/${encodeURIComponent(accountId)}/meter-reading`, { method: 'POST', body: JSON.stringify(payload) });
  }
  const acc = demoState.serviceAccounts.find((a) => a.id === accountId);
  if (!acc) throw new Error('Account not found.');
  acc.meterReading = Number(payload.reading);
  acc.lastReadAt = new Date().toISOString();
  acc.meterHistory ??= [];
  acc.meterHistory.unshift({ reading: acc.meterReading, recordedAt: acc.lastReadAt, source: payload.source || 'manual' });
  persistDemoState();
  return clone(acc);
}

export async function getCategories() {
  if (getSessionToken()) return apiFetch('/api/categories');
  return clone(demoState.categories || []);
}

export async function saveCategory(payload, id = '') {
  if (getSessionToken()) {
    return apiFetch(id ? `/api/admin/categories/${encodeURIComponent(id)}` : '/api/admin/categories', {
      method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload)
    });
  }
  demoState.categories ??= [];
  const item = { id: id || crypto.randomUUID(), ...payload, active: true };
  if (id) {
    const idx = demoState.categories.findIndex((c) => c.id === id);
    if (idx >= 0) demoState.categories[idx] = item;
  } else {
    demoState.categories.push(item);
  }
  persistDemoState();
  return clone(item);
}

export async function getAnalyticsDrilldown(metric, filters = {}) {
  if (getSessionToken()) {
    const qs = new URLSearchParams({ metric });
    for (const key of ['priority', 'category', 'district', 'serviceDomain', 'from', 'to', 'day']) {
      if (filters[key] && filters[key] !== 'all') qs.set(key, filters[key]);
    }
    return apiFetch(`/api/analytics/drilldown?${qs}`);
  }
  if (metric === 'active_outages') {
    const items = demoState.outages.filter((o) => o.status === 'active');
    return clone({ metric, entityType: 'outage', total: items.length, items });
  }
  if (metric === 'active_incidents') {
    const items = (demoState.incidents || []).filter((i) => !['closed', 'cancelled'].includes(i.status));
    return clone({ metric, entityType: 'incident', total: items.length, items });
  }
  const items = demoState.workOrders.filter((w) => metric === 'resolved' ? ['resolved', 'closed'].includes(w.status) : !['resolved', 'closed'].includes(w.status));
  return clone({ metric, entityType: 'work_order', total: items.length, items });
}

export async function getAdminAuditLogs(params = {}) {
  if (!getSessionToken()) return { items: [], total: 0 };
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  return apiFetch(`/api/admin/audit-logs?${qs}`);
}

export async function downloadAdminBackup() {
  if (!getSessionToken()) throw new Error('Sign in with an administrator account to download a live SQLite backup.');
  const blob = await apiFetchBlob('/api/admin/backup');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aquaops-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// --- Universal Platform APIs: Territories, Universal GIS Import, Workflows & Comm Providers ---

export async function getTerritories(includeAll = false) {
  if (!getSessionToken()) return [];
  return apiFetch(`/api/territories${includeAll ? '?all=true' : ''}`);
}

export async function createTerritory(payload) {
  return apiFetch('/api/admin/territories', { method: 'POST', body: JSON.stringify(payload) });
}

export async function updateTerritory(id, payload) {
  return apiFetch(`/api/admin/territories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export async function deleteTerritory(id) {
  return apiFetch(`/api/admin/territories/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function previewGisImport(payload) {
  return apiFetch('/api/gis/import/preview', { method: 'POST', body: JSON.stringify(payload) });
}

export async function executeGisImport(payload) {
  return apiFetch('/api/gis/import', { method: 'POST', body: JSON.stringify(payload) });
}

export async function registerManualGisAddress(payload) {
  return apiFetch('/api/gis/addresses', { method: 'POST', body: JSON.stringify(payload) });
}

export async function getGisDatasets() {
  if (!getSessionToken()) return [];
  return apiFetch('/api/gis/datasets');
}

export async function deleteGisDataset(id) {
  return apiFetch(`/api/gis/datasets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function getGisFeatures(params = {}) {
  if (!getSessionToken()) return [];
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ''));
  return apiFetch(`/api/gis/features?${qs}`);
}

export async function getWorkflowTemplates(includeAll = false) {
  if (!getSessionToken()) return [];
  return apiFetch(`/api/workflow-templates${includeAll ? '?all=true' : ''}`);
}

export async function saveWorkflowTemplate(payload, id = '') {
  const suffix = id ? '/' + encodeURIComponent(id) : '';
  return apiFetch('/api/admin/workflow-templates' + suffix, {
    method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload)
  });
}

export async function applyWorkflowTemplate(orderId, templateId, expectedRevision) {
  return apiFetch(`/api/work-orders/${encodeURIComponent(orderId)}/apply-template`, {
    method: 'POST', body: JSON.stringify({ templateId, expectedRevision })
  });
}

export async function getWorkflowQueue(history = false) {
  return apiFetch(`/api/workflow-queue?history=${history}`);
}

export async function acknowledgeEscalation(id, note) {
  return apiFetch(`/api/workflow-queue/escalations/${encodeURIComponent(id)}/acknowledge`, {
    method: 'POST', body: JSON.stringify({ note })
  });
}

export async function deleteWorkflowTemplate(id) {
  return apiFetch(`/api/admin/workflow-templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function getWorkflowPolicy() {
  if (!getSessionToken()) return null;
  return apiFetch('/api/admin/workflow-policy');
}

export async function saveWorkflowPolicy(payload) {
  return apiFetch('/api/admin/workflow-policy', { method: 'PUT', body: JSON.stringify(payload) });
}

export async function getCommProviders() {
  if (!getSessionToken()) return [];
  return apiFetch('/api/communications/providers');
}

export async function updateCommProvider(channel, payload) {
  return apiFetch(`/api/admin/communications/providers/${encodeURIComponent(channel)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function retryCommProviderDelivery(channel, messageId) {
  return apiFetch(`/api/communications/providers/${encodeURIComponent(channel)}/outbox/${encodeURIComponent(messageId)}/retry`, {
    method: 'POST'
  });
}

export async function updateUserPreferences(payload) {
  if (!getSessionToken()) return payload;
  return apiFetch('/api/auth/preferences', { method: 'PATCH', body: JSON.stringify(payload) });
}

let cachedDemoTopology = null;
function ensureDemoTopology() {
  if (!cachedDemoTopology) {
    cachedDemoTopology = generateStarterCityNetwork({
      centerLat: appConfig.city.center[0],
      centerLng: appConfig.city.center[1],
      cityName: appConfig.city.name || 'City'
    });
  }
  const zones = cachedDemoTopology.zones || [];
  const rawNodes = cachedDemoTopology.nodes || [];
  const rawPipes = cachedDemoTopology.pipes || [];
  const accounts = (demoState.serviceAccounts || []).map((acc, idx) => {
    const taps = rawNodes.filter((n) => n.type === 'service_tap');
    return acc.serviceNodeId || !taps.length ? acc : { ...acc, serviceNodeId: taps[idx % taps.length].id };
  });
  const openOrders = (demoState.workOrders || []).filter((item) => !['resolved', 'closed'].includes(item.status));
  const counts = new Map();
  accounts.forEach((a) => { if (a.serviceNodeId) counts.set(a.serviceNodeId, (counts.get(a.serviceNodeId) || 0) + 1); });
  const pressures = estimateStaticPressures({ nodes: rawNodes, pipes: rawPipes, zones });
  const nodes = rawNodes.map((n) => ({
    ...n,
    linkedAccounts: counts.get(n.id) || 0,
    estimatedPressure: pressures[n.id] || { pressureBar: null, headM: null, status: 'unknown' }
  }));
  const pipes = rawPipes.map((p) => ({ ...p, risk: computePipeRisk(p, openOrders) }));
  const validation = validateTopology({ nodes, pipes, accounts });
  return { zones, nodes, pipes, accounts, summary: validation.summary, validation };
}

export async function getNetworkTopology() {
  if (getSessionToken()) return apiFetch('/api/network/topology');
  const snap = ensureDemoTopology();
  return clone({ zones: snap.zones, nodes: snap.nodes, pipes: snap.pipes, summary: snap.summary, validation: snap.validation });
}

export async function traceNetworkIsolation({ pipeId = '', nodeId = '', inoperableValveIds = [] }) {
  if (getSessionToken()) {
    return apiFetch('/api/network/trace/isolation', {
      method: 'POST',
      body: JSON.stringify({ pipeId, nodeId, inoperableValveIds })
    });
  }
  const snap = ensureDemoTopology();
  return clone(traceIsolation({
    nodes: snap.nodes,
    pipes: snap.pipes,
    accounts: snap.accounts,
    targetPipeId: pipeId,
    targetNodeId: nodeId,
    inoperableValveIds
  }));
}

export async function traceNetworkComplaints() {
  if (getSessionToken()) return apiFetch('/api/network/trace/complaints', { method: 'POST' });
  const snap = ensureDemoTopology();
  return clone(traceComplaints({
    nodes: snap.nodes,
    pipes: snap.pipes,
    accounts: snap.accounts,
    workOrders: demoState.workOrders || []
  }));
}

export async function updateNetworkValveState(nodeId, valveState) {
  if (getSessionToken()) {
    return apiFetch(`/api/network/nodes/${encodeURIComponent(nodeId)}/valve-state`, {
      method: 'PATCH',
      body: JSON.stringify({ valveState })
    });
  }
  ensureDemoTopology();
  const node = cachedDemoTopology.nodes.find((item) => item.id === nodeId);
  if (!node) throw new Error('Network node not found.');
  node.valveState = valveState;
  node.status = valveState === 'closed' ? 'closed' : valveState === 'inoperable' ? 'faulty' : 'operational';
  return clone(node);
}

export async function downloadTopologyExport(format = 'geojson') {
  if (getSessionToken()) {
    const endpoint = format === 'epanet' ? '/api/network/export/epanet' : '/api/network/export/geojson';
    const blob = await apiFetchBlob(endpoint);
    return { blob, filename: format === 'epanet' ? 'aquaops-network.inp' : 'aquaops-network.geojson' };
  }
  const snap = ensureDemoTopology();
  if (format === 'epanet') {
    const text = exportEpanetInp({ ...snap, title: `${appConfig.city.name} Water Network` });
    return { blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), filename: 'aquaops-network.inp' };
  }
  return { blob: new Blob([JSON.stringify(exportGeoJson(snap), null, 2)], { type: 'application/geo+json' }), filename: 'aquaops-network.geojson' };
}
