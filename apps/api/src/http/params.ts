import { AppError } from '@hookrelay/core';

/**
 * Express 5 allows a route parameter to be a string or an array of strings.
 * This narrows it to a single value and fails with a proper 400 instead of
 * letting an array leak into a database query.
 */
export function routeParam(value: unknown, name: string): string {
  if (typeof value === 'string') {
    if (value.length > 0) return value;
  } else if (Array.isArray(value)) {
    const [first] = value as unknown[];
    if (typeof first === 'string' && first.length > 0) return first;
  }
  throw AppError.badRequest('Missing route parameter: ' + name);
}
