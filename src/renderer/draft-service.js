import { getSessionToken } from './auth-service.js';
import { deleteServerIntakeDraft, getServerIntakeDraft, saveServerIntakeDraft } from './data-store.js';

const DRAFT_TTL_MS = 24 * 3_600_000;
const SESSION_PREFIX = 'aquaops.intake.v2:';

function scopedKey(session, key = 'work-order') {
  const orgId = session?.organization?.id || 'demo';
  const userId = session?.user?.id || '';
  if (!userId) return '';
  return `${SESSION_PREFIX}${orgId}:${userId}:${key}`;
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

export function createDraftManager({ getSession, onStatusChange }) {
  let pendingTimer = null;
  let dirty = false;
  let latestFields = null;

  function readSessionCache(key = 'work-order') {
    const sk = scopedKey(getSession(), key);
    if (!sk) return null;
    try {
      const raw = JSON.parse(sessionStorage.getItem(sk) || 'null');
      if (!raw || !raw.fields) return null;
      if (raw.expiresAt && new Date(raw.expiresAt).getTime() <= Date.now()) {
        sessionStorage.removeItem(sk);
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  function writeSessionCache(fields, key = 'work-order') {
    const sk = scopedKey(getSession(), key);
    if (!sk) return;
    try {
      sessionStorage.setItem(sk, JSON.stringify({
        fields,
        updatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + DRAFT_TTL_MS).toISOString()
      }));
    } catch {
      // Storage unavailable; keep in-memory state
    }
  }

  function clearSessionCache(key = 'work-order') {
    const sk = scopedKey(getSession(), key);
    if (sk) {
      try { sessionStorage.removeItem(sk); } catch { /* ignore */ }
    }
  }

  async function restore(key = 'work-order') {
    const cached = readSessionCache(key);
    if (getSessionToken()) {
      try {
        const remote = await getServerIntakeDraft(key);
        if (remote?.draft && isMeaningfulDraft(remote.draft)) {
          // Prefer whichever is newer between server and session buffer
          if (!cached || !cached.updatedAt || (remote.updatedAt && remote.updatedAt >= cached.updatedAt)) {
            writeSessionCache(remote.draft, key);
            dirty = true;
            latestFields = remote.draft;
            return { fields: remote.draft, source: 'server', updatedAt: remote.updatedAt, expiresAt: remote.expiresAt };
          }
        }
      } catch {
        // Offline or network issue: fall back to authenticated tab buffer
      }
    }
    if (cached && isMeaningfulDraft(cached.fields)) {
      dirty = true;
      latestFields = cached.fields;
      return { fields: cached.fields, source: getSessionToken() ? 'offline-buffer' : 'session', updatedAt: cached.updatedAt, expiresAt: cached.expiresAt };
    }
    return null;
  }

  function save(fields, key = 'work-order') {
    if (!isMeaningfulDraft(fields)) return;
    dirty = true;
    latestFields = fields;
    // Immediate tab-scoped write so reload never loses a keystroke
    writeSessionCache(fields, key);
    if (!getSessionToken()) {
      onStatusChange?.('Draft saved in this demo session (expires in 24h).');
      return;
    }
    onStatusChange?.('Saving draft to workspace…');
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(async () => {
      try {
        const res = await saveServerIntakeDraft(key, fields);
        onStatusChange?.(`Draft synced securely (${new Date(res.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}) · survives restart.`);
      } catch {
        onStatusChange?.('Connection unavailable — draft buffered safely in session until reconnected.');
      }
    }, 280);
  }

  function flushOnUnload(key = 'work-order') {
    if (!dirty || !latestFields || !getSessionToken()) return;
    clearTimeout(pendingTimer);
    saveServerIntakeDraft(key, latestFields, { keepalive: true }).catch(() => {});
  }

  async function clear(key = 'work-order') {
    clearTimeout(pendingTimer);
    dirty = false;
    latestFields = null;
    clearSessionCache(key);
    if (getSessionToken()) {
      await deleteServerIntakeDraft(key).catch(() => {});
    }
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
