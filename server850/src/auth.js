import crypto from 'node:crypto';

const MAX_MEM = 128 * 1024 * 1024;

/** Hash a password with scrypt and a fresh random salt. Returns a JSON-safe record. */
export function hashPassword(password, { N = 16384, r = 8, p = 1, keyLength = 64 } = {}) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, keyLength, { N, r, p, maxmem: MAX_MEM });
  return {
    algorithm: 'scrypt',
    N,
    r,
    p,
    keyLength,
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
  };
}

/** Check a password against a stored hash record in constant time. */
export function verifyPassword(password, record) {
  if (!record || record.algorithm !== 'scrypt' || typeof password !== 'string') return false;
  try {
    const salt = Buffer.from(record.salt, 'hex');
    const expected = Buffer.from(record.hash, 'hex');
    if (expected.length === 0) return false;
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: record.N,
      r: record.r,
      p: record.p,
      maxmem: MAX_MEM,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Random session token given to the client. Only its hash is stored. */
export function newSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
}
