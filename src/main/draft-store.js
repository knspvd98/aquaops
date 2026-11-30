const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SAFE_TOKEN_RE = /^[A-Za-z0-9._:-]{1,120}$/;
const STRONG_LINUX_BACKENDS = new Set(['kwallet', 'kwallet5', 'kwallet6', 'gnome_libsecret']);

function validateToken(value, label) {
  const text = String(value || '').trim();
  if (!SAFE_TOKEN_RE.test(text)) {
    throw new Error(`Invalid draft ${label}.`);
  }
  return text;
}

function fileNameFor(scope, key) {
  const hash = crypto.createHash('sha256').update(`${scope}\0${key}`).digest('hex');
  return `${hash}.draft.json`;
}

function inspectEncryptionSupport(safeStorage, platform = process.platform) {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') {
    return {
      strongEncryption: false,
      backend: 'unavailable',
      reason: 'OS encryption provider is unavailable.'
    };
  }
  let available = false;
  try {
    available = Boolean(safeStorage.isEncryptionAvailable());
  } catch {
    available = false;
  }
  if (!available) {
    return {
      strongEncryption: false,
      backend: 'unavailable',
      reason: 'OS keyring encryption is unavailable on this workstation.'
    };
  }
  if (platform === 'linux') {
    let backend = 'unknown';
    try {
      if (typeof safeStorage.getSelectedStorageBackend === 'function') {
        backend = String(safeStorage.getSelectedStorageBackend() || 'unknown');
      }
    } catch {
      backend = 'unknown';
    }
    if (!STRONG_LINUX_BACKENDS.has(backend)) {
      return {
        strongEncryption: false,
        backend,
        reason: `Linux Electron safeStorage backend "${backend}" does not provide real OS keyring encryption.`
      };
    }
    return { strongEncryption: true, backend, reason: '' };
  }
  return {
    strongEncryption: true,
    backend: platform === 'darwin' ? 'keychain' : platform === 'win32' ? 'dpapi' : 'os_keyring',
    reason: ''
  };
}

function createMainDraftStore({ baseDir, safeStorage = null, platform = process.platform }) {
  // Memory-only ephemeral fallback used ONLY when strong OS encryption is unavailable — never writes plaintext PII to disk
  const memoryFallback = new Map();

  function memoryKey(scope, key) {
    return `${scope}\0${key}`;
  }

  function ensureDir() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function getSecurityStatus() {
    return inspectEncryptionSupport(safeStorage, platform);
  }

  function get(scope, key) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
      const enc = getSecurityStatus();
      const memEntry = memoryFallback.get(memoryKey(safeScope, safeKey));
      if (!enc.strongEncryption) {
        if (memEntry !== undefined) {
          return {
            ok: true,
            encrypted: false,
            durable: false,
            persistenceMode: 'memory_only',
            backend: enc.backend,
            warning: enc.reason,
            value: memEntry
          };
        }
        const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
        if (fs.existsSync(filePath)) {
          return {
            ok: false,
            code: 'OS_ENCRYPTION_UNAVAILABLE',
            backend: enc.backend,
            error: `Cannot decrypt saved draft: ${enc.reason}`
          };
        }
        return {
          ok: true,
          encrypted: false,
          durable: false,
          persistenceMode: 'memory_only',
          backend: enc.backend,
          warning: enc.reason,
          value: null
        };
      }

      const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
      if (!fs.existsSync(filePath)) return { ok: true, encrypted: true, durable: true, persistenceMode: 'encrypted_disk', backend: enc.backend, value: null };
      const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!envelope || envelope.scope !== safeScope || envelope.key !== safeKey) {
        return { ok: true, encrypted: true, durable: true, persistenceMode: 'encrypted_disk', backend: enc.backend, value: null };
      }
      if (!envelope.encrypted || !envelope.ciphertext) {
        return {
          ok: false,
          code: 'UNENCRYPTED_DRAFT_REJECTED',
          error: 'Refusing to load unencrypted draft file from disk.'
        };
      }
      const decrypted = safeStorage.decryptString(Buffer.from(envelope.ciphertext, 'base64'));
      return {
        ok: true,
        encrypted: true,
        durable: true,
        persistenceMode: 'encrypted_disk',
        backend: enc.backend,
        value: JSON.parse(decrypted)
      };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not read local draft.' };
    }
  }

  function set(scope, key, value, { requireEncryptedDisk = false } = {}) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
      const enc = getSecurityStatus();
      if (!enc.strongEncryption) {
        if (requireEncryptedDisk) {
          return {
            ok: false,
            encrypted: false,
            durable: false,
            code: 'OS_ENCRYPTION_UNAVAILABLE',
            backend: enc.backend,
            error: enc.reason
          };
        }
        // Secure fallback: keep sensitive draft strictly in process memory — NEVER downgrade to plaintext disk file
        memoryFallback.set(memoryKey(safeScope, safeKey), JSON.parse(JSON.stringify(value)));
        return {
          ok: true,
          encrypted: false,
          durable: false,
          persistenceMode: 'memory_only',
          backend: enc.backend,
          warning: `${enc.reason} Draft kept in memory only (not written to disk) and will not survive an app restart.`
        };
      }

      ensureDir();
      const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      const serialized = JSON.stringify(value);
      const encryptedBuf = safeStorage.encryptString(serialized);
      const envelope = {
        version: 2,
        scope: safeScope,
        key: safeKey,
        encrypted: true,
        backend: enc.backend,
        ciphertext: encryptedBuf.toString('base64'),
        updatedAt: new Date().toISOString()
      };
      fs.writeFileSync(tempPath, JSON.stringify(envelope), { mode: 0o600 });
      fs.renameSync(tempPath, filePath);
      memoryFallback.delete(memoryKey(safeScope, safeKey));
      return {
        ok: true,
        encrypted: true,
        durable: true,
        persistenceMode: 'encrypted_disk',
        backend: enc.backend
      };
    } catch (error) {
      return { ok: false, encrypted: false, durable: false, error: error?.message || 'Could not persist local draft.' };
    }
  }

  function remove(scope, key) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
      memoryFallback.delete(memoryKey(safeScope, safeKey));
      const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
      fs.rmSync(filePath, { force: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not delete local draft.' };
    }
  }

  function clearScope(scope) {
    try {
      const safeScope = validateToken(scope, 'scope');
      let removed = 0;
      const prefix = `${safeScope}\0`;
      for (const mk of Array.from(memoryFallback.keys())) {
        if (mk.startsWith(prefix)) {
          memoryFallback.delete(mk);
          removed += 1;
        }
      }
      if (!fs.existsSync(baseDir)) return { ok: true, removed };
      for (const entry of fs.readdirSync(baseDir)) {
        if (!entry.endsWith('.draft.json')) continue;
        const full = path.join(baseDir, entry);
        try {
          const envelope = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (envelope?.scope === safeScope) {
            fs.rmSync(full, { force: true });
            removed += 1;
          }
        } catch {
          // Skip unreadable files outside this scope
        }
      }
      return { ok: true, removed };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not clear local drafts.' };
    }
  }

  return { getSecurityStatus, get, set, delete: remove, clearScope };
}

module.exports = { inspectEncryptionSupport, createMainDraftStore };
