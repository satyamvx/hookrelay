import { z } from 'zod';

/** Accepts the usual textual booleans and converts them to a real boolean. */
export const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

/**
 * Every process needs these. App specific schemas extend this one so that a
 * missing shared variable is reported once, in one place, at boot.
 */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('hookrelay'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  LOG_PRETTY: booleanish.default('false'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super('Invalid environment configuration: ' + issues.join('; '));
    this.name = 'EnvValidationError';
  }
}

/**
 * Validates process.env against a schema and fails fast with a readable report.
 * Failing at boot is deliberate: a process that starts with a broken config
 * turns a deployment error into a runtime mystery.
 */
export function loadEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => {
        const path = issue.path.join('.') || '(root)';
        return path + ': ' + issue.message;
      }),
    );
  }
  // The schema guarantees the shape; the generic erases it for the caller.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return result.data;
}
