import { z } from 'zod';
import { baseEnvSchema } from '@hookrelay/core';

export const workerEnvSchema = baseEnvSchema.extend({
  SERVICE_NAME: z.string().default('hookrelay-worker'),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  HOST: z.string().default('0.0.0.0'),
  /** How often the worker re-checks its dependencies. */
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),
  /** Consecutive failed dependency checks before the process gives up. */
  MAX_CONSECUTIVE_HEALTH_FAILURES: z.coerce.number().int().min(1).default(3),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(16),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
