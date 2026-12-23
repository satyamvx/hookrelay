import type { Server } from 'node:http';
import type { Logger } from 'pino';

export interface ShutdownHook {
  name: string;
  fn: () => Promise<void> | void;
}

export interface ShutdownManagerOptions {
  logger: Logger;
  hooks: ShutdownHook[];
  /** Hard deadline. After it the process exits non-zero so the supervisor restarts it. */
  timeoutMs?: number;
  exit?: (code: number) => void;
}

export interface ShutdownManager {
  install(signals?: NodeJS.Signals[]): void;
  shutdown(reason: string): Promise<void>;
  readonly isShuttingDown: boolean;
}

/**
 * Ordered, best effort shutdown. Hooks run sequentially so dependencies are
 * released in the reverse order of acquisition: stop traffic, stop workers,
 * then close the datastores.
 */
export function createShutdownManager(options: ShutdownManagerOptions): ShutdownManager {
  const { logger, hooks, timeoutMs = 15_000, exit = (code: number) => process.exit(code) } = options;
  let shuttingDown = false;

  async function shutdown(reason: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, 'shutdown started');

    const timer = setTimeout(() => {
      logger.error({ timeoutMs }, 'shutdown deadline exceeded, forcing exit');
      exit(1);
    }, timeoutMs);
    timer.unref();

    for (const hook of hooks) {
      try {
        await hook.fn();
        logger.debug({ hook: hook.name }, 'shutdown hook finished');
      } catch (error) {
        logger.error({ err: error, hook: hook.name }, 'shutdown hook failed');
      }
    }

    clearTimeout(timer);
    logger.info('shutdown complete');
    exit(0);
  }

  function install(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): void {
    for (const signal of signals) {
      process.on(signal, () => {
        void shutdown(signal);
      });
    }
  }

  return {
    install,
    shutdown,
    get isShuttingDown() {
      return shuttingDown;
    },
  };
}

/** Stops accepting new connections and waits for in flight requests to finish. */
export function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeIdleConnections?.();
  });
}
