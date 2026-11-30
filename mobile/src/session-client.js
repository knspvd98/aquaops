const { createOfflineQueueManager } = require('./offline-queue');

const TOKEN_KEY = 'aquaops.mobile.session';
const PROFILE_KEY = 'aquaops.mobile.profile';
const PUSH_TOKEN_KEY = 'aquaops.mobile.push-token';
const LEGACY_REPORT_KEY = 'aquaops.mobile.report-outbox';
const LEGACY_CREW_KEY = 'aquaops.mobile.crew-outbox';
const CACHE_PREFIX = 'aquaops.mobile.operations.v1.';
const CACHE_HOURS = 24;
const CACHE_CHUNKS = 120;

function sanitizeScopePart(value) {
  return String(value || '').trim().replace(/[^A-Za-z0-9._-]/g, '_');
}

function scopeIdForProfile(profile) {
  const orgId = sanitizeScopePart(profile?.organization?.id || profile?.organizationId || '');
  const userId = sanitizeScopePart(profile?.id || '');
  if (!orgId || !userId) return '';
  return `${orgId}.${userId}`;
}

function createMobileSessionClient({
  apiUrl,
  secureStore,
  asyncStorage,
  fetchImpl = (...args) => fetch(...args),
  uploadFetchImpl = fetchImpl,
  makeAttachmentBody = (asset) => {
    const form = new FormData();
    form.append('file', {
      uri: asset.uri,
      name: asset.fileName || `report-${Date.now()}.jpg`,
      type: asset.mimeType || 'image/jpeg'
    });
    return form;
  },
  verifyAttachmentUri = null,
  queueOptions = {}
}) {
  const baseUrl = String(apiUrl || 'http://127.0.0.1:8787').replace(/\/$/, '');
  let activeToken = '';
  let activeProfile = null;
  let activeScopeId = '';
  let authGeneration = 0;
  let activeQueueManager = null;
  let cacheWrites = Promise.resolve();

  async function readCachedProfile() {
    try {
      const raw = await secureStore.getItemAsync(PROFILE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function writeCachedProfile(profile) {
    try {
      if (!profile) {
        await secureStore.deleteItemAsync(PROFILE_KEY);
        return;
      }
      await secureStore.setItemAsync(PROFILE_KEY, JSON.stringify(profile), {
        keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
      });
    } catch {
      // Ignore unsupported SecureStore options
    }
  }

  async function cacheManifest(key) {
    const raw = await secureStore.getItemAsync(key);
    const entry = raw ? JSON.parse(raw) : null;
    return entry && /^[a-z0-9]+$/.test(entry.generation) && Number.isInteger(entry.count) &&
      entry.count > 0 && entry.count <= CACHE_CHUNKS ? entry : null;
  }

  async function removeCacheChunks(key, manifest) {
    if (!manifest) return;
    await Promise.all(Array.from({ length: manifest.count }, (_, i) =>
      secureStore.deleteItemAsync(`${key}.${manifest.generation}.${i}`).catch(() => {})));
  }

  function cacheKey() {
    return activeScopeId ? CACHE_PREFIX + activeScopeId : '';
  }

  async function readCache(key) {
    try {
      if (!key) return null;
      const entry = await cacheManifest(key);
      if (!entry || Date.now() - entry.savedAt > CACHE_HOURS * 3_600_000 || entry.baseUrl !== baseUrl) return null;
      const chunks = await Promise.all(Array.from({ length: entry.count }, (_, i) =>
        secureStore.getItemAsync(`${key}.${entry.generation}.${i}`)));
      return chunks.every((chunk) => typeof chunk === 'string') ? JSON.parse(chunks.join('')) : null;
    } catch {
      return null;
    }
  }

  function writeOperationsCache(update) {
    const key = cacheKey();
    const version = authGeneration;
    if (!key || !activeToken) return Promise.resolve();
    cacheWrites = cacheWrites.then(async () => {
      if (version !== authGeneration) return;
      const before = await cacheManifest(key);
      const existing = await readCache(key);
      const data = { ...existing, ...update };
      if (update.checklists) {
        const checklists = { ...existing?.checklists, ...update.checklists };
        data.checklists = Object.fromEntries(Object.entries(checklists).slice(-20));
      }
      const characters = Array.from(JSON.stringify(data));
      const count = Math.ceil(characters.length / 500);
      if (count > CACHE_CHUNKS) return;
      const generation = Date.now().toString(36) + Math.random().toString(36).slice(2);
      const entry = { count, generation, savedAt: Date.now(), baseUrl };
      const access = { keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
      try {
        await Promise.all(Array.from({ length: count }, (_, i) => secureStore.setItemAsync(
          `${key}.${generation}.${i}`, characters.slice(i * 500, (i + 1) * 500).join(''), access
        )));
        if (version !== authGeneration) {
          await removeCacheChunks(key, entry);
          return;
        }
        await secureStore.setItemAsync(key, JSON.stringify(entry), access);
        await removeCacheChunks(key, before);
      } catch {
        await removeCacheChunks(key, entry);
      }
    }).catch(() => {});
    return cacheWrites;
  }

  async function readOperationsCache() {
    const version = authGeneration;
    const data = await readCache(cacheKey());
    return version === authGeneration ? data : null;
  }

  async function clearOperationsCache(key) {
    if (!key) return;
    await cacheWrites;
    try {
      await removeCacheChunks(key, await cacheManifest(key));
      await secureStore.deleteItemAsync(key);
    } catch { /* secure storage may be temporarily unavailable */ }
  }

  async function rawRequest(path, options = {}, pinnedToken = null, pinnedAuthGen = null) {
    if (pinnedAuthGen !== null && pinnedAuthGen !== authGeneration) {
      const err = new Error('Authentication session changed before request could be sent.');
      err.code = 'AUTH_BOUNDARY_CROSSED';
      throw err;
    }
    const bearer = pinnedToken !== null ? pinnedToken : activeToken;
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    let response;
    try {
      const send = isFormData ? uploadFetchImpl : fetchImpl;
      response = await send(`${baseUrl}${path}`, {
        ...options,
        headers: {
          ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...options.headers
        }
      });
    } catch (networkErr) {
      const err = new Error(networkErr?.message || 'Network request failed.');
      err.status = 0;
      err.isNetworkError = true;
      throw err;
    }
    if (pinnedAuthGen !== null && pinnedAuthGen !== authGeneration) {
      const err = new Error('Authentication session changed while request was in flight.');
      err.code = 'AUTH_BOUNDARY_CROSSED';
      throw err;
    }
    const payload = await response.json().catch(() => ({}));
    if (pinnedAuthGen !== null && pinnedAuthGen !== authGeneration) {
      const err = new Error('Authentication session changed while reading the response.');
      err.code = 'AUTH_BOUNDARY_CROSSED';
      throw err;
    }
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

  function uploadAttachment(id, asset, key, pinnedToken = activeToken, pinnedGen = authGeneration) {
    return rawRequest(`/api/work-orders/${encodeURIComponent(id)}/attachments`, {
      method: 'POST',
      body: makeAttachmentBody(asset),
      headers: key ? { 'Idempotency-Key': key } : {}
    }, pinnedToken, pinnedGen);
  }

  function makeScopedKeys(scopeId) {
    return {
      reportKey: `${LEGACY_REPORT_KEY}.${scopeId}`,
      crewKey: `${LEGACY_CREW_KEY}.${scopeId}`
    };
  }

  async function migrateLegacyKeysIfNeeded(scopeId) {
    if (!scopeId) return;
    const { reportKey, crewKey } = makeScopedKeys(scopeId);
    for (const [legacyKey, scopedKey] of [[LEGACY_REPORT_KEY, reportKey], [LEGACY_CREW_KEY, crewKey]]) {
      const legacyRaw = await asyncStorage.getItem(legacyKey).catch(() => null);
      if (legacyRaw) {
        const scopedRaw = await asyncStorage.getItem(scopedKey).catch(() => null);
        if (!scopedRaw) {
          await asyncStorage.setItem(scopedKey, legacyRaw).catch(() => {});
        }
        await asyncStorage.removeItem(legacyKey).catch(() => {});
      }
    }
  }

  function bindQueueManagerForScope(scopeId, pinnedToken, pinnedGen) {
    if (!scopeId) {
      activeQueueManager = null;
      return null;
    }
    const { reportKey, crewKey } = makeScopedKeys(scopeId);
    const guard = () => pinnedGen === authGeneration && activeScopeId === scopeId;
    activeQueueManager = createOfflineQueueManager({
      storage: asyncStorage,
      reportKey,
      crewKey,
      verifyAttachmentUri,
      assertAuthContext: guard,
      ...queueOptions,
      transport: {
        createWorkOrder: (payload, key) => {
          const idemp = key || payload.clientRequestId || payload.reference;
          return rawRequest('/api/work-orders', {
            method: 'POST',
            body: JSON.stringify({ ...payload, clientRequestId: payload.clientRequestId || idemp }),
            headers: idemp ? { 'Idempotency-Key': idemp } : {}
          }, pinnedToken, pinnedGen);
        },
        uploadWorkOrderAttachment: (id, asset, key) => uploadAttachment(id, asset, key, pinnedToken, pinnedGen),
        updateWorkOrder: (id, payload) => rawRequest(`/api/work-orders/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        }, pinnedToken, pinnedGen),
        toggleWorkOrderChecklist: (woId, itemId, completed, expectedRevision) => rawRequest(
          `/api/work-orders/${encodeURIComponent(woId)}/checklist/${encodeURIComponent(itemId)}`,
          { method: 'PATCH', body: JSON.stringify({ completed: Boolean(completed), expectedRevision }) },
          pinnedToken,
          pinnedGen
        ),
        sendMessage: (id, body, visibility = 'shared', key = '') => rawRequest(
          `/api/work-orders/${encodeURIComponent(id)}/messages`,
          {
            method: 'POST',
            body: JSON.stringify({ body, visibility }),
            headers: key ? { 'Idempotency-Key': key } : {}
          },
          pinnedToken,
          pinnedGen
        )
      }
    });
    return activeQueueManager;
  }

  function requireQueueManager() {
    if (!activeQueueManager) {
      throw new Error('No authenticated user queue is active.');
    }
    return activeQueueManager;
  }

  async function getUnsyncedWorkSummary() {
    if (!activeQueueManager) {
      return { pendingCount: 0, failedCount: 0, conflictCount: 0, totalCount: 0, storageCorrupted: false };
    }
    const [r, c] = await Promise.all([
      activeQueueManager.getReportSummary(),
      activeQueueManager.getCrewSummary()
    ]);
    return {
      pendingCount: r.pendingCount + c.pendingCount,
      failedCount: r.failedCount + c.failedCount,
      conflictCount: r.conflictCount + c.conflictCount,
      totalCount: r.totalCount + c.totalCount,
      storageCorrupted: Boolean(r.storageCorrupted || c.storageCorrupted)
    };
  }

  async function restoreSession() {
    activeToken = (await secureStore.getItemAsync(TOKEN_KEY)) || '';
    const cached = await readCachedProfile();
    const cachedScope = scopeIdForProfile(cached);
    if (!activeToken) {
      if (cached && cachedScope) {
        authGeneration += 1;
        activeProfile = cached;
        activeScopeId = cachedScope;
        await migrateLegacyKeysIfNeeded(cachedScope);
        bindQueueManagerForScope(cachedScope, '', authGeneration);
        const unsynced = await getUnsyncedWorkSummary();
        if (unsynced.totalCount > 0 || unsynced.storageCorrupted) {
          return { ...cached, sessionExpired: true };
        }
      }
      return null;
    }
    try {
      const { user, organization } = await rawRequest('/api/auth/me');
      const profile = { ...user, organization, sessionExpired: false };
      const scopeId = scopeIdForProfile(profile);
      authGeneration += 1;
      activeProfile = profile;
      activeScopeId = scopeId;
      await migrateLegacyKeysIfNeeded(scopeId);
      bindQueueManagerForScope(scopeId, activeToken, authGeneration);
      await writeCachedProfile(profile);
      return profile;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) {
        // Suspend sync without destroying the user's isolated offline queue
        authGeneration += 1;
        activeToken = '';
        await clearOperationsCache(cachedScope ? CACHE_PREFIX + cachedScope : '');
        await secureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
        if (cached && cachedScope) {
          activeProfile = cached;
          activeScopeId = cachedScope;
          bindQueueManagerForScope(cachedScope, '', authGeneration);
          return { ...cached, sessionExpired: true };
        }
        return null;
      }
      if (cached && cachedScope) {
        authGeneration += 1;
        activeProfile = cached;
        activeScopeId = cachedScope;
        await migrateLegacyKeysIfNeeded(cachedScope);
        bindQueueManagerForScope(cachedScope, activeToken, authGeneration);
        return { ...cached, offlineBoot: true, sessionExpired: false };
      }
      return null;
    }
  }

  async function signIn(email, password) {
    // Advance authGeneration BEFORE switching so any in-flight flush from a previous session aborts safely
    const previousManager = activeQueueManager;
    const previousKey = cacheKey();
    const payload = await rawRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    }, '');
    authGeneration += 1;
    const nextGen = authGeneration;
    if (previousManager) {
      await previousManager.waitForIdle().catch(() => {});
    }
    activeToken = payload.token;
    await secureStore.setItemAsync(TOKEN_KEY, activeToken, {
      keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    });
    const nextProfile = { ...payload.user, organization: payload.organization, sessionExpired: false };
    const nextScope = scopeIdForProfile(nextProfile);
    if (previousKey && previousKey !== CACHE_PREFIX + nextScope) await clearOperationsCache(previousKey);
    activeProfile = nextProfile;
    activeScopeId = nextScope;
    // Per-user isolated queues: switching accounts NEVER destroys the previous user's unsynced work and NEVER leaks it to the new user
    await migrateLegacyKeysIfNeeded(nextScope);
    bindQueueManagerForScope(nextScope, activeToken, nextGen);
    await activeQueueManager.resumeAfterAuth();
    await writeCachedProfile(nextProfile);
    return nextProfile;
  }

  async function signOut({ unsyncedPolicy = 'preserve' } = {}) {
    // Supported policies:
    // - 'preserve' (default): revoke session & sign out, keeping this user's isolated queue safe for their next sign-in
    // - 'require_confirmation': throw UNSYNCED_WORK_EXISTS if any unsynced work/conflicts/corrupted storage exists
    // - 'discard_confirmed': explicitly confirmed discard of ONLY this user's isolated local queue
    const unsynced = await getUnsyncedWorkSummary();
    if (unsyncedPolicy === 'require_confirmation' && (unsynced.totalCount > 0 || unsynced.storageCorrupted)) {
      const err = new Error(
        `You have ${unsynced.totalCount} unsynchronized item${unsynced.totalCount === 1 ? '' : 's'} on this device. Choose to preserve them for your next sign-in or confirm discard.`
      );
      err.code = 'UNSYNCED_WORK_EXISTS';
      err.unsynced = unsynced;
      throw err;
    }

    const managerToDrain = activeQueueManager;
    const previousKey = cacheKey();
    const tokenToRevoke = activeToken;
    // Immediately invalidate auth boundary so no in-flight flush can send or persist across logout
    authGeneration += 1;
    activeToken = '';
    activeProfile = null;
    activeScopeId = '';
    activeQueueManager = null;

    await clearOperationsCache(previousKey);
    if (managerToDrain) {
      await managerToDrain.waitForIdle().catch(() => {});
      if (unsyncedPolicy === 'discard_confirmed') {
        await managerToDrain.purgeAll().catch(() => {});
      }
    }

    if (tokenToRevoke) {
      const pushToken = await secureStore.getItemAsync(PUSH_TOKEN_KEY).catch(() => null);
      if (pushToken) {
        await rawRequest('/api/push-subscriptions', {
          method: 'DELETE', body: JSON.stringify({ pushToken })
        }, tokenToRevoke).catch(() => {});
      }
      await rawRequest('/api/auth/logout', { method: 'POST' }, tokenToRevoke).catch(() => {});
    }
    await secureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
    await secureStore.deleteItemAsync(PUSH_TOKEN_KEY).catch(() => {});
    await secureStore.deleteItemAsync(PROFILE_KEY).catch(() => {});
    return { signedOut: true, preservedUnsyncedCount: unsyncedPolicy === 'discard_confirmed' ? 0 : unsynced.totalCount };
  }

  return {
    request: (path, options) => rawRequest(path, options, activeToken, authGeneration),
    uploadAttachment,
    getToken: () => activeToken,
    getActiveProfile: () => activeProfile,
    getActiveScopeId: () => activeScopeId,
    getQueueManager: requireQueueManager,
    getUnsyncedWorkSummary,
    readOperationsCache,
    writeOperationsCache,
    restoreSession,
    signIn,
    signOut
  };
}

module.exports = {
  scopeIdForProfile,
  createMobileSessionClient
};
