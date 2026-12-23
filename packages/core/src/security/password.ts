import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

/**
 * scrypt is used instead of argon2 or bcrypt because it ships with Node, so
 * the project has no native build step, and it is memory hard: an attacker
 * gets 16 MB and a quadratic cost per guess.
 */
export const PASSWORD_ALGORITHM = 'scrypt';

const DEFAULT_PARAMS = { N: 16_384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

export const MIN_PASSWORD_LENGTH = 12;

export function assertPasswordPolicy(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error('password must be at least ' + MIN_PASSWORD_LENGTH + ' characters long');
  }
  if (password.length > 200) {
    throw new Error('password must be at most 200 characters long');
  }
}

/**
 * Returns a self describing hash: scrypt$N$r$p$salt$hash. The parameters live
 * inside the string so they can be raised later without invalidating existing
 * passwords.
 */
export async function hashPassword(password: string): Promise<string> {
  assertPasswordPolicy(password);
  const salt = randomBytes(16);
  const derived = await scrypt(password.normalize('NFKC'), salt, DEFAULT_PARAMS.keylen, {
    N: DEFAULT_PARAMS.N,
    r: DEFAULT_PARAMS.r,
    p: DEFAULT_PARAMS.p,
    maxmem: DEFAULT_PARAMS.maxmem,
  });
  return [
    PASSWORD_ALGORITHM,
    String(DEFAULT_PARAMS.N),
    String(DEFAULT_PARAMS.r),
    String(DEFAULT_PARAMS.p),
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6) return false;
  const [algorithm, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts;
  if (algorithm !== PASSWORD_ALGORITHM) return false;
  if (!nRaw || !rRaw || !pRaw || !saltRaw || !hashRaw) return false;

  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (N > 1 << 20 || r > 32 || p > 16) return false;

  const salt = Buffer.from(saltRaw, 'base64');
  const expected = Buffer.from(hashRaw, 'base64');
  if (expected.length === 0) return false;

  try {
    const derived = await scrypt(password.normalize('NFKC'), salt, expected.length, {
      N,
      r,
      p,
      maxmem: DEFAULT_PARAMS.maxmem,
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Burns roughly the same amount of time as a real verification. Used when the
 * account does not exist so that the response time does not reveal whether an
 * email is registered.
 */
export async function fakeVerify(password: string): Promise<void> {
  await verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
}
