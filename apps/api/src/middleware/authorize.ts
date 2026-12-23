import type { RequestHandler } from 'express';
import { AppError, type Permission } from '@hookrelay/core';

/**
 * Requires a permission on the authenticated principal. The tenant is never
 * read from the request: it always comes from the verified credential.
 */
export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    const principal = req.principal;
    if (!principal) {
      next(AppError.unauthorized());
      return;
    }
    if (!principal.scopes.includes(permission)) {
      next(AppError.forbidden('Missing permission: ' + permission));
      return;
    }
    next();
  };
}

/** The tenant id of the authenticated principal. Throws when unauthenticated. */
export function tenantIdOf(req: { principal?: { tenantId: string } }): string {
  if (!req.principal) throw AppError.unauthorized();
  return req.principal.tenantId;
}
