import request from 'supertest';
import type { PrismaClient } from '@hookrelay/db';
import type Redis from 'ioredis';
import { createLogger } from '@hookrelay/core';
import { createApp } from '../../apps/api/src/server';

/**
 * HTTP contract tests. The datastores are replaced by in-memory doubles, so
 * these tests need no infrastructure and always run. The behaviour that
 * depends on a real Postgres lives in tests/integration.
 */
const queryRawUnsafe = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
const disconnect = jest.fn().mockResolvedValue(undefined);
const ping = jest.fn().mockResolvedValue('PONG');

function createPrismaDouble(): PrismaClient {
  return {
    $queryRawUnsafe: queryRawUnsafe,
    $disconnect: disconnect,
  } as unknown as PrismaClient;
}

function createRedisDouble(): Redis {
  return {
    status: 'ready',
    ping: ping,
    quit: jest.fn().mockResolvedValue('OK'),
  } as unknown as Redis;
}

describe('http contract', () => {
  const logger = createLogger({ service: 'contract-test', level: 'silent' });
  const prisma = createPrismaDouble();
  const redis = createRedisDouble();
  const { app, readiness } = createApp({
    prisma,
    redis,
    logger,
    serviceName: 'hookrelay-api',
    jwtSecret: 'contract-test-jwt-secret-at-least-32-chars',
    apiKeyPepper: 'contract-test-pepper',
  });

  beforeAll(() => readiness.markReady());
  afterAll(() => readiness.markNotReady());

  it('answers the liveness probe without touching the datastores', async () => {
    const response = await request(app).get('/healthz');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ok', service: 'hookrelay-api' });
    expect(response.body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('answers the readiness probe after the dependency check', async () => {
    const response = await request(app).get('/readyz');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ready');
    expect(response.body.checks.postgres.ok).toBe(true);
    expect(response.body.checks.redis.ok).toBe(true);
  });

  it('reports not ready while shutting down', async () => {
    readiness.markNotReady();
    const response = await request(app).get('/readyz');
    expect(response.status).toBe(503);
    expect(response.body.status).toBe('not_ready');
    readiness.markReady();
  });

  it('exposes prometheus metrics with the request counted', async () => {
    await request(app).get('/healthz');
    const response = await request(app).get('/metrics');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.text).toContain('hookrelay_http_requests_total');
    expect(response.text).toContain('hookrelay_http_request_duration_seconds');
  });

  it('returns a problem document for an unknown route', async () => {
    const response = await request(app).get('/nope');
    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'not_found', instance: '/nope' });
    expect(response.body.requestId).toBeDefined();
  });

  it('returns a problem document for a malformed body', async () => {
    const response = await request(app)
      .post('/v1/events')
      .set('content-type', 'application/json')
      .send('{ not json');
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('validation_error');
  });

  it('keeps a valid request id and replaces an invalid one', async () => {
    const kept = await request(app).get('/healthz').set('x-request-id', 'trace-42');
    expect(kept.headers['x-request-id']).toBe('trace-42');

    const replaced = await request(app).get('/healthz').set('x-request-id', 'bad id!');
    expect(replaced.headers['x-request-id']).not.toBe('bad id!');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not advertise the framework', async () => {
    const response = await request(app).get('/healthz');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
});
