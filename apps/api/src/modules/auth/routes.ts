import { Router } from 'express';
import type { PrismaClient } from '@hookrelay/db';
import { AppError, fakeVerify, hashPassword, verifyPassword } from '@hookrelay/core';
import type { AuthService } from '../../auth/service';
import { requirePermission } from '../../middleware/authorize';
import { requireUser } from '../../middleware/auth';
import { loginSchema, signupSchema } from '../../schemas/auth';

export interface AuthRoutesDeps {
  prisma: PrismaClient;
  auth: AuthService;
}

/** Routes mounted under /v1/auth. */
export function createAuthRoutes(deps: AuthRoutesDeps): Router {
  const router = Router();

  /**
   * Tenant signup. Creates the tenant and its owner in one transaction so a
   * half created tenant can never exist.
   */
  router.post('/signup', async (req, res) => {
    const input = signupSchema.parse(req.body);

    const existing = await deps.prisma.tenant.findUnique({ where: { slug: input.slug } });
    if (existing) {
      throw AppError.conflict('That slug is already taken');
    }

    const passwordHash = await hashPassword(input.password);

    const created = await deps.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: { name: input.name, slug: input.slug, plan: 'free', status: 'active' },
      });
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email: input.email,
          passwordHash,
          role: 'owner',
        },
      });
      return { tenant, user };
    });

    const accessToken = deps.auth.issueAccessToken(created.user);

    res.status(201).json({
      tenant: { id: created.tenant.id, name: created.tenant.name, slug: created.tenant.slug },
      user: { id: created.user.id, email: created.user.email, role: created.user.role },
      accessToken,
      tokenType: 'Bearer',
    });
  });

  router.post('/login', async (req, res) => {
    const input = loginSchema.parse(req.body);

    const user = await deps.prisma.user.findUnique({
      where: { email: input.email },
      include: { tenant: true },
    });

    if (!user) {
      // Spend the same time as a real verification so the response time does
      // not tell an attacker whether the address is registered.
      await fakeVerify(input.password);
      throw AppError.unauthorized('Invalid email or password');
    }

    const passwordOk = await verifyPassword(input.password, user.passwordHash);
    if (!passwordOk) {
      throw AppError.unauthorized('Invalid email or password');
    }
    if (user.tenant.status !== 'active') {
      throw AppError.forbidden('Tenant is suspended');
    }

    const accessToken = deps.auth.issueAccessToken(user);

    res.json({
      tenant: { id: user.tenant.id, name: user.tenant.name, slug: user.tenant.slug },
      user: { id: user.id, email: user.email, role: user.role },
      accessToken,
      tokenType: 'Bearer',
    });
  });

  router.get('/permissions', requireUser(deps.auth), requirePermission('members:read'), (req, res) => {
    res.json({ permissions: req.principal?.scopes ?? [] });
  });

  return router;
}

/** Routes mounted directly under /v1. */
export function createMeRoutes(deps: AuthRoutesDeps): Router {
  const router = Router();

  router.get('/me', requireUser(deps.auth), async (req, res) => {
    const principal = req.principal;
    if (!principal || principal.kind !== 'user') {
      throw AppError.unauthorized();
    }
    const user = await deps.prisma.user.findUnique({
      where: { id: principal.userId },
      include: { tenant: true },
    });
    if (!user) throw AppError.notFound('Account not found');

    res.json({
      user: { id: user.id, email: user.email, role: user.role, createdAt: user.createdAt },
      tenant: {
        id: user.tenant.id,
        name: user.tenant.name,
        slug: user.tenant.slug,
        plan: user.tenant.plan,
      },
      permissions: principal.scopes,
    });
  });

  return router;
}
