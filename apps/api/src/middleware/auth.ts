import type { RequestHandler } from 'express';
import { AppError } from '@hookrelay/core';
import type { AuthService } from '../auth/service';

/**
 * Extracts a bearer token from the Authorization header.
 * Accepts "Bearer <token>" and "bearer <token>".
 */
export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2) return null;
  const scheme = parts[0];
  const value = parts[1];
  if (!scheme || !value) return null;
  if (scheme.toLowerCase() !== 'bearer') return null;
  return value;
}

/** Extracts an API key from X-API-Key or "Authorization: ApiKey <key>". */
export function extractApiKey(req: { header(name: string): string | undefined }): string | null {
  const dedicated = req.header('x-api-key');
  if (dedicated && dedicated.trim().length > 0) return dedicated.trim();
  const header = req.header('authorization');
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2) return null;
  const scheme = parts[0];
  const value = parts[1];
  if (!scheme || !value) return null;
  if (scheme.toLowerCase() !== 'apikey') return null;
  return value.trim();
}

/** Requires a signed in user (JWT). */
export function requireUser(auth: AuthService): RequestHandler {
  return (req, _res, next) => {
    const token = extractBearerToken(req.header('authorization'));
    if (!token) {
      next(AppError.unauthorized('Missing bearer token'));
      return;
    }
    auth
      .authenticateUserToken(token)
      .then((principal) => {
        req.principal = principal;
        next();
      })
      .catch(next);
  };
}

/** Requires a machine credential (API key). */
export function requireApiKey(auth: AuthService): RequestHandler {
  return (req, _res, next) => {
    const key = extractApiKey(req);
    if (!key) {
      next(AppError.unauthorized('Missing API key'));
      return;
    }
    auth
      .authenticateApiKey(key)
      .then((principal) => {
        req.principal = principal;
        next();
      })
      .catch(next);
  };
}

export interface AuthMiddleware {
  requireUser: RequestHandler;
  requireApiKey: RequestHandler;
}

export function createAuthMiddleware(auth: AuthService): AuthMiddleware {
  return { requireUser: requireUser(auth), requireApiKey: requireApiKey(auth) };
}
