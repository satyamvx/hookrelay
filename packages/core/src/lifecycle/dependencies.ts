import type { Logger } from 'pino';

export interface ConnectWithRetryOptions {
  name: string;
  attempts: number;
  /** Base delay; the effective delay grows linearly with the attempt number. */
  delayMs: number;
  logger: Logger;
  connect: () => Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Connects to a dependency with a bounded number of attempts.
 *
 * The HTTP surface is opened before dependencies are connected so that the
 * liveness probe stays observable and the readiness probe can report the real
 * state instead of the process vanishing in a crash loop.
 */
export async function connectWithRetry(options: ConnectWithRetryOptions): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    try {
      await options.connect();
      options.logger.info({ dependency: options.name, attempt }, 'dependency connected');
      return;
    } catch (error) {
      lastError = error;
      options.logger.warn(
        { err: error, dependency: options.name, attempt, attempts: options.attempts },
        'dependency connection failed',
      );
      if (attempt < options.attempts) {
        await sleep(options.delayMs * attempt);
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('could not connect to dependency ' + options.name);
}
