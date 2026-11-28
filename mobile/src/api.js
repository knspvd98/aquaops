import * as SecureStore from 'expo-secure-store';
import { File } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { createMobileSessionClient } from './session-client';

const DEFAULT_API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const CONNECTIONS_KEY = 'aquaops.mobile.connections';
export let API_URL = DEFAULT_API_URL;
const TOKEN_KEY = 'aquaops.mobile.session';
const PUSH_TOKEN_KEY = 'aquaops.mobile.push-token';

async function verifyLocalAttachmentUri(uri) {
  if (!uri) return false;
  try {
    if (Platform.OS !== 'web') return new File(uri).exists;
    const res = await fetch(uri);
    return res.ok || res.status === 0;
  } catch {
    return false;
  }
}

const nativeUpload = Platform.OS === 'web' ? {} : {
  uploadFetchImpl: expoFetch,
  makeAttachmentBody(asset) {
    const form = new FormData();
    const file = new File(asset.uri);
    form.append('file', file, asset.fileName || file.name);
    return form;
  }
};

function createConnectionClient({ url, scope = '' }) {
  const scoped = (key) => scope ? scope + '.' + key : key;
  const secureStore = {
    getItemAsync: (key) => SecureStore.getItemAsync(scoped(key)),
    setItemAsync: (key, value, options) => SecureStore.setItemAsync(scoped(key), value, options),
    deleteItemAsync: (key) => SecureStore.deleteItemAsync(scoped(key)),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  };
  const asyncStorage = {
    getItem: (key) => AsyncStorage.getItem(scoped(key)),
    setItem: (key, value) => AsyncStorage.setItem(scoped(key), value),
    removeItem: (key) => AsyncStorage.removeItem(scoped(key))
  };
  const client = createMobileSessionClient({
    apiUrl: url, secureStore, asyncStorage, verifyAttachmentUri: verifyLocalAttachmentUri, ...nativeUpload
  });
  return { client, secureStore };
}

function normalizeServer(address) {
  try {
    const url = new URL(address.trim());
    const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!url.hostname || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash || url.href.length > 300) throw new Error();
    return url.href.replace(/\/$/, '');
  } catch {
    throw new Error('Enter an HTTPS server address.');
  }
}

let profiles;
let sessionClient;
let connectionStore;
let connectionReady;

function useProfile(profile) {
  const { client, secureStore } = createConnectionClient(profile);
  API_URL = profile.url;
  sessionClient = client;
  connectionStore = secureStore;
}

function initializeConnection() {
  connectionReady ||= AsyncStorage.getItem(CONNECTIONS_KEY).then((raw) => {
    const saved = raw ? JSON.parse(raw) : null;
    profiles = Array.isArray(saved?.profiles) ? saved.profiles.filter((profile) =>
      typeof profile.url === 'string' && /^server-[0-9a-z]+$/.test(profile.scope || '') &&
      normalizeServer(profile.url) === profile.url
    ) : [];
    const profile = profiles.find(({ scope }) => scope === saved?.active) || { url: DEFAULT_API_URL };
    useProfile(profile);
  }).catch(() => {
    profiles = [];
    useProfile({ url: DEFAULT_API_URL });
  });
  return connectionReady;
}

export async function saveServerConnection(address) {
  await initializeConnection();
  if (sessionClient.getToken()) throw new Error('Sign out before changing the server.');
  const url = normalizeServer(address);
  let health;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url + '/health', { redirect: 'error', signal: controller.signal });
    if (response.ok) health = await response.json();
  } catch {
    throw new Error('Could not reach the AquaOps server.');
  } finally {
    clearTimeout(timeout);
  }
  if (health?.status !== 'ok' || health.storage !== 'sqlite' || (health.apiVersion ?? 1) !== 1 || !Number.isInteger(health.schemaVersion) || health.schemaVersion < 20) {
    throw new Error('This AquaOps server is incompatible.');
  }
  let profile = profiles.find((item) => item.url === url);
  if (!profile && url === DEFAULT_API_URL) profile = { url, scope: '' };
  if (!profile) {
    profile = { url, scope: 'server-' + Date.now().toString(36) + Math.random().toString(36).slice(2) };
    const nextProfiles = [...profiles, profile];
    await AsyncStorage.setItem(CONNECTIONS_KEY, JSON.stringify({ active: profile.scope, profiles: nextProfiles }));
    profiles = nextProfiles;
  } else {
    await AsyncStorage.setItem(CONNECTIONS_KEY, JSON.stringify({ active: profile.scope, profiles }));
  }
  useProfile(profile);
}

