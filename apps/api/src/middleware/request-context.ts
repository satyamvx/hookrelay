import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Assigns (or validates) the request id, exposes a request scoped logger and
 * emits one structured access log line per request.
 */
export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header('x-request-id');
    const requestId = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();

    res.setHeader('x-request-id', requestId);
    req.log = logger.child({ requestId, method: req.method, path: req.path });

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      req.log.info(
        { statusCode: res.statusCode, durationMs: Math.round(durationMs * 1000) / 1000 },
        'request completed',
      );
    });

    next();
  };
}
