import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  Type,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { ApiException } from '../errors/api.exception';

/**
 * One error filter, two envelopes — because the two services' clients already
 * expect different shapes and neither may change:
 *
 *   enveloped (notification)  { success: false, error: { code, message, details? } }
 *   bare      (payment)       { error: "<message>" }
 *
 * A shared filter that imposed one shape would break the other service's
 * clients. The *behaviour* is shared: same status mapping, same "never leak a
 * stack trace or a Mongo error in production" rule, same logging threshold.
 * Only the final serialisation differs.
 */
export interface NormalisedError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

export type ErrorEnvelopeFormatter = (error: NormalisedError) => unknown;

export const envelopedFormatter: ErrorEnvelopeFormatter = (e) => ({
  success: false,
  error: {
    code: e.code,
    message: e.message,
    ...(e.details !== undefined ? { details: e.details } : {}),
  },
});

export const bareFormatter: ErrorEnvelopeFormatter = (e) => ({ error: e.message });

/**
 * Recognises an error this package cannot know about — a Mongoose
 * ValidationError, a Stripe error — and normalises it. Returning `undefined`
 * passes the error to the next normaliser. This is how a service adds its own
 * error types without the shared package taking a dependency on their libraries.
 */
export type ErrorNormaliser = (exception: unknown) => NormalisedError | undefined;

export interface ExceptionFilterOptions {
  format: ErrorEnvelopeFormatter;
  /** Consulted in order, before the built-in rules. */
  normalisers?: readonly ErrorNormaliser[];
  /** Hide the message and stack of unhandled 5xx errors. Default: NODE_ENV === 'production'. */
  hideInternalDetails?: () => boolean;
}

function normalise(
  exception: unknown,
  hideDetails: boolean,
  extra: readonly ErrorNormaliser[] = [],
): NormalisedError {
  for (const normaliser of extra) {
    const result = normaliser(exception);
    if (result) return result;
  }

  if (exception instanceof ZodError) {
    return {
      status: HttpStatus.BAD_REQUEST,
      code: 'VALIDATION_ERROR',
      message: 'Invalid request payload',
      details: exception.flatten().fieldErrors,
    };
  }

  // Mongoose duplicate key — surfaced as a conflict, never as a driver dump.
  if ((exception as { code?: number })?.code === 11000) {
    return {
      status: HttpStatus.CONFLICT,
      code: 'DUPLICATE_KEY',
      message: 'Duplicate key error',
    };
  }

  if (exception instanceof ApiException) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      details: exception.details,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const payload = exception.getResponse();
    let message = exception.message;

    if (typeof payload === 'string') {
      message = payload;
    } else if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      // A guard or controller may pin the exact wording via `{ error: "..." }`.
      if (typeof record.error === 'string') message = record.error;
      else if (typeof record.message === 'string') message = record.message;
      else if (Array.isArray(record.message)) message = record.message.join(', ');
    }

    return { status, code: ApiException.codeForStatus(status), message };
  }

  const err = exception as Error;
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'INTERNAL',
    message: hideDetails ? 'Internal server error' : (err?.message ?? 'Internal server error'),
  };
}

export function createHttpExceptionFilter(
  options: ExceptionFilterOptions,
): Type<ExceptionFilter> {
  const hideInternalDetails =
    options.hideInternalDetails ?? (() => process.env.NODE_ENV === 'production');

  @Catch()
  class HttpExceptionFilter implements ExceptionFilter {
    private readonly logger = new Logger('ExceptionFilter');

    catch(exception: unknown, host: ArgumentsHost): void {
      const ctx = host.switchToHttp();
      const res = ctx.getResponse<Response>();
      const req = ctx.getRequest<Request>();

      const normalised = normalise(
        exception,
        hideInternalDetails(),
        options.normalisers,
      );

      if (normalised.status >= HttpStatus.INTERNAL_SERVER_ERROR) {
        this.logger.error(
          { method: req?.method, path: req?.originalUrl, err: exception },
          'Unhandled request error',
        );
      }

      res.status(normalised.status).json(options.format(normalised));
    }
  }

  return HttpExceptionFilter;
}
