import { PrismaClient } from '@prisma/client';

/** Re-exported so apps never need a direct dependency on @prisma/client. */
export { Prisma } from '@prisma/client';
export type { PrismaClient };

/** Log levels accepted by the Prisma client. */
export type PrismaLogLevel = 'query' | 'info' | 'warn' | 'error';

const globalForPrisma = globalThis as unknown as { hookrelayPrisma?: PrismaClient };

export interface CreatePrismaOptions {
  log?: PrismaLogLevel[];
  datasourceUrl?: string;
}

/**
 * PrismaClient is cached on globalThis outside production so that a watch
 * reload does not leak one connection pool per reload.
 */
export function createPrismaClient(options: CreatePrismaOptions = {}): PrismaClient {
  const client = new PrismaClient({
    log: options.log ?? ['warn', 'error'],
    ...(options.datasourceUrl ? { datasources: { db: { url: options.datasourceUrl } } } : {}),
  });
  if (process.env.NODE_ENV !== 'production') {
    globalForPrisma.hookrelayPrisma = client;
  }
  return client;
}

export function getPrismaClient(options: CreatePrismaOptions = {}): PrismaClient {
  return globalForPrisma.hookrelayPrisma ?? createPrismaClient(options);
}

/** Cheap round trip used by the readiness probe. */
export async function assertDatabaseReachable(prisma: PrismaClient): Promise<void> {
  await prisma.$queryRawUnsafe('SELECT 1');
}

export async function disconnectDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$disconnect();
}
