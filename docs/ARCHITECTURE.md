# HookRelay — Architecture, Schema & Delivery Plan

> Multi-tenant webhook delivery platform. Node.js + TypeScript, Express, PostgreSQL + Prisma,
> Redis + BullMQ, Zod, Jest/Supertest, Docker Compose, Prometheus/Grafana, k6, GitHub Actions.
>
> Status: **design proposal — awaiting approval before any code is written.**
> This document contains zero measured performance numbers by design; see §12.

---

## 1. What HookRelay is

A production-style webhook **ingestion + delivery** platform with hard multi-tenant isolation.

Three planes, deliberately separated:

| Plane | Process | Responsibility | Failure impact |
|---|---|---|---|
| Control | `api` | Auth, tenants, endpoints, ingestion API, delivery queries | Client-facing latency |
| Relay | `relay` | Drains the transactional outbox → enqueues delivery jobs | Delivery latency (ingestion unaffected) |
| Delivery | `worker` | Signs, sends, retries, circuit-breaks, dead-letters | Delivery success rate |

Acceptance rules that shape the design:

1. An event that returns **200 to the client is durably stored** and **will eventually be delivered**
   (or land in the DLQ, visibly). No "accepted then lost" window.
2. Delivery is **at-least-once**; every attempt is recorded; receivers can dedupe using the outbound
   `Idempotency-Key`.
3. **One noisy tenant can never hurt another tenant** (rate limits, per-endpoint breakers, per-tenant
   queues are logical — a global physical queue with per-tenant fairness).
4. **A compromised/naive tenant cannot use us to scan internal networks** (SSRF guard on every hop).
5. Everything is **observable**: structured logs, Prometheus metrics, health probes, delivery audit log.

---

## 2. System architecture

```mermaid
flowchart TB
  subgraph clients[Clients]
    C1[Console / SDK / CI]
  end

  subgraph api[api process — Express]
    GW[Router + Zod validation]
    AU[JWT session + API key auth]
    RL[Redis token bucket limiter]
    ING[Ingestion service]
    DLQ[Delivery log + replay API]
  end

  subgraph relay[relay process]
    RP[Outbox poller<br/>SELECT ... FOR UPDATE SKIP LOCKED]
  end

  subgraph worker[worker process — BullMQ]
    QM[Queue webhook.delivery]
    CB[Circuit breaker check]
    SG[SSRF-guarded sender]
    HS[HMAC signer]
  end

  PG[(PostgreSQL<br/>events · outbox · deliveries · attempts)]
  RD[(Redis<br/>queues · limits · breaker state)]
  EXT[Customer endpoint]
  OBS[Prometheus → Grafana]

  C1 --> GW
  GW --> AU --> ING
  GW --> RL
  GW --> DLQ
  ING -->|single tx: event + outbox row| PG
  RP -->|poll pending rows| PG
  RP -->|enqueue delivery job| QM
  QM --> CB --> SG --> HS --> EXT
  SG -->|append attempt + update delivery| PG
  CB <--> RD
  RL <--> RD
  API --> OBS
  WORKER --> OBS
```

### 2.1 End-to-end request lifecycle

1. **Ingest** — `POST /v1/events` with `Authorization: Bearer <api-key>`.
   Zod parses the body. The tenant is resolved from the API key hash.
2. **Rate limit** — Redis token bucket per tenant. Over limit → `429` + `Retry-After`, nothing written.
3. **Idempotency** — `Idempotency-Key` header (optional). A unique constraint on
   `(tenant_id, idempotency_key)` makes duplicates physically impossible.
   Same key + same body hash → replay the original `201` response (same `event_id`).
   Same key + different body hash → `409`.
4. **Transactional write** — in *one* Postgres transaction: insert `events` row, resolve matching
   `EndpointSubscription`s, insert `delivery` rows (status `pending`), insert `outbox_events` row
   (status `pending`). Commit. Only then does the API answer `201`.
   → If the API dies before commit, the client got no 200 and can retry safely.
   → If the API dies after commit, the outbox row exists and the relay will pick it up.
5. **Relay** — the `relay` process polls `outbox_events WHERE status='pending' AND available_at <= now()`
   using `FOR UPDATE SKIP LOCKED` (multi-instance safe, no distributed lock needed), marks rows
   `published`, and enqueues one BullMQ job per `delivery` row.
6. **Deliver** — the `worker` takes the job, checks the endpoint circuit breaker, re-validates the
   URL (SSRF), signs the payload (HMAC + timestamp), sends it with a timeout, records the attempt.
