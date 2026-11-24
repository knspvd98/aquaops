import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_KEY = 'aquaops.mobile.session';
const PUSH_TOKEN_KEY = 'aquaops.mobile.push-token';
const REPORT_OUTBOX_KEY = 'aquaops.mobile.report-outbox';

let token = '';

export async function restoreSession() {
  token = (await SecureStore.getItemAsync(TOKEN_KEY)) || '';
  if (!token) return null;
  try {
    const { user, organization } = await request('/api/auth/me');
    return { ...user, organization };
  } catch {
    await signOut();
    return null;
  }
}

async function request(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

export async function signIn(email, password) {
  const payload = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  token = payload.token;
  await SecureStore.setItemAsync(TOKEN_KEY, token, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  });
  return { ...payload.user, organization: payload.organization };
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
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await SecureStore.deleteItemAsync(PUSH_TOKEN_KEY);
}

export const changePassword = (currentPassword, newPassword) => request('/api/auth/change-password', {
  method: 'POST', body: JSON.stringify({ currentPassword, newPassword })
});

export const getWorkOrders = () => request('/api/work-orders');
export const getOutages = () => request('/api/outages');
export const getWorkspaceSettings = () => request('/api/workspace-settings');
export const createWorkOrder = (payload) => request('/api/work-orders', {
  method: 'POST',
  body: JSON.stringify(payload),
  headers: { 'Idempotency-Key': payload.clientRequestId || payload.reference }
});
export const updateWorkOrder = (id, payload) => request(`/api/work-orders/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
export const getMessages = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/messages`);
export const sendMessage = (id, body, visibility = 'shared') => request(`/api/work-orders/${encodeURIComponent(id)}/messages`, {
  method: 'POST', body: JSON.stringify({ body, visibility })
});
export const markMessagesRead = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/messages/read`, { method: 'POST' });
export const getWorkOrderAttachments = (id) => request(`/api/work-orders/${encodeURIComponent(id)}/attachments`);
export const attachmentImageSource = (id) => ({
  uri: `${API_URL}/api/attachments/${encodeURIComponent(id)}/content`,
  headers: token ? { Authorization: `Bearer ${token}` } : {}
});
export const uploadWorkOrderAttachment = (id, asset) => {
  const form = new FormData();
  form.append('file', {
    uri: asset.uri,
    name: asset.fileName || `report-${Date.now()}.jpg`,
    type: asset.mimeType || 'image/jpeg'
  });
  return request(`/api/work-orders/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: form });
};
export async function queueOfflineReport(payload, attachment = null) {
  const pending = JSON.parse(await AsyncStorage.getItem(REPORT_OUTBOX_KEY) || '[]');
  const item = { id: `pending-${Date.now()}`, payload, attachment, queuedAt: new Date().toISOString() };
  pending.push(item);
  await AsyncStorage.setItem(REPORT_OUTBOX_KEY, JSON.stringify(pending.slice(-50)));
  return item;
}
export async function flushOfflineReports() {
  // Each item is removed only after both the report and its optional attachment
  // reach the API, preventing a weak connection from silently dropping evidence.
  const pending = JSON.parse(await AsyncStorage.getItem(REPORT_OUTBOX_KEY) || '[]');
  if (!pending.length) return { sent: 0, pending: 0, items: [] };
  const remaining = [];
  let sent = 0;
  for (const item of pending) {
    try {
      const created = await createWorkOrder(item.payload);
      if (item.attachment) await uploadWorkOrderAttachment(created.id, item.attachment);
      sent += 1;
    } catch {
      remaining.push(item);
    }
  }
  if (remaining.length) await AsyncStorage.setItem(REPORT_OUTBOX_KEY, JSON.stringify(remaining));
  else await AsyncStorage.removeItem(REPORT_OUTBOX_KEY);
  return { sent, pending: remaining.length, items: remaining };
}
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
