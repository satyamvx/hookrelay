import { Router } from 'express';
import type { PrismaClient } from '@hookrelay/db';
import { AppError, generateApiKey } from '@hookrelay/core';
import { routeParam } from '../../http/params';
import { requirePermission } from '../../middleware/authorize';
import { requireUser } from '../../middleware/auth';
import { createApiKeySchema } from '../../schemas/auth';
import type { AuthService } from '../../auth/service';

export interface ApiKeyRoutesDeps {
  prisma: PrismaClient;
  auth: AuthService;
  apiKeyPepper: string;
}

export function createApiKeyRoutes(deps: ApiKeyRoutesDeps): Router {
  const router = Router();

  router.use(requireUser(deps.auth));

  /**
   * Creates an API key. The secret is returned exactly once: only its HMAC is
   * stored, so the key cannot be recovered later.
   */
  router.post('/', requirePermission('apikeys:write'), async (req, res) => {
    const principal = req.principal;
    if (!principal || principal.kind !== 'user') throw AppError.unauthorized();
    const input = createApiKeySchema.parse(req.body);

    const generated = generateApiKey(deps.apiKeyPepper);

    const record = await deps.prisma.apiKey.create({
      data: {
        tenantId: principal.tenantId,
        name: input.name,
        prefix: generated.prefix,
        keyHash: generated.keyHash,
        scopes: input.scopes,
        ...(input.expiresInDays
          ? { expiresAt: new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000) }
          : {}),
      },
    });

    res.status(201).json({
      id: record.id,
      name: record.name,
      prefix: record.prefix,
      scopes: record.scopes,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      lastUsedAt: record.lastUsedAt,
      key: generated.plaintext,
      warning: 'Store this key now. It cannot be retrieved again.',
    });
  });

  router.get('/', requirePermission('apikeys:read'), async (req, res) => {
    const principal = req.principal;
    if (!principal) throw AppError.unauthorized();
    const keys = await deps.prisma.apiKey.findMany({
      where: { tenantId: principal.tenantId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
      },
    });
    res.json({ data: keys });
  });

  router.delete('/:id', requirePermission('apikeys:write'), async (req, res) => {
    const principal = req.principal;
    if (!principal) throw AppError.unauthorized();
    const id = routeParam(req.params.id, 'id');

    // Scoped by tenant, so a key from another tenant is invisible (404, not 403).
    const existing = await deps.prisma.apiKey.findFirst({
      where: { id, tenantId: principal.tenantId },
    });
    if (!existing) throw AppError.notFound('API key not found');

    if (!existing.revokedAt) {
      await deps.prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    }

    res.status(204).end();
  });

  return router;
}
