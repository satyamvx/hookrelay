import request from 'supertest';
import { createLogger, createRedisClient } from '@hookrelay/core';
import { assertDatabaseReachable, createPrismaClient } from '@hookrelay/db';
import { createApp } from '../../apps/api/src/server';

const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://hookrelay:hookrelay@localhost:5432/hookrelay?schema=public';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

/**
 * These tests talk to a real Postgres and a real Redis.
 *
 *   docker compose up -d postgres redis
 *   npm run db:deploy
 *   npm run test:integration
 *
 * GitHub Actions runs the same suite with service containers, so a green CI
 * run is the proof that the database backed behaviour works.
 */
describe('health endpoints against real dependencies', () => {
  const logger = createLogger({ service: 'integration-test', level: 'silent' });
  const prisma = createPrismaClient({ datasourceUrl: DATABASE_URL });
  const redis = createRedisClient(REDIS_URL, { maxRetriesPerRequest: 1 });
  const { app, readiness } = createApp({
    prisma,
    redis,
    logger,
    serviceName: 'hookrelay-api',
    jwtSecret: 'integration-test-jwt-secret-at-least-32-chars',
    apiKeyPepper: 'integration-test-pepper',
  });

  beforeAll(async () => {
    try {
      await assertDatabaseReachable(prisma);
      if (redis.status === 'wait' || redis.status === 'end') {
        await redis.connect();
      }
      await redis.ping();
    } catch (error) {
      throw new Error(
        'Postgres and Redis must be reachable to run the integration suite. ' +
          'Start them with "docker compose up -d postgres redis" and apply the ' +
          'migrations with "npm run db:deploy". Original error: ' +
          String(error),
      );
    }
    readiness.markReady();
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  it('reports liveness without touching dependencies', async () => {
    const response = await request(app).get('/healthz');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.pid).toBe(process.pid);
  });

  it('reports readiness when postgres and redis answer', async () => {
    const response = await request(app).get('/readyz');
    expect(response.status).toBe(200);
    expect(response.body.checks.postgres.ok).toBe(true);
    expect(response.body.checks.redis.ok).toBe(true);
  });

  it('stops reporting ready once shutdown starts', async () => {
    readiness.markNotReady();
    const response = await request(app).get('/readyz');
    expect(response.status).toBe(503);
    readiness.markReady();
  });

  it('exposes prometheus metrics', async () => {
    const response = await request(app).get('/metrics');
    expect(response.status).toBe(200);
    expect(response.text).toContain('hookrelay_http_requests_total');
  });

  it('answers unknown routes with a problem document', async () => {
    const response = await request(app).get('/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('not_found');
    expect(response.headers['content-type']).toContain('application/problem+json');
  });

  it('echoes a valid request id', async () => {
    const response = await request(app).get('/healthz').set('x-request-id', 'abc-123');
    expect(response.headers['x-request-id']).toBe('abc-123');
  });

  it('replaces an invalid request id', async () => {
    const response = await request(app).get('/healthz').set('x-request-id', 'not valid id!');
    expect(response.headers['x-request-id']).not.toBe('not valid id!');
  });
});
