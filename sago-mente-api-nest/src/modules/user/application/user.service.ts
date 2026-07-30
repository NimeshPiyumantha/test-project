/**
 * Ported from `sago-mente-backend/src/modules/user/user.service.ts`.
 * Business logic preserved verbatim (behaviour-frozen); only framework seams change:
 *   - module-level model imports → `@InjectModel` (UserProfile / UserOnboardingDraft /
 *     Provider / Subscription).
 *   - `ApiError.*` → `ApiException.*` (same status codes + messages).
 *   - `logger.info/warn/error` → Nest `Logger.log/warn/error` (pino-style object-first
 *     calls preserved).
 *   - `storeFileFromMulter` / `deleteStoredFile` → `FileStorageService`.
 *   - `publishNotification` / `publishNotificationToAdmins` / `NotificationEvent`
 *     → `NotificationPublisherService` + `@sago/contracts`.
 *   - subscription helpers → `SubscriptionService` + the standalone
 *     `subscriptionPlanToSlug`; `Subscription.findActiveByUserId` via the injected
 *     Subscription model (forFeature).
 *   - referral helpers → `ReferralService`.
 *   - `generateMembershipNo` → `MembershipService`; `resolveIndustryInput` /
 *     `resolveKnownIndustryInput` → `IndustryService`.
 *   - `appConfig.clientUrl` → `ConfigService(CLIENT_URL)[0]`; `appConfig.auth.secret`
 *     → `ConfigService(BETTER_AUTH_SECRET)` threaded into the email-code hashers.
 *   - `mongoose.connection.db` / `mongoose.startSession` → `@InjectConnection` Connection.
 *
 * SEAMS (unported deps):
 *   - `Conversation` (owned by the message module, which imports UserModule so it
 *     cannot be imported back): the messaging-lookup authorization read hits the raw
 *     `conversations` collection via the injected Connection.
 *   - `ProviderOnboardingDraft` (not ported): the personal-email-availability check
 *     reads the raw `provideronboardingdrafts` collection via the injected Connection.
 *   - `assertPersonalEmailAvailableForAccount` (backend `lib/personal-email-availability.ts`)
 *     is reproduced here as a private method (its only remaining unported dep is the
 *     provider-draft collection above).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';

import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import { FileStorageService, type IStoredFile } from '../../files/file-storage.service';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { MembershipService } from '../../membership/membership.service';
import { IndustryService } from '../../industry/application/industry.service';
import { SubscriptionService } from '../../subscription/application/subscription.service';
import { subscriptionPlanToSlug } from '../../subscription/application/subscription.service';
import {
  SUBSCRIPTION_MODEL,
  SubscriptionPlan,
  type SubscriptionModelType,
} from '../../subscription/domain/subscription.schema';
import { ReferralService } from '../../referral/application/referral.service';
import {
  PROVIDER_MODEL,
  type ProviderDocument,
} from '../../provider/domain/provider.schema';
import {
  USER_PROFILE_MODEL,
  AccountStatus,
  UserReviewStatus,
  type IUserProfile,
  type UserProfileModel,
} from '../domain/user-profile.schema';
import {
  USER_ONBOARDING_DRAFT_MODEL,
  type UserOnboardingDraftModel,
} from '../domain/user-onboarding-draft.schema';
import {
  ORGANISATION_EMAIL_CODE_EXPIRES_MS,
  ORGANISATION_EMAIL_MAX_ATTEMPTS,
  ORGANISATION_EMAIL_RESEND_COOLDOWN_SECONDS,
  assertOfficialOrganisationEmail,
  assertOrganisationEmailResendAllowed,
  expiredOrganisationEmailVerificationFields,
  generateOrganisationEmailCode,
  getOrganisationEmailDomain,
  isOrganisationEmailCodeMatch,
  isOrganisationEmailVerified,
  loginEmailAsVerifiedOrganisationFields,
  normalizeOrganisationEmail,
  pendingOrganisationEmailVerificationFields,
  pickSafeOrganisationVerificationFields,
  resetOrganisationEmailVerificationFields,
  verifiedOrganisationEmailFields,
  type OrganisationVerificationState,
} from './organisation-email-verification';
import {
  PERSONAL_EMAIL_CODE_EXPIRES_MS,
  PERSONAL_EMAIL_MAX_ATTEMPTS,
  PERSONAL_EMAIL_RESEND_COOLDOWN_SECONDS,
  assertPersonalEmailResendAllowed,
  assertValidPersonalEmail,
  expiredPersonalEmailVerificationFields,
  generatePersonalEmailCode,
  isPersonalEmailCodeMatch,
  isPersonalEmailVerified,
  normalizePersonalEmail,
  pendingPersonalEmailVerificationFields,
  personalEmailMatchesVerified,
  pickSafePersonalVerificationFields,
  verifiedPersonalEmailFields,
  type PersonalEmailVerificationState,
} from './personal-email-verification';

// ── Personal-email availability seam (raw provider-onboarding-draft collection) ─
const PROVIDER_ONBOARDING_DRAFT_COLLECTION = 'provideronboardingdrafts';
// SEAM: raw collection name for the unported Conversation model (message module
// owns it and imports UserModule → cannot import back). Default pluralisation,
// frozen collection name.
const CONVERSATION_COLLECTION = 'conversations';
const PERSONAL_EMAIL_IN_USE_MESSAGE =
  'This personal email is already linked to another account and cannot be used for this organization. Please provide a different personal email.';

// ── Pure helpers (framework-independent — kept module-level) ──────────────────

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

// ── Helper: resolve the correct _id type for Better Auth user collection ──
// Better Auth's mongodbAdapter stores user._id as a BSON ObjectId.
// Querying with a plain string won't match — convert to ObjectId when valid,
// and fall back to string so nanoid-style IDs also work.
function toBetterAuthId(userId: string): Types.ObjectId | string {
  return Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
}

function buildBetterAuthUserIdOr(userId: string): Array<Record<string, unknown>> {
  const betterAuthId = toBetterAuthId(userId);
  return betterAuthId === userId ? [{ userId }] : [{ userId }, { userId: betterAuthId }];
}

function normalizePhoneString(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function phoneDigits(value: unknown): string {
  return normalizePhoneString(value).replace(/\D/g, '');
}

function contactPhoneDigitCandidates(contact: unknown): string[] {
  if (!contact || typeof contact !== 'object') return [];
  const raw = contact as { countryCode?: unknown; number?: unknown };
  return Array.from(
    new Set(
      [
        phoneDigits(`${normalizePhoneString(raw.countryCode)}${normalizePhoneString(raw.number)}`),
        phoneDigits(raw.number),
      ].filter(Boolean),
    ),
  );
}

function organisationContactDigits(organisation: unknown): string {
  if (!organisation || typeof organisation !== 'object') return '';
  const raw = organisation as { contactNumber?: unknown };
  return phoneDigits(raw.contactNumber);
}

function hasMatchingContactPhone(
  records: ReadonlyArray<{ contact?: unknown }>,
  targetDigits: ReadonlySet<string>,
): boolean {
  return records.some((record) =>
    contactPhoneDigitCandidates(record.contact).some((digits) => targetDigits.has(digits)),
  );
}

function hasMatchingOrganisationPhone(
  records: ReadonlyArray<{ organisation?: unknown }>,
  targetDigits: ReadonlySet<string>,
): boolean {
  return records.some((record) => targetDigits.has(organisationContactDigits(record.organisation)));
}

function organisationPhoneVariants(contactNumber: unknown): string[] {
  const normalized = normalizePhoneString(contactNumber);
  if (!normalized) return [];
  const compact = normalized.replace(/\s+/g, '');
  return Array.from(new Set([normalized, compact]));
}

function contactPhoneVariants(countryCode: string, number: string): string[] {
  const code = normalizePhoneString(countryCode);
  const national = normalizePhoneString(number);
  return Array.from(
    new Set([
      ...organisationPhoneVariants(`${code} ${national}`),
      ...organisationPhoneVariants(national),
    ]),
  );
}

type UserOrganisation = NonNullable<IUserProfile['organisation']>;
type UserOrganisationInput = Partial<UserOrganisation> & {
  address?: Partial<UserOrganisation['address']> | null;
};

function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeUserOrganisationForStorage(input: unknown): UserOrganisation | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as UserOrganisationInput;
  const email = normalizeOrganisationEmail(raw.email);
  const emailFields = email
    ? {
        email: assertOfficialOrganisationEmail(email).email,
        emailDomain: assertOfficialOrganisationEmail(email).domain,
      }
    : { email: null, emailDomain: null };

  return {
    name: cleanString(raw.name),
    contactNumber: cleanString(raw.contactNumber),
    address: {
      line1: cleanString(raw.address?.line1),
      line2: cleanString(raw.address?.line2),
      line3: cleanString(raw.address?.line3),
      postalCode: cleanString(raw.address?.postalCode),
    },
    registrationNo: cleanString(raw.registrationNo),
    ...emailFields,
  };
}

function userOrganisationIdentity(org: OrganisationVerificationState & Partial<UserOrganisation>) {
  const email = normalizeOrganisationEmail(org.email);
  return JSON.stringify({
    email,
    name: cleanString(org.name)?.toLowerCase() ?? null,
    contactNumber: cleanString(org.contactNumber) ?? null,
    line1: cleanString(org.address?.line1)?.toLowerCase() ?? null,
    line2: cleanString(org.address?.line2)?.toLowerCase() ?? null,
    line3: cleanString(org.address?.line3)?.toLowerCase() ?? null,
    postalCode: cleanString(org.address?.postalCode)?.toLowerCase() ?? null,
    registrationNo: cleanString(org.registrationNo)?.toLowerCase() ?? null,
  });
}

function userOrganisationMatches(
  current: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
  next: UserOrganisation,
): boolean {
  if (!current) return false;
  return userOrganisationIdentity(current) === userOrganisationIdentity(next);
}

function normalisedUserOrganisationPhoneKey(
  org: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
): string | null {
  return phoneDigits(org?.contactNumber) || null;
}

function userOrganisationLockedFieldsMatch(
  current: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
  next: UserOrganisation | null,
): boolean {
  if (!current || !next) return false;
  const normalise = (value: unknown) => cleanString(value)?.toLowerCase() ?? null;
  return (
    normalise(current.name) === normalise(next.name) &&
    normalise(current.registrationNo) === normalise(next.registrationNo) &&
    normalise(current.address?.line1) === normalise(next.address?.line1) &&
    normalise(current.address?.line2) === normalise(next.address?.line2) &&
    normalise(current.address?.line3) === normalise(next.address?.line3) &&
    normalise(current.address?.postalCode) === normalise(next.address?.postalCode) &&
    normalizeOrganisationEmail(current.email) === normalizeOrganisationEmail(next.email) &&
    normalisedUserOrganisationPhoneKey(current) === normalisedUserOrganisationPhoneKey(next)
  );
}

function userOrganisationEmailMatches(
  current: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
  next: UserOrganisation,
): boolean {
  return (
    !!current?.email &&
    !!next.email &&
    normalizeOrganisationEmail(current.email) === normalizeOrganisationEmail(next.email)
  );
}

function applyUserOrganisationVerificationState(
  current: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
  next: UserOrganisation | null,
): UserOrganisation | null {
  if (!next) return null;

  if (
    current &&
    (userOrganisationMatches(current, next) ||
      (isOrganisationEmailVerified(current) && userOrganisationEmailMatches(current, next)))
  ) {
    return {
      ...next,
      ...pickSafeOrganisationVerificationFields(current),
    };
  }

  if (isOrganisationEmailVerified(current)) {
    throw ApiException.forbidden(
      'Verified organization details cannot be changed. Please contact support.',
    );
  }

  return {
    ...next,
    ...resetOrganisationEmailVerificationFields(next.email),
  };
}

/**
 * Organisation flow: the organisation email IS the account's verified login
 * email (auto-filled and read-only on the client). Build the stored
 * organisation sub-document from the submitted details, forcing the email to
 * the verified login email and marking it verified.
 */
