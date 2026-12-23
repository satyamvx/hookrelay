import http from 'node:http';
import { URL } from 'node:url';

/**
 * A controllable webhook receiver used as the target of the load tests.
 *
 * It can be made slow, made to fail at a given rate, or made to fail the first
 * N calls. Failure injection uses a seeded PRNG so a benchmark run is
 * reproducible: the same seed and the same request count produce the same
 * failures.
 */
interface ControlState {
  slowMs: number;
  failRate: number;
  failStatus: number;
  failFirstN: number;
  failBody: string;
  seed: number;
}

interface Stats {
  received: number;
  succeeded: number;
  failed: number;
  inFlight: number;
  totalDurationMs: number;
  durations: number[];
  byStatus: Record<string, number>;
}

const DEFAULT_CONTROL: ControlState = {
  slowMs: 0,
  failRate: 0,
  failStatus: 500,
  failFirstN: 0,
  failBody: 'mock failure',
  seed: 1337,
};

let control: ControlState = { ...DEFAULT_CONTROL };
let rng = mulberry32(control.seed);
let stats: Stats = createStats();

function createStats(): Stats {
  return {
    received: 0,
    succeeded: 0,
    failed: 0,
    inFlight: 0,
    totalDurationMs: 0,
    durations: [],
    byStatus: {},
  };
}

/** Deterministic 32 bit PRNG. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer((req, res) => {
  void handle(req, res);
});

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://mock-receiver.local');
  const started = process.hrtime.bigint();

  if (url.pathname === '/__health') {
    sendJson(res, 200, { status: 'ok', service: 'mock-receiver' });
    return;
  }

  if (url.pathname === '/__control') {
    if (req.method === 'POST') {
      const raw = await readBody(req);
      const patch = raw.length > 0 ? (JSON.parse(raw) as Partial<ControlState>) : {};
      control = { ...control, ...patch };
      if (patch.seed !== undefined) {
        rng = mulberry32(control.seed);
      }
      sendJson(res, 200, { control });
      return;
    }
    sendJson(res, 200, { control });
    return;
  }

  if (url.pathname === '/__reset') {
    stats = createStats();
    sendJson(res, 200, { status: 'reset' });
    return;
  }

  if (url.pathname === '/__stats') {
    const sorted = [...stats.durations].sort((a, b) => a - b);
    sendJson(res, 200, {
      received: stats.received,
      succeeded: stats.succeeded,
      failed: stats.failed,
      inFlight: stats.inFlight,
      avgDurationMs: stats.received > 0 ? stats.totalDurationMs / stats.received : 0,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      byStatus: stats.byStatus,
    });
    return;
  }

  // Everything else is treated as a webhook delivery.
  stats.received += 1;
  stats.inFlight += 1;
  const requestNumber = stats.received;

  const shouldFail =
    (control.failFirstN > 0 && requestNumber <= control.failFirstN) ||
    (control.failFirstN === 0 && control.failRate > 0 && rng() < control.failRate);

  if (control.slowMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, control.slowMs));
  }

  const status = shouldFail ? control.failStatus : 200;
  const body = shouldFail ? control.failBody : 'ok';
  stats.inFlight -= 1;
  if (shouldFail) {
    stats.failed += 1;
  } else {
    stats.succeeded += 1;
  }
  stats.byStatus[String(status)] = (stats.byStatus[String(status)] ?? 0) + 1;

  const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
  stats.totalDurationMs += durationMs;
  stats.durations.push(durationMs);
  if (stats.durations.length > 200_000) {
    stats.durations.splice(0, stats.durations.length - 200_000);
  }

  res.writeHead(status, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

const port = Number(process.env.PORT ?? 9099);
const host = process.env.HOST ?? '0.0.0.0';

server.listen(port, host, () => {
  process.stdout.write('mock-receiver listening on ' + host + ':' + port + '\n');
});

function shutdown(signal: string): void {
  process.stdout.write('mock-receiver received ' + signal + ', closing\n');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
