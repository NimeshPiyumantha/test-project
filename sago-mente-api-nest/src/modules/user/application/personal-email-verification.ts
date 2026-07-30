/**
 * Ported from `sago-mente-backend/src/lib/personal-email-verification.ts`.
 * Logic frozen byte-for-byte. Two framework seams only:
 *   - `ApiError.*` → `ApiException.*`.
 *   - `appConfig.auth.secret` threaded in as an explicit `secret` parameter on
 *     the three code-hashing functions (`hashPersonalEmailCode`,
 *     `pendingPersonalEmailVerificationFields`, `isPersonalEmailCodeMatch`).
 *
 * Personal-email 6-digit code verification. Mirrors the organisation-email flow,
 * but a PERSONAL email may be any domain (gmail, outlook, …) — there is no
 * official/disposable-domain restriction. Verification state lives in a
 * `personalEmailVerification` sub-document on the profile/provider (and drafts).
 */
import crypto from 'crypto';
import { ApiException } from '../../../common/errors/api.exception';

export type PersonalEmailVerificationStatus = 'not_required' | 'pending' | 'verified';

export const PERSONAL_EMAIL_CODE_EXPIRES_MINUTES = 10;
export const PERSONAL_EMAIL_CODE_EXPIRES_MS =
  PERSONAL_EMAIL_CODE_EXPIRES_MINUTES * 60 * 1000;
export const PERSONAL_EMAIL_RESEND_COOLDOWN_SECONDS = 60;
export const PERSONAL_EMAIL_MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PersonalEmailVerificationState {
  email?: string | null;
  verified?: boolean;
  verifiedAt?: Date | null;
  status?: PersonalEmailVerificationStatus;
  codeHash?: string | null;
  codeExpiresAt?: Date | null;
  codeSentAt?: Date | null;
  attemptCount?: number;
  lastAttemptAt?: Date | null;
}

export function normalizePersonalEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase();
  return normalized || null;
}

/** Validate the personal email format. Any domain is allowed. */
export function assertValidPersonalEmail(input: unknown): { email: string } {
  const email = normalizePersonalEmail(input);
  if (!email || !EMAIL_RE.test(email)) {
    throw ApiException.badRequest('Enter a valid personal email address.');
  }
  return { email };
}

export function generatePersonalEmailCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashPersonalEmailCode(params: {
  userId: string;
  email: string;
  code: string;
  secret: string;
}): string {
  return crypto
    .createHmac('sha256', params.secret)
    .update(`personal:${params.userId}:${params.email}:${params.code}`)
    .digest('hex');
}

export function isPersonalEmailCodeMatch(params: {
  userId: string;
  email: string;
  code: string;
  expectedHash: string;
  secret: string;
}): boolean {
  const actualHash = hashPersonalEmailCode(params);
  const actual = Buffer.from(actualHash, 'hex');
  const expected = Buffer.from(params.expectedHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function pendingPersonalEmailVerificationFields(params: {
  userId: string;
  email: string;
  code: string;
  secret: string;
  now?: Date;
}): PersonalEmailVerificationState {
  const now = params.now ?? new Date();
  const { email } = assertValidPersonalEmail(params.email);

  return {
    email,
    verified: false,
    verifiedAt: null,
    status: 'pending',
    codeHash: hashPersonalEmailCode({ ...params, email }),
    codeExpiresAt: new Date(now.getTime() + PERSONAL_EMAIL_CODE_EXPIRES_MS),
    codeSentAt: now,
    attemptCount: 0,
    lastAttemptAt: null,
  };
}

export function verifiedPersonalEmailFields(params: {
  email: string;
  now?: Date;
}): PersonalEmailVerificationState {
  const now = params.now ?? new Date();
  const { email } = assertValidPersonalEmail(params.email);

  return {
    email,
    verified: true,
    verifiedAt: now,
    status: 'verified',
    codeHash: null,
    codeExpiresAt: null,
    codeSentAt: null,
    attemptCount: 0,
    lastAttemptAt: now,
  };
}

export function expiredPersonalEmailVerificationFields(
  source: PersonalEmailVerificationState,
  now = new Date(),
): PersonalEmailVerificationState {
  return {
    ...source,
    codeHash: null,
    codeExpiresAt: null,
    codeSentAt: null,
    attemptCount: 0,
    lastAttemptAt: now,
  };
}

export function resetPersonalEmailVerificationFields(
  emailInput?: unknown,
): PersonalEmailVerificationState {
  const email = normalizePersonalEmail(emailInput);
  return {
    email: email ?? null,
    verified: false,
    verifiedAt: null,
    status: email ? 'pending' : 'not_required',
    codeHash: null,
    codeExpiresAt: null,
    codeSentAt: null,
    attemptCount: 0,
    lastAttemptAt: null,
  };
}

export function pickSafePersonalVerificationFields(
  source: PersonalEmailVerificationState | null | undefined,
): PersonalEmailVerificationState {
  return {
    email: source?.email ?? null,
    verified: source?.verified === true,
    verifiedAt: source?.verifiedAt ?? null,
    status: source?.status ?? 'not_required',
    codeHash: source?.codeHash ?? null,
    codeExpiresAt: source?.codeExpiresAt ?? null,
    codeSentAt: source?.codeSentAt ?? null,
    attemptCount: source?.attemptCount ?? 0,
    lastAttemptAt: source?.lastAttemptAt ?? null,
  };
}

export function isPersonalEmailVerified(
  source: PersonalEmailVerificationState | null | undefined,
): source is PersonalEmailVerificationState & { email: string } {
  return source?.verified === true && source.status === 'verified' && !!source.email;
}

/** True when the stored verified email matches the submitted one (case-insensitive). */
export function personalEmailMatchesVerified(
  source: PersonalEmailVerificationState | null | undefined,
  email: string,
): boolean {
  return (
    isPersonalEmailVerified(source) &&
    normalizePersonalEmail(source.email) === normalizePersonalEmail(email)
  );
}

export function assertPersonalEmailResendAllowed(
  source: PersonalEmailVerificationState | null | undefined,
  now = new Date(),
): void {
  const sentAt = source?.codeSentAt;
  if (!sentAt) return;

  const ageMs = now.getTime() - new Date(sentAt).getTime();
  const cooldownMs = PERSONAL_EMAIL_RESEND_COOLDOWN_SECONDS * 1000;
  if (ageMs < cooldownMs) {
    const seconds = Math.ceil((cooldownMs - ageMs) / 1000);
    throw ApiException.badRequest(`Please wait ${seconds}s before requesting another code.`);
  }
}
