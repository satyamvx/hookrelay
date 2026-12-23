import { AppError, isAppError, toProblemDocument } from '@hookrelay/core';

describe('problem documents', () => {
  it('maps an AppError onto the RFC 7807 shape', () => {
    const problem = toProblemDocument(AppError.notFound('Delivery not found'), '/v1/deliveries/1', 'req-1');
    expect(problem).toEqual({
      type: 'https://hookrelay.dev/problems/not_found',
      title: 'not_found',
      status: 404,
      code: 'not_found',
      detail: 'Delivery not found',
      instance: '/v1/deliveries/1',
      requestId: 'req-1',
    });
  });

  it('never leaks the message of a non exposed error', () => {
    const problem = toProblemDocument(AppError.internal('connection string postgres://user:pw@host/db'), '/x');
    expect(problem.detail).toBe('Internal server error');
    expect(problem.status).toBe(500);
  });

  it('turns an unknown error into an opaque 500', () => {
    const problem = toProblemDocument(new Error('secret internal detail'), '/x', 'req-2');
    expect(problem.status).toBe(500);
    expect(problem.detail).toBe('Internal server error');
    expect(problem.requestId).toBe('req-2');
  });

  it('exposes validation details when present', () => {
    const problem = toProblemDocument(AppError.badRequest('bad body', [{ path: 'type' }]), '/x');
    expect(problem.errors).toEqual([{ path: 'type' }]);
  });

  it('recognises AppError instances', () => {
    expect(isAppError(AppError.conflict('duplicate'))).toBe(true);
    expect(isAppError(new Error('plain'))).toBe(false);
  });
});
