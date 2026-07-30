/**
 * Ported from `sago-mente-backend/src/middlewares/require-service-token.middleware.ts`.
 * Validates the shared `INTERNAL_SERVICE_TOKEN` bearer on the `/internal/*`
 * inter-service routes (the payment gateway → main backend callbacks).
 *
 * The internal routes are marked `@Public()` so the global better-auth AuthGuard
 * (which expects a user session) does not reject them — this guard replaces it,
 * enforcing the constant-time service-token check instead. Error messages and
 * status codes are FROZEN to match the Express middleware exactly:
 *   · missing/!Bearer          → 401 "Missing or invalid authorization header"
 *   · token unconfigured       → 500 "INTERNAL_SERVICE_TOKEN is not configured"
 *   · mismatch                 → 403 "Invalid service token"
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'crypto';
import type { Request } from 'express';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw ApiException.unauthorized(
        'Missing or invalid authorization header',
      );
    }

    const token = authHeader.slice(7);
    const serviceToken = this.config.get('INTERNAL_SERVICE_TOKEN', {
      infer: true,
    });

    if (!serviceToken) {
      throw ApiException.internal('INTERNAL_SERVICE_TOKEN is not configured');
    }

    const provided = Buffer.from(token, 'utf8');
    const expected = Buffer.from(serviceToken, 'utf8');

    if (
      provided.length !== expected.length ||
      !crypto.timingSafeEqual(provided, expected)
    ) {
      throw ApiException.forbidden('Invalid service token');
    }

    return true;
  }
}
