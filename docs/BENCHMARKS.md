# HookRelay - Benchmarks

> **Status: no benchmark has been run yet.**
> Every table in this file is empty on purpose. Numbers enter this file only
> after a real run, copied mechanically by `npm run bench:report` from the raw
> k6 output in `bench/results/`. Never type a number by hand.

## Rules for this file

1. A number is valid only if the command in section 6 produced it.
2. Every run records the environment (section 0) and the git commit.
3. Raw k6 JSON stays in `bench/results/<date>/`; this file holds the summary.
4. `npm run bench:report` renders the tables from that JSON, so the summary can
   never disagree with the raw result.

## 0. Environment

| Item | Value |
|---|---|
| Date | _TBD_ |
| Commit | _TBD_ |
| CPU / RAM | _TBD_ |
| Node version | _TBD_ |
| Postgres version | _TBD_ |
| Redis version | _TBD_ |
| Docker container limits | _TBD_ |
| k6 version | _TBD_ |
| Worker concurrency | _TBD_ |

## 1. Ingestion throughput

Endpoint: `POST /v1/events` with a tenant API key.

| Scenario | VUs | Duration | req/s | p50 | p95 | p99 | 4xx | 5xx |
|---|---|---|---|---|---|---|---|---|
| baseline | 50 | 5m | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| baseline (high load) | 200 | 5m | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

Notes:
- 4xx counts are expected to include rate limit rejections; report them
  separately from genuine client errors.
- The ingestion path writes an event plus an outbox row per request, so this
  scenario also measures the write path of Postgres.

## 2. Delivery throughput and success after retries

Receiver: `apps/mock-receiver` with failure injection.

| Scenario | events | deliveries/s | success after retries | p95 delivery latency | dead letters |
|---|---|---|---|---|---|
| baseline | 50 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| receiver failing 30% | 50 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| receiver slow (500 ms) | 20 000 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

## 3. Optimisation A - relay scan path

| Variant | events | relay publish rate (events/s) | outbox lag p95 | ingest p99 |
|---|---|---|---|---|
| before (no partial index) | 50 000 | _TBD_ | _TBD_ | _TBD_ |
| after (partial index + batch insert) | 50 000 | _TBD_ | _TBD_ | _TBD_ |
| delta | - | _TBD_ | _TBD_ | _TBD_ |

## 4. Optimisation B - worker concurrency and IO

| Variant | concurrency | deliveries/s | p95 delivery latency | worker CPU | worker RSS |
|---|---|---|---|---|---|
| before (concurrency 1) | 1 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| after (concurrency 16) | 16 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| after (concurrency 32) | 32 | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| delta | - | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

## 5. Worker kill recovery

Command: `npm run bench:recovery` (kills the worker container mid run).

| Metric | Value |
|---|---|
| events accepted before the kill | _TBD_ |
| events lost | _TBD_ |
| duplicate deliveries observed | _TBD_ |
| time to drain the backlog | _TBD_ |
| success ratio before the kill | _TBD_ |
| success ratio after recovery | _TBD_ |

## 6. Commands that produce these numbers

~~~bash
# 0) bring up the benchmark stack
docker compose -f docker-compose.yml -f docker-compose.bench.yml up -d --build
npm run db:deploy
npm run bench:seed

# 1) ingestion
npm run bench:ingestion -- --vus 50 --duration 5m --out bench/results/ingestion-baseline.json

# 2) delivery
npm run bench:delivery -- --events 50000 --out bench/results/delivery-baseline.json

# 3) optimisation A
npm run db:deploy
npm run bench:delivery -- --events 50000 --out bench/results/delivery-optA.json

# 4) optimisation B
WORKER_CONCURRENCY=32 npm run bench:delivery -- --events 50000 --out bench/results/delivery-optB.json

# 5) worker kill recovery
npm run bench:recovery -- --out bench/results/recovery.json

# 6) render this file from the raw results
npm run bench:report -- --in bench/results --out docs/BENCHMARKS.md
~~~

The k6 scripts, the benchmark harness and `bench:report` land in the
performance phase. Until then, this file stays empty on purpose.
