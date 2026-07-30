import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from './session.types';

/**
 * `@CurrentUser()` returns `req.authUser` — the exact object the AuthGuard
 * attached, matching the 240 backend call sites that read `req.authUser`
 * (migration plan §1.1). `@CurrentUser('id')` returns a single field.
 *
 * It is `undefined` on a `@Public()` route reached anonymously; a protected
 * route can never see undefined because the AuthGuard rejects first.
 */
export const CurrentUser = createParamDecorator(
  (field: keyof AuthUser | undefined, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<Request & { authUser?: AuthUser }>();
    const user = req.authUser;
    if (!user) return undefined;
    return field ? user[field] : user;
  },
);
