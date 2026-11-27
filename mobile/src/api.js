import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMobileSessionClient } from './session-client';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_KEY = 'aquaops.mobile.session';
const PUSH_TOKEN_KEY = 'aquaops.mobile.push-token';

async function verifyLocalAttachmentUri(uri) {
  if (!uri) return false;
  try {
    const res = await fetch(uri);
    return res.ok || res.status === 0;
  } catch {
    return false;
  }
}

const sessionClient = createMobileSessionClient({
  apiUrl: API_URL,
  secureStore: SecureStore,
  asyncStorage: AsyncStorage,
  verifyAttachmentUri: verifyLocalAttachmentUri
});

export const restoreSession = () => sessionClient.restoreSession();
export const signIn = (email, password) => sessionClient.signIn(email, password);
export const signOut = (options) => sessionClient.signOut(options);
export const getUnsyncedWorkSummary = () => sessionClient.getUnsyncedWorkSummary();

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
export const getOutages = () => sessionClient.request('/api/outages');
export const logOutageEnquiry = (outageId, payload) => sessionClient.request(
  `/api/outages/${encodeURIComponent(outageId)}/enquiries`,
  { method: 'POST', body: JSON.stringify(payload) }
);
export const getWorkspaceSettings = () => sessionClient.request('/api/workspace-settings');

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

export const getWorkOrderChecklist = (id) => sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/checklist`);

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

export const uploadWorkOrderAttachment = (id, asset, idempotencyKey = '') => {
  const form = new FormData();
  form.append('file', {
    uri: asset.uri,
    name: asset.fileName || `report-${Date.now()}.jpg`,
    type: asset.mimeType || 'image/jpeg'
  });
  return sessionClient.request(`/api/work-orders/${encodeURIComponent(id)}/attachments`, {
    method: 'POST',
    body: form,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  });
};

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
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, pushToken, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  });
  return result;
}
export async function shareOperationalLocation(location, accuracy) {
  let tok = sessionClient.getToken();
  if (!tok) tok = (await SecureStore.getItemAsync(TOKEN_KEY)) || '';
  if (!tok) throw new Error('No active mobile session.');
  return sessionClient.request('/api/operations/location', {
    method: 'PUT',
    body: JSON.stringify({ location, accuracy }),
    headers: { Authorization: `Bearer ${tok}` }
  });
}
export const stopSharingOperationalLocation = () => sessionClient.request('/api/operations/location', { method: 'DELETE' });
