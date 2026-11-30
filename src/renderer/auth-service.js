import { appConfig, SESSION_DEPLOYMENT_KEY } from './config.js';
import { scopeIdFor } from './draft-core.js';

const TOKEN_KEY = 'aquaops.session';
const STAFF_ROLES = new Set(['dispatcher', 'supervisor', 'admin']);
let sessionToken = sessionStorage.getItem(TOKEN_KEY) || '';
let activeDraftScope = '';

const CONNECTION_KEY = 'aquaops.session.connection';
let connectionId = '';
let localAccessKey = '';

export function clearWorkspaceSession() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(SESSION_DEPLOYMENT_KEY);
  sessionToken = '';
  activeDraftScope = '';
}

export function configureWorkspaceConnection(connection) {
  if (!connection) return;
  connectionId = connection.kind === 'external' ? '' : connection.id;
  if (connectionId && sessionStorage.getItem(CONNECTION_KEY) !== connectionId) {
    clearWorkspaceSession();
  }
  if (connectionId) sessionStorage.setItem(CONNECTION_KEY, connectionId);
  localAccessKey = connection.key || '';
  appConfig.apiUrl = connection.url;
}

function makeDraftScope(user, organization) {
  return scopeIdFor({ user, organization, connectionId });
}

function requestHeaders() {
  return {
    ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    ...(localAccessKey ? { 'X-AquaOps-Local-Key': localAccessKey } : {})
  };
}

export function getSessionToken() {
  return sessionToken;
}

export async function apiRequest(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(`${appConfig.apiUrl}${path}`, {
    ...options,
    redirect: 'error',
    headers: {
      ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...requestHeaders(),
      ...options.headers
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(payload.error || `Request failed (${response.status}).`);
    err.status = response.status;
    err.code = payload.code || '';
    err.current = payload.current || null;
    throw err;
  }
  return payload;
}

async function clearClientSensitiveStorage({ clearLocalDrafts = false, scope = '' } = {}) {
  try {
    const toRemoveSession = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('aquaops.intake.')) toRemoveSession.push(k);
    }
    toRemoveSession.forEach((k) => sessionStorage.removeItem(k));
    if (clearLocalDrafts) {
      const prefix = scope ? `aquaops.intake.v3:${scope}:` : 'aquaops.intake.';
      const toRemoveLocal = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) toRemoveLocal.push(k);
      }
      toRemoveLocal.forEach((k) => localStorage.removeItem(k));
      if (scope && typeof window !== 'undefined' && window.desktop?.drafts?.clearScope) {
        await window.desktop.drafts.clearScope(scope).catch(() => {});
      }
    }
    sessionStorage.removeItem(SESSION_DEPLOYMENT_KEY);
  } catch { /* ignore storage restrictions */ }
}

export async function observeSession(callback) {
  if (!sessionToken) {
    if (appConfig.demoMode) {
      activeDraftScope = 'demo:demo-dispatcher';
      callback({
        mode: 'demo',
        user: { id: 'demo-dispatcher', email: 'demo@aquaops.local' },
        profile: { displayName: 'Demo Dispatcher', role: 'dispatcher' },
        organization: { id: 'demo', name: appConfig.organizationName, slug: 'demo', plan: 'trial' }
      });
    } else {
      activeDraftScope = '';
      callback({ mode: 'api', user: null, profile: null });
    }
    return () => {};
  }

  try {
    const { user, organization } = await apiRequest('/api/auth/me');
    if (!STAFF_ROLES.has(user.role)) throw new Error('A staff account is required for the desktop workspace.');
    activeDraftScope = makeDraftScope(user, organization);
    callback({ mode: 'api', user, profile: user, organization, connectionId });
  } catch (error) {
    sessionToken = '';
    sessionStorage.removeItem(TOKEN_KEY);
    // Preserve scoped restart-safe local drafts on session expiry/offline restart so unsynced intake work is not lost
    await clearClientSensitiveStorage({ clearLocalDrafts: false });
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
  sessionStorage.removeItem(SESSION_DEPLOYMENT_KEY);
  sessionToken = payload.token;
  sessionStorage.setItem(TOKEN_KEY, sessionToken);
  activeDraftScope = makeDraftScope(payload.user, payload.organization);
  return { ...payload.user, organization: payload.organization, settings: payload.settings || null };
}

export async function createOrganization(details) {
  const payload = await apiRequest('/api/onboarding/organizations', {
    method: 'POST', body: JSON.stringify(details)
  });
  sessionStorage.removeItem(SESSION_DEPLOYMENT_KEY);
  sessionToken = payload.token;
  sessionStorage.setItem(TOKEN_KEY, sessionToken);
  activeDraftScope = makeDraftScope(payload.user, payload.organization);
  return { ...payload.user, organization: payload.organization, settings: payload.settings || null };
}

export async function signOut() {
  const scopeToClear = activeDraftScope;
  if (sessionToken) {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  sessionToken = '';
  activeDraftScope = '';
  sessionStorage.removeItem(TOKEN_KEY);
  await clearClientSensitiveStorage({ clearLocalDrafts: true, scope: scopeToClear });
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
    redirect: 'error', headers: requestHeaders()
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Request failed (${response.status}).`);
  }
  return response.blob();
}
