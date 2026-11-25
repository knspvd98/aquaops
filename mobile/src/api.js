import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createOfflineQueueManager } from './offline-queue';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_KEY = 'aquaops.mobile.session';
const PROFILE_KEY = 'aquaops.mobile.profile';
const PUSH_TOKEN_KEY = 'aquaops.mobile.push-token';
const REPORT_OUTBOX_KEY = 'aquaops.mobile.report-outbox';
const CREW_OUTBOX_KEY = 'aquaops.mobile.crew-outbox';

let token = '';

async function readCachedProfile() {
  try {
    const raw = await SecureStore.getItemAsync(PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeCachedProfile(profile) {
  try {
    if (!profile) {
      await SecureStore.deleteItemAsync(PROFILE_KEY);
      return;
    }
    await SecureStore.setItemAsync(PROFILE_KEY, JSON.stringify(profile), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    });
  } catch {
    // Ignore SecureStore write errors on unsupported platforms
  }
}

export async function restoreSession() {
  token = (await SecureStore.getItemAsync(TOKEN_KEY)) || '';
  const cached = await readCachedProfile();
  if (!token) {
    if (cached) {
      const [rSum, cSum] = await Promise.all([queueManager.getReportSummary(), queueManager.getCrewSummary()]);
      if (rSum.totalCount > 0 || cSum.totalCount > 0 || rSum.authSuspended || cSum.authSuspended) {
        return { ...cached, sessionExpired: true };
      }
    }
    return null;
  }
  try {
    const { user, organization } = await request('/api/auth/me');
    const profile = { ...user, organization, sessionExpired: false };
    await writeCachedProfile(profile);
    return profile;
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      // Suspend sync and clear expired token WITHOUT destroying unsynchronized offline queues
      token = '';
      await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
      if (cached) return { ...cached, sessionExpired: true };
      return null;
    }
    // Offline or transient 5xx on startup: preserve cached session & offline queues
    if (cached) return { ...cached, offlineBoot: true, sessionExpired: false };
    return null;
  }
}

async function request(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers
      }
    });
  } catch (networkErr) {
    const err = new Error(networkErr?.message || 'Network request failed.');
    err.status = 0;
    err.isNetworkError = true;
    throw err;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(payload.error || `Request failed (${response.status}).`);
    err.status = response.status;
    err.code = payload.code || '';
    err.current = payload.current || null;
    err.checklist = payload.checklist || null;
    err.retryAfter = response.headers?.get?.('Retry-After') || payload.retryAfter || null;
    throw err;
  }
  return payload;
}

export const lookupOrganization = (slug) => request(`/api/organizations/${encodeURIComponent(String(slug || '').trim().toLowerCase())}`);

export async function signIn(email, password) {
  const previousProfile = await readCachedProfile();
  const payload = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  token = payload.token;
  await SecureStore.setItemAsync(TOKEN_KEY, token, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  });
  const nextProfile = { ...payload.user, organization: payload.organization, sessionExpired: false };
  // If switching to a different account or tenant, purge previous user's local queues to prevent cross-account leaks
  if (previousProfile && (previousProfile.id !== nextProfile.id || previousProfile.organization?.id !== nextProfile.organization?.id)) {
    await queueManager.purgeAll();
  } else {
    await queueManager.resumeAfterAuth();
  }
  await writeCachedProfile(nextProfile);
  return nextProfile;
}

export async function registerResident(details) {
  await request('/api/auth/register', { method: 'POST', body: JSON.stringify(details) });
  return signIn(details.email, details.password);
}

export async function signOut() {
  if (token) {
    const pushToken = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
    if (pushToken) {
      await request('/api/push-subscriptions', {
        method: 'DELETE', body: JSON.stringify({ pushToken })
      }).catch(() => {});
    }
    await request('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  token = '';
  await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
  await SecureStore.deleteItemAsync(PUSH_TOKEN_KEY).catch(() => {});
  await SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => {});
  // Purge local offline queues on explicit sign-out so PII and pending mutations never leak across accounts/tenants
  await queueManager.purgeAll().catch(() => {});
}

export const changePassword = (currentPassword, newPassword) => request('/api/auth/change-password', {
  method: 'POST', body: JSON.stringify({ currentPassword, newPassword })
});

export const getWorkOrders = () => request('/api/work-orders');
export const getOutages = () => request('/api/outages');
export const getWorkspaceSettings = () => request('/api/workspace-settings');

export const createWorkOrder = (payload, idempotencyKey = '') => {
  const key = idempotencyKey || payload.clientRequestId || payload.reference;
  return request('/api/work-orders', {
    method: 'POST',
    body: JSON.stringify({ ...payload, clientRequestId: payload.clientRequestId || key }),
    headers: key ? { 'Idempotency-Key': key } : {}
  });
};

export const updateWorkOrder = (id, payload) => request(`/api/work-orders/${encodeURIComponent(id)}`, {
  method: 'PATCH',
  body: JSON.stringify(payload)
});

export const getWorkOrderChecklist = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/checklist`);

export const toggleWorkOrderChecklist = (workOrderId, itemId, completed, expectedRevision) => request(
  `/api/work-orders/${encodeURIComponent(workOrderId)}/checklist/${encodeURIComponent(itemId)}`,
  { method: 'PATCH', body: JSON.stringify({ completed: Boolean(completed), expectedRevision }) }
);

export const getMessages = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/messages`);

