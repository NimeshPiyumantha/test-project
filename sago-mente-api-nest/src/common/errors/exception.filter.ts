import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { Env } from '../../config/env.schema';
import { ApiException } from './api.exception';

/**
 * The single global error renderer, ported from
 * `sago-mente-backend/src/middlewares/error-handler.middleware.ts`.
 *
 * Frozen shapes (migration plan §1.1):
 *   ApiException   → { success:false, message, errors? }   (errors only when non-empty)
 *   Multer error   → { success:false, code, message }      (the ONE shape with a code)
 *   anything else  → 500 { success:false, message }         (message hidden in prod)
 */
@Catch()
@Injectable()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  constructor(private readonly config: ConfigService<Env, true>) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    // ── Multer upload errors — the only response carrying a `code` ──────────
    if (isMulterError(exception)) {
      const mapped = mapMulterError(exception);
      res.status(mapped.statusCode).json({
        success: false,
        code: mapped.code,
        message: mapped.message,
      });
      return;
    }

    // ── ApiException (the ported ApiError) ─────────────────────────────────
    if (exception instanceof ApiException) {
      res.status(exception.statusCode).json({
        success: false,
        message: exception.message,
        ...(exception.errors.length ? { errors: exception.errors } : {}),
      });
      return;
    }

    // ── Nest HttpException (guards, pipes, unmatched routes) ───────────────
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // The Express app's 404 catch-all answered "Route not found"; preserve it.
      const message =
        status === 404 && /^Cannot (GET|POST|PUT|PATCH|DELETE)/.test(
          extractMessage(exception),
        )
          ? 'Route not found'
          : extractMessage(exception);
      res.status(status).json({ success: false, message });
      return;
    }

    // ── Anything else → 500, message hidden in production ──────────────────
    const err = exception instanceof Error ? exception : new Error('Unknown');
    this.logger.error(
      { err: err.message, path: req.path, method: req.method },
      'Unhandled error',
    );
    const isProd = this.config.get('NODE_ENV', { infer: true }) === 'production';
    res.status(500).json({
      success: false,
      message: isProd ? 'Internal server error' : err.message,
    });
  }
}

function extractMessage(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  const msg = (response as { message?: unknown }).message;
  if (Array.isArray(msg)) return msg.join(', ');
  if (typeof msg === 'string') return msg;
  return exception.message;
}

interface MulterLike {
  name: string;
  code: string;
  field?: string;
  message?: string;
}

function isMulterError(e: unknown): e is MulterLike {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'MulterError'
  );
}

/** Ported verbatim from error-handler.middleware.ts:mapMulterError. */
function mapMulterError(err: MulterLike): {
  statusCode: number;
  code: string;
  message: string;
} {
  switch (err.code) {
    case 'LIMIT_FILE_SIZE':
      return {
        statusCode: 413,
        code: 'FILE_TOO_LARGE',
        message: 'File is too large. Please upload a smaller file.',
      };
    case 'LIMIT_FILE_COUNT':
      return {
        statusCode: 413,
        code: 'TOO_MANY_FILES',
        message: 'Too many files in this upload.',
      };
    case 'LIMIT_UNEXPECTED_FILE':
      return {
        statusCode: 400,
        code: 'UNEXPECTED_FILE',
        message: `Unexpected file field: ${err.field ?? 'unknown'}`,
      };
    default:
      return {
        statusCode: 400,
        code: 'UPLOAD_LIMIT_EXCEEDED',
        message: err.message || 'Upload limit exceeded.',
      };
  }
}
