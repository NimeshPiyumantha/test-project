/**
 * Ported verbatim from `sago-mente-backend/src/utils/api-error.ts`, including the
 * British-spelled `"Unauthorised"` default and `"Resource not found"` — the
 * migration plan (§1.1) freezes error messages because a client may be
 * string-matching them.
 *
 * It is a plain Error (not a Nest HttpException) so the SAME class can move into
 * a shared package and be thrown from a service with no framework coupling; the
 * global ExceptionFilter renders it.
 */
export class ApiException extends Error {
  public readonly statusCode: number;
  public readonly errors: unknown[];
  public readonly isOperational = true;

  constructor(statusCode: number, message: string, errors: unknown[] = []) {
    super(message);
    this.name = 'ApiException';
    this.statusCode = statusCode;
    this.errors = errors;
    Error.captureStackTrace(this, this.constructor);
  }

  static badRequest(message: string, errors?: unknown[]): ApiException {
    return new ApiException(400, message, errors);
  }
  static unauthorized(message = 'Unauthorised'): ApiException {
    return new ApiException(401, message);
  }
  static forbidden(message = 'Forbidden'): ApiException {
    return new ApiException(403, message);
  }
  static notFound(message = 'Resource not found'): ApiException {
    return new ApiException(404, message);
  }
  static conflict(message: string): ApiException {
    return new ApiException(409, message);
  }
  static internal(message = 'Internal server error'): ApiException {
    return new ApiException(500, message);
  }
}