function buildUserOrganisationFromLoginEmail(
  submitted: unknown,
  loginEmail: string,
): UserOrganisation {
  const next = normalizeUserOrganisationForStorage(submitted) ?? ({} as UserOrganisation);
  const email = normalizeOrganisationEmail(loginEmail);
  if (!email) {
    throw ApiException.badRequest('Organization email is required.');
  }
  return {
    ...next,
    ...loginEmailAsVerifiedOrganisationFields({ email }),
  };
}

function carryStoredUserOrganisationEmail(
  current: (OrganisationVerificationState & Partial<UserOrganisation>) | null | undefined,
  next: UserOrganisation,
): UserOrganisation {
  if (next.email || !current?.email) {
    return next;
  }

  return {
    ...next,
    email: current.email,
    emailDomain: current.emailDomain ?? getOrganisationEmailDomain(current.email),
  };
}

function organisationVerificationResponse(org: OrganisationVerificationState) {
  return {
    email: org.email ?? null,
    emailDomain: org.emailDomain ?? null,
    emailVerified: org.emailVerified === true,
    emailVerifiedAt: org.emailVerifiedAt ?? null,
    emailVerificationStatus: org.emailVerificationStatus ?? 'not_required',
    detailsLockedAt: org.detailsLockedAt ?? null,
  };
}

function toPlainOrganisation<T>(org: T): T {
  const maybeDocument = org as { toObject?: () => T };
  return typeof maybeDocument?.toObject === 'function' ? maybeDocument.toObject() : org;
}

function personalVerificationResponse(state: PersonalEmailVerificationState | null | undefined) {
  const safe = pickSafePersonalVerificationFields(state);
  return {
    email: safe.email,
    verified: safe.verified,
    verifiedAt: safe.verifiedAt,
    status: safe.status,
  };
}

// ── Helper: compute 30-day deletion date ────────────────
function createDeletionDate(): { deletionDate: Date; deletionDateStr: string } {
  const deletionDate = new Date();
  deletionDate.setDate(deletionDate.getDate() + 30);
  const deletionDateStr = deletionDate.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  return { deletionDate, deletionDateStr };
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();
  return (
    message.includes('transaction numbers are only allowed on a replica set member or mongos') ||
    message.includes('transaction not supported') ||
    message.includes('replica set')
  );
}

const adminAuthUserProjection = {
  _id: 1,
  name: 1,
  email: 1,
  emailVerified: 1,
  image: 1,
  role: 1,
  accountType: 1,
  banned: 1,
  subscriptionPlanSlug: 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

function createdAtValue(row: { createdAt?: Date | string | null }): number {
  const timestamp = row.createdAt ? new Date(row.createdAt).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function profileSearchQuery(search?: string): Record<string, unknown> {
  if (!search?.trim()) {
    return {};
  }

  const regex = new RegExp(escapeRegex(search.trim()), 'i');
  return {
    $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { membershipNo: regex }],
  };
}

function isAdminUserListRow(row: Record<string, unknown>): boolean {
  const embeddedUser =
    row.user && typeof row.user === 'object' && !Array.isArray(row.user)
      ? (row.user as Record<string, unknown>)
      : null;
  const role = String(embeddedUser?.role ?? row.role ?? '').toLowerCase();
  const accountType = String(embeddedUser?.accountType ?? row.accountType ?? '').toLowerCase();

  return (
    role !== 'admin' && role !== 'provider' && accountType !== 'admin' && accountType !== 'provider'
  );
}

function toPublicProfileContact(profile: any) {
  const firstName = typeof profile.firstName === 'string' ? profile.firstName : '';
  const lastName = typeof profile.lastName === 'string' ? profile.lastName : '';

  const profilePhoto = profile.profilePhoto ?? null;

  return {
    _id: String(profile._id),
    userId: String(profile.userId ?? ''),
    firstName,
    lastName,
    name: `${firstName} ${lastName}`.trim(),
    profilePhoto,
    image: profile.image ?? null,
    createdAt: profile.createdAt ?? null,
    updatedAt: profile.updatedAt ?? null,
  };
}

// Lightweight, dependency-free user-agent parser — enough to render a friendly
// device/browser label without pulling in a UA library.
function parseUserAgent(ua: string | null | undefined): {
  device: string;
  browser: string;
  os: string;
} {
  const s = ua ?? '';
  let os = 'Unknown';
  if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';

  let browser = 'Unknown';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Version\/.+Safari/i.test(s)) browser = 'Safari';
  else if (/Dart|Flutter|okhttp|Dio|dart:io/i.test(s)) browser = 'Mobile app';

  let device = 'Unknown device';
  if (/iPhone/i.test(s)) device = 'iPhone';
  else if (/iPad/i.test(s)) device = 'iPad';
  else if (/Android/i.test(s)) device = 'Android device';
  else if (/Windows/i.test(s)) device = 'Windows PC';
  else if (/Macintosh|Mac OS X/i.test(s)) device = 'Mac';
  else if (/Linux/i.test(s)) device = 'Linux';

  return { device, browser, os };
}

export type OrgUserReviewAction =
  | { action: 'approve' }
  | { action: 'reject'; rejectionReason: string };

