import express from 'express';
import request from 'supertest';
import type { PrismaClient } from '@hookrelay/db';
import type Redis from 'ioredis';
import { createLogger, generateApiKey, hashApiKey, signAccessToken } from '@hookrelay/core';
import { createApp } from '../../apps/api/src/server';
import { createAuthMiddleware } from '../../apps/api/src/middleware/auth';
import { errorHandler } from '../../apps/api/src/middleware/error-handler';
import { AuthService } from '../../apps/api/src/auth/service';

const PEPPER = 'contract-test-pepper';
const JWT_SECRET = 'contract-test-jwt-secret-at-least-32-chars';

/**
 * Credential handling without a database. The datastores are replaced by
 * in-memory doubles, so these tests cover the whole authentication path:
 * header parsing, token verification, key lookup, revocation and expiry.
 */
interface KeyRecord {
  id: string;
  tenantId: string;
  prefix: string;
  keyHash: string;
  scopes: string[];
  revokedAt: Date | null;
  expiresAt: Date | null;
  tenant: { status: string };
}

function createPrismaDouble(keyRecord: KeyRecord | null) {
  const apiKeyFindUnique = jest.fn().mockResolvedValue(keyRecord);
  const userFindUnique = jest.fn().mockResolvedValue(null);
  const prisma = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    $disconnect: jest.fn().mockResolvedValue(undefined),
    user: { findUnique: userFindUnique },
    apiKey: { findUnique: apiKeyFindUnique, update: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaClient;
  return { prisma, apiKeyFindUnique, userFindUnique };
}

function createRedisDouble(): Redis {
  return {
    status: 'ready',
    ping: jest.fn().mockResolvedValue('PONG'),
    quit: jest.fn().mockResolvedValue('OK'),
  } as unknown as Redis;
}

function machineApp(prisma: PrismaClient): express.Express {
  const auth = new AuthService({
    prisma,
    jwtSecret: JWT_SECRET,
    jwtExpiresIn: '15m',
    apiKeyPepper: PEPPER,
  });
  const { requireApiKey } = createAuthMiddleware(auth);
  const app = express();
  app.get('/whoami', requireApiKey, (req, res) => {
    res.json({ tenantId: req.principal?.tenantId, scopes: req.principal?.scopes });
  });
  // The real app answers errors with problem+json, so the mini app does too.
  app.use(errorHandler(createLogger({ service: 'contract-test', level: 'silent' })));
  return app;
}

describe('api key authentication', () => {
  it('rejects a request without a key', async () => {
    const { prisma } = createPrismaDouble(null);
    const response = await request(machineApp(prisma)).get('/whoami');
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('unauthorized');
  });

  it('rejects a key that is not in the database', async () => {
    const { prisma } = createPrismaDouble(null);
    const generated = generateApiKey(PEPPER);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(401);
  });

  it('rejects a key whose secret does not match the stored hash', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: hashApiKey(PEPPER, 'a-different-secret'),
      scopes: ['events:write'],
      revokedAt: null,
      expiresAt: null,
      tenant: { status: 'active' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(401);
  });

  it('rejects a revoked key', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes: ['events:write'],
      revokedAt: new Date(),
      expiresAt: null,
      tenant: { status: 'active' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(401);
    expect(response.body.detail).toContain('revoked');
  });

  it('rejects an expired key', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes: ['events:write'],
      revokedAt: null,
      expiresAt: new Date(Date.now() - 1000),
      tenant: { status: 'active' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(401);
    expect(response.body.detail).toContain('expired');
  });

  it('rejects a key of a suspended tenant', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes: ['events:write'],
      revokedAt: null,
      expiresAt: null,
      tenant: { status: 'suspended' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(403);
  });

  it('accepts a valid key and resolves the tenant and scopes', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes: ['events:write', 'events:read'],
      revokedAt: null,
      expiresAt: null,
      tenant: { status: 'active' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('x-api-key', generated.plaintext);
    expect(response.status).toBe(200);
    expect(response.body.tenantId).toBe('tenant-1');
    expect(response.body.scopes).toEqual(['events:write', 'events:read']);
  });

  it('accepts the key through the Authorization header as well', async () => {
    const generated = generateApiKey(PEPPER);
    const record: KeyRecord = {
      id: 'key-1',
      tenantId: 'tenant-1',
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes: ['events:write'],
      revokedAt: null,
      expiresAt: null,
      tenant: { status: 'active' },
    };
    const { prisma } = createPrismaDouble(record);
    const response = await request(machineApp(prisma))
      .get('/whoami')
      .set('authorization', 'ApiKey ' + generated.plaintext);
    expect(response.status).toBe(200);
  });
});

describe('user authentication', () => {
  it('rejects a request without a token', async () => {
    const { prisma } = createPrismaDouble(null);
    const logger = createLogger({ service: 'contract-test', level: 'silent' });
    const { app } = createApp({
      prisma,
      redis: createRedisDouble(),
      logger,
      serviceName: 'hookrelay-api',
      jwtSecret: JWT_SECRET,
      apiKeyPepper: PEPPER,
    });
    const response = await request(app).get('/v1/me');
    expect(response.status).toBe(401);
  });

  it('rejects a token whose user no longer exists', async () => {
    const { prisma, userFindUnique } = createPrismaDouble(null);
    const logger = createLogger({ service: 'contract-test', level: 'silent' });
    const { app } = createApp({
      prisma,
      redis: createRedisDouble(),
      logger,
      serviceName: 'hookrelay-api',
      jwtSecret: JWT_SECRET,
      apiKeyPepper: PEPPER,
    });
    const token = signAccessToken({
      userId: 'deleted-user',
      tenantId: 'tenant-1',
      role: 'owner',
      secret: JWT_SECRET,
      expiresIn: '15m',
    });
    const response = await request(app).get('/v1/me').set('authorization', 'Bearer ' + token);
    expect(response.status).toBe(401);
    expect(userFindUnique).toHaveBeenCalled();
  });

  it('rejects a token signed with another secret', async () => {
    const { prisma } = createPrismaDouble(null);
    const logger = createLogger({ service: 'contract-test', level: 'silent' });
    const { app } = createApp({
      prisma,
      redis: createRedisDouble(),
      logger,
      serviceName: 'hookrelay-api',
      jwtSecret: JWT_SECRET,
      apiKeyPepper: PEPPER,
    });
    const token = signAccessToken({
      userId: 'user-1',
      tenantId: 'tenant-1',
      role: 'owner',
      secret: 'a-different-secret-that-is-long-enough',
      expiresIn: '15m',
    });
    const response = await request(app).get('/v1/me').set('authorization', 'Bearer ' + token);
    expect(response.status).toBe(401);
  });
});
