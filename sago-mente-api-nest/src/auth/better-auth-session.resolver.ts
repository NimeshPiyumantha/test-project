import { Inject, Injectable } from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import {
  AUTH_INSTANCE,
  type SessionResolver,
  type SessionResult,
  type AuthUser,
  type AuthSession,
} from '../common/auth/session.types';
import { AUTH_SIDE_EFFECTS, type AuthSideEffects } from './auth-side-effects';
import type { AuthInstance } from './better-auth.factory';

/**
 * The production SessionResolver: wraps `auth.api.getSession`, exactly as
 * `require-auth.middleware.ts` did. It also performs the throttled last-activity
 * touch the middleware did (via the side-effects seam — a no-op until the user
 * module lands), so no behaviour is lost when the middleware becomes a guard.
 */
@Injectable()
export class BetterAuthSessionResolver implements SessionResolver {
  constructor(
    @Inject(AUTH_INSTANCE) private readonly auth: AuthInstance,
    @Inject(AUTH_SIDE_EFFECTS) private readonly sideEffects: AuthSideEffects,
  ) {}

  async getSession(
    headers: Record<string, unknown>,
  ): Promise<SessionResult | null> {
    const result = await this.auth.api.getSession({
      headers: fromNodeHeaders(headers as never),
    });
    if (!result) return null;

    // Fire-and-forget, throttled inside the impl — adds no request latency.
    this.sideEffects.touchActivity(result.user.id);

    return {
      user: result.user as unknown as AuthUser,
      session: result.session as unknown as AuthSession,
    };
  }
}
