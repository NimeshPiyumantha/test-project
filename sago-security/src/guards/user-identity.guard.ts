import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../errors/api.exception';

/**
 * Client-facing routes reach a service through the API gateway, which
 * authenticates the session and injects `x-user-id`. The service never sees a
 * session cookie, so this guard's only job is to insist the identity is present
 * before any controller code runs.
 *
 * Applied on the `@Public()` (gateway-facing) surface — those routes are exempt
 * from the service token, not from authentication.
 */
@Injectable()
export class UserIdentityGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { userId?: string }>();
    const userId = req.userId ?? req.header('x-user-id');
    if (!userId) throw ApiException.unauthorized('No authenticated user');
    req.userId = userId;
    return true;
  }
}
