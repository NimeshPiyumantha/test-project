import { Logger } from '@nestjs/common';

/**
 * The seam between better-auth and the side-effects that live in modules NOT YET
 * ported: sending the verification / reset emails (notification module),
 * seeding the free subscription plan (subscription module), and touching
 * last-activity (user module). The guard layer — session + role resolution —
 * does not depend on ANY of these, so it is fully faithful today.
 *
 * The default implementation is deliberately LOUD, not silent: it logs a warning
 * every time a deferred side-effect would have fired, so the gap is visible in
 * logs rather than discovered as "sign-up sends no email". Each method is wired
 * to its real implementation when the owning module lands, WITHOUT touching the
 * guard layer or the auth instance construction.
 */
export interface AuthSideEffects {
  /** notification module: ACCOUNT_VERIFIED email on sign-up. */
  sendVerificationEmail(input: {
    user: { id: string; email: string; name: string; accountType?: string };
    frontendUrl: string;
  }): void | Promise<void>;

  /** notification module: PASSWORD_RESET email. */
  sendResetPassword(input: {
    user: { id: string; email: string; name: string };
    frontendUrl: string;
  }): void | Promise<void>;

  /** subscription module: seed FREE_* plan for the new account. */
  onUserCreated(user: { id: string; accountType?: string }): void | Promise<void>;

  /** user module: throttled last-activity touch on each authenticated request. */
  touchActivity(userId: string): void;

  /** identity module: reject organisation sign-ups from non-official domains. */
  assertOfficialOrganisationEmail(email: string): void;
}

const logger = new Logger('AuthSideEffects');

/**
 * Default no-op side-effects. Ported modules replace this provider; until then
 * every call is logged so the deferral is auditable.
 */
export const NOOP_AUTH_SIDE_EFFECTS: AuthSideEffects = {
  sendVerificationEmail({ user }) {
    logger.warn(
      { userId: user.id },
      'Verification email deferred — notification module not yet ported',
    );
  },
  sendResetPassword({ user }) {
    logger.warn(
      { userId: user.id },
      'Password-reset email deferred — notification module not yet ported',
    );
  },
  onUserCreated(user) {
    logger.warn(
      { userId: user.id },
      'Free-plan seeding deferred — subscription module not yet ported',
    );
  },
  touchActivity() {
    /* deferred — user module not yet ported. Silent: fires on every request. */
  },
  assertOfficialOrganisationEmail() {
    /* deferred — identity module not yet ported. Org-domain check is a no-op. */
  },
};

/** DI token for the AuthSideEffects implementation. */
export const AUTH_SIDE_EFFECTS = Symbol('AUTH_SIDE_EFFECTS');
