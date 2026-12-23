import http from 'node:http';
import {
  closeHttpServer,
  connectWithRetry,
  createLogger,
  createRedisClient,
  createShutdownManager,
  ensureRedisConnected,
  loadEnv,
} from '@hookrelay/core';
import { assertDatabaseReachable, createPrismaClient, disconnectDatabase } from '@hookrelay/db';
import { apiEnvSchema, parseCorsOrigins } from './config';
import { createApp } from './server';

async function main(): Promise<void> {
  const env = loadEnv(apiEnvSchema);

  const logger = createLogger({
    service: env.SERVICE_NAME,
    level: env.LOG_LEVEL,
    pretty: env.LOG_PRETTY && env.NODE_ENV !== 'production',
  });

  const prisma = createPrismaClient();
  const redis = createRedisClient(env.REDIS_URL, { maxRetriesPerRequest: 1 });

  const { app, readiness } = createApp({
    prisma,
    redis,
    logger,
    serviceName: env.SERVICE_NAME,
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
    apiKeyPepper: env.API_KEY_PEPPER,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.PORT, env.HOST, () => resolve());
  });
  logger.info({ port: env.PORT, host: env.HOST, pid: process.pid }, 'api listening, awaiting dependencies');

  // The socket is open before the dependencies are checked on purpose: liveness
  // must not depend on Postgres being up, and readiness must report the truth.
  try {
    await connectWithRetry({
      name: 'postgres',
      attempts: 5,
      delayMs: 1_000,
      logger,
      connect: () => assertDatabaseReachable(prisma),
    });
    await connectWithRetry({
      name: 'redis',
      attempts: 5,
      delayMs: 1_000,
      logger,
      connect: () => ensureRedisConnected(redis),
    });
  } catch (error) {
    logger.fatal({ err: error }, 'could not reach the required dependencies, exiting');
    await closeHttpServer(server).catch(() => undefined);
    await disconnectDatabase(prisma).catch(() => undefined);
    process.exit(1);
  }

  readiness.markReady();
  logger.info('api ready');

  const shutdown = createShutdownManager({
    logger,
    timeoutMs: 15_000,
    hooks: [
      { name: 'mark-not-ready', fn: () => readiness.markNotReady() },
      { name: 'close-http-server', fn: () => closeHttpServer(server) },
      { name: 'close-redis', fn: () => redis.quit() },
      { name: 'close-prisma', fn: () => disconnectDatabase(prisma) },
    ],
  });
  shutdown.install();

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception');
    void shutdown.shutdown('uncaughtException');
  });
}

main().catch((error: unknown) => {
  console.error('failed to start api', error);
  process.exit(1);
});
