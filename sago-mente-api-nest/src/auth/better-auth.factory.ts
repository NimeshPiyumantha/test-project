/**
 * Constructs the better-auth instance for sago-api, ported from
 * `sago-mente-backend/src/config/auth.config.ts`. The plan (§1.1) says better-auth
 * is preserved, not re-implemented — so this keeps the same adapter, session
 * config, additionalFields, password rules and the admin() plugin.
 *
 * FAITHFUL here: mongodbAdapter, emailAndPassword (+ requireEmailVerification,
 * length bounds), emailVerification, socialProviders, session (7d + cookie
 * cache), user.additionalFields, secure-cookie/domain handling, admin() plugin.
 *
 * DEFERRED (marked, not silently dropped):
 *   · The email SIDE-EFFECTS (verification / reset) route through AuthSideEffects,
 *     whose default is a loud no-op until the notification module is ported.
 *   · The two custom sign-up VALIDATION plugins (verification-guards,
 *     credential-policy) are not yet ported — they gate sign-up payload checks
 *     (org-domain email, password-is-identity, latest-link-only), NOT session or
 *     role resolution, and depend on the unported organisation-email lib. Tracked
 *     in the sago-api README. Session + role behaviour (what gates every module)
 *     is complete without them.
 */
import { betterAuth, type Auth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { admin } from 'better-auth/plugins';
import type { AuthSideEffects } from './auth-side-effects';

// Backend defaults (app.config.ts): 10 minutes each.
const EMAIL_VERIFY_EXPIRES_SECONDS = 600;
const PASSWORD_RESET_EXPIRES_SECONDS = 600;

export interface BetterAuthOptions {
  secret: string;
  baseURL: string;
  clientUrls: string[];
  cookieDomain?: string;
  useSecureCookies: boolean;
  google: { clientId: string; clientSecret: string };
}

export function createAuth(
  db: unknown,
  opts: BetterAuthOptions,
  sideEffects: AuthSideEffects,
): Auth {
  const firstClientUrl = opts.clientUrls[0] ?? opts.baseURL;

  return betterAuth({
    secret: opts.secret,
    baseURL: opts.baseURL,
    basePath: '/api/auth',
    trustedOrigins: [...opts.clientUrls, opts.baseURL],

    // mongodbAdapter takes a native mongodb Db — mongoose exposes it via
    // connection.getClient().db(name). Cast at this one seam.
    database: mongodbAdapter(db as never),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: PASSWORD_RESET_EXPIRES_SECONDS,
      sendResetPassword: async ({ user, url }) => {
        const parsed = new URL(url);
        const token = parsed.pathname.split('/').pop();
        const frontendUrl = `${firstClientUrl}/reset-password?token=${token}`;
        await sideEffects.sendResetPassword({ user, frontendUrl });
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      expiresIn: EMAIL_VERIFY_EXPIRES_SECONDS,
      sendVerificationEmail: async ({ user, url }) => {
        const parsed = new URL(url);
        const token = parsed.searchParams.get('token');
        const frontendUrl = `${firstClientUrl}/verify-email?token=${token}`;
        await sideEffects.sendVerificationEmail({
          user: user as { id: string; email: string; name: string; accountType?: string },
          frontendUrl,
        });
      },
    },

    socialProviders: opts.google.clientId
      ? {
          google: {
            clientId: opts.google.clientId,
            clientSecret: opts.google.clientSecret,
          },
        }
      : {},

    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      cookieCache: { enabled: true, maxAge: 60 * 5 },
    },

    user: {
      additionalFields: {
        role: { type: 'string', defaultValue: 'user', input: false },
        accountType: { type: 'string', defaultValue: 'user', input: true },
        entityType: { type: 'string', defaultValue: 'individual', input: true },
        firstName: { type: 'string', required: false },
        lastName: { type: 'string', required: false },
        phone: { type: 'string', required: false },
        subscriptionPlanSlug: { type: 'string', required: false, input: false },
        lastVerificationSentAt: { type: 'number', required: false, input: false },
      },
    },

    databaseHooks: {
      user: {
        create: {
          after: async (user: { id: string; accountType?: string }) => {
            await sideEffects.onUserCreated(user);
          },
        },
      },
    },

    advanced: {
      useSecureCookies: opts.useSecureCookies,
      ...(opts.cookieDomain
        ? {
            crossSubDomainCookies: {
              enabled: true,
              domain: opts.cookieDomain,
            },
          }
        : {}),
    },

    plugins: [admin()],
    // Cast through unknown: betterAuth infers a richer Auth<Options> whose type
    // is not portable (it references better-auth's bundled zod, TS2742). We only
    // consume `api.getSession` and pass the instance to `toNodeHandler`, both of
    // which are on the base `Auth`, so widening to `Auth` here is safe.
  }) as unknown as Auth;
}

export type AuthInstance = Auth;