export interface SessionView {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  device: string;
  browser: string;
  os: string;
  label: string;
  current: boolean;
  createdAt: Date | null;
  lastActiveAt: Date | null;
  expiresAt: Date | null;
}

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @InjectModel(USER_PROFILE_MODEL)
    private readonly UserProfile: UserProfileModel,
    @InjectModel(USER_ONBOARDING_DRAFT_MODEL)
    private readonly UserOnboardingDraft: UserOnboardingDraftModel,
    @InjectModel(PROVIDER_MODEL)
    private readonly Provider: Model<ProviderDocument>,
    @InjectModel(SUBSCRIPTION_MODEL)
    private readonly Subscription: SubscriptionModelType,
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService<Env, true>,
    private readonly membership: MembershipService,
    private readonly industries: IndustryService,
    private readonly files: FileStorageService,
    private readonly notifications: NotificationPublisherService,
    private readonly subscriptions: SubscriptionService,
    private readonly referrals: ReferralService,
  ) {}

  private get clientUrl(): string {
    return (this.config.get('CLIENT_URL', { infer: true }) as unknown as string[])[0];
  }

  private get authSecret(): string {
    return this.config.get('BETTER_AUTH_SECRET', { infer: true }) as string;
  }

  // ── Helper: get Better Auth db collections ──────────────
  private authDb() {
    return this.connection.db!;
  }

  private async runWithOptionalTransaction<T>(
    operation: (session?: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();

    try {
      let result: T | undefined;

      try {
        await session.withTransaction(async () => {
          result = await operation(session);
        });
      } catch (error) {
        if (!isTransactionUnsupportedError(error)) {
          throw error;
        }

        const errorMessage = error instanceof Error ? error.message : 'Unknown transaction error';
        this.logger.warn(
          { error: errorMessage },
          'MongoDB transactions are unavailable; falling back to non-transactional user onboarding flow',
        );

        return await operation();
      }

      if (result === undefined) {
        throw ApiException.internal('Transaction completed without a result');
      }

      return result;
    } finally {
      await session.endSession();
    }
  }

  // ── Check email exists in Better Auth user collection ────
  async checkEmailExists(email: string): Promise<boolean> {
    const db = this.authDb();
    const normalizedEmail = email.trim();
    const user = await db.collection('user').findOne(
      {
        email: {
          $regex: `^${escapeRegExp(normalizedEmail)}$`,
          $options: 'i',
        },
      },
      { projection: { _id: 1 } },
    );
    return !!user;
  }

  // ── Validate referral / introducer email ─────────────────
  // Optional field. When provided, must (a) not equal the submitter's own
  // email and (b) match an existing account in the system. Used by both user
  // (createProfile) and provider (saveDraft, submitApplication) flows so the
  // rule lives in one place.
  async validateIntroducerEmail(
    introducerEmail: string | null | undefined,
    submitterEmail: string,
  ): Promise<void> {
    await this.referrals.validateReferralCandidate(introducerEmail, submitterEmail);
  }

  // ── Check phone number already linked to another profile ─
  // Checks BOTH UserProfile and Provider collections so a phone registered
  // in either collection is treated as taken.
  // Pass excludeUserId to skip the current user's own records (edit-profile flows).
  async checkPhoneExists(
    countryCode: string,
    number: string,
    excludeUserId?: string,
  ): Promise<boolean> {
    const contactDigits = new Set(
      contactPhoneVariants(countryCode, number)
        .map((value) => phoneDigits(value))
        .filter(Boolean),
    );
    if (contactDigits.size === 0) return false;

    const userQuery: Record<string, unknown> = {
      'contact.countryCode': { $exists: true, $ne: null },
      'contact.number': { $exists: true, $ne: null },
    };
    const providerQuery: Record<string, unknown> = { ...userQuery };
    if (excludeUserId) {
      userQuery.userId = { $ne: excludeUserId };
      providerQuery.userId = { $ne: excludeUserId };
    }

    const userOrganisationQuery: Record<string, unknown> = {
      'organisation.contactNumber': { $exists: true, $ne: null },
    };
    const providerOrganisationQuery: Record<string, unknown> = {
      'organisation.contactNumber': { $exists: true, $ne: null },
    };
    if (excludeUserId) {
      userOrganisationQuery.userId = { $ne: excludeUserId };
      providerOrganisationQuery.userId = { $ne: excludeUserId };
    }
    const [userProfile, provider, userOrganisationProfiles, providerOrganisations] =
      await Promise.all([
        this.UserProfile.find(userQuery, { contact: 1 }).lean(),
        this.Provider.find(providerQuery, { contact: 1 }).lean(),
        this.UserProfile.find(userOrganisationQuery, { organisation: 1 }).lean(),
        this.Provider.find(providerOrganisationQuery, { organisation: 1 }).lean(),
      ]);
    return !!(
      hasMatchingContactPhone(userProfile, contactDigits) ||
      hasMatchingContactPhone(provider, contactDigits) ||
      hasMatchingOrganisationPhone(userOrganisationProfiles, contactDigits) ||
      hasMatchingOrganisationPhone(providerOrganisations, contactDigits)
    );
  }

  async checkOrganisationPhoneExists(
    contactNumber: string | null | undefined,
    excludeUserId?: string,
  ): Promise<boolean> {
    const variants = organisationPhoneVariants(contactNumber);
    if (variants.length === 0) return false;

    const personalDigits = new Set(variants.map((value) => phoneDigits(value)).filter(Boolean));

    const userOrganisationQuery: Record<string, unknown> = {
      'organisation.contactNumber': { $exists: true, $ne: null },
    };
    const providerOrganisationQuery: Record<string, unknown> = { ...userOrganisationQuery };
    const userPersonalQuery: Record<string, unknown> = {
      'contact.countryCode': { $exists: true, $ne: null },
      'contact.number': { $exists: true, $ne: null },
    };
    const providerPersonalQuery: Record<string, unknown> = { ...userPersonalQuery };
    if (excludeUserId) {
      userOrganisationQuery.userId = { $ne: excludeUserId };
      providerOrganisationQuery.userId = { $ne: excludeUserId };
      userPersonalQuery.userId = { $ne: excludeUserId };
      providerPersonalQuery.userId = { $ne: excludeUserId };
    }

    const [userOrganisationProfiles, providerOrganisations, userPersonalProfiles, providerPersonalProfiles] =
      await Promise.all([
        personalDigits.size ? this.UserProfile.find(userOrganisationQuery, { organisation: 1 }).lean() : [],
        personalDigits.size ? this.Provider.find(providerOrganisationQuery, { organisation: 1 }).lean() : [],
        personalDigits.size ? this.UserProfile.find(userPersonalQuery, { contact: 1 }).lean() : [],
        personalDigits.size ? this.Provider.find(providerPersonalQuery, { contact: 1 }).lean() : [],
      ]);

    return !!(
      hasMatchingOrganisationPhone(userOrganisationProfiles, personalDigits) ||
      hasMatchingOrganisationPhone(providerOrganisations, personalDigits) ||
      hasMatchingContactPhone(userPersonalProfiles, personalDigits) ||
      hasMatchingContactPhone(providerPersonalProfiles, personalDigits)
    );
  }

  private async assertAuthUserEmailVerified(userId: string): Promise<void> {
    const authUser = await this.authDb()
      .collection('user')
      .findOne<{ emailVerified?: boolean }>(
        { _id: toBetterAuthId(userId) } as Record<string, unknown>,
        { projection: { emailVerified: 1 } },
      );

    if (!authUser) {
      throw ApiException.unauthorized('Not authenticated');
    }

    if (authUser.emailVerified !== true) {
      throw ApiException.forbidden('Please verify your email before completing onboarding.');
    }
  }

  // ── Personal-email availability (backend lib/personal-email-availability.ts) ──
  // SEAM: `ProviderOnboardingDraft` not ported → raw `provideronboardingdrafts`.
  private async assertPersonalEmailAvailableForAccount(
    emailInput: unknown,
    userId: string,
  ): Promise<void> {
    const email = normalizePersonalEmail(emailInput);
    if (!email) return;

    const excludeCurrentUser = { $ne: userId };
    const [userProfile, providerProfile, userDraft, providerDraft] = await Promise.all([
      this.UserProfile.findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
      this.Provider.findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
      this.UserOnboardingDraft.findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
      this.authDb()
        .collection(PROVIDER_ONBOARDING_DRAFT_COLLECTION)
        .findOne({ personalEmail: email, userId: excludeCurrentUser }, { projection: { _id: 1 } }),
    ]);

    if (userProfile || providerProfile || userDraft || providerDraft) {
      throw ApiException.conflict(PERSONAL_EMAIL_IN_USE_MESSAGE);
    }
  }

  // ── Helper: ban user + kill sessions in Better Auth ─────
  private async banAndLogout(userId: string, banReason: string) {
    const db = this.authDb();
    const betterAuthId = toBetterAuthId(userId);
    await db.collection('user').updateOne({ _id: betterAuthId } as Record<string, unknown>, {
      $set: { banned: true, banReason },
    });
    await db.collection('session').deleteMany({
      $or: [{ userId }, { userId: betterAuthId }],
    } as Record<string, unknown>);
  }

  // ── Helper: unban user in Better Auth ───────────────────
  private async unbanUser(userId: string) {
    const betterAuthId = toBetterAuthId(userId);
    await this.authDb()
      .collection('user')
      .updateOne({ _id: betterAuthId } as Record<string, unknown>, {
        $set: { banned: false, banReason: null },
      });
  }

  // ═══════════════════════════════════════════════════════════
  // PROFILE CRUD
  // ═══════════════════════════════════════════════════════════

  // ── Create profile (first time after sign-up) ────────────
  async createProfile(
    userId: string,
    userEmail: string,
    data: Partial<IUserProfile> & { referralCode?: string | null },
  ) {
    const existing = await this.UserProfile.findByUserId(userId);
    if (existing) {
      throw ApiException.conflict('Profile already exists');
    }

    await this.assertAuthUserEmailVerified(userId);

    await this.validateIntroducerEmail(data.introducerEmail, userEmail);

    // Check phone uniqueness across both UserProfile and Provider collections.
    // Exclude the current user's own records (e.g. a provider creating their
    // first profile must not collide with their own Provider's phone number) —
    // mirrors the saveDraft path which passes userId as excludeUserId.
    if (data.contact?.countryCode && data.contact?.number) {
      const phoneInUse = await this.checkPhoneExists(
        data.contact.countryCode,
        data.contact.number,
        userId,
      );
      if (phoneInUse) {
        throw ApiException.conflict('This phone number is already registered to another account');
      }
    }

    // Subscription is assigned on sign-up (Better Auth hook). Legacy users: ensure free tier exists.
    const existingSub = await this.Subscription.findActiveByUserId(userId);
    if (!existingSub) {
      await this.subscriptions.assignFreeSubscription(userId, SubscriptionPlan.FREE_USER);
    }

    const sub = await this.Subscription.findActiveByUserId(userId);
    const planSlug = sub ? subscriptionPlanToSlug(sub.plan) : null;
    const draft = await this.UserOnboardingDraft.findOne({ userId }).select(
      '+organisation.emailVerificationCodeHash',
    );
    const draftProfilePhoto = draft?.profilePhoto ?? null;
    const draftOrgDocument = draft?.orgRegistrationDocument ?? null;

    data = { ...data };
    // Organisations no longer collect a separate official organisation email — the
    // account's (already-verified) sign-in email is stored as the org email.
    data.organisation = data.isOrganisation
      ? buildUserOrganisationFromLoginEmail(data.organisation, userEmail)
      : null;

    // Organisation accounts must provide the person's PERSONAL email (collected +
    // verified on the personal-info step). Individuals never carry one.
    if (data.isOrganisation) {
      const personal = normalizePersonalEmail(data.personalEmail);
      if (!personal) {
        throw ApiException.badRequest('Personal email is required.');
      }
      // Must be distinct from the login email (which is also the organisation
      // email — see buildUserOrganisationFromLoginEmail above).
      if (personal === userEmail.trim().toLowerCase()) {
        throw ApiException.badRequest(
          'Personal email must be different from your login and organisation email.',
        );
      }
      await this.assertPersonalEmailAvailableForAccount(personal, userId);
      // The organisation contact number must differ from the person's own number.
      const personalPhoneDigits = contactPhoneDigitCandidates(data.contact);
      const orgPhoneDigits = phoneDigits(data.organisation?.contactNumber);
      if (orgPhoneDigits && personalPhoneDigits.includes(orgPhoneDigits)) {
        throw ApiException.badRequest(
          'Organisation phone number must be different from your personal phone number.',
        );
      }
      if (data.organisation?.contactNumber) {
        const organisationPhoneInUse = await this.checkOrganisationPhoneExists(
          data.organisation.contactNumber,
          userId,
        );
        if (organisationPhoneInUse) {
          throw ApiException.conflict(
            'This organisation phone number is already registered to another account',
          );
        }
      }
      if (!personalEmailMatchesVerified(draft?.personalEmailVerification, personal)) {
        throw ApiException.badRequest('Please verify your personal email before continuing.');
      }
      data.personalEmail = personal;
      (data as { personalEmailVerification?: PersonalEmailVerificationState }).personalEmailVerification =
        verifiedPersonalEmailFields({ email: personal });
    } else {
      data.personalEmail = null;
    }

    // Organisation accounts carry an industry; resolve it to an ObjectId string.
    // A custom ("Other") industry that isn't in the collection resolves to null —
    // the membership-number suffix then falls back to "OG".
    const industryId =
      data.isOrganisation && data.industry
        ? await this.industries.resolveKnownIndustryInput(data.industry)
        : null;

    // Assign the membership number once, at profile creation.
    const membershipNo = await this.membership.generateMembershipNo({
      role: 'UR',
      nationality: data.nationality,
      dialCode: data.contact?.countryCode,
      isOrganisation: data.isOrganisation ?? false,
      gender: data.gender,
      industryId,
    });

    let profile;
    try {
      profile = await this.runWithOptionalTransaction(async (session) => {
        const [createdProfile] = await this.UserProfile.create(
          [
            {
              ...data,
              userId,
              email: userEmail,
              industry: industryId,
              membershipNo,
              subscriptionPlanSlug: planSlug,
              profilePhoto: data.profilePhoto ?? draftProfilePhoto,
              orgRegistrationDocument: data.isOrganisation ? draftOrgDocument : null,
              // Organisation accounts require admin review before use; individuals
              // are never reviewed.
              reviewStatus: data.isOrganisation
                ? UserReviewStatus.PENDING
                : UserReviewStatus.NOT_REQUIRED,
            },
          ],
          { session },
        );

        try {
          await this.referrals.linkReferralFromOnboarding(
            userId,
            'user',
            userEmail,
            { introducerEmail: data.introducerEmail, referralCode: data.referralCode },
            session,
          );
        } catch (error) {
          if (!session) {
            await this.UserProfile.deleteOne({ _id: createdProfile._id });
          }
          throw error;
        }

        return createdProfile;
      });
    } catch (err: unknown) {
      // MongoDB duplicate-key error → last-resort guard for UserProfile unique index.
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code?: number }).code === 11000
      ) {
        const keyPattern = (err as { keyPattern?: Record<string, unknown> }).keyPattern;
        if (keyPattern && ('contact.number' in keyPattern || 'contact.countryCode' in keyPattern)) {
          throw ApiException.conflict('This phone number is already registered to another account');
        }
      }
      throw err;
    }

    await this.subscriptions.syncSubscriptionPlanSlugEverywhere(userId);
    try {
      await this.referrals.processReferralQualification(userId, 'user_profile_created');
    } catch (error) {
      this.logger.error(
        { err: error, userId },
        'Referral qualification failed after user profile creation',
      );
    }

    this.logger.log({ userId }, 'Profile created; subscription slug synced');

    // Organisation accounts go to admin review — notify admins to action it.
    if (data.isOrganisation) {
      const fullName = `${data.firstName ?? ''} ${data.lastName ?? ''}`.trim();
      await this.notifications.publishNotificationToAdmins((adminId) => ({
        type: NotificationEvent.USER_APPLICATION,
        recipientId: adminId,
        data: {
          userName: fullName || userEmail,
          userEmail,
          reviewUrl: `${this.clientUrl}/admin/users`,
        },
        idempotencyKey: `user-app:admin:${profile._id}:${adminId}`,
      }));
    }

    await this.UserOnboardingDraft.deleteOne({ userId });

    return profile;
  }

  // ── Admin: review an organisation user account ───────────────
  async adminReviewOrgUser(profileId: string, adminId: string, input: OrgUserReviewAction) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) throw ApiException.notFound('User profile not found');
    if (!profile.isOrganisation) {
      throw ApiException.badRequest('Only organisation accounts require review');
    }
    if (profile.reviewStatus !== UserReviewStatus.PENDING) {
      throw ApiException.conflict(`Cannot review an account that is ${profile.reviewStatus}`);
    }

    if (input.action === 'approve') {
      profile.set({
        reviewStatus: UserReviewStatus.APPROVED,
        rejectionReason: null,
        reviewedBy: adminId,
        reviewedAt: new Date(),
      });
      await profile.save();
      this.notifications.publishNotification({
        type: NotificationEvent.USER_APPROVED,
        recipientId: profile.userId,
        recipient: { email: profile.email, name: profile.firstName },
        data: {
          userName: `${profile.firstName} ${profile.lastName}`.trim(),
          dashboardUrl: `${this.clientUrl}/user/dashboard`,
        },
        idempotencyKey: `user-app:approved:${profile._id}`,
      });
    } else {
      profile.set({
        reviewStatus: UserReviewStatus.REJECTED,
        rejectionReason: input.rejectionReason,
        reviewedBy: adminId,
        reviewedAt: new Date(),
      });
      await profile.save();
      this.notifications.publishNotification({
        type: NotificationEvent.USER_REJECTED,
        recipientId: profile.userId,
        recipient: { email: profile.email, name: profile.firstName },
        data: {
          userName: `${profile.firstName} ${profile.lastName}`.trim(),
          reason: input.rejectionReason,
        },
        idempotencyKey: `user-app:rejected:${profile._id}`,
      });
    }

    this.logger.log(
      { profileId, adminId, action: input.action },
      'Admin reviewed organisation user account',
    );
    return profile;
  }

  async recoverMyReferralQualification(userId: string): Promise<void> {
    await this.referrals.recoverReferralQualificationForAuthenticatedAccount(userId);
  }

  // ── Get my profile ───────────────────────────────────────
  async getProfile(userId: string) {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found. Please complete your profile.');
    }
    return profile;
  }

  async saveProfileDraft(userId: string, userEmail: string, data: Record<string, unknown>) {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      throw ApiException.conflict('Profile already exists');
    }

    await this.assertAuthUserEmailVerified(userId);
    const existingDraft = await this.UserOnboardingDraft.findOne({ userId }).select(
      '+organisation.emailVerificationCodeHash',
    );
    const incomingPersonalEmail = Object.prototype.hasOwnProperty.call(data, 'personalEmail')
      ? normalizePersonalEmail(data.personalEmail)
      : undefined;
    const draftPersonalEmail =
      incomingPersonalEmail !== undefined
        ? incomingPersonalEmail
        : normalizePersonalEmail(existingDraft?.personalEmail);
    const existingPersonalVerification = (existingDraft?.personalEmailVerification ??
      null) as PersonalEmailVerificationState | null;
    const existingVerificationEmail = normalizePersonalEmail(existingPersonalVerification?.email);

    const payload = {
      userId,
      email: userEmail,
      firstName:
        typeof data.firstName === 'string' && data.firstName.trim() ? data.firstName.trim() : null,
      lastName:
        typeof data.lastName === 'string' && data.lastName.trim() ? data.lastName.trim() : null,
      salutation:
        typeof data.salutation === 'string' && data.salutation.trim() ? data.salutation.trim() : null,
      gender: typeof data.gender === 'string' && data.gender.trim() ? data.gender.trim() : null,
      nationality:
        typeof data.nationality === 'string' && data.nationality.trim()
          ? data.nationality.trim()
          : null,
      industry:
        typeof data.industry === 'string' && data.industry.trim() ? data.industry.trim() : null,
      contact:
        data.contact && typeof data.contact === 'object'
          ? {
              countryCode:
                typeof (data.contact as { countryCode?: unknown }).countryCode === 'string'
                  ? ((data.contact as { countryCode?: string }).countryCode?.trim() ?? null)
                  : null,
              number:
                typeof (data.contact as { number?: unknown }).number === 'string'
                  ? ((data.contact as { number?: string }).number?.trim() ?? null)
                  : null,
            }
          : { countryCode: null, number: null },
      designation:
        typeof data.designation === 'string' && data.designation.trim()
          ? data.designation.trim()
          : null,
      isOrganisation: data.isOrganisation === true,
      personalEmail: draftPersonalEmail || null,
      personalEmailVerification:
        draftPersonalEmail && existingVerificationEmail === draftPersonalEmail
          ? existingPersonalVerification
          : null,
      organisation:
        data.isOrganisation === true
          ? applyUserOrganisationVerificationState(
              existingDraft?.organisation,
              normalizeUserOrganisationForStorage(data.organisation),
            )
          : null,
      introducerEmail:
        typeof data.introducerEmail === 'string' && data.introducerEmail.trim()
          ? data.introducerEmail.trim().toLowerCase()
          : null,
      agreedToTerms: data.agreedToTerms === true,
      profilePhotoName:
        typeof data.profilePhotoName === 'string' && data.profilePhotoName.trim()
          ? data.profilePhotoName.trim()
          : null,
    };

    const draft = await this.UserOnboardingDraft.findOneAndUpdate(
      { userId },
      { $set: payload },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log({ userId }, 'User onboarding draft saved');
    return draft;
  }

  async getProfileDraft(userId: string) {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      return null;
    }

    return this.UserOnboardingDraft.findByUserId(userId);
  }

  async sendOrganisationEmailVerificationCode(
    userId: string,
    userEmail: string,
    data: Record<string, unknown>,
  ) {
    await this.assertAuthUserEmailVerified(userId);

    const rawOrganisation =
      data.organisation && typeof data.organisation === 'object'
        ? {
            ...(data.organisation as Record<string, unknown>),
            email:
              typeof data.email === 'string'
                ? data.email
                : (data.organisation as { email?: unknown }).email,
          }
        : { email: data.email };
    const nextOrganisation = normalizeUserOrganisationForStorage(rawOrganisation);
    if (!nextOrganisation?.email) {
      throw ApiException.badRequest('Official organization email is required.');
    }

    const now = new Date();
    const profile = await this.UserProfile.findOne({ userId }).select(
      '+organisation.emailVerificationCodeHash',
    );
    const draft = profile
      ? null
      : await this.UserOnboardingDraft.findOne({ userId }).select(
          '+organisation.emailVerificationCodeHash',
        );
    const currentOrganisation = toPlainOrganisation(
      (profile?.organisation ?? draft?.organisation ?? null) as
        | (OrganisationVerificationState & Partial<UserOrganisation>)
        | null,
    );

    if (isOrganisationEmailVerified(currentOrganisation)) {
      if (userOrganisationEmailMatches(currentOrganisation, nextOrganisation)) {
        return {
          ...organisationVerificationResponse(currentOrganisation),
          cooldownSeconds: 0,
          expiresInSeconds: 0,
        };
      }
      throw ApiException.forbidden(
        'Verified organization details cannot be changed. Please contact support.',
      );
    }

    if (normalizeOrganisationEmail(currentOrganisation?.email) === nextOrganisation.email) {
      assertOrganisationEmailResendAllowed(currentOrganisation, now);
    }

    const code = generateOrganisationEmailCode();
    const organisation = {
      ...nextOrganisation,
      ...pendingOrganisationEmailVerificationFields({
        userId,
        email: nextOrganisation.email,
        code,
        secret: this.authSecret,
        now,
      }),
    };

    if (profile) {
      profile.set('organisation', organisation);
      await profile.save();
    } else {
      await this.UserOnboardingDraft.findOneAndUpdate(
        { userId },
        {
          $set: {
            userId,
            email: userEmail,
            isOrganisation: true,
            organisation,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }

    this.notifications.publishNotification({
      type: NotificationEvent.ORGANISATION_EMAIL_VERIFICATION,
      recipientId: userId,
      recipient: {
        email: nextOrganisation.email,
        name: nextOrganisation.name ?? userEmail,
      },
      data: {
        recipientName: nextOrganisation.name ?? userEmail,
        organisationName: nextOrganisation.name ?? 'your organization',
        officialEmail: nextOrganisation.email,
        verificationCode: code,
        expiresIn: `${Math.round(ORGANISATION_EMAIL_CODE_EXPIRES_MS / 60000)} minutes`,
      },
      idempotencyKey: `organisation-email:${userId}:${Date.now()}`,
    });

    this.logger.log(
      { userId, emailDomain: organisation.emailDomain },
      'User organization email verification code sent',
    );

    return {
      ...organisationVerificationResponse(organisation),
      cooldownSeconds: ORGANISATION_EMAIL_RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: Math.round(ORGANISATION_EMAIL_CODE_EXPIRES_MS / 1000),
    };
  }

  async confirmOrganisationEmailVerificationCode(userId: string, data: Record<string, unknown>) {
    const code = typeof data.code === 'string' ? data.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      throw ApiException.badRequest('Enter the 6-digit verification code.');
    }
    const { email } = assertOfficialOrganisationEmail(data.email);

    const profile = await this.UserProfile.findOne({ userId }).select(
      '+organisation.emailVerificationCodeHash',
    );
    const draft = profile
      ? null
      : await this.UserOnboardingDraft.findOne({ userId }).select(
          '+organisation.emailVerificationCodeHash',
        );
    const target = profile ?? draft;
    if (!target?.organisation) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const currentOrganisation = toPlainOrganisation(
      target.organisation as OrganisationVerificationState & Partial<UserOrganisation>,
    );
    if (normalizeOrganisationEmail(currentOrganisation.email) !== email) {
      throw ApiException.badRequest('Please request a new verification code for this email.');
    }

    if (isOrganisationEmailVerified(currentOrganisation)) {
      return organisationVerificationResponse(currentOrganisation);
    }

    const attempts = currentOrganisation.emailVerificationAttemptCount ?? 0;
    if (attempts >= ORGANISATION_EMAIL_MAX_ATTEMPTS) {
      throw ApiException.badRequest('Too many incorrect attempts. Please request a new code.');
    }

    if (
      !currentOrganisation.emailVerificationCodeHash ||
      !currentOrganisation.emailVerificationCodeExpiresAt
    ) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const now = new Date();
    if (new Date(currentOrganisation.emailVerificationCodeExpiresAt).getTime() < now.getTime()) {
      target.set('organisation', expiredOrganisationEmailVerificationFields(currentOrganisation, now));
      await target.save();
      throw ApiException.badRequest('Verification code expired. Please request a new code.');
    }

    const matches = isOrganisationEmailCodeMatch({
      userId,
      email,
      code,
      expectedHash: currentOrganisation.emailVerificationCodeHash,
      secret: this.authSecret,
    });

    if (!matches) {
      const nextOrganisation = {
        ...currentOrganisation,
        emailVerificationAttemptCount: attempts + 1,
        emailVerificationLastAttemptAt: now,
      };
      target.set('organisation', nextOrganisation);
      await target.save();
      throw ApiException.badRequest('Incorrect verification code.');
    }

    const verifiedOrganisation = {
      ...currentOrganisation,
      ...verifiedOrganisationEmailFields({ email, now }),
    };
    target.set('organisation', verifiedOrganisation);
    await target.save();

    this.logger.log(
      { userId, emailDomain: verifiedOrganisation.emailDomain },
      'User organization email verified',
    );

    return organisationVerificationResponse(verifiedOrganisation);
  }

  // ── Personal email verification (organisation accounts) ──────────────────────

  async sendPersonalEmailVerificationCode(
    userId: string,
    userEmail: string,
    data: Record<string, unknown>,
  ) {
    await this.assertAuthUserEmailVerified(userId);

    const { email } = assertValidPersonalEmail(data.email);
    const now = new Date();

    const profile = await this.UserProfile.findOne({ userId }).select(
      '+personalEmailVerification.codeHash',
    );
    const draft = profile ? null : await this.UserOnboardingDraft.findOne({ userId });
    const current = (profile?.personalEmailVerification ??
      draft?.personalEmailVerification ??
      null) as PersonalEmailVerificationState | null;

    if (personalEmailMatchesVerified(current, email)) {
      return {
        ...personalVerificationResponse(current),
        cooldownSeconds: 0,
        expiresInSeconds: 0,
      };
    }

    await this.assertPersonalEmailAvailableForAccount(email, userId);

    if (normalizePersonalEmail(current?.email) === email) {
      assertPersonalEmailResendAllowed(current, now);
    }

    const code = generatePersonalEmailCode();
    const verification = pendingPersonalEmailVerificationFields({
      userId,
      email,
      code,
      secret: this.authSecret,
      now,
    });

    if (profile) {
      profile.set('personalEmail', email);
      profile.set('personalEmailVerification', verification);
      await profile.save();
    } else {
      await this.UserOnboardingDraft.findOneAndUpdate(
        { userId },
        {
          $set: {
            userId,
            email: userEmail,
            personalEmail: email,
            personalEmailVerification: verification,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }

    this.notifications.publishNotification({
      type: NotificationEvent.PERSONAL_EMAIL_VERIFICATION,
      recipientId: userId,
      recipient: { email, name: userEmail },
      data: {
        recipientName: userEmail,
        personalEmail: email,
        verificationCode: code,
        expiresIn: `${Math.round(PERSONAL_EMAIL_CODE_EXPIRES_MS / 60000)} minutes`,
      },
      idempotencyKey: `personal-email:${userId}:${Date.now()}`,
    });

    this.logger.log({ userId }, 'User personal email verification code sent');

    return {
      ...personalVerificationResponse(verification),
      cooldownSeconds: PERSONAL_EMAIL_RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: Math.round(PERSONAL_EMAIL_CODE_EXPIRES_MS / 1000),
    };
  }

  async confirmPersonalEmailVerificationCode(userId: string, data: Record<string, unknown>) {
    const code = typeof data.code === 'string' ? data.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      throw ApiException.badRequest('Enter the 6-digit verification code.');
    }
    const { email } = assertValidPersonalEmail(data.email);

    const profile = await this.UserProfile.findOne({ userId }).select(
      '+personalEmailVerification.codeHash',
    );
    const draft = profile ? null : await this.UserOnboardingDraft.findOne({ userId });
    const target = profile ?? draft;
    const current = (target?.personalEmailVerification ??
      null) as PersonalEmailVerificationState | null;

    if (!current?.email) {
      throw ApiException.badRequest('Please request a verification code first.');
    }
    if (normalizePersonalEmail(current.email) !== email) {
      throw ApiException.badRequest('Please request a new verification code for this email.');
    }
    if (isPersonalEmailVerified(current)) {
      return personalVerificationResponse(current);
    }

    const attempts = current.attemptCount ?? 0;
    if (attempts >= PERSONAL_EMAIL_MAX_ATTEMPTS) {
      throw ApiException.badRequest('Too many incorrect attempts. Please request a new code.');
    }
    if (!current.codeHash || !current.codeExpiresAt) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const now = new Date();
    if (new Date(current.codeExpiresAt).getTime() < now.getTime()) {
      target!.set('personalEmailVerification', expiredPersonalEmailVerificationFields(current, now));
      target!.markModified('personalEmailVerification');
      await target!.save();
      throw ApiException.badRequest('Verification code expired. Please request a new code.');
    }

    const matches = isPersonalEmailCodeMatch({
      userId,
      email,
      code,
      expectedHash: current.codeHash,
      secret: this.authSecret,
    });

    if (!matches) {
      target!.set('personalEmailVerification', {
        ...current,
        attemptCount: attempts + 1,
        lastAttemptAt: now,
      });
      target!.markModified('personalEmailVerification');
      await target!.save();
      throw ApiException.badRequest('Incorrect verification code.');
    }

    target!.set('personalEmailVerification', {
      ...current,
      ...verifiedPersonalEmailFields({ email, now }),
    });
    target!.markModified('personalEmailVerification');
    await target!.save();

    this.logger.log({ userId }, 'User personal email verified');
    return personalVerificationResponse({
      ...current,
      ...verifiedPersonalEmailFields({ email, now }),
    });
  }

  async uploadProfileDraftPhoto(
    userId: string,
    userEmail: string,
    file: Express.Multer.File,
  ): Promise<IStoredFile> {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      throw ApiException.conflict('Profile already exists');
    }

    await this.assertAuthUserEmailVerified(userId);

    const draft = await this.UserOnboardingDraft.findByUserId(userId);
    if (draft?.profilePhoto?.storedName) {
      await this.files.deleteStoredFile(draft.profilePhoto.storedName);
    }

    const storedFile = await this.files.storeFileFromMulter(file, {
      ownerId: userId,
      category: 'profile-photo',
    });

    await this.UserOnboardingDraft.findOneAndUpdate(
      { userId },
      {
        $set: {
          userId,
          email: userEmail,
          profilePhoto: storedFile,
          profilePhotoName: storedFile.originalName,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log(
      { userId, fileName: storedFile.originalName },
      'User onboarding draft profile photo uploaded',
    );

    return storedFile;
  }

  async deleteProfileDraftPhoto(userId: string) {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      throw ApiException.conflict('Profile already exists');
    }

    const draft = await this.UserOnboardingDraft.findByUserId(userId);
    if (!draft?.profilePhoto) {
      return null;
    }

    await this.files.deleteStoredFile(draft.profilePhoto.storedName);

    draft.profilePhoto = null;
    draft.profilePhotoName = null;
    await draft.save();

    this.logger.log({ userId }, 'User onboarding draft profile photo deleted');
    return draft;
  }

  // ── Organisation registration document (organisation USER accounts) ──────────

  async uploadOrgRegistrationDraftDocument(
    userId: string,
    userEmail: string,
    file: Express.Multer.File,
  ): Promise<IStoredFile> {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      throw ApiException.conflict('Profile already exists');
    }

    await this.assertAuthUserEmailVerified(userId);

    const draft = await this.UserOnboardingDraft.findByUserId(userId);
    if (draft?.orgRegistrationDocument?.storedName) {
      await this.files.deleteStoredFile(draft.orgRegistrationDocument.storedName);
    }

    const storedFile = await this.files.storeFileFromMulter(file, {
      ownerId: userId,
      category: 'documents',
    });

    await this.UserOnboardingDraft.findOneAndUpdate(
      { userId },
      { $set: { userId, email: userEmail, orgRegistrationDocument: storedFile } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log(
      { userId, fileName: storedFile.originalName },
      'Org registration draft document uploaded',
    );
    return storedFile;
  }

  async deleteOrgRegistrationDraftDocument(userId: string) {
    const existingProfile = await this.UserProfile.findByUserId(userId);
    if (existingProfile) {
      throw ApiException.conflict('Profile already exists');
    }

    const draft = await this.UserOnboardingDraft.findByUserId(userId);
    if (!draft?.orgRegistrationDocument) {
      return null;
    }

    await this.files.deleteStoredFile(draft.orgRegistrationDocument.storedName);
    draft.orgRegistrationDocument = null;
    await draft.save();

    this.logger.log({ userId }, 'Org registration draft document deleted');
    return draft;
  }

  // ── Update my profile ────────────────────────────────────
  async updateProfile(userId: string, data: Partial<IUserProfile>) {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    // Clean up incoming update payload without changing the structure
    const updateData: Partial<IUserProfile> = { ...data };

    // Normalize nationality safely
    if (typeof updateData.nationality === 'string') {
      const nat = updateData.nationality.trim();
      updateData.nationality = nat || null;
    }

    // The membership number is immutable — never let an update change it.
    delete (updateData as { membershipNo?: unknown }).membershipNo;

    if (profile.isOrganisation) {
      if (updateData.isOrganisation === false) {
        throw ApiException.forbidden(
          'Organization details cannot be changed after onboarding is completed.',
        );
      }

      if (Object.prototype.hasOwnProperty.call(updateData, 'organisation')) {
        const nextOrganisation = normalizeUserOrganisationForStorage(updateData.organisation);
        if (!userOrganisationLockedFieldsMatch(profile.organisation, nextOrganisation)) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        delete updateData.organisation;
      }

      if (Object.prototype.hasOwnProperty.call(updateData, 'industry')) {
        const nextIndustry = updateData.industry
          ? await this.industries.resolveIndustryInput(updateData.industry)
          : null;
        if (String(nextIndustry ?? '') !== String(profile.industry ?? '')) {
          throw ApiException.forbidden(
            'Organization industry cannot be changed after onboarding is completed.',
          );
        }
        delete updateData.industry;
      }

      delete updateData.isOrganisation;
    }

    const updatesOrganisationState =
      Object.prototype.hasOwnProperty.call(updateData, 'organisation') ||
      Object.prototype.hasOwnProperty.call(updateData, 'isOrganisation');
    if (updatesOrganisationState) {
      const nextIsOrganisation = updateData.isOrganisation ?? profile.isOrganisation;

      if (!nextIsOrganisation) {
        updateData.organisation = null;
      } else {
        // Org email = the account's sign-in email; carry the stored value forward
        // (no separate official-email field/verification is collected).
        const nextOrganisationRaw =
          updateData.organisation !== undefined
            ? normalizeUserOrganisationForStorage(updateData.organisation)
            : normalizeUserOrganisationForStorage(profile.organisation);

        updateData.organisation = nextOrganisationRaw
          ? carryStoredUserOrganisationEmail(profile.organisation, nextOrganisationRaw)
          : null;
      }
    }

    // Resolve organisation industry → ObjectId string; clear it when the account
    // is switched away from organisation.
    if (updateData.isOrganisation === false) {
      updateData.industry = null;
    } else if (updateData.industry !== undefined) {
      // Updates use the strict resolver — an unknown industry here is a real
      // client error (the onboarding composite-string flow only hits creation).
      updateData.industry = updateData.industry
        ? await this.industries.resolveIndustryInput(updateData.industry)
        : null;
    }

    // Check phone uniqueness only when both parts are provided
    if (updateData.contact?.countryCode && updateData.contact?.number) {
      const nextCountryCode = updateData.contact.countryCode.trim();
      const nextNumber = updateData.contact.number.trim();

      const currentCountryCode = profile.contact?.countryCode?.trim() ?? '';
      const currentNumber = profile.contact?.number?.trim() ?? '';

      const sameAsCurrent = currentCountryCode === nextCountryCode && currentNumber === nextNumber;

      if (!sameAsCurrent) {
        const phoneInUse = await this.checkPhoneExists(nextCountryCode, nextNumber, userId);

        if (phoneInUse) {
          throw ApiException.conflict('This phone number is already registered to another account');
        }
      }
    }

    const nextOrganisationContact =
      updateData.organisation === null
        ? null
        : updateData.organisation?.contactNumber ?? profile.organisation?.contactNumber ?? null;
    const nextPersonalDigits = contactPhoneDigitCandidates(updateData.contact ?? profile.contact);
    const nextOrganisationDigits = phoneDigits(nextOrganisationContact);
    if (nextOrganisationDigits && nextPersonalDigits.includes(nextOrganisationDigits)) {
      throw ApiException.badRequest(
        'Organisation phone number must be different from your personal phone number.',
      );
    }

    if (updateData.organisation?.contactNumber) {
      const organisationPhoneInUse = await this.checkOrganisationPhoneExists(
        updateData.organisation.contactNumber,
        userId,
      );
      if (organisationPhoneInUse) {
        throw ApiException.conflict(
          'This organisation phone number is already registered to another account',
        );
      }
    }

    // Validate the referral email against the same rules as createProfile.
    // No-op when the field is missing from the update payload.
    await this.referrals.assertReferralLocked(profile.introducerEmail, updateData.introducerEmail);
    if (updateData.introducerEmail !== undefined) {
      delete updateData.introducerEmail;
    }

    // Apply the update and persist it
    profile.set(updateData);
    await profile.save();

    return profile;
  }

  // ── Upload profile photo ─────────────────────────────────
  async uploadProfilePhoto(userId: string, file: Express.Multer.File): Promise<IStoredFile> {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found. Please create your profile first.');
    }

    if (profile.profilePhoto?.storedName) {
      await this.files.deleteStoredFile(profile.profilePhoto.storedName);
    }

    const storedFile = await this.files.storeFileFromMulter(file, {
      ownerId: userId,
      category: 'profile-photo',
    });

    profile.profilePhoto = storedFile;
    await profile.save();

    this.logger.log({ userId, fileName: storedFile.originalName }, 'Profile photo uploaded');

    return storedFile;
  }

  // ── Delete profile photo ─────────────────────────────────
  async deleteProfilePhoto(userId: string) {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (!profile.profilePhoto) {
      throw ApiException.notFound('No profile photo to delete');
    }

    await this.files.deleteStoredFile(profile.profilePhoto.storedName);

    profile.profilePhoto = null;
    await profile.save();

    this.logger.log({ userId }, 'Profile photo deleted');
  }

  // ═══════════════════════════════════════════════════════════
  // ACCOUNT DISABLE — just ban, no deletion timer
  // Admin can reactivate at any time.
  // ═══════════════════════════════════════════════════════════

  // ── User: Disable my account ─────────────────────────────
  async disableMyAccount(userId: string, reason?: string) {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (profile.accountStatus !== AccountStatus.ACTIVE) {
      throw ApiException.badRequest(`Account is already ${profile.accountStatus}`);
    }

    profile.accountStatus = AccountStatus.DISABLED;
    profile.disabledAt = new Date();
    profile.disableReason = reason || 'User requested account deactivation';
    // No scheduledDeletionAt — disable only, no auto-delete
    await profile.save();

    await this.banAndLogout(profile.userId, 'Account disabled by user');

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DISABLED,
      recipientId: profile.userId,
      recipient: { email: profile.email, name: profile.firstName },
      data: {
        recipientName: profile.firstName,
        reason: profile.disableReason ?? '',
        supportUrl: `${this.clientUrl}/support`,
      },
      idempotencyKey: `account-disabled:${profile.userId}:${Date.now()}`,
    });

    this.logger.log({ userId }, 'Account disabled by user');

    return profile;
  }

  // ── Admin: Disable account ───────────────────────────────
  async disableAccount(profileId: string, adminId: string, reason?: string) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (profile.accountStatus !== AccountStatus.ACTIVE) {
      throw ApiException.badRequest(`Account is already ${profile.accountStatus}`);
    }

    profile.accountStatus = AccountStatus.DISABLED;
    profile.disabledAt = new Date();
    profile.disableReason = reason || 'Disabled by admin';
    await profile.save();

    await this.banAndLogout(profile.userId, reason || 'Account disabled by admin');

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DISABLED,
      recipientId: profile.userId,
      recipient: { email: profile.email, name: profile.firstName },
      data: {
        recipientName: profile.firstName,
        reason: profile.disableReason ?? '',
        supportUrl: `${this.clientUrl}/support`,
      },
      idempotencyKey: `account-disabled:${profile.userId}:${Date.now()}`,
    });

    this.logger.log({ profileId, adminId }, 'Account disabled by admin');

    return profile;
  }

  // ── Admin: Reactivate account (disabled OR pending_deletion) ──
  async reactivateAccount(profileId: string, adminId: string) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (profile.accountStatus === AccountStatus.ACTIVE) {
      throw ApiException.badRequest('Account is already active');
    }

    profile.accountStatus = AccountStatus.ACTIVE;
    profile.disabledAt = null;
    profile.disableReason = null;
    profile.scheduledDeletionAt = null;
    await profile.save();

    await this.unbanUser(profile.userId);

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_REACTIVATED,
      recipientId: profile.userId,
      recipient: { email: profile.email, name: profile.firstName },
      data: { recipientName: profile.firstName, signInUrl: `${this.clientUrl}/sign-in` },
      idempotencyKey: `account-reactivated:${profile.userId}`,
    });

    this.logger.log({ profileId, adminId }, 'Account reactivated by admin');

    return profile;
  }

  // ═══════════════════════════════════════════════════════════
  // ACCOUNT DELETE — soft delete with 30-day grace period
  // ═══════════════════════════════════════════════════════════

  // ── User: Request account deletion ───────────────────────
  async requestAccountDeletion(userId: string, reason?: string) {
    const profile = await this.UserProfile.findByUserId(userId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (profile.accountStatus === AccountStatus.PENDING_DELETION) {
      throw ApiException.badRequest('Account is already scheduled for deletion');
    }

    const { deletionDate, deletionDateStr } = createDeletionDate();

    profile.accountStatus = AccountStatus.PENDING_DELETION;
    profile.disabledAt = new Date();
    profile.disableReason = reason || 'User requested account deletion';
    profile.scheduledDeletionAt = deletionDate;
    await profile.save();

    await this.banAndLogout(profile.userId, 'Account pending deletion');

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DELETION_REQ,
      recipientId: profile.userId,
      recipient: { email: profile.email, name: profile.firstName },
      data: {
        recipientName: profile.firstName,
        deletionDate: deletionDateStr,
        supportUrl: `${this.clientUrl}/support`,
      },
      idempotencyKey: `account-deletion:${profile.userId}`,
    });

    this.logger.log(
      { userId, scheduledDeletionAt: deletionDate },
      'Account deletion requested — scheduled for permanent deletion in 30 days',
    );

    return profile;
  }

  // ── Admin: Request account deletion for user ─────────────
  async requestAccountDeletionByAdmin(profileId: string, adminId: string, reason?: string) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    if (profile.accountStatus === AccountStatus.PENDING_DELETION) {
      throw ApiException.badRequest('Account is already scheduled for deletion');
    }

    const { deletionDate, deletionDateStr } = createDeletionDate();

    profile.accountStatus = AccountStatus.PENDING_DELETION;
    profile.disabledAt = new Date();
    profile.disableReason = reason || 'Account deletion initiated by admin';
    profile.scheduledDeletionAt = deletionDate;
    await profile.save();

    await this.banAndLogout(profile.userId, 'Account pending deletion by admin');

    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DELETION_REQ,
      recipientId: profile.userId,
      recipient: { email: profile.email, name: profile.firstName },
      data: {
        recipientName: profile.firstName,
        deletionDate: deletionDateStr,
        supportUrl: `${this.clientUrl}/support`,
      },
      idempotencyKey: `account-deletion:${profile.userId}:admin`,
    });

    this.logger.log(
      { profileId, adminId, scheduledDeletionAt: deletionDate },
      'Account deletion initiated by admin — 30-day grace period',
    );

    return profile;
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN: PERMANENT DELETE — immediately removes all data
  // Use with caution. This is irreversible.
  // ═══════════════════════════════════════════════════════════

  async permanentDeleteAccount(profileId: string, adminId: string) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) {
      throw ApiException.notFound('Profile not found');
    }

    const { userId, email, firstName } = profile;

    // 1. Delete subscription
    await this.Subscription.deleteMany({ userId });

    // 2. Delete provider application + uploaded files
    const provider = await this.Provider.findOne({ userId });
    if (provider) {
      await Promise.all([
        provider.profilePhoto
          ? this.files.deleteStoredFile(provider.profilePhoto.storedName)
          : Promise.resolve(),
        provider.cv ? this.files.deleteStoredFile(provider.cv.storedName) : Promise.resolve(),
        provider.video ? this.files.deleteStoredFile(provider.video.storedName) : Promise.resolve(),
        ...provider.documents.map((doc) => this.files.deleteStoredFile(doc.storedName)),
      ]);
      await provider.deleteOne();
    }

    if (profile.profilePhoto) {
      await this.files.deleteStoredFile(profile.profilePhoto.storedName);
    }

    // 4. Delete Better Auth user, sessions, accounts
    const db = this.authDb();
    const betterAuthId = toBetterAuthId(userId);
    const userIdOr = buildBetterAuthUserIdOr(userId);
    await db.collection('session').deleteMany({ $or: userIdOr } as Record<string, unknown>);
    await db.collection('account').deleteMany({ $or: userIdOr } as Record<string, unknown>);
    await db.collection('user').deleteOne({ _id: betterAuthId } as Record<string, unknown>);
    await db.collection('verification').deleteMany({ identifier: email } as Record<string, unknown>);

    // 5. Delete user profile
    await profile.deleteOne();

    // 6. Notify user that account has been deleted (non-blocking)
    this.notifications.publishNotification({
      type: NotificationEvent.ACCOUNT_DELETED,
      recipientId: userId,
      recipient: { email, name: firstName },
      data: { recipientName: firstName, supportUrl: `${this.clientUrl}/support` },
      idempotencyKey: `account-deleted:${userId}`,
    });

    this.logger.log({ profileId, userId, adminId }, 'Account permanently deleted by admin');
  }

  // ═══════════════════════════════════════════════════════════
  // ADMIN QUERIES
  // ═══════════════════════════════════════════════════════════

  // ── Admin: Edit user profile ─────────────────────────────
  async adminEditProfile(
    profileId: string,
    adminId: string,
    data: Partial<
      Pick<
        IUserProfile,
        | 'firstName'
        | 'lastName'
        | 'email'
        | 'salutation'
        | 'gender'
        | 'nationality'
        | 'designation'
        | 'contact'
      >
    >,
  ) {
    const profile = await this.UserProfile.findById(profileId);
    if (!profile) throw ApiException.notFound('Profile not found');

    profile.set(data);
    await profile.save();

    this.logger.log({ profileId, adminId, fields: Object.keys(data) }, 'Admin edited user profile');
    return profile;
  }

  // ── Admin: Toggle test-user flag ─────────────────────────
  // The admin panel may pass either a UserProfile _id or a Better Auth userId
  // (mirrors getProfileById), so resolve the profile both ways.
  async adminSetTestUser(idOrUserId: string, isTestUser: boolean, adminId: string) {
    const profile =
      (Types.ObjectId.isValid(idOrUserId) ? await this.UserProfile.findById(idOrUserId) : null) ??
      (await this.UserProfile.findOne({ userId: idOrUserId }));
    if (!profile) throw ApiException.notFound('Profile not found');

    profile.isTestUser = isTestUser;
    await profile.save();

    this.logger.log(
      { profileId: profile._id, userId: profile.userId, isTestUser, adminId },
      'Admin toggled test-user flag',
    );
    return profile;
  }

  private async listPendingAuthRegistrations(
    search: string | undefined,
    maxDocs: number,
  ): Promise<{ docs: Record<string, unknown>[]; total: number }> {
    const match: Record<string, unknown> = {
      emailVerified: { $ne: true },
      role: { $ne: 'admin' },
      accountType: { $ne: 'provider' },
    };

    if (search?.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), 'i');
      match.$or = [{ name: regex }, { email: regex }];
    }

    const rows = await this.authDb()
      .collection('user')
      .aggregate<{
        docs?: Record<string, unknown>[];
        total?: Array<{ count?: number }>;
      }>([
        { $match: match },
        { $addFields: { authUserId: { $toString: '$_id' } } },
        {
          $lookup: {
            from: this.UserProfile.collection.name,
            localField: 'authUserId',
            foreignField: 'userId',
            as: 'profiles',
          },
        },
        { $match: { 'profiles.0': { $exists: false } } },
        {
          $project: {
            ...adminAuthUserProjection,
            pendingRegistration: { $literal: true },
          },
        },
        { $sort: { createdAt: -1 } },
        {
          $facet: {
            docs: [{ $limit: maxDocs }],
            total: [{ $count: 'count' }],
          },
        },
      ])
      .next();

    return {
      docs: rows?.docs ?? [],
      total: Number(rows?.total?.[0]?.count ?? 0),
    };
  }

  private async attachAuthUsersToProfiles(
    profiles: Array<Record<string, any>>,
  ): Promise<Array<Record<string, unknown>>> {
    const authIds = profiles
      .map((profile) => String(profile.userId ?? '').trim())
      .filter(Boolean)
      .map((userId) => toBetterAuthId(userId));

    if (authIds.length === 0) {
      return profiles;
    }

    const authUsers = await this.authDb()
      .collection('user')
      .find({ _id: { $in: authIds } } as Record<string, unknown>, {
        projection: adminAuthUserProjection,
      })
      .toArray();

    const authUserById = new Map(authUsers.map((authUser) => [String(authUser._id), authUser]));

    return profiles.map((profile) => ({
      ...profile,
      user: authUserById.get(String(profile.userId)) ?? null,
    }));
  }

  // ── Get profile by ID (admin) ────────────────────────────
  // Accepts a UserProfile document id or a Better Auth user id so admins can
  // inspect registrations that have not completed onboarding yet.
  async getProfileById(profileId: string) {
    const profile = Types.ObjectId.isValid(profileId)
      ? await this.UserProfile.findById(profileId)
      : null;
    const db = this.authDb();

    if (!profile) {
      const authUser = await db
        .collection('user')
        .findOne({ _id: toBetterAuthId(profileId) } as Record<string, unknown>, {
          projection: adminAuthUserProjection,
        });

      if (!authUser) {
        throw ApiException.notFound('Profile not found');
      }

      const providerApp = await this.Provider.findOne({ userId: profileId });

      return {
        user: {
          ...authUser,
          pendingRegistration: authUser.emailVerified !== true,
        },
        profile: null,
        providerApp: providerApp ?? null,
      };
    }

    // Fetch Better Auth user record (contains emailVerified, role, banned, etc.)
    const [authUser, providerApp] = await Promise.all([
      db
        .collection('user')
        .findOne({ _id: toBetterAuthId(profile.userId) } as Record<string, unknown>, {
          projection: adminAuthUserProjection,
        }),
      this.Provider.findOne({ userId: profile.userId }),
    ]);

    return {
      user: authUser ?? null,
      profile,
      providerApp: providerApp ?? null,
    };
  }

  // ── List profiles and pending registrations (admin) ──────
  async listProfiles(page = 1, limit = 10, search?: string, reviewStatus?: string) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const skip = (safePage - 1) * safeLimit;
    const maxDocs = skip + safeLimit;
    const query = profileSearchQuery(search);
    if (reviewStatus) {
      query.reviewStatus = reviewStatus;
    }

    const [profiles, pending] = await Promise.all([
      this.UserProfile.find(query).sort({ createdAt: -1 }).lean(),
      // Pending auth registrations have no profile yet, so they can never match a
      // review-status filter — omit them when one is applied.
      reviewStatus
        ? Promise.resolve({ docs: [] as Record<string, unknown>[], total: 0 })
        : this.listPendingAuthRegistrations(search, maxDocs),
    ]);

    const profileRows = await this.attachAuthUsersToProfiles(profiles as Array<Record<string, any>>);
    const rows = [...profileRows.filter(isAdminUserListRow), ...pending.docs].sort(
      (a, b) => createdAtValue(b) - createdAtValue(a),
    );
    const docs = rows.slice(skip, skip + safeLimit);

    return {
      docs,
      total: rows.length,
      page: safePage,
      limit: safeLimit,
    };
  }

  // ── Admin: user stats ────────────────────────────────────────
  async getAdminStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [total, active, disabled, pendingDeletion, newThisMonth, byRole, pendingRegistrations] =
      await Promise.all([
        this.UserProfile.countDocuments(),
        this.UserProfile.countDocuments({ accountStatus: AccountStatus.ACTIVE }),
        this.UserProfile.countDocuments({ accountStatus: AccountStatus.DISABLED }),
        this.UserProfile.countDocuments({ accountStatus: AccountStatus.PENDING_DELETION }),
        this.UserProfile.countDocuments({ createdAt: { $gte: startOfMonth } }),
        this.authDb()
          .collection('user')
          .aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }])
          .toArray(),
        this.listPendingAuthRegistrations(undefined, 1),
      ]);

    return {
      total: total + pendingRegistrations.total,
      active,
      disabled,
      pendingDeletion,
      newThisMonth,
      byRole,
      emailVerificationPending: pendingRegistrations.total,
    };
  }

  // ── Admin: advanced search ───────────────────────────────────
  async adminSearch(filters: {
    search?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) {
    const { search, status, startDate, endDate, page = 1, limit = 20 } = filters;
    const skip = (page - 1) * limit;
    const query: any = {};

    if (status) query.accountStatus = status;
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = new Date(startDate);
      if (endDate) query.createdAt.$lte = new Date(endDate);
    }

    if (typeof search === 'string' && search.trim()) {
      const safeSearch = escapeRegex(search.trim().slice(0, 100));
      const regex = new RegExp(safeSearch, 'i');

      query.$or = [
        { firstName: regex },
        { lastName: regex },
        { email: regex },
        { membershipNo: regex },
      ];
    }

    const [docs, total] = await Promise.all([
      this.UserProfile.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit),
      this.UserProfile.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  // ── Admin: bulk action ───────────────────────────────────────
  async bulkAction(
    adminId: string,
    profileIds: string[],
    action: 'disable' | 'delete' | 'reactivate',
  ) {
    const results: { id: string; status: string }[] = [];

    for (const id of profileIds) {
      try {
        if (action === 'disable') {
          await this.disableAccount(id, adminId, 'Bulk action by admin');
          results.push({ id, status: 'disabled' });
        } else if (action === 'delete') {
          await this.requestAccountDeletionByAdmin(id, adminId, 'Bulk action by admin');
          results.push({ id, status: 'pending_deletion' });
        } else if (action === 'reactivate') {
          await this.reactivateAccount(id, adminId);
          results.push({ id, status: 'reactivated' });
        }
      } catch (err: any) {
        results.push({ id, status: `error: ${err.message}` });
      }
    }

    this.logger.log({ adminId, action, count: profileIds.length }, 'Bulk action completed');
    return results;
  }

  private async findProfileForMessagingLookup(id: string) {
    if (Types.ObjectId.isValid(id)) {
      const byId = await this.UserProfile.findById(id)
        .select('_id userId firstName lastName profilePhoto createdAt updatedAt')
        .lean();
      if (byId) return byId;
    }

    return this.UserProfile.findOne({ userId: id })
      .select('_id userId firstName lastName profilePhoto createdAt updatedAt')
      .lean();
  }

  // Public lookup for messaging inbox display.
  // Accepts either the profile document id or the auth user id.
  // Falls back to the Better Auth "user" collection when no UserProfile exists
  // (e.g. users who registered but never completed their profile setup).
  private async resolveTargetUserId(id: string): Promise<string | null> {
    const profile = await this.findProfileForMessagingLookup(id);
    if (profile?.userId) {
      return String(profile.userId);
    }

    if (!Types.ObjectId.isValid(id)) {
      return null;
    }

    const authUser = await this.authDb()
      .collection('user')
      .findOne({ _id: new Types.ObjectId(id) }, { projection: { _id: 1 } });

    return authUser ? id : null;
  }

  private async ensureProfileLookupAuthorized(
    requesterUserId: string,
    requesterRole: string,
    targetUserId: string,
  ): Promise<void> {
    if (requesterRole === 'admin' || requesterUserId === targetUserId) {
      return;
    }

    // SEAM: Conversation model owned by the message module (raw collection).
    const sharedConversation = await this.authDb()
      .collection(CONVERSATION_COLLECTION)
      .findOne(
        { participants: { $all: [requesterUserId, targetUserId], $size: 2 } },
        { projection: { _id: 1 } },
      );

    if (!sharedConversation) {
      throw ApiException.forbidden('You do not have permission to view this profile');
    }
  }

  async getProfileByUserId(requesterUserId: string, requesterRole: string, id: string) {
    const targetUserId = await this.resolveTargetUserId(id);
    if (!targetUserId) {
      throw ApiException.notFound('Profile not found');
    }

    await this.ensureProfileLookupAuthorized(requesterUserId, requesterRole, targetUserId);

    const profile = await this.findProfileForMessagingLookup(id);

    if (profile) {
      return toPublicProfileContact(profile);
    }

    const db = this.authDb();
    const authUser = await db.collection('user').findOne(
      { _id: new Types.ObjectId(targetUserId) },
      {
        projection: {
          _id: 1,
          name: 1,
          image: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    );

    if (!authUser) {
      throw ApiException.notFound('Profile not found');
    }

    const name = String(authUser.name ?? authUser.email ?? '').trim();

    return {
      _id: targetUserId,
      userId: targetUserId,
      firstName: '',
      lastName: '',
      name,
      profilePhoto: authUser.image ?? null,
      image: authUser.image ?? null,
      createdAt: authUser.createdAt ?? null,
      updatedAt: authUser.updatedAt ?? null,
    };
  }

  async processDueAccountDeletions(): Promise<number> {
    const dueProfiles = await this.UserProfile.find({
      accountStatus: AccountStatus.PENDING_DELETION,
      scheduledDeletionAt: { $lte: new Date() },
    })
      .select('_id')
      .lean();

    for (const profile of dueProfiles) {
      await this.permanentDeleteAccount(String(profile._id), 'system:account-deletion-worker');
    }

    return dueProfiles.length;
  }

  // ── User sessions / devices / login activity ────────────
  // Backed by Better Auth's `session` collection (real data — IP + user-agent
  // captured at sign-in).

  async listSessions(userId: string, currentToken?: string | null): Promise<SessionView[]> {
    const db = this.authDb();
    const now = new Date();
    const rows = await db
      .collection('session')
      .find({ $or: buildBetterAuthUserIdOr(userId) })
      .sort({ updatedAt: -1, createdAt: -1 })
      .toArray();

    return rows
      .filter((r) => !r.expiresAt || new Date(r.expiresAt as Date) > now)
      .map((r) => {
        const ua = (r.userAgent as string) ?? null;
        const { device, browser, os } = parseUserAgent(ua);
        return {
          id: String(r.id ?? r._id),
          ipAddress: (r.ipAddress as string) ?? null,
          userAgent: ua,
          device,
          browser,
          os,
          label: `${browser} on ${device}`,
          current: currentToken != null && r.token === currentToken,
          createdAt: (r.createdAt as Date) ?? null,
          lastActiveAt: (r.updatedAt as Date) ?? (r.createdAt as Date) ?? null,
          expiresAt: (r.expiresAt as Date) ?? null,
        };
      });
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const db = this.authDb();
    const idFilters: Array<Record<string, unknown>> = [{ id: sessionId }];
    if (Types.ObjectId.isValid(sessionId)) {
      idFilters.push({ _id: new Types.ObjectId(sessionId) });
    }
    const result = await db.collection('session').deleteOne({
      $and: [{ $or: buildBetterAuthUserIdOr(userId) }, { $or: idFilters }],
    } as Record<string, unknown>);
    if (result.deletedCount === 0) {
      throw ApiException.notFound('Session not found');
    }
  }

  // Revoke every session except the caller's current one ("sign out all other
  // devices"). Returns the number of sessions ended.
  async revokeOtherSessions(userId: string, currentToken?: string | null): Promise<number> {
    const db = this.authDb();
    const filter: Record<string, unknown> = { $or: buildBetterAuthUserIdOr(userId) };
    if (currentToken) filter.token = { $ne: currentToken };
    const result = await db.collection('session').deleteMany(filter);
    return result.deletedCount ?? 0;
  }
}
