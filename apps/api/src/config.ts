import { z } from 'zod';
import { baseEnvSchema, booleanish } from '@hookrelay/core';

export const apiEnvSchema = baseEnvSchema.extend({
  SERVICE_NAME: z.string().default('hookrelay-api'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  CORS_ORIGINS: z.string().default(''),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  ENCRYPTION_KEY: z.string().length(64, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),
  API_KEY_PEPPER: z.string().min(8, 'API_KEY_PEPPER must be at least 8 characters'),
  SSRF_ALLOW_PRIVATE_NETWORKS: booleanish.default('false'),
  INGEST_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(600),
  REPLAY_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(10),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** Comma separated origin list, empty means "no browser access". */
export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
