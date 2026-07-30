/**
 * Ported from `sago-mente-backend/src/lib/organisation-email-verification.ts`.
 * Pure helpers — logic frozen byte-for-byte. Two framework seams only:
 *   - `ApiError.*` → `ApiException.*` (same status codes + messages, verbatim).
 *   - `appConfig.auth.secret` is no longer read module-globally; the HMAC secret
 *     is threaded in as an explicit `secret` parameter on the three
 *     code-hashing functions (`hashOrganisationEmailCode`,
 *     `pendingOrganisationEmailVerificationFields`,
 *     `isOrganisationEmailCodeMatch`). UserService reads
 *     `ConfigService(BETTER_AUTH_SECRET)` once and passes it through.
 */
import crypto from 'crypto';
import { ApiException } from '../../../common/errors/api.exception';

export type OrganisationEmailVerificationStatus =
  | 'not_required'
  | 'pending'
  | 'email_verified';

export const ORGANISATION_EMAIL_CODE_EXPIRES_MINUTES = 10;
export const ORGANISATION_EMAIL_CODE_EXPIRES_MS =
  ORGANISATION_EMAIL_CODE_EXPIRES_MINUTES * 60 * 1000;
export const ORGANISATION_EMAIL_RESEND_COOLDOWN_SECONDS = 60;
export const ORGANISATION_EMAIL_MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const OFFICIAL_ORGANISATION_EMAIL_MESSAGE =
  'Please enter your official organisation email address. Public email domains such as Gmail, Yahoo, Outlook, and Hotmail cannot be used for organisation verification.';

const PUBLIC_OR_DISPOSABLE_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'rocketmail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'aol.com',
  'mail.com',
  'gmx.com',
  'gmx.net',
  'zoho.com',
  'zohomail.com',
  'yandex.com',
  'yandex.ru',
  'fastmail.com',
  'tutanota.com',
  'tuta.com',
  'hey.com',
  'temp-mail.org',
  'tempmail.com',
  '10minutemail.com',
  'guerrillamail.com',
  'mailinator.com',
  'throwawaymail.com',
  'yopmail.com',
  'dispostable.com',
  'getnada.com',
  'trashmail.com',
]);

export interface OrganisationVerificationState {
  email?: string | null;
  emailDomain?: string | null;
  emailVerified?: boolean;
  emailVerifiedAt?: Date | null;
  emailVerificationStatus?: OrganisationEmailVerificationStatus;
  emailVerificationCodeHash?: string | null;
  emailVerificationCodeExpiresAt?: Date | null;
  emailVerificationCodeSentAt?: Date | null;
  emailVerificationAttemptCount?: number;
  emailVerificationLastAttemptAt?: Date | null;
  detailsLockedAt?: Date | null;
}

export function normalizeOrganisationEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase();
  return normalized || null;
}

export function getOrganisationEmailDomain(email: string): string {
  return email.split('@').pop()?.toLowerCase() ?? '';
}

export function assertOfficialOrganisationEmail(input: unknown): {
  email: string;
  domain: string;
} {
  const email = normalizeOrganisationEmail(input);
  if (!email || !EMAIL_RE.test(email)) {
    throw ApiException.badRequest('Enter a valid official organization email address.');
  }

  const domain = getOrganisationEmailDomain(email);
  if (!domain || !domain.includes('.') || PUBLIC_OR_DISPOSABLE_DOMAINS.has(domain)) {
    throw ApiException.badRequest(OFFICIAL_ORGANISATION_EMAIL_MESSAGE);
  }

  return { email, domain };
}

export function generateOrganisationEmailCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashOrganisationEmailCode(params: {
  userId: string;
  email: string;
  code: string;
  secret: string;
}): string {
  return crypto
    .createHmac('sha256', params.secret)
    .update(`${params.userId}:${params.email}:${params.code}`)
    .digest('hex');
}

