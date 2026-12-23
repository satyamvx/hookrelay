import 'express-serve-static-core';
import type { Logger } from 'pino';
import type { Principal } from '../auth/service';

/**
 * Extends the Express request with the two things the framework adds at
 * runtime: a request scoped logger and the authenticated principal.
 *
 * The augmentation targets the module that actually declares Request, so it
 * merges in every program (tsc, eslint, ts-jest) instead of relying on the
 * global Express namespace.
 */
declare module 'express-serve-static-core' {
  interface Request {
    /** Request scoped logger, carries the request id. */
    log: Logger;
    /** Set by the auth middleware. Never taken from the client. */
    principal?: Principal;
  }
}
