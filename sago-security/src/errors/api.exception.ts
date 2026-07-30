import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * An error that carries a machine-readable `code` and optional `details`
 * alongside the HTTP status, so a service's exception filter can render it into
 * whatever envelope that service's clients already expect.
 *
 * Subclassing HttpException means Nest's own machinery (guards, pipes,
 * interceptors) understands it.
 */
export class ApiException extends HttpException {
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message, status);
    this.code = code;
    this.details = details;
    this.name = 'ApiException';
  }

  static badRequest(message: string, details?: unknown): ApiException {
    return new ApiException(HttpStatus.BAD_REQUEST, 'BAD_REQUEST', message, details);
  }
  static unauthorized(message = 'Unauthorized'): ApiException {
    return new ApiException(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
  }
  static forbidden(message = 'Forbidden'): ApiException {
    return new ApiException(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
  }
  static notFound(message = 'Not found'): ApiException {
    return new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', message);
  }
  static conflict(message: string): ApiException {
    return new ApiException(HttpStatus.CONFLICT, 'CONFLICT', message);
  }
  static tooManyRequests(message = 'Rate limit exceeded'): ApiException {
    return new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', message);
  }
  static internal(message = 'Internal server error'): ApiException {
    return new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, 'INTERNAL', message);
  }

  /** Maps a bare HTTP status onto the codes the Express services used. */
  static codeForStatus(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST: return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED: return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN: return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND: return 'NOT_FOUND';
      case HttpStatus.CONFLICT: return 'CONFLICT';
      case HttpStatus.TOO_MANY_REQUESTS: return 'RATE_LIMITED';
      default: return status >= 500 ? 'INTERNAL' : 'ERROR';
    }
  }
}
