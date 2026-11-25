import { appConfig } from './config.js';

const TOKEN_KEY = 'aquaops.session';
const STAFF_ROLES = new Set(['dispatcher', 'supervisor', 'admin']);
let sessionToken = sessionStorage.getItem(TOKEN_KEY) || '';

export function getSessionToken() {
  return sessionToken;
}

export async function apiRequest(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(`${appConfig.apiUrl}${path}`, {
    ...options,
    headers: {
      ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      ...options.headers
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

export async function observeSession(callback) {
  if (!sessionToken) {
    if (appConfig.demoMode) {
      callback({
        mode: 'demo',
        user: { id: 'demo-dispatcher', email: 'demo@aquaops.local' },
        profile: { displayName: 'Demo Dispatcher', role: 'dispatcher' },
        organization: { id: 'demo', name: appConfig.organizationName, slug: 'demo', plan: 'trial' }
      });
    } else {
      callback({ mode: 'api', user: null, profile: null });
    }
    return () => {};
  }

  try {
    const { user, organization } = await apiRequest('/api/auth/me');
    if (!STAFF_ROLES.has(user.role)) throw new Error('A staff account is required for the desktop workspace.');
    callback({ mode: 'api', user, profile: user, organization });
  } catch (error) {
    sessionToken = '';
    sessionStorage.removeItem(TOKEN_KEY);
    callback({ mode: 'api', user: null, profile: null, error });
  }
  return () => {};
}

export async function signIn(email, password) {
  const payload = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  if (!STAFF_ROLES.has(payload.user.role)) {
    sessionToken = payload.token;
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    sessionToken = '';
    throw new Error('A dispatcher, supervisor, or administrator account is required.');
  }
  sessionToken = payload.token;
  sessionStorage.setItem(TOKEN_KEY, sessionToken);
  return { ...payload.user, organization: payload.organization };
}

export async function createOrganization(details) {
  const payload = await apiRequest('/api/onboarding/organizations', {
    method: 'POST', body: JSON.stringify(details)
  });
  sessionToken = payload.token;
  sessionStorage.setItem(TOKEN_KEY, sessionToken);
  return { ...payload.user, organization: payload.organization };
}

export async function signOut() {
  if (sessionToken) {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  sessionToken = '';
  sessionStorage.removeItem(TOKEN_KEY);
}

export async function changePassword(currentPassword, newPassword) {
  await apiRequest('/api/auth/change-password', {
    method: 'POST', body: JSON.stringify({ currentPassword, newPassword })
  });
}

export async function apiFetch(path, options = {}) {
  return apiRequest(path, options);
}

export async function apiFetchBlob(path) {
  const response = await fetch(`${appConfig.apiUrl}${path}`, {
    headers: sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Request failed (${response.status}).`);
  }
  return response.blob();
}
