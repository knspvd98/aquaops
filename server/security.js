const { createHash, randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const SCRYPT_KEY_LENGTH = 64;

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) {
    throw new Error('Password must contain between 12 and 200 characters.');
  }
  const digest = scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString('hex');
  return `scrypt:${salt}:${digest}`;
}

function verifyPassword(password, encoded) {
  try {
    const [algorithm, salt, digest] = String(encoded).split(':');
    if (algorithm !== 'scrypt' || !salt || !digest) return false;
    const expected = Buffer.from(digest, 'hex');
    const actual = scryptSync(password, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function createSessionToken() {
  return randomBytes(32).toString('hex');
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

module.exports = { createSessionToken, hashPassword, hashToken, verifyPassword };