export const restoreSession = async () => {
  await initializeConnection();
  return sessionClient.restoreSession();
};
export const signIn = (email, password) => sessionClient.signIn(email, password);
export const signOut = (options) => sessionClient.signOut(options);
export const getUnsyncedWorkSummary = () => sessionClient.getUnsyncedWorkSummary();
export const readOperationsCache = () => sessionClient.readOperationsCache();
export const writeOperationsCache = (snapshot) => sessionClient.writeOperationsCache(snapshot);

export const lookupOrganization = (slug) => sessionClient.request(
  `/api/organizations/${encodeURIComponent(String(slug || '').trim().toLowerCase())}`
);

export async function registerResident(details) {
  await sessionClient.request('/api/auth/register', { method: 'POST', body: JSON.stringify(details) });
  return signIn(details.email, details.password);
}

export const changePassword = (currentPassword, newPassword) => sessionClient.request('/api/auth/change-password', {
  method: 'POST', body: JSON.stringify({ currentPassword, newPassword })
});

export const getWorkOrders = () => sessionClient.request('/api/work-orders');
export const getReportCategories = () => sessionClient.request('/api/categories');
export const getOutages = () => sessionClient.request('/api/outages');
export const findOutageForAddress = (address) => sessionClient.request(`/api/outages/for-address?address=${encodeURIComponent(address)}`);
export const logOutageEnquiry = (outageId, payload) => sessionClient.request(
  `/api/outages/${encodeURIComponent(outageId)}/enquiries`,
  { method: 'POST', body: JSON.stringify(payload) }
);
export const getWorkspaceSettings = () => sessionClient.request('/api/workspace-settings');
export const updatePreferredLanguage = (preferredLanguage) => sessionClient.request('/api/auth/preferences', {
  method: 'PATCH', body: JSON.stringify({ preferredLanguage })
});

export const createWorkOrder = (payload, idempotencyKey = '') => {
  const key = idempotencyKey || payload.clientRequestId || payload.reference;
  return sessionClient.request('/api/work-orders', {
    method: 'POST',
    body: JSON.stringify({ ...payload, clientRequestId: payload.clientRequestId || key }),
    headers: key ? { 'Idempotency-Key': key } : {}
  });
};

export const updateWorkOrder = (id, payload) => sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}`, {
  method: 'PATCH',
  body: JSON.stringify(payload)
});

export async function getWorkOrderChecklist(id) {
  try {
    const items = await sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/checklist`);
    void writeOperationsCache({ checklists: { [id]: items } });
    return items;
  } catch (error) {
    if (!error.isNetworkError) throw error;
    return (await readOperationsCache())?.checklists?.[id] || [];
  }
}

export const toggleWorkOrderChecklist = (workOrderId, itemId, completed, expectedRevision) => sessionClient.request(
  `/api/work-orders/${encodeURIComponent(workOrderId)}/checklist/${encodeURIComponent(itemId)}`,
  { method: 'PATCH', body: JSON.stringify({ completed: Boolean(completed), expectedRevision }) }
);

