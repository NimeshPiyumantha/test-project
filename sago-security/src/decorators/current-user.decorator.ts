import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../errors/api.exception';

/**
 * Resolves the caller's user id, which the API gateway injects as `x-user-id`.
 * Pair it with a guard that rejects the request when the header is absent, so a
 * controller never has to check for null.
 */
export const CurrentUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<Request & { userId?: string }>();
    const userId = req.userId ?? req.header('x-user-id');
    if (!userId) throw ApiException.unauthorized('No authenticated user');
    return userId;
  },
);
