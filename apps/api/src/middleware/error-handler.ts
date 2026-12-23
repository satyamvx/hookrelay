import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@hookrelay/db';
import { AppError, isAppError, toProblemDocument } from '@hookrelay/core';
import type { Logger } from 'pino';

export function notFoundHandler(): RequestHandler {
  return (req, _res, next) => {
    next(AppError.notFound('Route ' + req.method + ' ' + req.path + ' not found'));
  };
}

/**
 * Single exit point for every error. Known error families are translated into
 * the problem+json contract; anything else becomes an opaque 500 so internal
 * details never leak to a client.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const requestId = res.getHeader('x-request-id');
    const normalized = normalizeError(error);
    const status = isAppError(normalized) ? normalized.status : 500;
    const problem = toProblemDocument(
      normalized,
      req.originalUrl,
      typeof requestId === 'string' ? requestId : undefined,
    );

    if (status >= 500) {
      logger.error({ err: error, requestId }, 'request failed');
    } else {
      logger.warn({ err: error, requestId, statusCode: status }, 'request rejected');
    }

    res.status(status).type('application/problem+json').json(problem);
  };
}

function normalizeError(error: unknown): unknown {
  if (isAppError(error)) return error;
  if (error instanceof ZodError) {
    return AppError.badRequest('Request validation failed', error.issues);
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      return AppError.conflict('Resource already exists', { target: error.meta?.target });
    }
    if (error.code === 'P2025') {
      return AppError.notFound('Resource not found');
    }
    return AppError.internal('Database error', error);
  }
  if (error instanceof SyntaxError && 'body' in error) {
    return AppError.badRequest('Malformed JSON body');
  }
  return AppError.internal('Internal server error', error);
}