export function isOrganisationEmailCodeMatch(params: {
  userId: string;
  email: string;
  code: string;
  expectedHash: string;
  secret: string;
}): boolean {
  const actualHash = hashOrganisationEmailCode(params);
  const actual = Buffer.from(actualHash, 'hex');
  const expected = Buffer.from(params.expectedHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function pendingOrganisationEmailVerificationFields(params: {
  userId: string;
  email: string;
  code: string;
  secret: string;
  now?: Date;
}): OrganisationVerificationState {
  const now = params.now ?? new Date();
  const { domain } = assertOfficialOrganisationEmail(params.email);
  return {
    email: params.email,
    emailDomain: domain,
    emailVerified: false,
    emailVerifiedAt: null,
    emailVerificationStatus: 'pending',
    emailVerificationCodeHash: hashOrganisationEmailCode(params),
    emailVerificationCodeExpiresAt: new Date(
      now.getTime() + ORGANISATION_EMAIL_CODE_EXPIRES_MS,
    ),
    emailVerificationCodeSentAt: now,
    emailVerificationAttemptCount: 0,
    emailVerificationLastAttemptAt: null,
    detailsLockedAt: null,
  };
}

export function verifiedOrganisationEmailFields(params: {
  email: string;
  now?: Date;
}): OrganisationVerificationState {
  const now = params.now ?? new Date();
  const { domain } = assertOfficialOrganisationEmail(params.email);

  return {
    email: params.email,
    emailDomain: domain,
    emailVerified: true,
    emailVerifiedAt: now,
    emailVerificationStatus: 'email_verified',
    emailVerificationCodeHash: null,
    emailVerificationCodeExpiresAt: null,
    emailVerificationCodeSentAt: null,
    emailVerificationAttemptCount: 0,
    emailVerificationLastAttemptAt: now,
    detailsLockedAt: now,
  };
}

export function expiredOrganisationEmailVerificationFields(
  source: OrganisationVerificationState,
  now = new Date(),
): OrganisationVerificationState {
  return {
    ...source,
    emailVerificationCodeHash: null,
    emailVerificationCodeExpiresAt: null,
    emailVerificationCodeSentAt: null,
    emailVerificationAttemptCount: 0,
    emailVerificationLastAttemptAt: now,
  };
}

/**
 * Verified organisation-email fields for the case where the organisation email
 * IS the account's own already-verified login email. Better-Auth verified the
 * login email at signup, so it counts as verified here after official-domain
 * validation passes.
 */
export function loginEmailAsVerifiedOrganisationFields(params: {
  email: string;
  now?: Date;
}): OrganisationVerificationState {
  const now = params.now ?? new Date();
  const { email, domain } = assertOfficialOrganisationEmail(params.email);
  return {
    email,
    emailDomain: domain,
    emailVerified: true,
    emailVerifiedAt: now,
    emailVerificationStatus: 'email_verified',
    emailVerificationCodeHash: null,
    emailVerificationCodeExpiresAt: null,
    emailVerificationCodeSentAt: null,
    emailVerificationAttemptCount: 0,
    emailVerificationLastAttemptAt: now,
    detailsLockedAt: now,
  };
}

export function resetOrganisationEmailVerificationFields(
  emailInput?: unknown,
): OrganisationVerificationState {
  const email = normalizeOrganisationEmail(emailInput);
  if (!email) {
    return {
      email: null,
      emailDomain: null,
      emailVerified: false,
      emailVerifiedAt: null,
      emailVerificationStatus: 'not_required',
      emailVerificationCodeHash: null,
      emailVerificationCodeExpiresAt: null,
      emailVerificationCodeSentAt: null,
      emailVerificationAttemptCount: 0,
      emailVerificationLastAttemptAt: null,
      detailsLockedAt: null,
    };
  }

  const { domain } = assertOfficialOrganisationEmail(email);
  return {
    email,
    emailDomain: domain,
    emailVerified: false,
    emailVerifiedAt: null,
    emailVerificationStatus: 'pending',
    emailVerificationCodeHash: null,
    emailVerificationCodeExpiresAt: null,
    emailVerificationCodeSentAt: null,
    emailVerificationAttemptCount: 0,
    emailVerificationLastAttemptAt: null,
    detailsLockedAt: null,
  };
}

export function pickSafeOrganisationVerificationFields(
  source: OrganisationVerificationState | null | undefined,
): OrganisationVerificationState {
  return {
    email: source?.email ?? null,
    emailDomain: source?.emailDomain ?? null,
    emailVerified: source?.emailVerified === true,
    emailVerifiedAt: source?.emailVerifiedAt ?? null,
    emailVerificationStatus: source?.emailVerificationStatus ?? 'not_required',
    emailVerificationCodeHash: source?.emailVerificationCodeHash ?? null,
    emailVerificationCodeExpiresAt: source?.emailVerificationCodeExpiresAt ?? null,
    emailVerificationCodeSentAt: source?.emailVerificationCodeSentAt ?? null,
    emailVerificationAttemptCount: source?.emailVerificationAttemptCount ?? 0,
    emailVerificationLastAttemptAt: source?.emailVerificationLastAttemptAt ?? null,
    detailsLockedAt: source?.detailsLockedAt ?? null,
  };
}

export function isOrganisationEmailVerified(
  source: OrganisationVerificationState | null | undefined,
): source is OrganisationVerificationState & { email: string; detailsLockedAt: Date } {
  return (
    source?.emailVerified === true &&
    source.emailVerificationStatus === 'email_verified' &&
    !!source.email &&
    !!source.detailsLockedAt
  );
}

export function assertOrganisationEmailResendAllowed(
  source: OrganisationVerificationState | null | undefined,
  now = new Date(),
): void {
  const sentAt = source?.emailVerificationCodeSentAt;
  if (!sentAt) return;

  const ageMs = now.getTime() - new Date(sentAt).getTime();
  const cooldownMs = ORGANISATION_EMAIL_RESEND_COOLDOWN_SECONDS * 1000;
  if (ageMs < cooldownMs) {
    const seconds = Math.ceil((cooldownMs - ageMs) / 1000);
    throw ApiException.badRequest(`Please wait ${seconds}s before requesting another code.`);
  }
}
