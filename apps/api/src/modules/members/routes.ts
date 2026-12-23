import { Router } from 'express';
import type { PrismaClient } from '@hookrelay/db';
import { AppError, hashPassword } from '@hookrelay/core';
import type { AuthService } from '../../auth/service';
import { routeParam } from '../../http/params';
import { requirePermission } from '../../middleware/authorize';
import { requireUser } from '../../middleware/auth';
import { createMemberSchema, updateMemberRoleSchema } from '../../schemas/auth';

export interface MemberRoutesDeps {
  prisma: PrismaClient;
  auth: AuthService;
}

export function createMemberRoutes(deps: MemberRoutesDeps): Router {
  const router = Router();

  router.use(requireUser(deps.auth));

  router.get('/', requirePermission('members:read'), async (req, res) => {
    const principal = req.principal;
    if (!principal) throw AppError.unauthorized();
    const members = await deps.prisma.user.findMany({
      where: { tenantId: principal.tenantId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true, role: true, createdAt: true },
    });
    res.json({ data: members });
  });

  router.post('/', requirePermission('members:write'), async (req, res) => {
    const principal = req.principal;
    if (!principal || principal.kind !== 'user') throw AppError.unauthorized();
    const input = createMemberSchema.parse(req.body);

    // Only an owner may mint another admin.
    if (input.role === 'admin' && principal.role !== 'owner') {
      throw AppError.forbidden('Only an owner can create an admin');
    }

    const passwordHash = await hashPassword(input.password);
    const member = await deps.prisma.user.create({
      data: {
        tenantId: principal.tenantId,
        email: input.email,
        passwordHash,
        role: input.role,
      },
      select: { id: true, email: true, role: true, createdAt: true },
    });

    res.status(201).json({ data: member });
  });

  router.patch('/:id/role', requirePermission('members:role'), async (req, res) => {
    const principal = req.principal;
    if (!principal || principal.kind !== 'user') throw AppError.unauthorized();
    const id = routeParam(req.params.id, 'id');
    const input = updateMemberRoleSchema.parse(req.body);

    const target = await deps.prisma.user.findFirst({
      where: { id, tenantId: principal.tenantId },
    });
    if (!target) throw AppError.notFound('Member not found');
    if (target.id === principal.userId) {
      throw AppError.conflict('You cannot change your own role');
    }

    if (target.role === 'owner' && input.role !== 'owner') {
      const ownerCount = await deps.prisma.user.count({
        where: { tenantId: principal.tenantId, role: 'owner' },
      });
      if (ownerCount <= 1) {
        throw AppError.conflict('A tenant must keep at least one owner');
      }
    }

    const updated = await deps.prisma.user.update({
      where: { id: target.id },
      data: { role: input.role },
      select: { id: true, email: true, role: true, createdAt: true },
    });

    res.json({ data: updated });
  });

  return router;
}
