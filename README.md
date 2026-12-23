# HookRelay

A multi-tenant webhook delivery platform: HTTP ingestion with idempotency keys, a
transactional outbox that guarantees accepted events are never lost, a separate
delivery worker with HMAC-signed payloads, exponential backoff with jitter, a
dead-letter queue with a replay API, per-tenant rate limiting, per-endpoint
circuit breakers, SSRF-protected endpoint URLs, and delivery logs with cursor
pagination.

> **Phase status:** Phase 0 (scaffold, infrastructure, health probes, database
> bootstrap) and Phase 1 (signup, login, API keys, RBAC) are complete. The
> remaining phases in `docs/ARCHITECTURE.md` are delivered one at a time.

## Stack

Node.js 22 · TypeScript 5 · Express 5 · PostgreSQL 16 · Prisma 5 · Redis 7 ·
BullMQ 5 · Zod 3 · Jest + Supertest · Docker Compose · Prometheus + Grafana ·
k6 · GitHub Actions

## Layout

```text
packages/core           shared config, logging, errors, redis, shutdown, security
packages/db             Prisma schema, migrations, client
apps/api                control plane HTTP API
apps/worker             delivery plane runtime (delivery processor lands in the delivery phase)
apps/mock-receiver      controllable webhook target used by the load tests
tests/unit              no infrastructure required
tests/contract          HTTP contract with in-memory doubles, no infrastructure required
tests/integration       needs a real Postgres and Redis
bench/                  k6 scenarios, benchmark harness and results (performance phase)
infra/                  prometheus and grafana provisioning
docs/                   architecture, benchmarks, deployment, runbook
```

## Quickstart

```bash
cp .env.example .env
npm install
npm run db:generate

docker compose up -d postgres redis
npm run db:deploy          # applies packages/db/prisma/migrations

npm run dev:api            # http://localhost:8080
npm run dev:worker         # worker runtime, metrics on :9464
npm run dev:mock           # mock receiver on :9099
```

Or run the whole stack in containers:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

| Service | URL |
|---|---|
| API | http://localhost:8080 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3000 (admin/admin) |
| Mock receiver | http://localhost:9099 |

## API (v1)

Human traffic uses a JWT bearer token, machine traffic uses an API key. The tenant
always comes from the verified credential, never from a request field.

```text
POST   /v1/auth/signup         create a tenant and its owner, returns a token
POST   /v1/auth/login          exchange email + password for a token
GET    /v1/auth/me             the signed in user, tenant and permissions

GET    /v1/api-keys            list the tenant keys (never the secret)
POST   /v1/api-keys            create a key, the secret is returned once
DELETE /v1/api-keys/:id        revoke a key

GET    /v1/members             list the tenant members
POST   /v1/members             add a member (admin or member)
PATCH  /v1/members/:id/role    change a role (owner only)

GET    /healthz  /readyz  /metrics
```

### Roles

| Permission | owner | admin | member |
|---|---|---|---|
| read members, endpoints, events, deliveries | yes | yes | yes |
| create API keys, endpoints, replay deliveries | yes | yes | no |
| add members | yes | yes | no |
| change roles | yes | no | no |

API keys carry machine scopes only (`events:write`, `deliveries:replay`, …) and can
never manage members.

## Commands

```bash
npm run build            # compile every workspace
npm run typecheck        # tsc --noEmit across the repo
npm run lint             # eslint, type aware
npm run format:check     # prettier
npm test                 # unit + contract (no infrastructure)
npm run test:unit        # no infrastructure
npm run test:contract    # no infrastructure
npm run test:integration # needs postgres and redis
npm run test:all         # every suite
npm run db:generate      # regenerate the Prisma client
npm run db:migrate       # create and apply a migration (development)
npm run db:deploy        # apply existing migrations (production, CI)
npm run db:studio        # browse the data
```

## Tests

| Suite | Needs | Command |
|---|---|---|
| unit | nothing | `npm run test:unit` |
| contract | nothing | `npm run test:contract` |
| integration | Postgres + Redis | `npm run test:integration` |

The integration suite and the Docker image build are executed by GitHub Actions
with service containers, so a green CI run is the proof that the database backed
behaviour works.

## Documentation

- `docs/ARCHITECTURE.md` - architecture, schema, phases, benchmark plan
- `docs/BENCHMARKS.md` - performance results (empty until a real run)
- `docs/DEPLOYMENT.md` - single VPS deployment guide (final phase)
