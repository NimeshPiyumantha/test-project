import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ApiException } from '../errors/api.exception';
import {
  SESSION_RESOLVER,
  type SessionResolver,
  type AuthUser,
  type AuthSession,
} from './session.types';

type AuthedRequest = Request & {
  authUser?: AuthUser;
  session?: AuthSession;
};

/**
 * Global guard. Ported from `require-auth.middleware.ts` AND
 * `optional-auth.middleware.ts` — one guard covers both, keyed on `@Public()`:
 *
 *   · Protected route (default): resolve the session, attach it, or reject.
 *       no session      → 401 "Not authenticated"          (requireAuth)
 *       resolver threw  → 401 "Invalid or expired session" (requireAuth catch)
 *   · @Public() route: resolve and attach a session if one exists, but NEVER
 *       reject — anonymous is allowed (optionalAuth). This is why a public route
 *       that varies for logged-in users still sees `req.authUser`.
 *
 * The default-deny posture inverts the Express failure mode: a route is protected
 * unless it says `@Public()`, so forgetting to protect a route is now impossible.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(SESSION_RESOLVER) private readonly resolver: SessionResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    let session: Awaited<ReturnType<SessionResolver['getSession']>> = null;
    let resolverThrew = false;
    try {
      session = await this.resolver.getSession(
        req.headers as Record<string, unknown>,
      );
    } catch {
      resolverThrew = true;
    }

    if (session) {
      req.authUser = session.user;
      req.session = session.session;
    }

    if (isPublic) return true;

    if (resolverThrew) {
      throw ApiException.unauthorized('Invalid or expired session');
    }
    if (!session) {
      throw ApiException.unauthorized('Not authenticated');
    }
    return true;
  }
}
