const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SAFE_TOKEN_RE = /^[A-Za-z0-9._:-]{1,120}$/;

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

function createMainDraftStore({ baseDir, safeStorage = null }) {
  function ensureDir() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function encryptAvailable() {
    try {
      return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  function get(scope, key) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
      const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
      if (!fs.existsSync(filePath)) return { ok: true, value: null };
      const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!envelope || envelope.scope !== safeScope || envelope.key !== safeKey) {
        return { ok: true, value: null };
      }
      if (envelope.encrypted) {
        if (!encryptAvailable()) {
          return { ok: false, error: 'OS encryption key is unavailable to decrypt saved draft.' };
        }
        const decrypted = safeStorage.decryptString(Buffer.from(envelope.ciphertext, 'base64'));
        return { ok: true, encrypted: true, value: JSON.parse(decrypted) };
      }
      return { ok: true, encrypted: false, value: envelope.value ?? null };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not read local draft.' };
    }
  }

  function set(scope, key, value) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
      ensureDir();
      const filePath = path.join(baseDir, fileNameFor(safeScope, safeKey));
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      const serialized = JSON.stringify(value);
      let envelope;
      if (encryptAvailable()) {
        const encryptedBuf = safeStorage.encryptString(serialized);
        envelope = {
          version: 1,
          scope: safeScope,
          key: safeKey,
          encrypted: true,
          ciphertext: encryptedBuf.toString('base64'),
          updatedAt: new Date().toISOString()
        };
      } else {
        envelope = {
          version: 1,
          scope: safeScope,
          key: safeKey,
          encrypted: false,
          value,
          updatedAt: new Date().toISOString()
        };
      }
      fs.writeFileSync(tempPath, JSON.stringify(envelope), { mode: 0o600 });
      fs.renameSync(tempPath, filePath);
      return { ok: true, encrypted: envelope.encrypted };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not persist local draft.' };
    }
  }

  function remove(scope, key) {
    try {
      const safeScope = validateToken(scope, 'scope');
      const safeKey = validateToken(key, 'key');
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
      if (!fs.existsSync(baseDir)) return { ok: true, removed: 0 };
      let removed = 0;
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

  return { get, set, delete: remove, clearScope };
}

module.exports = { createMainDraftStore };
