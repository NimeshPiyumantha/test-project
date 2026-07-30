/**
 * Ported from `sago-mente-backend/src/modules/test-upload/test-upload.routes.ts`:
 * the `guardTestUpload` route-guard + the `if (appConfig.testUpload.enabled)`
 * mount condition in `routes/index.ts`.
 *
 * As a Nest `CanActivate` it runs BEFORE the FileInterceptor (guards precede
 * interceptors), preserving the Express order where `guardTestUpload` ran before
 * `upload.single('file')`.
 *
 *   - `enabled`  = NODE_ENV === 'development' || ENABLE_TEST_UPLOAD === 'true'.
 *                  When disabled the Express router never mounted `/test`, so the
 *                  request fell through to the 404 catch-all — mirrored here by
 *                  throwing notFound('Route not found').
 *   - In non-dev environments a matching `X-Test-Upload-Secret` header is required,
 *     compared with a constant-time (timingSafeEqual) check.
 *
 * Config comes from ConfigService (never process.env).
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'crypto';
import type { Request } from 'express';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';

function safeCompareSecret(input: string | undefined, expected: string): boolean {
  if (!input) return false;

  const inputBuffer = Buffer.from(input, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  if (inputBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(inputBuffer, expectedBuffer);
}

@Injectable()
export class TestUploadGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  private get isDev(): boolean {
    return this.config.get('NODE_ENV', { infer: true }) === 'development';
  }

  private get enabled(): boolean {
    return (
      this.isDev ||
      this.config.get('ENABLE_TEST_UPLOAD', { infer: true }) === 'true'
    );
  }

  private get secret(): string {
    return this.config.get('TEST_UPLOAD_SECRET', { infer: true }) || '';
  }

  canActivate(context: ExecutionContext): boolean {
    // The Express router only mounted `/test` when the feature was enabled;
    // otherwise the request hit the 404 catch-all ("Route not found").
    if (!this.enabled) {
      throw ApiException.notFound('Route not found');
    }

    const req = context.switchToHttp().getRequest<Request>();

    if (!this.isDev) {
      if (!this.secret) {
        throw ApiException.forbidden(
          'Test upload is not configured for this environment',
        );
      }
      if (!safeCompareSecret(req.get('x-test-upload-secret'), this.secret)) {
        throw ApiException.forbidden(
          'Invalid or missing X-Test-Upload-Secret header',
        );
      }
    }
    return true;
  }
}