export const sendMessage = (id, body, visibility = 'shared', idempotencyKey = '') => request(`/api/work-orders/${encodeURIComponent(id)}/messages`, {
  method: 'POST',
  body: JSON.stringify({ body, visibility }),
  headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
});

export const markMessagesRead = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/messages/read`, { method: 'POST' });
export const getWorkOrderAttachments = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/attachments`);

export const attachmentImageSource = (id) => ({
  uri: `${API_URL}/api/attachments/${encodeURIComponent(id)}/content`,
  headers: token ? { Authorization: `Bearer ${token}` } : {}
});

export const uploadWorkOrderAttachment = (id, asset, idempotencyKey = '') => {
  const form = new FormData();
  form.append('file', {
    uri: asset.uri,
    name: asset.fileName || `report-${Date.now()}.jpg`,
    type: asset.mimeType || 'image/jpeg'
  });
  return request(`/api/work-orders/${encodeURIComponent(id)}/attachments`, {
    method: 'POST',
    body: form,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  });
};

async function verifyLocalAttachmentUri(uri) {
  if (!uri) return false;
  try {
    const res = await fetch(uri);
    return res.ok || res.status === 0;
  } catch {
    return false;
  }
}

const queueManager = createOfflineQueueManager({
  storage: AsyncStorage,
  reportKey: REPORT_OUTBOX_KEY,
  crewKey: CREW_OUTBOX_KEY,
  verifyAttachmentUri: verifyLocalAttachmentUri,
  transport: {
    createWorkOrder,
    uploadWorkOrderAttachment,
    updateWorkOrder,
    toggleWorkOrderChecklist,
    sendMessage
  }
});

export const queueOfflineReport = (payload, attachment = null) => queueManager.enqueueReport(payload, attachment);
export const flushOfflineReports = (options) => queueManager.flushReports(options);
export const getOfflineReportSummary = () => queueManager.getReportSummary();
export const retryFailedOfflineReport = (itemId, overrides) => queueManager.retryFailedReport(itemId, overrides);
export const discardFailedOfflineReport = (itemId) => queueManager.discardFailedReport(itemId);

export async function queueOfflineCrewUpdate(entry) {
  const { summary } = await queueManager.enqueueCrewUpdate(entry);
  return summary;
}
export const flushOfflineCrewUpdates = (options) => queueManager.flushCrewUpdates(options);
export const getOfflineCrewSummary = () => queueManager.getCrewSummary();
export async function getOfflineCrewQueueCount() {
  const summary = await queueManager.getCrewSummary();
  return summary.totalCount;
}
export const retryOfflineConflict = (conflictId, overrides) => queueManager.retryConflict(conflictId, overrides);
export const discardOfflineConflict = (conflictId) => queueManager.discardConflict(conflictId);
export const retryFailedCrewOp = (itemId, overrides) => queueManager.retryFailedCrewOperation(itemId, overrides);
export const discardFailedCrewOp = (itemId) => queueManager.discardFailedCrewOperation(itemId);
export const resumeOfflineSyncAfterAuth = () => queueManager.resumeAfterAuth();

export const getSupportThreads = () => request('/api/support/threads');
export const createSupportThread = () => request('/api/support/threads', { method: 'POST' });
export const getSupportMessages = (id) => request(`/api/support/threads/${encodeURIComponent(id)}/messages`);
export const sendSupportMessage = (id, body) => request(`/api/support/threads/${encodeURIComponent(id)}/messages`, {
  method: 'POST', body: JSON.stringify({ body })
});
export const markSupportMessagesRead = (id) => request(`/api/support/threads/${encodeURIComponent(id)}/messages/read`, { method: 'POST' });
export const getNotifications = () => request('/api/notifications');
export const markNotificationRead = (id) => request(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
export const markAllNotificationsRead = () => request('/api/notifications/read-all', { method: 'POST' });
export const getNotificationPreferences = () => request('/api/notification-preferences');
export const saveNotificationPreferences = (preferences) => request('/api/notification-preferences', {
  method: 'PUT', body: JSON.stringify(preferences)
});
export async function registerPushSubscription(pushToken, platform) {
  const result = await request('/api/push-subscriptions', {
    method: 'PUT', body: JSON.stringify({ pushToken, platform })
  });
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, pushToken, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  });
  return result;
}
export async function shareOperationalLocation(location, accuracy) {
  if (!token) token = (await SecureStore.getItemAsync(TOKEN_KEY)) || '';
  if (!token) throw new Error('No active mobile session.');
  return request('/api/operations/location', {
    method: 'PUT', body: JSON.stringify({ location, accuracy })
  });
}
export const stopSharingOperationalLocation = () => request('/api/operations/location', { method: 'DELETE' });
