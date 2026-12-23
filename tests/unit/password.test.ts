import { hashPassword, verifyPassword, MIN_PASSWORD_LENGTH } from '@hookrelay/core';

describe('password hashing', () => {
  it('produces a self describing hash', async () => {
    const hash = await hashPassword('correct horse battery staple');
    const parts = hash.split('$');
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe('scrypt');
    expect(Number(parts[1])).toBeGreaterThanOrEqual(16_384);
  });

  it('never stores the password in clear text', async () => {
    const password = 'correct horse battery staple';
    const hash = await hashPassword(password);
    expect(hash).not.toContain(password);
  });

  it('salts every hash so two identical passwords differ', async () => {
    const first = await hashPassword('correct horse battery staple');
    const second = await hashPassword('correct horse battery staple');
    expect(first).not.toBe(second);
    await expect(verifyPassword('correct horse battery staple', first)).resolves.toBe(true);
    await expect(verifyPassword('correct horse battery staple', second)).resolves.toBe(true);
  });

  it('rejects the wrong password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    await expect(verifyPassword('wrong horse battery staple', hash)).resolves.toBe(false);
  });

  it('rejects a malformed stored hash instead of throwing', async () => {
    await expect(verifyPassword('whatever', 'not-a-hash')).resolves.toBe(false);
    await expect(verifyPassword('whatever', 'scrypt$16384$8$1$AAAA')).resolves.toBe(false);
    await expect(verifyPassword('whatever', 'bcrypt$16384$8$1$AAAA$AAAA')).resolves.toBe(false);
  });

  it('enforces a minimum length', async () => {
    await expect(hashPassword('a'.repeat(MIN_PASSWORD_LENGTH - 1))).rejects.toThrow(/at least/);
    await expect(hashPassword('a'.repeat(MIN_PASSWORD_LENGTH))).resolves.toContain('scrypt$');
  });
});
