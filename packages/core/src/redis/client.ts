import Redis, { type RedisOptions } from 'ioredis';

export interface CreateRedisOptions extends RedisOptions {
  /** BullMQ requires unlimited retries on worker connections. */
  maxRetriesPerRequest?: number | null;
}

/**
 * A single place that knows how to talk to Redis. BullMQ needs
 * maxRetriesPerRequest set to null; short lived clients (the API) prefer a
 * bounded number so a dead Redis surfaces as a fast 503 instead of a hang.
 */
export function createRedisClient(url: string, options: CreateRedisOptions = {}): Redis {
  return new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 200, 5_000),
    ...options,
  });
}

/**
 * Connects a lazily created client and verifies it answers. Safe to call on a
 * client that is already connecting or connected.
 */
export async function ensureRedisConnected(redis: Redis): Promise<void> {
  const status = redis.status;
  if (status === 'wait' || status === 'end') {
    await redis.connect();
  }
  await redis.ping();
}
