import { Router } from 'express';
import type { PrismaClient } from '@hookrelay/db';
import type { AuthService } from '../auth/service';
import { createAuthRoutes, createMeRoutes } from '../modules/auth/routes';
import { createApiKeyRoutes } from '../modules/apikeys/routes';
import { createMemberRoutes } from '../modules/members/routes';

export interface V1RouterDeps {
  prisma: PrismaClient;
  auth: AuthService;
  apiKeyPepper: string;
}

export function createV1Router(deps: V1RouterDeps): Router {
  const router = Router();

  router.use('/auth', createAuthRoutes({ prisma: deps.prisma, auth: deps.auth }));
  router.use(createMeRoutes({ prisma: deps.prisma, auth: deps.auth }));
  router.use(
    '/api-keys',
    createApiKeyRoutes({ prisma: deps.prisma, auth: deps.auth, apiKeyPepper: deps.apiKeyPepper }),
  );
  router.use('/members', createMemberRoutes({ prisma: deps.prisma, auth: deps.auth }));

  return router;
}
