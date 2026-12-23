import type { PrismaClient } from '@hookrelay/db';
import { hashPassword } from '@hookrelay/core';

/**
 * Truncates every application table so each integration file starts from a
 * known state. Order does not matter because of CASCADE.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "DeliveryAttempt", "DeadLetter", "Delivery", "OutboxEvent", ' +
      '"Event", "EndpointSubscription", "Endpoint", "EventType", "ApiKey", "User", "Tenant" ' +
      'RESTART IDENTITY CASCADE',
  );
}

export const TEST_JWT_SECRET = 'integration-test-jwt-secret-at-least-32-chars';
export const TEST_API_KEY_PEPPER = 'integration-test-pepper';
export const TEST_PASSWORD = 'a-very-strong-test-password';

export interface TestPrincipal {
  accessToken: string;
  tenantId: string;
  userId: string;
  email: string;
}

/** Creates a tenant with one owner and returns a signed in principal. */
export async function signupTenant(
  prisma: PrismaClient,
  auth: { issueAccessToken(user: { id: string; tenantId: string; role: string }): string },
  options: { name: string; slug: string; email: string; password?: string },
): Promise<TestPrincipal> {
  const password = options.password ?? TEST_PASSWORD;
  const tenant = await prisma.tenant.create({
    data: { name: options.name, slug: options.slug, plan: 'free', status: 'active' },
  });
  const user = await prisma.user.create({
    data: {
      tenantId: tenant.id,
      email: options.email,
      passwordHash: await hashPassword(password),
      role: 'owner',
    },
  });
  return {
    accessToken: auth.issueAccessToken(user),
    tenantId: tenant.id,
    userId: user.id,
    email: user.email,
  };
}
