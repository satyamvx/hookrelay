import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Every API key starts with this, so a leaked key is easy to recognise. */
export const API_KEY_PREFIX = 'hrk_live';

/** Number of leading characters of the secret kept in clear text for lookup. */
export const API_KEY_LOOKUP_LENGTH = 8;

export interface GeneratedApiKey {
  /** Shown to the user exactly once. Never stored. */
  plaintext: string;
  /** Public lookup handle stored in clear text. */
  prefix: string;
  /** HMAC of the secret, stored instead of the secret. */
  keyHash: string;
}

/**
 * An API key is a high entropy random secret, not a password. It is stored as
 * an HMAC of the secret (keyed with a server side pepper) plus a short public
 * prefix that makes the lookup a single index hit instead of a table scan.
 */
export function generateApiKey(pepper: string): GeneratedApiKey {
  const secret = randomBytes(32).toString('base64url');
  const prefix = secret.slice(0, API_KEY_LOOKUP_LENGTH);
  return {
    plaintext: API_KEY_PREFIX + '_' + prefix + '.' + secret,
    prefix,
    keyHash: hashApiKey(pepper, secret),
  };
}

export function hashApiKey(pepper: string, secret: string): string {
  return createHmac('sha256', pepper).update(secret).digest('hex');
}

export interface ParsedApiKey {
  prefix: string;
  secret: string;
}

export function parseApiKey(value: string): ParsedApiKey | null {
  const head = API_KEY_PREFIX + '_';
  if (!value.startsWith(head)) return null;
  const body = value.slice(head.length);
  const separator = body.indexOf('.');
  if (separator <= 0 || separator === body.length - 1) return null;
  const prefix = body.slice(0, separator);
  const secret = body.slice(separator + 1);
  if (prefix.length !== API_KEY_LOOKUP_LENGTH) return null;
  return { prefix, secret };
}

export function apiKeyMatches(pepper: string, secret: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashApiKey(pepper, secret), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length === 0 || actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
