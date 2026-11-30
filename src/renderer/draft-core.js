const DRAFT_TTL_MS = 24 * 3_600_000;
const STORAGE_PREFIX = 'aquaops.intake.v3:';

export function scopeIdFor(session) {
  const orgId = String(session?.organization?.id || 'demo').replace(/[^A-Za-z0-9._-]/g, '_');
  const userId = String(session?.user?.id || '').replace(/[^A-Za-z0-9._-]/g, '_');
  if (!userId) return '';
  const target = session?.connectionId ? session.connectionId + '.' : '';
  return `${target}${orgId}:${userId}`;
}

function browserStorageKey(scope, key = 'work-order') {
  if (!scope) return '';
  return `${STORAGE_PREFIX}${scope}:${key}`;
}

function isMeaningfulDraft(fields) {
  if (!fields || typeof fields !== 'object') return false;
  return Boolean(
    String(fields.address || '').trim() ||
    String(fields.description || '').trim() ||
    String(fields.reporterName || '').trim() ||
    String(fields.reporterPhone || '').trim()
  );
}

function defaultLocalStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function defaultDesktopDrafts() {
  try {
    return typeof window !== 'undefined' && window.desktop?.drafts ? window.desktop.drafts : null;
  } catch {
    return null;
  }
}

export function createDraftManagerCore({
  getSession,
  onStatusChange,
  hasToken = () => false,
  localStore = defaultLocalStorage(),
  desktopDrafts = defaultDesktopDrafts(),
  serverApi = {
    get: async () => ({ draft: null }),
    save: async () => ({ saved: false }),
    remove: async () => {}
  },
  debounceMs = 280,
  now = () => Date.now()
}) {
  let pendingTimer = null;
  let dirty = false;
  let latestFields = null;
  let generation = 0;
  let inFlightSave = null;
  let inFlightLocalWrite = Promise.resolve();

  function currentScope() {
    return scopeIdFor(getSession());
  }

  async function readLocalRecord(key = 'work-order') {
    const scope = currentScope();
    if (!scope) return { ok: true, value: null, backend: 'none' };
    if (desktopDrafts) {
      const res = await desktopDrafts.get(scope, key).catch((err) => ({ ok: false, error: err?.message }));
      if (!res?.ok) return { ok: false, value: null, error: res?.error || 'Could not read desktop draft.', backend: 'electron' };
      const value = res.value;
      if (value?.expiresAt && Date.parse(value.expiresAt) <= now()) {
        await desktopDrafts.delete(scope, key).catch(() => {});
        return { ok: true, value: null, backend: 'electron', encrypted: Boolean(res.encrypted) };
      }
      return { ok: true, value: value || null, backend: 'electron', encrypted: Boolean(res.encrypted) };
    }
    if (!localStore) return { ok: false, value: null, error: 'Local storage is unavailable.', backend: 'none' };
    const sk = browserStorageKey(scope, key);
    try {
      const raw = JSON.parse(localStore.getItem(sk) || 'null');
      if (!raw) return { ok: true, value: null, backend: 'localStorage' };
      if (raw.expiresAt && Date.parse(raw.expiresAt) <= now()) {
        localStore.removeItem(sk);
        return { ok: true, value: null, backend: 'localStorage' };
      }
      return { ok: true, value: raw, backend: 'localStorage' };
    } catch (error) {
      return { ok: false, value: null, error: error?.message || 'Could not read local storage.', backend: 'localStorage' };
    }
  }

  async function writeLocalRecord(record, key = 'work-order') {
    const scope = currentScope();
    if (!scope) return { ok: false, durable: false, encrypted: false, error: 'No active user session.' };
    if (desktopDrafts) {
      try {
        const res = await desktopDrafts.set(scope, key, record);
        if (!res?.ok) {
          return {
            ok: false,
            durable: false,
            encrypted: false,
            code: res?.code || '',
            error: res?.error || 'Encrypted draft write failed.'
          };
        }
        return {
          ok: true,
          backend: 'electron',
          encrypted: Boolean(res.encrypted),
          durable: res.durable !== undefined ? Boolean(res.durable) : Boolean(res.encrypted),
          persistenceMode: res.persistenceMode || (res.encrypted ? 'encrypted_disk' : 'memory_only'),
          warning: res.warning || ''
        };
      } catch (error) {
        return { ok: false, durable: false, encrypted: false, error: error?.message || 'Encrypted draft write failed.' };
      }
    }
    if (!localStore) return { ok: false, durable: false, encrypted: false, error: 'Local storage is unavailable.' };
    const sk = browserStorageKey(scope, key);
    try {
      localStore.setItem(sk, JSON.stringify(record));
      return { ok: true, backend: 'localStorage', encrypted: false, durable: true, persistenceMode: 'local_storage' };
    } catch (error) {
      return { ok: false, durable: false, encrypted: false, error: error?.message || 'Local storage write failed.' };
    }
  }

  async function deleteLocalRecord(key = 'work-order') {
    const scope = currentScope();
    if (!scope) return { ok: true };
    if (desktopDrafts) {
      return desktopDrafts.delete(scope, key).catch((error) => ({ ok: false, error: error?.message }));
    }
    if (!localStore) return { ok: true };
    const sk = browserStorageKey(scope, key);
    try {
      localStore.removeItem(sk);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message };
    }
  }

  async function restore(key = 'work-order') {
    const restoreGen = generation;
    await inFlightLocalWrite.catch(() => {});
    const localRead = await readLocalRecord(key);
    const cached = localRead.value;

    // Never resurrect a draft that was submitted/cleared while offline — replay pending server delete first
    if (cached?.pendingDelete) {
      if (hasToken()) {
        try {
          await serverApi.remove(key);
          if (restoreGen === generation) {
            await deleteLocalRecord(key);
          }
        } catch {
          // Keep tombstone until server delete succeeds
        }
      }
      return null;
    }

    if (hasToken()) {
      try {
        const remote = await serverApi.get(key);
        if (restoreGen !== generation) return null;
        const remoteMeaningful = remote?.draft && isMeaningfulDraft(remote.draft);
        const cachedMeaningful = cached?.fields && isMeaningfulDraft(cached.fields);

        if (cachedMeaningful && (!remoteMeaningful || (cached.updatedAt && (!remote.updatedAt || cached.updatedAt > remote.updatedAt)))) {
          // Local unsynchronized draft survived restart and is newer than server — restore AND push to server
          dirty = true;
          latestFields = cached.fields;
          serverApi.save(key, cached.fields).catch(() => {});
          return {
            fields: cached.fields,
            source: localRead.backend === 'electron' ? 'desktop-local' : 'local-storage',
            encrypted: Boolean(localRead.encrypted),
            updatedAt: cached.updatedAt,
            expiresAt: cached.expiresAt
          };
        }

        if (remoteMeaningful) {
          await writeLocalRecord({
            fields: remote.draft,
            pendingDelete: false,
            updatedAt: remote.updatedAt || new Date(now()).toISOString(),
            expiresAt: remote.expiresAt || new Date(now() + DRAFT_TTL_MS).toISOString()
          }, key);
          dirty = true;
          latestFields = remote.draft;
          return {
            fields: remote.draft,
            source: 'server',
            updatedAt: remote.updatedAt,
            expiresAt: remote.expiresAt
          };
        }
      } catch {
        // Offline or network issue: fall back cleanly to durable local storage
      }
    }

    if (restoreGen !== generation) return null;
    if (cached?.fields && isMeaningfulDraft(cached.fields)) {
      dirty = true;
      latestFields = cached.fields;
      return {
        fields: cached.fields,
        source: localRead.backend === 'electron' ? 'desktop-local' : 'local-storage',
        encrypted: Boolean(localRead.encrypted),
        updatedAt: cached.updatedAt,
        expiresAt: cached.expiresAt
      };
    }
    return null;
  }

  function save(fields, key = 'work-order') {
    if (!isMeaningfulDraft(fields)) return Promise.resolve({ ok: true, skipped: true });
    const saveGen = ++generation;
    dirty = true;
    latestFields = { ...fields };
    clearTimeout(pendingTimer);

    const record = {
      fields: latestFields,
      pendingDelete: false,
      updatedAt: new Date(now()).toISOString(),
      expiresAt: new Date(now() + DRAFT_TTL_MS).toISOString()
    };

    const localWritePromise = inFlightLocalWrite
      .catch(() => {})
      .then(() => {
        if (saveGen !== generation) return { ok: false, stale: true };
        return writeLocalRecord(record, key);
      });
    inFlightLocalWrite = localWritePromise;

    localWritePromise.then((localRes) => {
      if (saveGen !== generation || localRes?.stale) return;
      if (!hasToken()) {
        if (localRes.ok && localRes.durable) {
          onStatusChange?.(
            localRes.encrypted
              ? 'Draft saved in encrypted local storage (survives restart, expires in 24h).'
              : 'Draft saved locally on this device (survives restart, expires in 24h).'
          );
        } else if (localRes.ok && localRes.persistenceMode === 'memory_only') {
          onStatusChange?.(
            `Warning: ${localRes.warning || 'OS encryption unavailable — draft is kept in memory only and will not survive restart.'}`
          );
        } else {
          onStatusChange?.(`Warning: draft could not be saved locally (${localRes.error || 'storage unavailable'}).`);
        }
      } else {
        onStatusChange?.(
          localRes.ok && localRes.durable
            ? 'Saving draft to workspace…'
            : localRes.ok && localRes.persistenceMode === 'memory_only'
              ? 'Saving draft to workspace (OS encryption unavailable; local offline copy is memory-only)…'
              : 'Saving draft to workspace (local offline backup unavailable)…'
        );
      }
    });

    if (!hasToken()) return localWritePromise;

    return new Promise((resolve) => {
      pendingTimer = setTimeout(async () => {
        const localRes = await localWritePromise;
        if (saveGen !== generation) {
          resolve({ ok: false, stale: true });
          return;
        }
        const savePromise = serverApi.save(key, record.fields);
        inFlightSave = savePromise;
        try {
          const res = await savePromise;
          if (saveGen !== generation) {
            resolve({ ok: false, stale: true });
            return;
          }
          const stamp = new Date(res?.updatedAt || now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          onStatusChange?.(
            localRes?.persistenceMode === 'memory_only'
              ? `Draft synced to server (${stamp}) · OS encryption unavailable so offline backup is memory-only.`
              : `Draft synced securely (${stamp}) · survives restart.`
          );
          resolve({ ok: true, synced: true, localOk: Boolean(localRes?.ok), durableLocal: Boolean(localRes?.durable) });
        } catch (error) {
          if (saveGen !== generation) {
            resolve({ ok: false, stale: true });
            return;
          }
          if (localRes?.ok && localRes?.durable) {
            onStatusChange?.(
              localRes.encrypted
                ? 'Connection unavailable — draft saved in encrypted local storage until reconnected.'
                : 'Connection unavailable — draft saved in local device storage until reconnected.'
            );
            resolve({ ok: true, synced: false, localOk: true, durableLocal: true });
          } else if (localRes?.ok && localRes?.persistenceMode === 'memory_only') {
            onStatusChange?.(
              `Warning: connection unavailable and OS encryption is unavailable — draft is kept in memory only (not written to disk) and will be lost on app exit.`
            );
            resolve({ ok: true, synced: false, localOk: true, durableLocal: false, persistenceMode: 'memory_only' });
          } else {
            onStatusChange?.(
              `Warning: draft could not sync or save locally (${localRes?.error || error?.message || 'storage unavailable'}).`
            );
            resolve({ ok: false, synced: false, localOk: false, durableLocal: false, error: localRes?.error || error?.message });
          }
        } finally {
          if (inFlightSave === savePromise) inFlightSave = null;
        }
      }, debounceMs);
    });
  }

  function flushOnUnload(key = 'work-order') {
    if (!dirty || !latestFields) return;
    const snapFields = latestFields;
    const snapGen = generation;
    clearTimeout(pendingTimer);
    if (!desktopDrafts && localStore) {
      const scope = currentScope();
      if (scope) {
        try {
          localStore.setItem(browserStorageKey(scope, key), JSON.stringify({
            fields: snapFields,
            pendingDelete: false,
            updatedAt: new Date(now()).toISOString(),
            expiresAt: new Date(now() + DRAFT_TTL_MS).toISOString()
          }));
        } catch { /* ignore unload write error */ }
      }
    }
    if (hasToken() && snapGen === generation) {
      serverApi.save(key, snapFields, { keepalive: true }).catch(() => {});
    }
  }

  async function clear(key = 'work-order') {
    const clearGen = ++generation;
    clearTimeout(pendingTimer);
    dirty = false;
    latestFields = null;

    await inFlightLocalWrite.catch(() => {});
    const pendingServerSave = inFlightSave;
    if (pendingServerSave) {
      await pendingServerSave.catch(() => {});
    }
    if (clearGen !== generation) return { ok: false, stale: true };

    if (hasToken()) {
      const tombstone = {
        fields: null,
        pendingDelete: true,
        deletedAt: new Date(now()).toISOString(),
        expiresAt: new Date(now() + DRAFT_TTL_MS).toISOString()
      };
      await writeLocalRecord(tombstone, key);
      try {
        await serverApi.remove(key);
        if (clearGen === generation) {
          await deleteLocalRecord(key);
        }
        return { ok: true, remoteDeleted: true };
      } catch {
        return { ok: true, remoteDeleted: false, tombstoneStored: true };
      }
    }

    await deleteLocalRecord(key);
    return { ok: true, remoteDeleted: false };
  }

  function isDirty() {
    return dirty;
  }

  function markClean() {
    dirty = false;
    latestFields = null;
  }

  return { restore, save, flushOnUnload, clear, isDirty, markClean };
}
