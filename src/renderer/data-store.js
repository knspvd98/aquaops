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
const STORAGE_KEY = `aquaops.demo.v3:${deploymentKey}`;
const listeners = new Set();
const clone = (value) => JSON.parse(JSON.stringify(value));

function initialDemoState() {
  return {
    workOrders: clone(demoWorkOrders),
    serviceAccounts: clone(demoServiceAccounts),
    assets: clone(demoAssets),
    outages: clone(demoOutages),
    crews: clone(demoCrews),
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
    supportThreads: value.supportThreads || []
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
      // Preserve a user's local changes while filling fields introduced by a
      // newer demo schema, such as asset and dispatcher relationships.
      workOrders: parsed.workOrders.map((item) => ({
        ...(initial.workOrders.find((candidate) => candidate.id === item.id) || {}),
        ...item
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

async function loadApiWorkspace(callback, onError) {
  try {
    const [workOrders, outages, crews, assets, dispatchers, locations, conversations, supportThreads] = await Promise.all([
      apiFetch('/api/work-orders'),
      apiFetch('/api/outages'),
      apiFetch('/api/crews'),
      apiFetch('/api/assets'),
      apiFetch('/api/dispatchers'),
      apiFetch('/api/operations/locations'),
      apiFetch('/api/conversations'),
      apiFetch('/api/support/threads')
    ]);
    callback({ workOrders, outages, crews, assets, dispatchers, locations, conversations, supportThreads });
  } catch (error) {
    onError(error);
  }
}

export async function loadWorkspaceOnce() {
  if (!getSessionToken()) return clone(workspaceSnapshot(demoState));
  const [workOrders, outages, crews, assets, dispatchers, locations, conversations, supportThreads] = await Promise.all([
    apiFetch('/api/work-orders'),
    apiFetch('/api/outages'),
    apiFetch('/api/crews'),
    apiFetch('/api/assets'),
    apiFetch('/api/dispatchers'),
    apiFetch('/api/operations/locations'),
    apiFetch('/api/conversations'),
    apiFetch('/api/support/threads')
  ]);
  return { workOrders, outages, crews, assets, dispatchers, locations, conversations, supportThreads };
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

/**
 * The UI receives the same data shape from local demo storage or the SQLite
 * API. A short poll keeps separate clients synchronized without coupling the
 * interface to a particular database engine.
 */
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
      payload.createdAt = demoState.workOrders[index].createdAt;
      demoState.workOrders[index] = { ...demoState.workOrders[index], ...payload, id };
    } else {
      demoState.workOrders.unshift({ ...payload, id: crypto.randomUUID() });
    }
    persistDemoState();
    return;
  }
  if (id && input.expectedRevision) payload.expectedRevision = input.expectedRevision;
  if (id && !Object.hasOwn(input, 'serviceAccountId')) delete payload.serviceAccountId;
  await apiFetch(id ? `/api/work-orders/${id}` : '/api/work-orders', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(payload),
    headers: id ? {} : { 'Idempotency-Key': payload.reference }
  });
}

export async function saveOutage(input, id = '') {
  const payload = normalizeOutage(input);
  if (!getSessionToken()) {
    if (id) {
      const index = demoState.outages.findIndex((item) => item.id === id);
      if (index < 0) throw new Error('Outage not found.');
      payload.createdAt = demoState.outages[index].createdAt;
      demoState.outages[index] = { ...demoState.outages[index], ...payload, id };
    } else {
      demoState.outages.unshift({ ...payload, id: crypto.randomUUID() });
    }
    persistDemoState();
    return;
  }
  await apiFetch(id ? `/api/outages/${id}` : '/api/outages', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(payload)
  });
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

function demoAnalytics(days) {
  const now = new Date();
  const from = new Date(now.getTime() - days * 86_400_000);
  const targets = { critical: 60, high: 240, normal: 1440, low: 2880 };
  const periodOrders = demoState.workOrders.filter((item) => new Date(item.createdAt) >= from);
  const resolvedInPeriod = demoState.workOrders.filter((item) =>
    ['resolved', 'closed'].includes(item.status) && new Date(item.updatedAt) >= from
  );
  const backlog = demoState.workOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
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
  return {
    range: { days, from: from.toISOString(), to: now.toISOString() },
    summary: {
      received: periodOrders.length,
      resolved: resolvedInPeriod.length,
      backlog: backlog.length,
      unassigned: backlog.filter((item) => !item.assignedCrewId).length,
      medianResponseMinutes: median(responseMinutes),
      medianResolutionMinutes: median(resolutionMinutes),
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
    crewWorkload: demoState.crews.map((crew) => ({
      id: crew.id, name: crew.name, status: crew.status,
      active: backlog.filter((item) => item.assignedCrewId === crew.id).length,
      resolved: resolvedInPeriod.filter((item) => item.assignedCrewId === crew.id).length
    }))
  };
}

export async function getOperationsAnalytics(days = 30) {
  const safeDays = [1, 7, 30, 90].includes(Number(days)) ? Number(days) : 30;
  if (!getSessionToken()) return clone(demoAnalytics(safeDays));
  return apiFetch(`/api/analytics?days=${safeDays}`);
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

export async function autoAssignWorkOrder(workOrderId) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/auto-assign`, { method: 'POST' });
  }
  const suggestion = await getAssignmentSuggestion(workOrderId);
  if (!suggestion.recommended) throw new Error('No available field crew was found.');
  const item = demoState.workOrders.find((workOrder) => workOrder.id === workOrderId);
  item.assignedCrewId = suggestion.recommended.crew.id;
  if (['new', 'triaged'].includes(item.status)) item.status = 'assigned';
  item.updatedAt = new Date().toISOString();
  persistDemoState();
  return { workOrder: clone(item), recommendation: clone(suggestion.recommended) };
}

export async function assignWorkOrderToCrew(workOrderId, crewId) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/assign-crew`, {
      method: 'POST', body: JSON.stringify({ crewId })
    });
  }
  const workOrder = demoState.workOrders.find((item) => item.id === workOrderId);
  const crew = demoState.crews.find((item) => item.id === crewId);
  if (!workOrder) throw new Error('Work order not found.');
  if (!crew) throw new Error('Field crew not found.');
  if (crew.status === 'offline') throw new Error('An offline crew cannot receive a new assignment.');
  workOrder.assignedCrewId = crew.id;
  if (['new', 'triaged'].includes(workOrder.status)) workOrder.status = 'assigned';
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

export async function autoRouteWorkOrder(workOrderId) {
  if (getSessionToken()) {
    return apiFetch(`/api/work-orders/${encodeURIComponent(workOrderId)}/auto-route`, { method: 'POST' });
  }
  const suggestion = await getDispatcherSuggestion(workOrderId);
  if (!suggestion.recommended) throw new Error('No eligible dispatcher is currently available.');
  const item = demoState.workOrders.find((workOrder) => workOrder.id === workOrderId);
  if (!item) throw new Error('Work order not found.');
  item.assignedDispatcherId = suggestion.recommended.user.id;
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
  const items = demoState.workOrders.find(order => order.id === orderId)?.relatedReports || [];
  return {total: items.length, items: items.slice(0, 50)};
}

export async function logRelatedReport(orderId, values, submissionKey) {
  if (getSessionToken()) return apiFetch(`/api/work-orders/${encodeURIComponent(orderId)}/related-reports`, {
    method: 'POST', headers: {'Idempotency-Key': submissionKey}, body: JSON.stringify(values)
  });
  const order = demoState.workOrders.find(row => row.id === orderId);
  if (!order || ['closed', 'resolved'].includes(order.status)) throw new Error('Work order is no longer active.');
  order.relatedReports ??= [];
  if (!order.relatedReports.some(row => row.id === submissionKey)) {
    order.relatedReports.unshift({...values, id:submissionKey, createdAt:new Date().toISOString()});
    persistDemoState();
  }
}
