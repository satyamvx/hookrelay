import {
  API_KEY_LOOKUP_LENGTH,
  API_KEY_PREFIX,
  apiKeyMatches,
  generateApiKey,
  hashApiKey,
  parseApiKey,
} from '@hookrelay/core';

const PEPPER = 'test-pepper-value';

describe('api keys', () => {
  it('generates a prefixed, high entropy key', () => {
    const generated = generateApiKey(PEPPER);
    expect(generated.plaintext.startsWith(API_KEY_PREFIX + '_')).toBe(true);
    expect(generated.prefix).toHaveLength(API_KEY_LOOKUP_LENGTH);
    expect(generated.keyHash).toHaveLength(64);
  });

  it('never stores the secret in clear text', () => {
    const generated = generateApiKey(PEPPER);
    expect(generated.keyHash).not.toContain(generated.plaintext);
    const parsed = parseApiKey(generated.plaintext);
    expect(parsed).not.toBeNull();
    expect(generated.keyHash).not.toContain(parsed?.secret ?? 'x');
  });

  it('round trips through parse and verify', () => {
    const generated = generateApiKey(PEPPER);
    const parsed = parseApiKey(generated.plaintext);
    expect(parsed).not.toBeNull();
    if (!parsed) return;
    expect(parsed.prefix).toBe(generated.prefix);
    expect(apiKeyMatches(PEPPER, parsed.secret, generated.keyHash)).toBe(true);
  });

  it('rejects a key signed with a different pepper', () => {
    const generated = generateApiKey(PEPPER);
    const parsed = parseApiKey(generated.plaintext);
    if (!parsed) throw new Error('expected the key to parse');
    expect(apiKeyMatches('another-pepper', parsed.secret, generated.keyHash)).toBe(false);
  });

  it('rejects malformed keys', () => {
    expect(parseApiKey('')).toBeNull();
    expect(parseApiKey('nope')).toBeNull();
    expect(parseApiKey(API_KEY_PREFIX + '_short.secret')).toBeNull();
    expect(parseApiKey(API_KEY_PREFIX + '_')).toBeNull();
    expect(parseApiKey(API_KEY_PREFIX + '_' + 'a'.repeat(API_KEY_LOOKUP_LENGTH))).toBeNull();
  });

  it('is deterministic for the same secret', () => {
    expect(hashApiKey(PEPPER, 'abc')).toBe(hashApiKey(PEPPER, 'abc'));
    expect(hashApiKey(PEPPER, 'abc')).not.toBe(hashApiKey('other', 'abc'));
  });
});
