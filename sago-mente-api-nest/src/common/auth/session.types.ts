/**
 * The session shape the guards depend on. Deliberately a LOCAL type, not
 * better-auth's inferred type: the guards, `@CurrentUser()` and every controller
 * couple to this, so the 240 call sites that read `req.authUser` do not move if
 * better-auth's internal typing shifts. It mirrors `Session` from
 * `sago-mente-backend/src/config/auth.config.ts` — including the additionalFields
 * (`role`, `accountType`, `entityType`, …) that the role check reads.
 */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  emailVerified?: boolean;
  image?: string | null;
  // additionalFields (better-auth user.additionalFields)
  role?: string;
  accountType?: string;
  entityType?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  subscriptionPlanSlug?: string;
  [key: string]: unknown;
}

export interface AuthSession {
  id: string;
  userId: string;
  expiresAt: Date;
  token?: string;
  [key: string]: unknown;
}

export interface SessionResult {
  user: AuthUser;
  session: AuthSession;
}

/**
 * Abstraction over "resolve a session from request headers". Backed by
 * better-auth in production (AuthModule), trivially fakeable in a test. The
 * guards depend on THIS, never on better-auth directly — which is what makes
 * them unit-testable without a database.
 */
export interface SessionResolver {
  getSession(headers: Record<string, unknown>): Promise<SessionResult | null>;
}

/** DI token for the SessionResolver implementation. */
export const SESSION_RESOLVER = Symbol('SESSION_RESOLVER');

/** DI token for the constructed better-auth instance. */
export const AUTH_INSTANCE = Symbol('AUTH_INSTANCE');
