import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiException } from '../errors/api.exception';
import {
  DEFAULT_ROLE_DENIAL,
  ROLES_KEY,
  ROLES_MESSAGE_KEY,
} from './roles.decorator';
import type { AuthUser } from './session.types';

/**
 * Ported verbatim from `require-role.middleware.ts`. THE critical rule
 * (migration plan §1.1): a route's roles are matched against the user's `role`
 * **OR** `accountType`, each defaulting to `"user"`. A RolesGuard that checked
 * only `role` would lock every provider and marketing account out of its own
 * routes.
 *
 * Runs after AuthGuard, so `req.authUser` is already attached on a protected
 * route. A route with no `@Roles()` is unrestricted (returns true).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<string[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!roles || roles.length === 0) return true;

    const req = context
      .switchToHttp()
      .getRequest<Request & { authUser?: AuthUser }>();
    const user = req.authUser;
    if (!user) {
      throw ApiException.unauthorized('Not authenticated');
    }

    const userRole = user.role ?? 'user';
    const userAccountType = user.accountType ?? 'user';

    if (!roles.includes(userRole) && !roles.includes(userAccountType)) {
      const message =
        this.reflector.getAllAndOverride<string>(ROLES_MESSAGE_KEY, [
          context.getHandler(),
          context.getClass(),
        ]) ?? DEFAULT_ROLE_DENIAL;
      throw ApiException.forbidden(message);
    }
    return true;
  }
}
