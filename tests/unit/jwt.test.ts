import { signAccessToken, verifyAccessToken, AppError } from '@hookrelay/core';

const SECRET = 'a-secret-that-is-long-enough-for-hs256-signing';
const OTHER_SECRET = 'another-secret-that-is-long-enough-for-hs256';

describe('access tokens', () => {
  const claims = { userId: 'user-1', tenantId: 'tenant-1', role: 'owner' as const };

  it('signs and verifies', () => {
    const token = signAccessToken({ ...claims, secret: SECRET, expiresIn: '15m' });
    const verified = verifyAccessToken(token, SECRET);
    expect(verified.sub).toBe('user-1');
    expect(verified.tid).toBe('tenant-1');
    expect(verified.role).toBe('owner');
    expect(verified.typ).toBe('access');
  });

  it('rejects a token signed with another secret', () => {
    const token = signAccessToken({ ...claims, secret: OTHER_SECRET, expiresIn: '15m' });
    expect(() => verifyAccessToken(token, SECRET)).toThrow(AppError);
  });

  it('rejects a tampered token', () => {
    const token = signAccessToken({ ...claims, secret: SECRET, expiresIn: '15m' });
    const [header, payload, signature] = token.split('.');
    expect(() =>
      verifyAccessToken([header, payload, signature + 'x'].join('.'), SECRET),
    ).toThrow(AppError);
  });

  it('rejects an expired token', () => {
    const token = signAccessToken({ ...claims, secret: SECRET, expiresIn: '-1s' });
    expect(() => verifyAccessToken(token, SECRET)).toThrow(AppError);
  });

  it('rejects garbage', () => {
    expect(() => verifyAccessToken('not-a-token', SECRET)).toThrow(AppError);
    expect(() => verifyAccessToken('', SECRET)).toThrow(AppError);
  });
});
