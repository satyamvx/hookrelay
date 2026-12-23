import express from 'express';
import request from 'supertest';
import { createPrismaClient, type PrismaClient } from '@hookrelay/db';
import { createLogger, createRedisClient } from '@hookrelay/core';
import { createApp } from '../../apps/api/src/server';
import { createAuthMiddleware } from '../../apps/api/src/middleware/auth';
import { resetDatabase, TEST_API_KEY_PEPPER, TEST_JWT_SECRET, TEST_PASSWORD } from './helpers';

const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://hookrelay:hookrelay@localhost:5432/hookrelay?schema=public';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

describe('auth, tenancy and api keys', () => {
  const prisma: PrismaClient = createPrismaClient({ datasourceUrl: DATABASE_URL });
  const redis = createRedisClient(REDIS_URL, { maxRetriesPerRequest: 1 });
  const logger = createLogger({ service: 'integration-test', level: 'silent' });
  const { app, auth } = createApp({
    prisma,
    redis,
    logger,
    serviceName: 'hookrelay-api',
    jwtSecret: TEST_JWT_SECRET,
    apiKeyPepper: TEST_API_KEY_PEPPER,
  });

  beforeAll(async () => {
    try {
      await prisma.$queryRawUnsafe('SELECT 1');
      if (redis.status === 'wait' || redis.status === 'end') await redis.connect();
      await redis.ping();
    } catch (error) {
      throw new Error(
        'Postgres and Redis must be reachable. Start them with ' +
          '"docker compose up -d postgres redis" and run "npm run db:deploy". Cause: ' +
          String(error),
      );
    }
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  describe('signup', () => {
    it('creates the tenant and its owner and returns an access token', async () => {
      const response = await request(app).post('/v1/auth/signup').send({
        name: 'Acme Inc',
        slug: 'acme',
        email: 'owner@acme.test',
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(201);
      expect(response.body.tenant.slug).toBe('acme');
      expect(response.body.user.role).toBe('owner');
      expect(typeof response.body.accessToken).toBe('string');

      const tenant = await prisma.tenant.findUnique({ where: { slug: 'acme' } });
      expect(tenant).not.toBeNull();
      const user = await prisma.user.findUnique({ where: { email: 'owner@acme.test' } });
      expect(user?.tenantId).toBe(tenant?.id);
    });

    it('rejects a duplicate slug', async () => {
      const response = await request(app).post('/v1/auth/signup').send({
        name: 'Acme Two',
        slug: 'acme',
        email: 'other@acme.test',
        password: TEST_PASSWORD,
      });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('conflict');
    });

    it('rejects a duplicate email', async () => {
      const response = await request(app).post('/v1/auth/signup').send({
        name: 'Acme Three',
        slug: 'acme-three',
        email: 'owner@acme.test',
        password: TEST_PASSWORD,
      });
      expect(response.status).toBe(409);
    });

    it('rejects a weak password', async () => {
      const response = await request(app).post('/v1/auth/signup').send({
        name: 'Acme Four',
        slug: 'acme-four',
        email: 'four@acme.test',
        password: 'short',
      });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('validation_error');
    });

    it('rejects an invalid slug', async () => {
      const response = await request(app).post('/v1/auth/signup').send({
        name: 'Acme Five',
        slug: 'Not A Slug',
        email: 'five@acme.test',
        password: TEST_PASSWORD,
      });
      expect(response.status).toBe(400);
    });
  });

  describe('login', () => {
    it('returns a token for the right password', async () => {
      const response = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: TEST_PASSWORD });
      expect(response.status).toBe(200);
      expect(typeof response.body.accessToken).toBe('string');
      expect(response.body.user.email).toBe('owner@acme.test');
    });

    it('rejects the wrong password', async () => {
      const response = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: 'not-the-password' });
      expect(response.status).toBe(401);
      expect(response.body.detail).not.toContain('password');
    });

    it('does not reveal whether an email exists', async () => {
      const unknown = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'nobody@acme.test', password: TEST_PASSWORD });
      const wrongPassword = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: 'not-the-password' });
      expect(unknown.status).toBe(401);
      expect(wrongPassword.status).toBe(401);
      expect(unknown.body.detail).toBe(wrongPassword.body.detail);
    });
  });

  describe('me', () => {
    it('returns the caller and their tenant', async () => {
      const login = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: TEST_PASSWORD });
      const response = await request(app)
        .get('/v1/me')
        .set('authorization', 'Bearer ' + login.body.accessToken);
      expect(response.status).toBe(200);
      expect(response.body.user.email).toBe('owner@acme.test');
      expect(response.body.tenant.slug).toBe('acme');
    });

    it('requires a token', async () => {
      const response = await request(app).get('/v1/me');
      expect(response.status).toBe(401);
    });

    it('rejects a tampered token', async () => {
      const response = await request(app).get('/v1/me').set('authorization', 'Bearer not.a.token');
      expect(response.status).toBe(401);
    });
  });

  describe('api keys', () => {
    let ownerToken = '';
    let ownerTenantId = '';

    beforeAll(async () => {
      const login = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: TEST_PASSWORD });
      ownerToken = login.body.accessToken as string;
      const me = await request(app).get('/v1/me').set('authorization', 'Bearer ' + ownerToken);
      ownerTenantId = me.body.tenant.id as string;
    });

    it('returns the key exactly once and never again', async () => {
      const created = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ name: 'ingest key', scopes: ['events:write'] });

      expect(created.status).toBe(201);
      expect(typeof created.body.key).toBe('string');
      expect(created.body.key.startsWith('hrk_live_')).toBe(true);

      const listed = await request(app)
        .get('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken);
      expect(listed.status).toBe(200);
      const record = listed.body.data.find((item: { id: string }) => item.id === created.body.id);
      expect(record).toBeDefined();
      expect(record.key).toBeUndefined();
      expect(record.keyHash).toBeUndefined();
      expect(record.prefix).toBe(created.body.prefix);
    });

    it('authenticates a request with the key', async () => {
      const created = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ name: 'machine key', scopes: ['events:write'] });

      // The routes that consume API keys arrive with the ingestion phase.
      // The production middleware is mounted here so the credential path is
      // covered end to end against the real database.
      const machine = express();
      machine.use(express.json());
      const { requireApiKey } = createAuthMiddleware(auth);
      machine.get('/whoami', requireApiKey, (req, res) => {
        res.json({ tenantId: req.principal?.tenantId, scopes: req.principal?.scopes });
      });

      const ok = await request(machine).get('/whoami').set('x-api-key', created.body.key);
      expect(ok.status).toBe(200);
      expect(ok.body.tenantId).toBe(ownerTenantId);
      expect(ok.body.scopes).toEqual(['events:write']);

      const bad = await request(machine).get('/whoami').set('x-api-key', 'hrk_live_bogus.nope');
      expect(bad.status).toBe(401);
    });

    it('rejects a revoked key', async () => {
      const created = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ name: 'temporary key', scopes: ['events:write'] });

      const revoke = await request(app)
        .delete('/v1/api-keys/' + created.body.id)
        .set('authorization', 'Bearer ' + ownerToken);
      expect(revoke.status).toBe(204);

      const machine = express();
      const { requireApiKey } = createAuthMiddleware(auth);
      machine.get('/whoami', requireApiKey, (req, res) => {
        res.json({ tenantId: req.principal?.tenantId });
      });

      const after = await request(machine).get('/whoami').set('x-api-key', created.body.key);
      expect(after.status).toBe(401);
    });

    it('hides another tenant keys behind a 404', async () => {
      const other = await request(app).post('/v1/auth/signup').send({
        name: 'Globex',
        slug: 'globex',
        email: 'owner@globex.test',
        password: TEST_PASSWORD,
      });
      const otherToken = other.body.accessToken as string;

      const mine = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ name: 'acme key', scopes: ['events:write'] });

      const response = await request(app)
        .delete('/v1/api-keys/' + mine.body.id)
        .set('authorization', 'Bearer ' + otherToken);
      expect(response.status).toBe(404);
    });

    it('rejects scopes that do not exist', async () => {
      const response = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ name: 'bad scope', scopes: ['members:write'] });
      expect(response.status).toBe(400);
    });
  });

  describe('roles', () => {
    let ownerToken = '';
    let memberToken = '';

    beforeAll(async () => {
      const login = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'owner@acme.test', password: TEST_PASSWORD });
      ownerToken = login.body.accessToken as string;

      const created = await request(app)
        .post('/v1/members')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ email: 'member@acme.test', password: TEST_PASSWORD, role: 'member' });
      expect(created.status).toBe(201);

      const memberLogin = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'member@acme.test', password: TEST_PASSWORD });
      memberToken = memberLogin.body.accessToken as string;
    });

    it('lets a member read but not write api keys', async () => {
      const read = await request(app).get('/v1/api-keys').set('authorization', 'Bearer ' + memberToken);
      expect(read.status).toBe(200);

      const write = await request(app)
        .post('/v1/api-keys')
        .set('authorization', 'Bearer ' + memberToken)
        .send({ name: 'member key', scopes: ['events:write'] });
      expect(write.status).toBe(403);
      expect(write.body.code).toBe('forbidden');
    });

    it('lets an owner change a role but not an admin', async () => {
      const me = await request(app).get('/v1/me').set('authorization', 'Bearer ' + ownerToken);
      const members = await request(app)
        .get('/v1/members')
        .set('authorization', 'Bearer ' + ownerToken);
      const member = members.body.data.find(
        (item: { email: string }) => item.email === 'member@acme.test',
      );

      const promoted = await request(app)
        .patch('/v1/members/' + member.id + '/role')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ role: 'admin' });
      expect(promoted.status).toBe(200);
      expect(promoted.body.data.role).toBe('admin');

      const demoted = await request(app)
        .patch('/v1/members/' + member.id + '/role')
        .set('authorization', 'Bearer ' + memberToken)
        .send({ role: 'member' });
      expect(demoted.status).toBe(403);
      expect(me.status).toBe(200);
    });

    it('refuses to demote the last owner', async () => {
      const me = await request(app).get('/v1/me').set('authorization', 'Bearer ' + ownerToken);
      const response = await request(app)
        .patch('/v1/members/' + me.body.user.id + '/role')
        .set('authorization', 'Bearer ' + ownerToken)
        .send({ role: 'member' });
      expect(response.status).toBe(409);
    });

    it('only lets an owner create an admin', async () => {
      const memberLogin = await request(app)
        .post('/v1/auth/login')
        .send({ email: 'member@acme.test', password: TEST_PASSWORD });
      const token = memberLogin.body.accessToken as string;

      const response = await request(app)
        .post('/v1/members')
        .set('authorization', 'Bearer ' + token)
        .send({ email: 'admin2@acme.test', password: TEST_PASSWORD, role: 'admin' });
      expect(response.status).toBe(403);
    });
  });
});
