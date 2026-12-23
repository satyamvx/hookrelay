import jwt, { type SignOptions } from 'jsonwebtoken';
import { AppError } from '../errors';
import type { Role } from './roles';

export const TOKEN_ISSUER = 'hookrelay';
export const TOKEN_AUDIENCE = 'hookrelay-api';
export const TOKEN_TYPE = 'access';

export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Tenant id. */
  tid: string;
  role: Role;
  typ: typeof TOKEN_TYPE;
}

export interface SignAccessTokenOptions {
  userId: string;
  tenantId: string;
  role: Role;
  secret: string;
  expiresIn: string;
}

export function signAccessToken(options: SignAccessTokenOptions): string {
  const signOptions: SignOptions = {
    subject: options.userId,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    expiresIn: options.expiresIn as SignOptions['expiresIn'],
  };
  return jwt.sign(
    { tid: options.tenantId, role: options.role, typ: TOKEN_TYPE },
    options.secret,
    signOptions,
  );
}

export function verifyAccessToken(token: string, secret: string): AccessTokenClaims {
  let payload: unknown;
  try {
    payload = jwt.verify(token, secret, { issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE });
  } catch {
    throw AppError.unauthorized('Invalid or expired access token');
  }

  if (typeof payload !== 'object' || payload === null) {
    throw AppError.unauthorized('Invalid access token');
  }

  const claims = payload as Record<string, unknown>;
  if (claims.typ !== TOKEN_TYPE) {
    throw AppError.unauthorized('Invalid access token');
  }
  if (typeof claims.sub !== 'string' || typeof claims.tid !== 'string') {
    throw AppError.unauthorized('Invalid access token');
  }
  if (claims.role !== 'owner' && claims.role !== 'admin' && claims.role !== 'member') {
    throw AppError.unauthorized('Invalid access token');
  }

  return {
    sub: claims.sub,
    tid: claims.tid,
    role: claims.role,
    typ: TOKEN_TYPE,
  };
}