export const getMessages = (id) => sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/messages`);

export const sendMessage = (id, body, visibility = 'shared', idempotencyKey = '') => sessionClient.request(
  `/api/work-orders/${encodeURIComponent(id)}/messages`,
  {
    method: 'POST',
    body: JSON.stringify({ body, visibility }),
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  }
);

export const markMessagesRead = (id) => sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/messages/read`, { method: 'POST' });
export const getWorkOrderAttachments = (id) => sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/attachments`);

export const attachmentImageSource = (id) => {
  const tok = sessionClient.getToken();
  return {
    uri: `${API_URL}/api/attachments/${encodeURIComponent(id)}/content`,
    headers: tok ? { Authorization: `Bearer ${tok}` } : {}
  };
};

export const uploadWorkOrderAttachment = (id, asset, idempotencyKey = '') =>
  sessionClient.uploadAttachment(id, asset, idempotencyKey);

export const queueOfflineReport = (payload, attachment = null) => sessionClient.getQueueManager().enqueueReport(payload, attachment);
export const flushOfflineReports = (options) => sessionClient.getQueueManager().flushReports(options);
export const getOfflineReportSummary = () => sessionClient.getQueueManager().getReportSummary();
export const retryFailedOfflineReport = (itemId, overrides) => sessionClient.getQueueManager().retryFailedReport(itemId, overrides);
export const discardFailedOfflineReport = (itemId) => sessionClient.getQueueManager().discardFailedReport(itemId);

export async function queueOfflineCrewUpdate(entry) {
  const { summary } = await sessionClient.getQueueManager().enqueueCrewUpdate(entry);
  return summary;
}
export const flushOfflineCrewUpdates = (options) => sessionClient.getQueueManager().flushCrewUpdates(options);
export const getOfflineCrewSummary = () => sessionClient.getQueueManager().getCrewSummary();
export async function getOfflineCrewQueueCount() {
  const summary = await sessionClient.getQueueManager().getCrewSummary();
  return summary.totalCount;
}
export const retryOfflineConflict = (conflictId, overrides) => sessionClient.getQueueManager().retryConflict(conflictId, overrides);
export const discardOfflineConflict = (conflictId) => sessionClient.getQueueManager().discardConflict(conflictId);
export const retryFailedCrewOp = (itemId, overrides) => sessionClient.getQueueManager().retryFailedCrewOperation(itemId, overrides);
export const discardFailedCrewOp = (itemId) => sessionClient.getQueueManager().discardFailedCrewOperation(itemId);
export const inspectCorruptedOfflineQueue = (queueType) => sessionClient.getQueueManager().inspectCorruptedStorage(queueType);
export const resetCorruptedOfflineQueue = (queueType, options) => sessionClient.getQueueManager().resetCorruptedQueue(queueType, options);
export const resumeOfflineSyncAfterAuth = () => sessionClient.getQueueManager().resumeAfterAuth();

export const getSupportThreads = () => sessionClient.request('/api/support/threads');
export const createSupportThread = () => sessionClient.request('/api/support/threads', { method: 'POST' });
export const getSupportMessages = (id) => sessionClient.request(`/api/support/threads/${encodeURIComponent(id)}/messages`);
export const sendSupportMessage = (id, body) => sessionClient.request(`/api/support/threads/${encodeURIComponent(id)}/messages`, {
  method: 'POST', body: JSON.stringify({ body })
});
export const markSupportMessagesRead = (id) => sessionClient.request(`/api/support/threads/${encodeURIComponent(id)}/messages/read`, { method: 'POST' });
export const getNotifications = () => sessionClient.request('/api/notifications');
export const markNotificationRead = (id) => sessionClient.request(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
export const markAllNotificationsRead = () => sessionClient.request('/api/notifications/read-all', { method: 'POST' });
export const getNotificationPreferences = () => sessionClient.request('/api/notification-preferences');
export const saveNotificationPreferences = (preferences) => sessionClient.request('/api/notification-preferences', {
  method: 'PUT', body: JSON.stringify(preferences)
});
export async function registerPushSubscription(pushToken, platform) {
  const result = await sessionClient.request('/api/push-subscriptions', {
    method: 'PUT', body: JSON.stringify({ pushToken, platform })
  });
  await connectionStore.setItemAsync(PUSH_TOKEN_KEY, pushToken, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  });
  return result;
}
export async function shareOperationalLocation(location, accuracy) {
  await initializeConnection();
  const client = sessionClient;
  let tok = client.getToken();
  if (!tok) tok = (await connectionStore.getItemAsync(TOKEN_KEY)) || '';
  if (!tok) throw new Error('No active mobile session.');
  return client.request('/api/operations/location', {
    method: 'PUT',
    body: JSON.stringify({ location, accuracy }),
    headers: { Authorization: `Bearer ${tok}` }
  });
}
export const stopSharingOperationalLocation = () => sessionClient.request('/api/operations/location', { method: 'DELETE' });
