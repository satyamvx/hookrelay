export type ErrorCode =
  | 'validation_error'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'ssrf_blocked'
  | 'internal_error'
  | 'service_unavailable';

export interface AppErrorOptions {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  /** Whether the message is safe to return to the client. */
  expose?: boolean;
  cause?: unknown;
}

/**
 * Every error that is part of the API contract is an AppError. Anything else
 * escaping a handler is a bug and is reported as a 500 without leaking details.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly expose: boolean;

  constructor(options: AppErrorOptions) {
    super(options.message);
    this.name = 'AppError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.expose = options.expose ?? true;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
    Error.captureStackTrace?.(this, AppError);
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError({ status: 400, code: 'validation_error', message, details });
  }

  static unauthorized(message = 'Authentication required'): AppError {
    return new AppError({ status: 401, code: 'unauthorized', message });
  }

  static forbidden(message = 'Insufficient permissions'): AppError {
    return new AppError({ status: 403, code: 'forbidden', message });
  }

  static notFound(message = 'Resource not found'): AppError {
    return new AppError({ status: 404, code: 'not_found', message });
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError({ status: 409, code: 'conflict', message, details });
  }

  static tooManyRequests(message = 'Rate limit exceeded', details?: unknown): AppError {
    return new AppError({ status: 429, code: 'rate_limited', message, details });
  }

  static internal(message = 'Internal server error', cause?: unknown): AppError {
    return new AppError({ status: 500, code: 'internal_error', message, expose: false, cause });
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/** RFC 7807 problem document, the error format the API speaks. */
export interface ProblemDocument {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail: string;
  instance: string;
  requestId?: string;
  errors?: unknown;
}

export function toProblemDocument(error: unknown, instance: string, requestId?: string): ProblemDocument {
  if (isAppError(error)) {
    const document: ProblemDocument = {
      type: 'https://hookrelay.dev/problems/' + error.code,
      title: error.code,
      status: error.status,
      code: error.code,
      detail: error.expose ? error.message : 'Internal server error',
      instance,
    };
    if (requestId) document.requestId = requestId;
    if (error.details !== undefined) document.errors = error.details;
    return document;
  }

  const document: ProblemDocument = {
    type: 'https://hookrelay.dev/problems/internal_error',
    title: 'internal_error',
    status: 500,
    code: 'internal_error',
    detail: 'Internal server error',
    instance,
  };
  if (requestId) document.requestId = requestId;
  return document;
}