7. **Retry / dead-letter** — retryable failure → schedule with exponential backoff + jitter.
   Non-retryable (4xx except 408/425/429) or attempts exhausted → `delivery.status='dead'` +
   a `dead_letters` row.
8. **Replay** — `POST /v1/deliveries/:id/replay` resets the attempt budget for a dead/failed
   delivery and enqueues it again, linking `replay_of` to the original.

### 2.2 Why an outbox and not "write then publish"

Publishing to Redis *after* a Postgres commit has a failure window: the process can die between
COMMIT and PUBLISH and the event is gone forever — the exact bug this project exists to avoid.
The outbox closes that window by making the DB the single source of truth; the relay is a
*replayable* projector that can be restarted at any time. At-least-once comes from the outbox and
from BullMQ's own job retry semantics; exactly-once is impossible across a network boundary, so
we ship an outbound idempotency key instead of pretending.

---

## 3. Database schema (PostgreSQL / Prisma)

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ─────────────────────────────── tenancy & auth ───────────────────────────────

model Tenant {
  id        String   @id @default(uuid()) @db.Uuid
  name      String
  slug      String   @unique
  plan      String   @default("free")          // free | pro | enterprise
  status    String   @default("active")        // active | suspended
  users     User[]
  apiKeys   ApiKey[]
  endpoints Endpoint[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model User {
  id           String   @id @default(uuid()) @db.Uuid
  tenantId     String   @db.Uuid
  tenant       Tenant   @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  email        String   @unique
  passwordHash String                            // argon2id
  role         String   @default("member")        // owner | admin | member
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  @@index([tenantId])
}

model ApiKey {
  id         String    @id @default(uuid()) @db.Uuid
  tenantId   String    @db.Uuid
  tenant     Tenant    @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  name       String
  prefix     String    @unique                  // hrk_live_a1b2c3 — indexed, not secret
  keyHash    String                            // sha256(full key) — never stores the key
  scopes     String[]  @default([])
  lastUsedAt DateTime?
  expiresAt  DateTime?
  revokedAt  DateTime?
  createdAt  DateTime  @default(now())
  @@index([tenantId, createdAt(sort: Desc)])
}

// ─────────────────────────────── catalogue & config ───────────────────────────

model EventType {
  id          String  @id @default(uuid()) @db.Uuid
  tenantId    String? @db.Uuid                  // null = platform catalogue
  key         String                           // "order.created"
  description String?
  schema      Json?                            // optional JSON Schema for the payload
  createdAt   DateTime @default(now())
  @@unique([tenantId, key])
  @@index([key])
}

model Endpoint {
  id          String  @id @default(uuid()) @db.Uuid
  tenantId    String  @db.Uuid
  tenant      Tenant  @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  url         String
  secretEnc   String                           // AES-256-GCM ciphertext of the signing secret
  description String?
  status      String  @default("active")       // active | paused | disabled
  timeoutMs   Int     @default(5000)
  maxRetries  Int     @default(5)
  headers     Json    @default("{}")            // static extra headers
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  subscriptions EndpointSubscription[]
  deliveries   Delivery[]
  @@index([tenantId, createdAt(sort: Desc)])
}

model EndpointSubscription {
  id         String    @id @default(uuid()) @db.Uuid
  endpointId String    @db.Uuid
  eventTypeId String   @db.Uuid
  endpoint   Endpoint  @relation(fields: [endpointId], references: [id], onDelete: Cascade)
  eventType  EventType @relation(fields: [eventTypeId], references: [id], onDelete: Cascade)
  createdAt  DateTime  @default(now())
  @@unique([endpointId, eventTypeId])
  @@index([eventTypeId])
}

// ─────────────────────────────────── ingest ──────────────────────────────────

model Event {
  id             String   @id @default(uuid()) @db.Uuid
  tenantId       String   @db.Uuid
  tenant         Tenant   @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  type           String                          // event type key
  payload        Json
  idempotencyKey String?
  requestHash    String?                         // sha256(canonical body) → conflict detection
  status         String   @default("accepted")
  sourceIp       String?
  receivedAt     DateTime @default(now())
  deliveries     Delivery[]
  outbox         OutboxEvent[]
  @@unique([tenantId, idempotencyKey])           // physical dedupe; NULLs are not compared
  @@index([tenantId, receivedAt(sort: Desc), id(sort: Desc)])   // keyset pagination
  @@index([tenantId, type])
}

model OutboxEvent {
  id          String    @id @default(uuid()) @db.Uuid
  tenantId    String    @db.Uuid
  eventId     String    @db.Uuid
  event       Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  payload     Json
  status      String    @default("pending")      // pending | published
  attempts    Int       @default(0)
  availableAt DateTime  @default(now())
  publishedAt DateTime?
  lastError   String?
  createdAt   DateTime  @default(now())
  @@index([status, availableAt])                 // relay scan path
  @@index([tenantId, createdAt(sort: Desc)])
}

// ─────────────────────────────────── delivery ────────────────────────────────

model Delivery {
  id            String    @id @default(uuid()) @db.Uuid
  tenantId      String    @db.Uuid
  eventId       String    @db.Uuid
  endpointId    String    @db.Uuid
  event         Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  endpoint      Endpoint  @relation(fields: [endpointId], references: [id], onDelete: Cascade)
  status        String    @default("pending")   // pending | in_flight | delivered | failed | dead
  attemptCount  Int       @default(0)
  nextAttemptAt DateTime?
  lastStatusCode Int?
  lastError     String?
  replayOf      String?   @db.Uuid              // original delivery when replayed
  replayCount   Int       @default(0)
  completedAt   DateTime?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
  attempts      DeliveryAttempt[]
  @@index([tenantId, createdAt(sort: Desc), id(sort: Desc)])   // keyset pagination
  @@index([tenantId, status])
  @@index([eventId])
  @@index([endpointId, status])
  @@index([status, nextAttemptAt])              // sweeper / retry scan
}

model DeliveryAttempt {
  id               String   @id @default(uuid()) @db.Uuid
  deliveryId       String   @db.Uuid
  delivery         Delivery @relation(fields: [deliveryId], references: [id], onDelete: Cascade)
  tenantId         String   @db.Uuid
  attempt          Int
  outcome          String                          // success | timeout | connection_error | http_error | blocked | breaker_open | non_retryable
  statusCode       Int?
  durationMs       Int?
  error            String?
  responseSnippet  String?                         // truncated body for debugging
  createdAt        DateTime @default(now())
  @@unique([deliveryId, attempt])
  @@index([tenantId, createdAt(sort: Desc), id(sort: Desc)])
  @@index([deliveryId, attempt])
}

model DeadLetter {
  id          String    @id @default(uuid()) @db.Uuid
  deliveryId  String    @db.Uuid
  tenantId    String    @db.Uuid
  reason      String
  payload     Json
  replayCount Int       @default(0)
  replayedAt  DateTime?
  createdAt   DateTime  @default(now())
  @@index([tenantId, createdAt(sort: Desc)])
  @@index([deliveryId])
}
```

### 3.1 Index strategy

| Access path | Index | Why |
|---|---|---|
| API key lookup | `ApiKey.prefix` UNIQUE | O(1) auth without scanning; the key hash lookup never touches a table scan |
| Ingest dedupe | `Event(tenant_id, idempotency_key)` UNIQUE | Makes double-submit impossible at the storage layer, not the app layer |
| Delivery log page | `Delivery(tenant_id, created_at DESC, id DESC)` | Keyset pagination: index-ordered, no `OFFSET` degradation |
| Event list page | `Event(tenant_id, received_at DESC, id DESC)` | Same, for the event explorer |
| Relay scan | `OutboxEvent(status, available_at)` | The hot path of the relay; also a **partial index** (see §12.3 optimisation A) |
| Sweeper / retry scan | `Delivery(status, next_attempt_at)` | Finds overdue retries after a crash |
| Attempt history | `DeliveryAttempt(delivery_id, attempt)` UNIQUE | Ordered attempt timeline, prevents duplicate attempt numbers |

**Keyset vs OFFSET**: `OFFSET 10000` makes Postgres scan and discard 10k rows. We encode the cursor as
base64url of `{created_at, id}` and filter `(created_at, id) < (?, ?)` — the index does the work and
page 1000 costs the same as page 1. Same idea is applied to the relay poller.

### 3.2 Migrations beyond Prisma's DSL

Prisma cannot express partial indexes; a hand-written SQL migration adds:

```sql
CREATE INDEX outbox_pending_idx
  ON outbox_events (available_at, id)
  WHERE status = 'pending';
```

This is exactly the "before/after" optimisation A in §12.3 — the benchmark measures the relay
throughput with and without it.

---

## 4. Reliability & delivery semantics

| Concern | Decision | Rationale |
|---|---|---|
| At-least-once | Yes | Only honest guarantee across HTTP. Documented in README. |
| Exactly-once | No | Impossible without receiver cooperation; we send `Idempotency-Key: <eventId>:<deliveryId>` so receivers *can* dedupe. |
| Inbound idempotency | `Idempotency-Key` header, DB-enforced | Retrying a timed-out client request must not create a second event. |
| Ordering | Not guaranteed per endpoint | BullMQ FIFO is disabled by design: one slow endpoint must not head-of-line-block others. Documented. |
| Poison messages | DLQ + replay API | Never silently drop; always visible and re-runnable. |
| Crash mid-delivery | Job stalls → BullMQ stalled-job detection re-queues it | Verified in §12.4 worker-kill test. |
| Clock skew | 5-minute HMAC timestamp window | Receiver-side replay protection. |
| Tenant isolation | Per-tenant rate limits, per-endpoint breakers, per-tenant query scoping | No cross-tenant leakage in any query; every query is scoped by `tenant_id`. |

### 4.1 Retry policy

```text
attempt 1 fails  → delay = min(cap, base * 2^0)   → jittered
attempt 2 fails  → delay = min(cap, base * 2^1)   → jittered
attempt N fails  → delay = min(cap, base * 2^(N-1)) → jittered

base = 1s, cap = 15m, maxAttempts = 5 (per endpoint, configurable)
jitter (equal jitter): delay = d/2 + random(0, d/2)
Retry-After from the receiver is honoured, capped at the same cap.
```

Non-retryable (permanent) failures skip the queue and go straight to DLQ:
`400, 401, 403, 404, 405, 410, 422` — retrying these just burns budget.
Retryable: `408, 425, 429, 5xx`, timeouts, DNS/connection errors.

### 4.2 Circuit breaker (per endpoint, state in Redis)

```text
closed    → N failures within window (default 5 / 60s) → open
open      → all jobs short-circuit for cooldown (default 30s), recorded as outcome=breaker_open,
            attempt counter NOT consumed, job re-queued after the cooldown
half-open → allow up to K probe calls (default 2):
            success → closed (reset counters)
            failure → open again with an exponentially longer cooldown (30s → 60s → 120s, capped)
```

State transitions use a Redis Lua script so they are atomic across worker processes.
A breaker-open skip is capped (10 skips) after which the delivery is dead-lettered — otherwise a
long outage would loop forever without consuming the retry budget.

### 4.3 Rate limiting (per tenant)

Redis token bucket via Lua (atomic, O(1), no polling):

- Ingestion: default **600 requests/min/tenant** (plan-configurable), burst = limit.
- Replay API: **10 requests/min/tenant** (expensive operation).
- Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; `429` carries `Retry-After`.
- The limiter runs **before** body parsing so a flooding tenant cannot burn CPU on validation.

### 4.4 SSRF protection

Applied **twice**: at endpoint registration (fail fast, clear error) and at every delivery attempt
(the DNS record can change after registration — that is the rebinding attack).

1. Scheme must be `http:` or `https:`; no `file:`, `gopher:`, `data:`.
2. No `user:pass@` credentials in the URL.
3. Hostname is resolved (all A/AAAA records) and **every** resolved IP is checked against blocked
   ranges: loopback `127/8`, private `10/8, 172.16/12, 192.168/16`, link-local `169.254/16`
   (includes cloud metadata `169.254.169.254`), CGNAT `100.64/10`, multicast, reserved,
   IPv6 `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6.
4. The resolved IP is **pinned** into the connection (custom DNS lookup in undici), so the socket
   cannot be re-resolved to a different address between check and connect (DNS rebinding).
5. Redirects are **not followed blindly**: max 3 hops, each hop re-validated against the same rules.
6. `SSRF_ALLOW_PRIVATE_NETWORKS=true` exists for local dev/bench only — the mock receiver lives on
   the Compose network. It is off by default and logged loudly at boot.

---

## 5. Security model

| Secret | Storage | Notes |
|---|---|---|
| User password | argon2id hash | Per-user salt, memory-hard |
| API key | `sha256` hash + searchable `prefix` | Full key shown **once** at creation; compare with `timingSafeEqual` |
| Endpoint signing secret | AES-256-GCM ciphertext (`secretEnc`) | Key from env (`ENCRYPTION_KEY`); never returned by the API |
| JWT | HS256/RS256 signed, short expiry | For console access; API keys for machine traffic |

Other controls: Helmet headers, explicit CORS allow-list, `express.json` limit (256 KB),
no secrets or raw payloads in logs (pino redaction of `authorization`, `secret`, `signature`),
per-tenant scoping on every query (no query accepts a tenant id from the client — it comes from
the verified token/key).

---

## 6. Observability

**Structured logging** (pino): `requestId`, `tenantId`, `eventId`, `deliveryId`, `attempt`,
`durationMs`, `outcome`. Request id is accepted from `x-request-id` or generated and echoed.

**Prometheus metrics** (`/metrics` on the api and worker):

| Metric | Type | Why |
|---|---|---|
| `hookrelay_http_requests_total` | counter | request rate by route/status |
| `hookrelay_http_request_duration_seconds` | histogram | API latency p50/p95/p99 |
| `hookrelay_events_accepted_total` | counter | ingestion throughput |
| `hookrelay_deliveries_total{outcome}` | counter | delivery success/failure split |
| `hookrelay_delivery_duration_seconds` | histogram | end-to-end delivery latency |
| `hookrelay_delivery_attempts_total` | counter | retry pressure |
| `hookrelay_outbox_lag` | gauge | seconds between event acceptance and publish (SLO signal) |
| `hookrelay_queue_depth{queue}` | gauge | backlog |
| `hookrelay_rate_limited_total` | counter | throttling events |
| `hookrelay_circuit_state{endpoint}` | gauge | 0 closed / 1 half-open / 2 open |
| `hookrelay_dead_letters_total` | counter | DLQ growth |

**Health probes**: `/healthz` (liveness, no dependency calls) and `/readyz` (readiness: Postgres
`SELECT 1` + Redis `PING`; returns `503` when a dependency is down so the LB stops routing).

**Graceful shutdown**: on `SIGTERM`
1. readiness flips to `not ready` (LB drains),
2. HTTP server stops accepting new connections, in-flight requests finish,
3. BullMQ workers call `close()` — active jobs finish, queued jobs are released,
4. Prisma and Redis clients disconnect,
5. hard timeout (15 s) → `exit(1)` so the orchestrator restarts us.

---

## 7. Folder structure (npm workspaces)

```text
hookrelay/
├─ package.json                    # npm workspaces root
├─ tsconfig.base.json
├─ .eslintrc.cjs  .prettierrc  .editorconfig
├─ .env.example
├─ docker-compose.yml              # postgres, redis, prometheus, grafana
├─ docker-compose.dev.yml          # + api, relay, worker, mock-receiver
├─ docker-compose.bench.yml        # bench profile
├─ packages/
│  ├─ db/
│  │  ├─ prisma/schema.prisma
│  │  ├─ prisma/migrations/
│  │  └─ src/client.ts             # PrismaClient singleton + tx helpers
│  ├─ core/                        # shared, framework-free
│  │  ├─ src/config/env.ts         # Zod-validated env
│  │  ├─ src/logging/logger.ts     # pino, redaction, child loggers
│  │  ├─ src/errors.ts             # AppError taxonomy + problem+json
│  │  ├─ src/crypto/hmac.ts        # signature scheme + timing-safe compare
│  │  ├─ src/crypto/secrets.ts     # AES-256-GCM envelope
│  │  ├─ src/security/ssrf.ts      # URL guard + IP classification
│  │  ├─ src/security/rate-limit.ts# token bucket (Lua)
│  │  ├─ src/queue/                # BullMQ queues, jobs, backoff policy
│  │  ├─ src/schemas/              # Zod schemas (shared by routes + OpenAPI)
│  │  └─ src/pagination.ts         # cursor encode/decode
│  ├─ api/
│  │  ├─ src/main.ts               # bootstrap, signal handling
│  │  ├─ src/server.ts             # express app factory
│  │  ├─ src/middleware/           # auth, rateLimit, validate, error, requestContext
│  │  ├─ src/routes/               # v1 routers
│  │  ├─ src/modules/              # tenants, users, apikeys, endpoints,
│  │  │                            # eventtypes, events, deliveries, deadletters
│  │  ├─ src/openapi/              # @asteasolutions/zod-to-openapi registry
│  │  └─ src/metrics.ts
│  ├─ worker/                      # delivery plane
│  │  ├─ src/main.ts
│  │  ├─ src/relay.ts              # outbox poller → enqueue
│  │  ├─ src/processor.ts          # delivery job processor
│  │  ├─ src/sender.ts             # undici request + timeouts
│  │  └─ src/breaker.ts            # per-endpoint circuit breaker
│  └─ mock-receiver/               # load-test target
│     └─ src/server.ts             # /__control {slowMs, failRate}, /__stats
├─ tests/
│  ├─ unit/  integration/  fixtures/
├─ bench/
│  ├─ k6/ ingestion.js delivery.js soak.js common.js
│  ├─ scripts/run-all.sh           # orchestrates a full benchmark run
│  ├─ report/report.ts             # k6 JSON → markdown tables
│  └─ results/                     # raw k6 output (gitignored)
├─ infra/
│  ├─ prometheus/prometheus.yml  alerts.yml
│  └─ grafana/provisioning/…
├─ docs/
│  ├─ ARCHITECTURE.md  BENCHMARKS.md  DEPLOYMENT.md  RUNBOOK.md  SECURITY.md
└─ .github/workflows/ci.yml
```

---

## 8. Phased build plan

Every phase ends with: **run commands, test commands, key decisions explained, interview-question
list, and a checkpoint where you confirm it works before I continue.**

| Phase | Scope | Exit criteria |
|---|---|---|
| **0** | Repo scaffold, TS config, ESLint/Prettier, Docker Compose (postgres, redis, prometheus, grafana), health endpoints, Prisma bootstrap | `docker compose up` → healthy stack; `npm test` green; `/healthz` returns 200 |
| **1** | Auth & tenancy: signup, login (JWT), API key create/list/revoke with hashing, auth middleware, RBAC roles, tenant scoping | Integration tests for auth + tenant isolation pass |
| **2** | Endpoints & catalogue: endpoint CRUD, SSRF validation at registration, event types, subscriptions, OpenAPI registry + Swagger UI | OpenAPI doc generated from the same Zod schemas as the routes |
| **3** | Ingestion: `POST /v1/events`, idempotency keys, transactional outbox, tenant rate limiting | Duplicate submission returns the original event; kill-after-commit test shows no event loss |
| **4** | Relay + worker: outbox poller, BullMQ queue, HMAC signing, HTTP sender with timeouts, retries with backoff + jitter, attempt logging | End-to-end delivery works; retries fire on failure |
| **5** | Resilience: circuit breaker, SSRF guard at delivery time, breaker/rate-limit behaviour under failure | Breaker opens on a failing endpoint; SSRF attempts are blocked |
| **6** | DLQ + replay API: dead-letter records, list, replay (single + bulk), replay audit | Replay re-delivers a dead delivery and links `replay_of` |
| **7** | Delivery logs & console API: cursor pagination, filters (status/event/endpoint/time), event explorer | Page 1 and page 1000 have comparable latency (measured) |
| **8** | Observability & lifecycle: structured logging, Prometheus metrics, `/readyz`, graceful shutdown, Grafana dashboards + alert rules | `docker compose kill -s TERM worker` → clean drain, no lost jobs |
| **9** | Performance proof: mock receiver, k6 scenarios, benchmark harness, **2 measured optimisations** (relay partial index, worker concurrency/IO batching), BENCHMARKS.md filled from real runs | BENCHMARKS.md contains only measured numbers, produced by the harness |
| **10** | Portfolio wrap-up: README, Mermaid architecture diagram, GitHub Actions CI (lint/typecheck/unit/integration/build/k6-smoke), deployment guide (single-VPS Compose + managed-host notes), security doc | CI green on a real push; deployment guide reviewed end-to-end |

Phase 9 is deliberately last: the benchmark harness must measure the *real* system, so it can only
be written once the code is final. The two optimisations are implemented **as experiments** on top
of the correct baseline, so the before/after numbers are apples-to-apples.

---

## 9. Testing strategy

| Level | Tool | Scope |
|---|---|---|
| Unit | Jest | Backoff/jitter math, HMAC signing + verification, SSRF IP classification, cursor encoding, rate-limiter Lua, breaker state machine |
| Integration | Jest + Supertest + real Postgres/Redis (Compose or CI service containers) | Full API flows, tenancy isolation, idempotency, outbox atomicity, pagination, replay |
| Worker | Jest + real Redis | Delivery processor against the mock receiver: retry, backoff timing, breaker, DLQ |
| Load / perf | k6 | Ingestion throughput + latency percentiles; delivery drain; soak; worker-kill recovery |
| Contract | OpenAPI schema vs runtime Zod | One source of truth; a test asserts every route appears in the spec |

Target coverage: **≥ 85 % lines** on `packages/core` and `packages/api`.

---

## 10. API surface (v1)

```text
POST   /v1/auth/signup                tenant + owner account
POST   /v1/auth/login                 → JWT
GET    /v1/me

POST   /v1/api-keys                   create (returns full key once)
GET    /v1/api-keys
DELETE /v1/api-keys/:id               revoke

GET    /v1/event-types                platform catalogue + tenant custom types
POST   /v1/event-types                tenant custom type

POST   /v1/endpoints                  create endpoint (SSRF-checked)
GET    /v1/endpoints
GET    /v1/endpoints/:id
PATCH  /v1/endpoints/:id              pause/resume, update subscriptions
DELETE /v1/endpoints/:id

POST   /v1/events                     ingest (API key + Idempotency-Key)
GET    /v1/events                     cursor-paginated
GET    /v1/events/:id

GET    /v1/deliveries                 cursor-paginated, filterable
GET    /v1/deliveries/:id             with attempt timeline
POST   /v1/deliveries/:id/replay      re-queue a dead/failed delivery
GET    /v1/dead-letters               DLQ listing
POST   /v1/dead-letters/replay        bulk replay

GET    /healthz   /readyz   /metrics
GET    /docs      /openapi.json
```

Auth model: **JWT (console)** for the human-facing API, **API key** for machine ingestion. Every
route resolves the tenant from the credential — never from a client-supplied tenant id.

---

## 11. CI pipeline (GitHub Actions)

```yaml
jobs:
  lint:        # eslint + prettier --check
  typecheck:   # tsc --noEmit (all workspaces)
  unit:        # jest unit, no services
  integration: # postgres:16 + redis:7 service containers, prisma migrate deploy, jest integration
  build:       # tsc build all workspaces + docker build
  security:    # npm audit --audit-level=high, gitleaks
  k6-smoke:    # short k6 run against compose stack (smoke thresholds only)
```

Branch protection on `main`: lint + typecheck + unit + integration must pass.

---

## 12. Performance proof plan

> **No number in this document is invented.** §12.5 contains the exact commands that produce every
> figure, and BENCHMARKS.md ships with empty tables plus an automated reporter that fills them from
> raw k6 output.

### 12.1 What we measure

| Metric | Source | Why it matters |
|---|---|---|
| Requests/sec (ingestion) | k6 | Capacity of the control plane |
| p50 / p95 / p99 latency (ingestion) | k6 | Tail latency is what breaks clients |
| Error rate | k6 | SLO signal (`4xx` split from `5xx` — rate-limit rejections are *not* errors) |
| Delivery success after retries | worker metrics + DB | The product promise |
| End-to-end delivery latency | `delivery_attempts` timestamps | Includes backoff, not just HTTP |
| Outbox lag | gauge | How long an accepted event waits before being queued |
| Recovery time after worker kill | k6 + DB | Durability proof |

### 12.2 Test rig

- **mock-receiver** (`apps/mock-receiver`): a Node HTTP server with a control plane:
  `POST /__control { "slowMs": 0, "failRate": 0, "failStatus": 500, "failFirstN": 0 }`
  and `GET /__stats` returning request count, error count and latency histogram.
  This lets k6 simulate "customer endpoint is slow" and "customer endpoint is down".
- **k6 scenarios**: `ingestion.js` (ramping VUs → `POST /v1/events`), `delivery.js`
  (ingest a burst, then measure drain rate + delivery success), `soak.js` (30 min stability),
  `worker-kill.js` (kill the worker mid-run and measure recovery).
- **Isolation**: benchmarks run against a dedicated Compose project
  (`docker-compose.bench.yml`) with fixed CPU/memory limits so numbers are comparable across runs.

### 12.3 The two optimisations (before → after)

**Optimisation A — relay/index path**
- *Before*: relay scans `outbox_events` with a non-partial `(status, available_at)` index, and
  ingestion writes + the relay competes on the same table; deliveries are created one row at a time.
- *After*: partial index `WHERE status='pending'` (hand-written migration), `INSERT ... SELECT`
  batching for delivery rows, and a covering index including `id` for ordered scans.
- *Measured by*: relay publish throughput (events/s) and outbox lag at a fixed ingest rate.

**Optimisation B — worker concurrency & I/O**
- *Before*: worker concurrency = 1, one HTTP request per job, `N+1` DB round-trips per attempt
  (read delivery → read event → write attempt → update delivery).
- *After*: configurable concurrency (default 16), attempts batched per job, delivery+event fetched
  in one query (`include`, or a raw join), and the HTTP agent configured with a shared connection
  pool (`keepAliveTimeout`, `connections: N`).
- *Measured by*: delivery throughput (deliveries/s), p95 delivery latency, and CPU/heap of the worker
  container during the same k6 scenario.

### 12.4 Worker-kill recovery test

```bash
# during a delivery run:
docker compose -f docker-compose.bench.yml kill -s KILL worker
# then measure: time until the backlog drains to zero and the success ratio returns to baseline
```

Expectation to verify (not to assume): no event is lost, no job is executed twice *concurrently*
(BullMQ stalled-job detection), and the backlog drains once a worker returns.

### 12.5 Commands to produce the numbers

```bash
# 0) one-time setup
docker compose -f docker-compose.bench.yml up -d --build
npm run bench:migrate
npm run bench:seed            # 3 tenants, 10 endpoints, N event types

# 1) ingestion benchmark (baseline)
npm run bench:ingestion -- --vus 50 --duration 5m --out bench/results/ingestion-baseline.json

# 2) delivery benchmark (baseline)
npm run bench:delivery  -- --events 50000 --out bench/results/delivery-baseline.json

# 3) apply optimisation A, re-run
npm run db:migrate            # applies outbox partial index + batch insert
npm run bench:delivery -- --events 50000 --out bench/results/delivery-optA.json

# 4) apply optimisation B (env toggle), re-run
WORKER_CONCURRENCY=32 npm run bench:delivery -- --events 50000 --out bench/results/delivery-optB.json

# 5) worker-kill recovery
npm run bench:recovery -- --out bench/results/recovery.json

# 6) render BENCHMARKS.md tables from the raw JSON (no manual number copying)
npm run bench:report -- --in bench/results --out docs/BENCHMARKS.md
```

`bench/report/report.ts` parses each k6 JSON summary and fills the markdown tables, so the file can
never drift from the raw results.

### 12.6 BENCHMARKS.md skeleton (to be filled with real runs)

```markdown
# HookRelay — Benchmarks

Environment: <CPU / RAM / Docker limits / Postgres version / Redis version / Node version>
Date: <YYYY-MM-DD>  Commit: <sha>

## 1. Ingestion throughput
| Scenario | VUs | req/s | p50 | p95 | p99 | 4xx | 5xx |
|---|---|---|---|---|---|---|---|
| baseline | 50 | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

## 2. Delivery throughput & success after retries
| Scenario | events | deliveries/s | success after retries % | p95 delivery latency | dead letters |
|---|---|---|---|---|---|
| baseline | 50 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| optimisation A (relay index) | 50 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| optimisation B (worker concurrency) | 50 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

## 3. Worker-kill recovery
| Metric | Value |
|---|---|
| events lost during kill | _TBD_ |
| time to drain backlog | _TBD_ |
| success ratio before / after recovery | _TBD_ / _TBD_ |

## 4. Outbox lag
| Ingest rate | p50 lag | p95 lag | max lag |
|---|---|---|---|
| _TBD_ | _TBD_ | _TBD_ | _TBD_ |
```

---

## 13. Deployment outline (detailed guide lands in Phase 10)

- **Local**: `docker compose up --build` → api on :8080, worker, relay, postgres, redis, prometheus :9090, grafana :3000.
- **Single VPS (recommended portfolio target)**: Ubuntu 24.04, Docker Compose + Caddy for TLS,
  env/secrets via a non-committed `.env` + `chmod 600`, Postgres/Redis bound to localhost,
  `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`, migrations run as a
  release step before the new api starts, rolling restart of worker/relay (jobs are safe to
  interrupt — graceful shutdown drains them).
- **Managed hosts** (Fly.io / Render / Railway): same images, managed Postgres + Redis, one-off
  migration release command, `/readyz` as the health check, `/metrics` scraped by their metrics
  agents.
- **Scaling notes**: api is stateless → scale horizontally; relay is safe to run in N replicas
  (SKIP LOCKED); worker scales on BullMQ queue depth + CPU, not on memory; Postgres is the scaling
  wall — partition `delivery_attempts` by month when it grows.

---

## 14. Open decisions for you (asked before Phase 0)

1. **Auth model** — JWT console login + scoped API keys (recommended) vs API-keys-only signup.
2. **Deployment target** for the guide — single VPS + Compose (recommended) vs managed host vs k8s.
3. **Plan approval** — approve the phase order as written, or reorder/rescope first.

---

*Awaiting approval on §14 before writing code.*
