import http from 'node:http';
import {
  connectWithRetry,
  createLogger,
  createRedisClient,
  createShutdownManager,
  ensureRedisConnected,
  loadEnv,
} from '@hookrelay/core';
import { assertDatabaseReachable, createPrismaClient, disconnectDatabase } from '@hookrelay/db';
import { workerEnvSchema } from './config';
import { createWorkerMetrics } from './metrics';

/**
 * Phase 0 scope: the worker runtime. It owns its own process, dependency
 * checks, metrics endpoint and shutdown contract. The delivery processor and
 * the outbox relay are added on top of this runtime in the delivery phase.
 */
async function main(): Promise<void> {
  const env = loadEnv(workerEnvSchema);

  const logger = createLogger({
    service: env.SERVICE_NAME,
    level: env.LOG_LEVEL,
    pretty: env.LOG_PRETTY && env.NODE_ENV !== 'production',
  });

  const metrics = createWorkerMetrics(env.SERVICE_NAME);
  const prisma = createPrismaClient();
  const redis = createRedisClient(env.REDIS_URL, { maxRetriesPerRequest: null });

  const metricsServer = http.createServer((req, res) => {
    if (req.url === '/metrics') {
      res.setHeader('Content-Type', metrics.registry.contentType);
      metrics.registry.metrics().then(
        (body) => res.end(body),
        (error: unknown) => {
          res.statusCode = 500;
          res.end(String(error));
        },
      );
      return;
    }
    if (req.url === '/healthz') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          status: 'ok',
          service: env.SERVICE_NAME,
          uptimeSeconds: Math.round(process.uptime()),
          pid: process.pid,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });

  await new Promise<void>((resolve, reject) => {
    metricsServer.once('error', reject);
    metricsServer.listen(env.METRICS_PORT, env.HOST, () => resolve());
  });
  logger.info({ metricsPort: env.METRICS_PORT }, 'worker metrics server listening, awaiting dependencies');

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
    await disconnectDatabase(prisma).catch(() => undefined);
    process.exit(1);
  }

  logger.info({ concurrency: env.WORKER_CONCURRENCY }, 'worker dependencies reachable');

  const failures = { postgres: 0, redis: 0 };

  const heartbeat = setInterval(() => {
    void checkDependency('postgres', async () => {
      await assertDatabaseReachable(prisma);
    });
    void checkDependency('redis', async () => {
      await redis.ping();
    });
  }, env.HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  async function checkDependency(name: 'postgres' | 'redis', probe: () => Promise<void>): Promise<void> {
    try {
      await probe();
      failures[name] = 0;
      metrics.dependencyHealthy.set({ dependency: name }, 1);
    } catch (error) {
      failures[name] += 1;
      metrics.dependencyHealthy.set({ dependency: name }, 0);
      metrics.heartbeatFailures.set({ dependency: name }, failures[name]);
      logger.error({ err: error, dependency: name, consecutiveFailures: failures[name] }, 'dependency check failed');
      if (failures[name] >= env.MAX_CONSECUTIVE_HEALTH_FAILURES) {
        logger.fatal({ dependency: name }, 'dependency permanently unreachable, exiting for restart');
        process.exit(1);
      }
    }
  }

  const shutdown = createShutdownManager({
    logger,
    timeoutMs: 15_000,
    hooks: [
      { name: 'clear-heartbeat', fn: () => clearInterval(heartbeat) },
      {
        name: 'close-metrics-server',
        fn: () =>
          new Promise<void>((resolve) => {
            metricsServer.close(() => resolve());
            metricsServer.closeIdleConnections?.();
          }),
      },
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
  console.error('failed to start worker', error);
  process.exit(1);
});
