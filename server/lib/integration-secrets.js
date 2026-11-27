const fs = require('node:fs');
const { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } = require('node:crypto');

function readLocalKey(filename) {
  const file = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(file);
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > 1024) {
      throw new Error('Integration key file must be a private regular file.');
    }
    const secret = fs.readFileSync(file, 'utf8').trim();
    if (secret.length < 32) throw new Error('Integration key file is invalid.');
    return secret;
  } finally {
    fs.closeSync(file);
  }
}

function createLocalKey(filename) {
  const temporary = filename + '.' + randomUUID();
  try {
    fs.writeFileSync(temporary, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600, flush: true });
    try {
      fs.linkSync(temporary, filename);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return readLocalKey(filename);
}

function resolveIntegrationKey(db) {
  const envSecret = process.env.AQUAOPS_INTEGRATION_SECRET || process.env.AQUAOPS_SESSION_SECRET || '';
  if (envSecret.length >= 16) {
    return { key: createHash('sha256').update(envSecret).digest(), source: 'env_key' };
  }
  if (db.memory) return { key: randomBytes(32), source: 'ephemeral_memory' };
  try {
    // Preserve the existing Telegram key file for installations with stored credentials.
    const filename = db.name + '.tgkey';
    let secret;
    try {
      secret = readLocalKey(filename);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      secret = createLocalKey(filename);
    }
    return { key: createHash('sha256').update(secret).digest(), source: 'local_keyfile' };
  } catch {
    return { key: null, source: 'unavailable' };
  }
}

function encryptSecret(plaintext, key) {
  const raw = String(plaintext || '').trim();
  if (!raw) return '';
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(ciphertext, key) {
  const raw = String(ciphertext || '').trim();
  if (!raw || !key) return '';
  if (!raw.startsWith('v1:')) return raw;
  const parts = raw.split(':');
  if (parts.length !== 4) return '';
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

module.exports = { resolveIntegrationKey, encryptSecret, decryptSecret };
