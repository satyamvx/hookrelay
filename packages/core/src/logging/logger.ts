import pino, { type Logger } from 'pino';
import pinoPretty from 'pino-pretty';

/**
 * Paths that must never reach the log stream. Signatures, API keys, cookies
 * and passwords are redacted at the logger level so a careless log call cannot
 * leak them. fast-redact needs one entry per depth: a bare name for the top
 * level, one star for one level down and two stars for any depth.
 */
export const REDACT_PATHS = [
  'authorization',
  'req.headers.authorization',
  'res.headers.authorization',
  'headers.authorization',
  'cookie',
  'req.headers.cookie',
  'apiKey',
  'secret',
  'signingSecret',
  'password',
  'passwordHash',
  'token',
  'signature',
  '*.apiKey',
  '*.secret',
  '*.signingSecret',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.signature',
  '**.apiKey',
  '**.secret',
  '**.signingSecret',
  '**.password',
  '**.passwordHash',
  '**.token',
  '**.signature',
];

export interface CreateLoggerOptions {
  service: string;
  level?: string;
  pretty?: boolean;
  /** Injectable sink, used by tests to assert on the emitted stream. */
  stream?: NodeJS.WritableStream;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const base = {
    level: options.level ?? 'info',
    base: { service: options.service },
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
  };

  if (options.stream) {
    return pino(base, options.stream);
  }
  if (options.pretty) {
    return pino(base, pinoPretty({ colorize: true, translateTime: 'SYS:standard' }));
  }
  return pino(base);
}

/** Creates a child logger carrying request/tenant/delivery context. */
export function childLogger(logger: Logger, bindings: Record<string, unknown>): Logger {
  return logger.child(bindings);
}
