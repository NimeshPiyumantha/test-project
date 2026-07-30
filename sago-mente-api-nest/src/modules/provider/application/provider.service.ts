/**
 * Ported from `sago-mente-backend/src/modules/provider/provider.service.ts`.
 * Logic copied VERBATIM. Seams:
 *   - `ApiError` → `ApiException` (messages VERBATIM).
 *   - `Provider` / `ProviderOnboardingDraft` default-export models → the injected
 *     REAL models (this module OWNS `providers` / `provideronboardingdrafts`).
 *     The `findByUserId` statics survive on the compiled models, so those calls
 *     are unchanged.
 *   - `ServiceListing` / `UserProfile` / `Category` / `Industry` / `PayoutRequest`
 *     models → injected (all ported; PayoutRequest/Category/Industry via the
 *     multi-module forFeature pattern).
 *   - `resolveCategoryInputs` → `CategoryService.resolveCategoryInputs`;
 *     `resolveIndustryInput` → `IndustryService.resolveIndustryInput`.
 *   - `generateMembershipNo` → `MembershipService.generateMembershipNo`.
 *   - `assignFreeSubscription` / `syncSubscriptionPlanSlugEverywhere` →
 *     `SubscriptionService`.
 *   - `publishNotification` / `publishNotificationToAdmins` / `NotificationEvent`
 *     → `NotificationPublisherService` (NotificationEvent from '@sago/contracts').
 *   - `assertReferralLocked` / `linkReferralFromOnboarding` /
 *     `processReferralQualification` / `validateReferralCandidate` (via
 *     validateIntroducerEmail) → `ReferralService`.
 *   - `storeFileFromMulter` / `deleteStoredFile` → `FileStorageService`.
 *   - The organisation/personal email-verification libs → module-local copies;
 *     the HMAC secret (`appConfig.auth.secret`) is threaded from ConfigService
 *     (`BETTER_AUTH_SECRET`, default identical to the backend).
 *   - `appConfig.clientUrl` → `ConfigService(CLIENT_URL)[0]`;
 *     `appConfig.providerReviewTimeframe` → `ConfigService(PROVIDER_REVIEW_TIMEFRAME)`
 *     (new env key — see envSchemaSnippet, default '5 business days').
 *   - `logger` → Nest `Logger`.
 *   - `runWithOptionalTransaction` ported verbatim (standalone Mongo → the
 *     withTransaction attempt throws and it falls back to the non-transactional
 *     path, exactly as the backend does).
 * SEAMS (unported deps):
 *   - Better-Auth `user` collection (role/accountType/emailVerified) → raw
 *     `connection.db.collection('user')`.
 *   - `UserOnboardingDraft` (personal-email availability) → raw
 *     `connection.db.collection('useronboardingdrafts')`.
 *   - The four `user.service` phone/email helpers (checkPhoneExists,
 *     checkOrganisationPhoneExists, assertAuthUserEmailVerified,
 *     validateIntroducerEmail) reproduced as private methods (their pure
 *     phone-matching helpers copied verbatim).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model } from 'mongoose';
import { NotificationEvent } from '@sago/contracts';

import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import {
  FileStorageService,
  type IStoredFile,
} from '../../files/file-storage.service';
import { CategoryService } from '../../category/application/category.service';
import { IndustryService } from '../../industry/application/industry.service';
import { MembershipService } from '../../membership/membership.service';
import { SubscriptionService } from '../../subscription/application/subscription.service';
import { SubscriptionPlan } from '../../subscription/domain/subscription.schema';
import { NotificationPublisherService } from '../../notification/notification-publisher.service';
import { ReferralService } from '../../referral/application/referral.service';
import { USER_PROFILE_MODEL } from '../../user/domain/user-profile.schema';
import { CATEGORY_MODEL } from '../../category/domain/category.schema';
import { Industry } from '../../industry/domain/industry.schema';
import {
  SERVICE_LISTING_MODEL,
} from '../../service/domain/service-listing.schema';
import {
  PAYOUT_REQUEST_MODEL,
  PayoutRequestStatus,
} from '../../payout/domain/payout.schema';

import {
  PROVIDER_MODEL,
  ProviderStatus,
  BankAccountType,
  PaymentInfoVerificationStatus,
  type IProvider,
  type IPaymentInfo,
  type ProviderDocument,
  type ProviderModel,
} from '../domain/provider.schema';
import {
  PROVIDER_ONBOARDING_DRAFT_MODEL,
  type ProviderOnboardingDraftModel,
} from '../domain/provider-onboarding-draft.schema';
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
} from './lib/organisation-email-verification';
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
} from './lib/personal-email-verification';

const CUSTOM_INDUSTRY_MAX_LENGTH = 80;
const MAX_PROVIDER_INDUSTRIES = 12;

const EMAIL_VERIFICATION_PENDING = 'email_verification_pending';

type ProviderOrganisation = NonNullable<IProvider['organisation']>;

type PendingProviderRegistration = {
  _id: string;
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  providerStatus: typeof EMAIL_VERIFICATION_PENDING;
  pendingRegistration: true;
  emailVerified: false;
  createdAt: Date | string;
  updatedAt: Date | string;
};

export type ReviewAction =
  | { action: 'approve' }
  | { action: 'reject'; rejectionReason: string }
  | { action: 'request-changes'; feedback: string };

// ── Pure helpers (no injected deps) ──────────────────────────
function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function parseIndustryYears(input: unknown): number | null {
  if (input == null || input === '') return null;
  const years = typeof input === 'number' ? input : Number(input);
  if (!Number.isFinite(years) || years < 0) {
    throw ApiException.badRequest('Invalid years of experience');
  }
  return Math.trunc(years);
}

function totalYearsFromIndustryExperiences(
  rows: IProvider['industryExperiences'],
): number | null {
  const years = rows
    .map((row) => row.yearsOfExperience)
    .filter((value): value is number => typeof value === 'number' && value >= 0);
  return years.length ? years.reduce((total, value) => total + value, 0) : null;
}

function normalizeOrganisationForStorage(
  data: Partial<IProvider>,
): Partial<IProvider> {
  const rawOrganisation = data.organisation as
    | (Partial<NonNullable<IProvider['organisation']>> & {
        address?: {
          line1?: string | null;
          addressLine?: string | null;
          postalCode?: string | null;
          countryCode?: string | null;
        } | null;
      })
    | null
    | undefined;

  if (!rawOrganisation || typeof rawOrganisation !== 'object') {
    return data;
  }

  const address = rawOrganisation.address;
  const email = normalizeOrganisationEmail(rawOrganisation.email);
  const emailFields = email
    ? {
        email: assertOfficialOrganisationEmail(email).email,
        emailDomain: assertOfficialOrganisationEmail(email).domain,
      }
    : { email: null, emailDomain: null };
  const nextOrganisation: NonNullable<IProvider['organisation']> = {
    name: rawOrganisation.name ?? null,
    registrationNo: rawOrganisation.registrationNo ?? null,
    addressLine:
      rawOrganisation.addressLine ?? address?.line1 ?? address?.addressLine ?? null,
    postalCode: rawOrganisation.postalCode ?? address?.postalCode ?? null,
    countryCode: rawOrganisation.countryCode ?? address?.countryCode ?? null,
    contactNumber: rawOrganisation.contactNumber ?? null,
    ...emailFields,
  };

  return {
    ...data,
    organisation: nextOrganisation,
  };
}

function normalizeProviderOrganisationForStorage(
  input: unknown,
): ProviderOrganisation | null {
  if (!input || typeof input !== 'object') return null;
  const normalized = normalizeOrganisationForStorage({
    organisation: input as ProviderOrganisation,
  } as Partial<IProvider>).organisation;
  if (!normalized) return null;

  const email = normalizeOrganisationEmail(normalized.email);
  const emailFields = email
    ? {
        email: assertOfficialOrganisationEmail(email).email,
        emailDomain: assertOfficialOrganisationEmail(email).domain,
      }
    : { email: null, emailDomain: null };

  return {
    name: cleanString(normalized.name),
    registrationNo: cleanString(normalized.registrationNo),
    addressLine: cleanString(normalized.addressLine),
    postalCode: cleanString(normalized.postalCode),
    countryCode: cleanString(normalized.countryCode),
    contactNumber: cleanString(normalized.contactNumber),
    ...emailFields,
  };
}

function phoneDigits(value?: string | null): string {
  return (value ?? '').replace(/\D/g, '');
}

function providerPersonalPhoneDigits(
  contact: Partial<IProvider['contact']> | undefined | null,
): string {
  return phoneDigits(`${contact?.countryCode ?? ''}${contact?.number ?? ''}`);
}

function providerPersonalPhoneDigitCandidates(
  contact: Partial<IProvider['contact']> | undefined | null,
): string[] {
  return Array.from(
    new Set(
      [
        providerPersonalPhoneDigits(contact),
        phoneDigits(contact?.number),
      ].filter(Boolean),
    ),
  );
}

function providerOrganisationIdentity(
  org: OrganisationVerificationState & Partial<ProviderOrganisation>,
) {
  const email = normalizeOrganisationEmail(org.email);
  return JSON.stringify({
    email,
    name: cleanString(org.name)?.toLowerCase() ?? null,
    registrationNo: cleanString(org.registrationNo)?.toLowerCase() ?? null,
    addressLine: cleanString(org.addressLine)?.toLowerCase() ?? null,
    postalCode: cleanString(org.postalCode)?.toLowerCase() ?? null,
    countryCode: cleanString(org.countryCode) ?? null,
    contactNumber: cleanString(org.contactNumber) ?? null,
  });
}

function providerOrganisationMatches(
  current:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
  next: ProviderOrganisation,
): boolean {
  if (!current) return false;
  return providerOrganisationIdentity(current) === providerOrganisationIdentity(next);
}

function normalisedOrganisationPhoneKey(
  org:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
): string | null {
  const countryDigits = phoneDigits(org?.countryCode);
  let numberDigits = phoneDigits(org?.contactNumber);
  if (countryDigits && numberDigits.startsWith(countryDigits)) {
    numberDigits = numberDigits.slice(countryDigits.length);
  }
  return countryDigits || numberDigits ? `${countryDigits}${numberDigits}` : null;
}

function providerOrganisationLockedFieldsMatch(
  current:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
  next: ProviderOrganisation | null,
): boolean {
  if (!current || !next) return false;
  const normalise = (value: unknown) => cleanString(value)?.toLowerCase() ?? null;
  return (
    normalise(current.name) === normalise(next.name) &&
    normalise(current.registrationNo) === normalise(next.registrationNo) &&
    normalise(current.addressLine) === normalise(next.addressLine) &&
    normalise(current.postalCode) === normalise(next.postalCode) &&
    normalizeOrganisationEmail(current.email) === normalizeOrganisationEmail(next.email) &&
    normalisedOrganisationPhoneKey(current) === normalisedOrganisationPhoneKey(next)
  );
}

function normalisedIndustryList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return values
    .map((item) => cleanString(item)?.toLowerCase() ?? null)
    .filter((item): item is string => Boolean(item))
    .sort();
}

function sameIndustryList(a: unknown, b: unknown): boolean {
  const left = normalisedIndustryList(a);
  const right = normalisedIndustryList(b);
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function providerOrganisationEmailMatches(
  current:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
  next: ProviderOrganisation,
): boolean {
  return (
    !!current?.email &&
    !!next.email &&
    normalizeOrganisationEmail(current.email) === normalizeOrganisationEmail(next.email)
  );
}

function applyProviderOrganisationVerificationState(
  current:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
  next: ProviderOrganisation | null,
): ProviderOrganisation | null {
  if (!next) return null;

  if (
    current &&
    (providerOrganisationMatches(current, next) ||
      (isOrganisationEmailVerified(current) &&
        providerOrganisationEmailMatches(current, next)))
  ) {
    return {
      ...next,
      ...pickSafeOrganisationVerificationFields(current),
    };
  }

  if (isOrganisationEmailVerified(current)) {
    if (providerOrganisationEmailMatches(current, next)) {
      return {
        ...next,
        ...pickSafeOrganisationVerificationFields(current),
      };
    }

    throw ApiException.forbidden(
      'Verified organization email cannot be changed. Please contact support.',
    );
  }

  return {
    ...next,
    ...resetOrganisationEmailVerificationFields(next.email),
  };
}

function resolveProviderPersonalEmail(
  personalEmail: unknown,
  isOrg: boolean | undefined,
  loginEmail: string,
  require: boolean,
): string | null {
  if (!isOrg) return null;
  const personal = normalizeOrganisationEmail(personalEmail);
  if (!personal) {
    if (!require) return null;
    throw ApiException.badRequest('Personal email is required.');
  }
  const login = normalizeOrganisationEmail(loginEmail);
  if (login && personal === login) {
    throw ApiException.badRequest(
      'Personal email must be different from your login and organisation email.',
    );
  }
  return personal;
}

function buildProviderOrganisationFromLoginEmail(
  submitted: unknown,
  loginEmail: string,
): ProviderOrganisation {
  const next =
    normalizeProviderOrganisationForStorage(submitted) ?? ({} as ProviderOrganisation);
  const email = normalizeOrganisationEmail(loginEmail);
  if (!email) {
    throw ApiException.badRequest('Organization email is required.');
  }
  return {
    ...next,
    ...loginEmailAsVerifiedOrganisationFields({ email }),
  };
}

function carryStoredProviderOrganisationEmail(
  current:
    | (OrganisationVerificationState & Partial<ProviderOrganisation>)
    | null
    | undefined,
  next: ProviderOrganisation,
): ProviderOrganisation {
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

function personalVerificationResponse(
  state: PersonalEmailVerificationState | null | undefined,
) {
  const safe = pickSafePersonalVerificationFields(state);
  return {
    email: safe.email,
    verified: safe.verified,
    verifiedAt: safe.verifiedAt,
    status: safe.status,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function providerSearchQuery(search?: string): Record<string, unknown> {
  if (!search?.trim()) return {};

  const regex = new RegExp(escapeRegex(search.trim().slice(0, 100)), 'i');
  return {
    $or: [
      { firstName: regex },
      { lastName: regex },
      { email: regex },
      { membershipNo: regex },
    ],
  };
}

function createdAtValue(row: { createdAt?: Date | string | null }): number {
  const timestamp = row.createdAt ? new Date(row.createdAt).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function toBetterAuthId(userId: string): mongoose.Types.ObjectId | string {
  return mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;
}

function pendingProviderRegistration(
  row: Record<string, any>,
): PendingProviderRegistration {
  const authUserId = String(row.authUserId ?? row._id ?? '').trim();
  const name = String(row.name ?? '').trim();
  const firstName = String(row.firstName ?? '').trim() || name || 'Provider';

  return {
    _id: authUserId,
    userId: authUserId,
    firstName,
    lastName: String(row.lastName ?? '').trim(),
    email: String(row.email ?? '')
      .trim()
      .toLowerCase(),
    providerStatus: EMAIL_VERIFICATION_PENDING,
    pendingRegistration: true,
    emailVerified: false,
    createdAt: row.createdAt ?? new Date(0),
    updatedAt: row.updatedAt ?? row.createdAt ?? new Date(0),
  };
}

// ── Phone-matching helpers (copied verbatim from user.service) ─────────────
function normalizePhoneString(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function userPhoneDigits(value: unknown): string {
  return normalizePhoneString(value).replace(/\D/g, '');
}

function contactPhoneDigitCandidates(contact: unknown): string[] {
  if (!contact || typeof contact !== 'object') return [];
  const raw = contact as { countryCode?: unknown; number?: unknown };
  return Array.from(
    new Set(
      [
        userPhoneDigits(
          `${normalizePhoneString(raw.countryCode)}${normalizePhoneString(raw.number)}`,
        ),
        userPhoneDigits(raw.number),
      ].filter(Boolean),
    ),
  );
}

function organisationContactDigits(organisation: unknown): string {
  if (!organisation || typeof organisation !== 'object') return '';
  const raw = organisation as { contactNumber?: unknown };
  return userPhoneDigits(raw.contactNumber);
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
  return records.some((record) =>
    targetDigits.has(organisationContactDigits(record.organisation)),
  );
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

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();
  return (
    message.includes(
      'transaction numbers are only allowed on a replica set member or mongos',
    ) ||
    message.includes('transaction not supported') ||
    message.includes('replica set')
  );
}

const MESSAGING_PROVIDER_SELECT =
  '_id userId firstName lastName name email contact phone location nationality designation professionalSummary highestAcademicQual professionalQual yearsOfCareerExperience serviceLanguages organisation rating totalBookings specializations serviceCategories profilePhoto createdAt updatedAt userBanned';

@Injectable()
export class ProviderService {
  private readonly logger = new Logger(ProviderService.name);

  constructor(
    @InjectModel(PROVIDER_MODEL)
    private readonly providerModel: ProviderModel,
    @InjectModel(PROVIDER_ONBOARDING_DRAFT_MODEL)
    private readonly draftModel: ProviderOnboardingDraftModel,
    @InjectModel(SERVICE_LISTING_MODEL)
    private readonly serviceListingModel: Model<any>,
    @InjectModel(USER_PROFILE_MODEL)
    private readonly userProfileModel: Model<any>,
    @InjectModel(CATEGORY_MODEL)
    private readonly categoryModel: Model<any>,
    @InjectModel(Industry.name)
    private readonly industryModel: Model<any>,
    @InjectModel(PAYOUT_REQUEST_MODEL)
    private readonly payoutRequestModel: Model<any>,
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService<Env, true>,
    private readonly files: FileStorageService,
    private readonly categories: CategoryService,
    private readonly industries: IndustryService,
    private readonly memberships: MembershipService,
    private readonly subscriptions: SubscriptionService,
    private readonly notifications: NotificationPublisherService,
    private readonly referrals: ReferralService,
  ) {}

  private get clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0];
  }

  private get providerReviewTimeframe(): string {
    return this.config.get<string>('PROVIDER_REVIEW_TIMEFRAME') ?? '5 business days';
  }

  private get authSecret(): string {
    return (
      this.config.get<string>('BETTER_AUTH_SECRET') ??
      'dev-secret-change-me-in-production'
    );
  }

  private async runWithOptionalTransaction<T>(
    operation: (session?: mongoose.ClientSession) => Promise<T>,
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

        const errorMessage =
          error instanceof Error ? error.message : 'Unknown transaction error';
        this.logger.warn(
          `MongoDB transactions are unavailable; falling back to non-transactional provider onboarding flow: ${errorMessage}`,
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

  // ── Response shaping ─────────────────────────────────────
  private toSafeResponse(provider: ProviderDocument) {
    const obj = provider.toObject({ virtuals: true });
    (obj as Record<string, unknown>).paymentInfo = provider.getMaskedPaymentInfo();
    return obj;
  }

  private async toSafeResponseWithCategoryNames(provider: ProviderDocument) {
    const obj = this.toSafeResponse(provider) as Record<string, unknown> & {
      serviceCategories?: string[];
      industry?: string | null;
      industries?: string[];
      industryExperiences?: Array<{
        industry?: unknown;
        yearsOfExperience?: unknown;
      }>;
    };

    const rawIndustry = typeof obj.industry === 'string' ? obj.industry : null;
    const rawIndustries = Array.isArray(obj.industries)
      ? obj.industries.filter(
          (value): value is string =>
            typeof value === 'string' && value.trim().length > 0,
        )
      : rawIndustry
        ? [rawIndustry]
        : [];
    const rawIndustryExperienceRows = Array.isArray(obj.industryExperiences)
      ? obj.industryExperiences
      : [];
    const rawExperienceIndustries = rawIndustryExperienceRows
      .map((row) => row.industry)
      .filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      );
    const industryIds = [...rawIndustries, ...rawExperienceIndustries].filter(
      (value) => mongoose.Types.ObjectId.isValid(value) && value.length === 24,
    );
    const industryRows = industryIds.length
      ? await this.industryModel
          .find({ _id: { $in: industryIds } })
          .select('_id name')
          .lean()
      : [];
    const industryById = new Map(
      industryRows.map((industry: any) => [String(industry._id), industry.name] as const),
    );
    const industryLabel = (value: string | null) =>
      value ? (industryById.get(value) ?? value) : value;

    obj.industry = industryLabel(rawIndustry);
    obj.industries = rawIndustries.map((value) => industryLabel(value) ?? value);
    obj.industryExperiences = rawIndustryExperienceRows
      .map((row) => {
        const industry =
          typeof row.industry === 'string' ? industryLabel(row.industry) : null;
        if (!industry) return null;
        return {
          industry,
          yearsOfExperience:
            typeof row.yearsOfExperience === 'number' ? row.yearsOfExperience : null,
        };
      })
      .filter(
        (row): row is { industry: string; yearsOfExperience: number | null } => !!row,
      );

    const rawCategories = Array.isArray(obj.serviceCategories)
      ? obj.serviceCategories.filter((value): value is string => typeof value === 'string')
      : [];

    if (!rawCategories.length) {
      obj.serviceCategories = [];
      return obj;
    }

    const categories = await this.categoryModel
      .find({ _id: { $in: rawCategories } })
      .select('_id name');

    const byId = new Map(
      categories.map((category: any) => [String(category._id), category.name] as const),
    );
    obj.serviceCategories = rawCategories.map((value) => byId.get(value) ?? value);
    return obj;
  }

  private async toPublicProviderContact(provider: any) {
    let categoryNames: string[] = [];

    if (provider.serviceCategories?.length) {
      const categories = await this.categoryModel
        .find({ _id: { $in: provider.serviceCategories } })
        .select('name');

      categoryNames = categories.map((c: any) => c.name);
    }

    return {
      _id: String(provider._id),
      userId: String(provider.userId ?? ''),
      firstName: provider.firstName ?? '',
      lastName: provider.lastName ?? '',
      name: `${provider.firstName} ${provider.lastName}`.trim(),
      email: provider.email ?? '',
      contact: provider.contact ?? null,
      phone: provider.phone ?? null,
      location: provider.location ?? null,
      nationality: provider.nationality ?? null,
      designation: provider.designation ?? null,
      professionalSummary: provider.professionalSummary ?? null,
      highestAcademicQual: provider.highestAcademicQual ?? null,
      professionalQual: provider.professionalQual ?? null,
      yearsOfCareerExperience: provider.yearsOfCareerExperience ?? null,
      serviceLanguages: provider.serviceLanguages ?? [],
      organisation: provider.organisation ?? null,
      serviceCategories: categoryNames,
      rating: provider.rating ?? null,
      totalBookings: provider.totalBookings ?? null,
      specializations: provider.specializations ?? [],
      profilePhoto: provider.profilePhoto ?? null,
      createdAt: provider.createdAt ?? null,
      updatedAt: provider.updatedAt ?? null,
      userBanned: provider.userBanned ?? false,
    };
  }

  private findProviderForMessagingLookup(id: string) {
    if (mongoose.Types.ObjectId.isValid(id)) {
      return this.providerModel
        .findById(id)
        .select(MESSAGING_PROVIDER_SELECT)
        .lean()
        .then((byId) =>
          byId
            ? byId
            : this.providerModel
                .findOne({ userId: id })
                .select(MESSAGING_PROVIDER_SELECT)
                .lean(),
        );
    }

    return this.providerModel
      .findOne({ userId: id })
      .select(MESSAGING_PROVIDER_SELECT)
      .lean();
  }

  // ── Industry resolution ──────────────────────────────────
  private cleanProviderIndustryText(input: unknown): string | null {
    const value =
      typeof input === 'string' ? input.trim().replace(/\s+/g, ' ') : '';
    if (!value || value === 'Other') return null;
    if (value.length > CUSTOM_INDUSTRY_MAX_LENGTH) {
      throw ApiException.badRequest(
        `Industry name must be at most ${CUSTOM_INDUSTRY_MAX_LENGTH} characters`,
      );
    }
    if (
      value.includes('<') ||
      value.includes('>') ||
      Array.from(value).some((char) => char.charCodeAt(0) <= 31)
    ) {
      throw ApiException.badRequest('Industry name contains unsupported characters');
    }
    return value;
  }

  private async resolveProviderIndustryValue(input: unknown): Promise<string | null> {
    const value = this.cleanProviderIndustryText(input);
    if (!value) return null;

    if (mongoose.Types.ObjectId.isValid(value) && value.length === 24) {
      return this.industries.resolveIndustryInput(value);
    }

    try {
      return await this.industries.resolveIndustryInput(value);
    } catch (error) {
      if (error instanceof ApiException && error.statusCode === 400) {
        return value;
      }
      throw error;
    }
  }

  private async resolveProviderIndustryList(
    input: unknown,
    fallbackIndustry?: unknown,
  ): Promise<string[]> {
    const rawValues = Array.isArray(input)
      ? input
      : fallbackIndustry !== undefined
        ? [fallbackIndustry]
        : [];
    const values: string[] = [];
    const seen = new Set<string>();

    for (const raw of rawValues) {
      const resolved = await this.resolveProviderIndustryValue(raw);
      if (!resolved) continue;
      const key = resolved.toLowerCase();
      if (seen.has(key)) continue;
      values.push(resolved);
      seen.add(key);
      if (values.length >= MAX_PROVIDER_INDUSTRIES) break;
    }

    return values;
  }

  private async resolveProviderIndustryExperiences(
    input: unknown,
    selectedIndustries: string[],
  ): Promise<IProvider['industryExperiences']> {
    const byIndustry = new Map<string, number | null>();
    const inputIndustries: string[] = [];

    if (Array.isArray(input)) {
      for (const row of input) {
        if (!row || typeof row !== 'object') continue;
        const record = row as Record<string, unknown>;
        const industry = await this.resolveProviderIndustryValue(record.industry);
        if (!industry) continue;
        const key = industry.toLowerCase();
        byIndustry.set(key, parseIndustryYears(record.yearsOfExperience));
        if (!inputIndustries.some((value) => value.toLowerCase() === key)) {
          inputIndustries.push(industry);
        }
      }
    }

    const baseIndustries = selectedIndustries.length ? selectedIndustries : inputIndustries;

    return baseIndustries
      .map((industry) => {
        const key = industry.toLowerCase();
        const years = byIndustry.has(key) ? byIndustry.get(key)! : null;
        return { industry, yearsOfExperience: years };
      })
      .filter((row) => row.industry);
  }

  private async normalizeProviderIndustryFields(data: Partial<IProvider>) {
    if (data.industries !== undefined || data.industry !== undefined) {
      const industries = await this.resolveProviderIndustryList(
        data.industries,
        data.industry,
      );
      data.industries = industries;
      data.industry = industries[0] ?? null;
    }

    if (data.industryExperiences !== undefined) {
      const industryExperiences = await this.resolveProviderIndustryExperiences(
        data.industryExperiences,
        [],
      );
      data.industryExperiences = industryExperiences;
      const totalYears = totalYearsFromIndustryExperiences(industryExperiences);
      if (totalYears !== null) data.yearsOfCareerExperience = totalYears;
    }
  }

  // ── user.service seams ───────────────────────────────────
  private async assertAuthUserEmailVerified(userId: string): Promise<void> {
    const authUser = await this.connection
      .db!.collection('user')
      .findOne<{ emailVerified?: boolean }>(
        { _id: toBetterAuthId(userId) } as Record<string, unknown>,
        { projection: { emailVerified: 1 } },
      );

    if (!authUser) {
      throw ApiException.unauthorized('Not authenticated');
    }

    if (authUser.emailVerified !== true) {
      throw ApiException.forbidden(
        'Please verify your email before completing onboarding.',
      );
    }
  }

  private async validateIntroducerEmail(
    introducerEmail: string | null | undefined,
    submitterEmail: string,
  ): Promise<void> {
    await this.referrals.validateReferralCandidate(introducerEmail, submitterEmail);
  }

  private async checkPhoneExists(
    countryCode: string,
    number: string,
    excludeUserId?: string,
  ): Promise<boolean> {
    const contactDigits = new Set(
      contactPhoneVariants(countryCode, number)
        .map((value) => userPhoneDigits(value))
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
        this.userProfileModel.find(userQuery, { contact: 1 }).lean(),
        this.providerModel.find(providerQuery, { contact: 1 }).lean(),
        this.userProfileModel.find(userOrganisationQuery, { organisation: 1 }).lean(),
        this.providerModel.find(providerOrganisationQuery, { organisation: 1 }).lean(),
      ]);
    return !!(
      hasMatchingContactPhone(userProfile as any, contactDigits) ||
      hasMatchingContactPhone(provider as any, contactDigits) ||
      hasMatchingOrganisationPhone(userOrganisationProfiles as any, contactDigits) ||
      hasMatchingOrganisationPhone(providerOrganisations as any, contactDigits)
    );
  }

  private async checkOrganisationPhoneExists(
    contactNumber: string | null | undefined,
    excludeUserId?: string,
  ): Promise<boolean> {
    const variants = organisationPhoneVariants(contactNumber);
    if (variants.length === 0) return false;

    const personalDigits = new Set(
      variants.map((value) => userPhoneDigits(value)).filter(Boolean),
    );

    const userOrganisationQuery: Record<string, unknown> = {
      'organisation.contactNumber': { $exists: true, $ne: null },
    };
    const providerOrganisationQuery: Record<string, unknown> = {
      ...userOrganisationQuery,
    };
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

    const [
      userOrganisationProfiles,
      providerOrganisations,
      userPersonalProfiles,
      providerPersonalProfiles,
    ] = await Promise.all([
      personalDigits.size
        ? this.userProfileModel.find(userOrganisationQuery, { organisation: 1 }).lean()
        : [],
      personalDigits.size
        ? this.providerModel.find(providerOrganisationQuery, { organisation: 1 }).lean()
        : [],
      personalDigits.size
        ? this.userProfileModel.find(userPersonalQuery, { contact: 1 }).lean()
        : [],
      personalDigits.size
        ? this.providerModel.find(providerPersonalQuery, { contact: 1 }).lean()
        : [],
    ]);

    return !!(
      hasMatchingOrganisationPhone(userOrganisationProfiles as any, personalDigits) ||
      hasMatchingOrganisationPhone(providerOrganisations as any, personalDigits) ||
      hasMatchingContactPhone(userPersonalProfiles as any, personalDigits) ||
      hasMatchingContactPhone(providerPersonalProfiles as any, personalDigits)
    );
  }

  private async assertPersonalEmailAvailableForAccount(
    emailInput: unknown,
    userId: string,
  ): Promise<void> {
    const email = normalizePersonalEmail(emailInput);
    if (!email) return;

    const excludeCurrentUser = { $ne: userId };
    const [userProfile, providerProfile, userDraft, providerDraft] = await Promise.all([
      this.userProfileModel
        .findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
      this.providerModel
        .findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
      this.connection
        .db!.collection('useronboardingdrafts')
        .findOne(
          { personalEmail: email, userId: excludeCurrentUser } as Record<string, unknown>,
          { projection: { _id: 1 } },
        ),
      this.draftModel
        .findOne({ personalEmail: email, userId: excludeCurrentUser })
        .select('_id')
        .lean(),
    ]);

    if (userProfile || providerProfile || userDraft || providerDraft) {
      throw ApiException.conflict(
        'This personal email is already linked to another account and cannot be used for this organization. Please provide a different personal email.',
      );
    }
  }

  private async assertProviderOrganisationPhoneAvailable(
    contactNumber: string | null | undefined,
    contact: Partial<IProvider['contact']> | undefined | null,
    userId: string,
  ): Promise<void> {
    const organisationDigits = phoneDigits(contactNumber);
    const personalDigits = providerPersonalPhoneDigitCandidates(contact);
    if (organisationDigits && personalDigits.includes(organisationDigits)) {
      throw ApiException.badRequest(
        'Organisation phone number must be different from your personal phone number.',
      );
    }
    if (!contactNumber) return;
    const organisationPhoneInUse = await this.checkOrganisationPhoneExists(
      contactNumber,
      userId,
    );
    if (organisationPhoneInUse) {
      throw ApiException.conflict(
        'This organisation phone number is already registered to another account',
      );
    }
  }

  private async assertAndCarryProviderPersonalEmailVerified(
    userId: string,
    personalEmail: string | null,
    existing: {
      personalEmailVerification?: PersonalEmailVerificationState | null;
    } | null,
  ): Promise<PersonalEmailVerificationState | null> {
    if (!personalEmail) return null;
    const draft = existing ? null : await this.draftModel.findOne({ userId });
    const source = (existing?.personalEmailVerification ??
      draft?.personalEmailVerification ??
      null) as PersonalEmailVerificationState | null;
    if (!personalEmailMatchesVerified(source, personalEmail)) {
      throw ApiException.badRequest(
        'Please verify your personal email before continuing.',
      );
    }
    await this.assertPersonalEmailAvailableForAccount(personalEmail, userId);
    return verifiedPersonalEmailFields({ email: personalEmail });
  }

  // ── Pending registrations (better-auth `user`) ───────────
  private async listPendingProviderRegistrations(
    maxDocs: number,
    sortDirection: 1 | -1,
  ): Promise<{ docs: PendingProviderRegistration[]; total: number }> {
    const db = this.connection.db;
    if (!db) return { docs: [], total: 0 };

    const rows = await db
      .collection('user')
      .aggregate<{
        docs?: Record<string, any>[];
        total?: Array<{ count?: number }>;
      }>([
        {
          $match: {
            accountType: 'provider',
            emailVerified: { $ne: true },
            role: { $ne: 'admin' },
          },
        },
        { $addFields: { authUserId: { $toString: '$_id' } } },
        {
          $lookup: {
            from: this.providerModel.collection.name,
            localField: 'authUserId',
            foreignField: 'userId',
            as: 'providerApplications',
          },
        },
        { $match: { 'providerApplications.0': { $exists: false } } },
        {
          $project: {
            _id: 1,
            authUserId: 1,
            name: 1,
            firstName: 1,
            lastName: 1,
            email: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        },
        { $sort: { createdAt: sortDirection } },
        {
          $facet: {
            docs: [{ $limit: maxDocs }],
            total: [{ $count: 'count' }],
          },
        },
      ])
      .next();

    return {
      docs: (rows?.docs ?? []).map(pendingProviderRegistration),
      total: Number(rows?.total?.[0]?.count ?? 0),
    };
  }

  async countPendingProviderRegistrations(): Promise<number> {
    const pendingRegistrations = await this.listPendingProviderRegistrations(1, -1);
    return pendingRegistrations.total;
  }

  // ── Save provider draft (no admin notification) ──────────
  async saveDraft(userId: string, userEmail: string, data: Partial<IProvider>) {
    const onboardingDraft = await this.draftModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    const onboardingCertificates = Array.isArray(onboardingDraft?.certificates)
      ? onboardingDraft.certificates
      : [];
    data = {
      ...data,
      ...(data.profilePhoto || onboardingDraft?.profilePhoto
        ? { profilePhoto: data.profilePhoto ?? onboardingDraft?.profilePhoto }
        : {}),
      ...(data.cv || onboardingDraft?.cv ? { cv: data.cv ?? onboardingDraft?.cv } : {}),
      ...(onboardingCertificates.length > 0 ? { documents: onboardingCertificates } : {}),
    };
    data = normalizeOrganisationForStorage(data);
    await this.assertAuthUserEmailVerified(userId);

    if (data.serviceCategories !== undefined) {
      data.serviceCategories = await this.categories.resolveCategoryInputs(
        data.serviceCategories,
      );
    }

    await this.normalizeProviderIndustryFields(data);

    if (data.contact?.countryCode && data.contact?.number) {
      const phoneInUse = await this.checkPhoneExists(
        data.contact.countryCode,
        data.contact.number,
        userId,
      );
      if (phoneInUse) {
        throw ApiException.conflict(
          'This phone number is already registered to another account',
        );
      }
    }

    await this.validateIntroducerEmail(data.introducerEmail, userEmail);

    const existing = await this.providerModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    if (existing) {
      await this.referrals.assertReferralLocked(
        existing.introducerEmail,
        data.introducerEmail,
      );
      if (data.introducerEmail !== undefined) {
        delete data.introducerEmail;
      }
      if (
        existing.providerStatus === ProviderStatus.PENDING ||
        existing.providerStatus === ProviderStatus.APPROVED
      ) {
        throw ApiException.conflict(
          `Cannot save draft — application is already ${existing.providerStatus}`,
        );
      }
      const nextIsProviderOrg = data.isProviderOrg ?? existing.isProviderOrg;
      data.isProviderOrg = nextIsProviderOrg;
      if (existing.isProviderOrg) {
        if (!nextIsProviderOrg) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        const submittedOrganisation = buildProviderOrganisationFromLoginEmail(
          data.organisation ?? existing.organisation,
          userEmail,
        );
        if (
          !providerOrganisationLockedFieldsMatch(
            existing.organisation,
            submittedOrganisation,
          )
        ) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        if (
          data.industry !== undefined &&
          cleanString(data.industry) !== cleanString(existing.industry)
        ) {
          throw ApiException.forbidden(
            'Organization industry cannot be changed after onboarding is completed.',
          );
        }
        if (
          data.industries !== undefined &&
          !sameIndustryList(data.industries, existing.industries)
        ) {
          throw ApiException.forbidden(
            'Organization industry cannot be changed after onboarding is completed.',
          );
        }
        data.organisation = existing.organisation;
        data.industry = existing.industry;
        data.industries = existing.industries;
      } else {
        data.organisation = nextIsProviderOrg
          ? buildProviderOrganisationFromLoginEmail(data.organisation, userEmail)
          : null;
      }
      if (nextIsProviderOrg) {
        await this.assertProviderOrganisationPhoneAvailable(
          data.organisation?.contactNumber,
          data.contact ?? existing.contact,
          userId,
        );
      }
      data.personalEmail = resolveProviderPersonalEmail(
        data.personalEmail,
        data.isProviderOrg,
        userEmail,
        false,
      );
      existing.set({
        ...data,
        email: userEmail,
        providerStatus: ProviderStatus.DRAFT,
      });
      await existing.save();
      this.logger.log(`Provider draft updated: ${userId}`);
      return this.toSafeResponseWithCategoryNames(existing);
    }

    data.organisation = data.isProviderOrg
      ? buildProviderOrganisationFromLoginEmail(data.organisation, userEmail)
      : null;
    if (data.isProviderOrg) {
      await this.assertProviderOrganisationPhoneAvailable(
        data.organisation?.contactNumber,
        data.contact,
        userId,
      );
    }
    data.personalEmail = resolveProviderPersonalEmail(
      data.personalEmail,
      data.isProviderOrg,
      userEmail,
      false,
    );

    let provider: ProviderDocument | null = null;
    provider = await this.runWithOptionalTransaction(async (session) => {
      const [createdProvider] = await this.providerModel.create(
        [
          {
            ...data,
            userId,
            email: userEmail,
            providerStatus: ProviderStatus.DRAFT,
          },
        ],
        { session },
      );

      try {
        await this.referrals.linkReferralFromOnboarding(
          userId,
          'provider',
          userEmail,
          {
            introducerEmail: data.introducerEmail,
            referralCode: (data as { referralCode?: string | null }).referralCode,
          },
          session,
        );
      } catch (error) {
        if (!session) {
          await this.providerModel.deleteOne({ _id: createdProvider._id });
        }
        throw error;
      }

      return createdProvider as ProviderDocument;
    });

    this.logger.log(`New provider draft created: ${userId} ${userEmail}`);
    if (!provider) {
      throw ApiException.internal('Failed to create provider draft');
    }
    await this.draftModel.deleteOne({ userId });
    return this.toSafeResponseWithCategoryNames(provider);
  }

  async saveOnboardingDraft(
    userId: string,
    userEmail: string,
    data: Record<string, unknown>,
  ) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (existingApplication) {
      return null;
    }

    await this.assertAuthUserEmailVerified(userId);
    const existingDraft = await this.draftModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');

    const normalizedData = { ...data };
    if (Array.isArray(normalizedData.serviceCategories)) {
      normalizedData.serviceCategories = await this.categories.resolveCategoryInputs(
        normalizedData.serviceCategories,
      );
    }

    const resolvedIndustries = await this.resolveProviderIndustryList(
      normalizedData.industries,
      normalizedData.industry,
    );
    const resolvedIndustryExperiences = await this.resolveProviderIndustryExperiences(
      normalizedData.industryExperiences,
      resolvedIndustries,
    );
    const resolvedExperienceYears = totalYearsFromIndustryExperiences(
      resolvedIndustryExperiences,
    );

    const payload = {
      userId,
      email: userEmail,
      industry: resolvedIndustries[0] ?? null,
      industries: resolvedIndustries,
      industryExperiences: resolvedIndustryExperiences,
      firstName:
        typeof normalizedData.firstName === 'string' && normalizedData.firstName.trim()
          ? normalizedData.firstName.trim()
          : null,
      lastName:
        typeof normalizedData.lastName === 'string' && normalizedData.lastName.trim()
          ? normalizedData.lastName.trim()
          : null,
      contact:
        normalizedData.contact && typeof normalizedData.contact === 'object'
          ? {
              countryCode:
                typeof (normalizedData.contact as { countryCode?: unknown })
                  .countryCode === 'string'
                  ? ((
                      normalizedData.contact as { countryCode?: string }
                    ).countryCode?.trim() ?? null)
                  : null,
              number:
                typeof (normalizedData.contact as { number?: unknown }).number ===
                'string'
                  ? ((normalizedData.contact as { number?: string }).number?.trim() ??
                    null)
                  : null,
            }
          : { countryCode: null, number: null },
      gender:
        typeof normalizedData.gender === 'string' && normalizedData.gender.trim()
          ? normalizedData.gender.trim()
          : null,
      nationality:
        typeof normalizedData.nationality === 'string' && normalizedData.nationality.trim()
          ? normalizedData.nationality.trim()
          : null,
      serviceCategories: Array.isArray(normalizedData.serviceCategories)
        ? normalizedData.serviceCategories
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean)
        : [],
      serviceLanguages: Array.isArray(normalizedData.serviceLanguages)
        ? normalizedData.serviceLanguages
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean)
        : [],
      location:
        typeof normalizedData.location === 'string' && normalizedData.location.trim()
          ? normalizedData.location.trim()
          : null,
      serviceCountry:
        typeof normalizedData.serviceCountry === 'string' &&
        normalizedData.serviceCountry.trim()
          ? normalizedData.serviceCountry.trim()
          : null,
      highestAcademicQual:
        typeof normalizedData.highestAcademicQual === 'string' &&
        normalizedData.highestAcademicQual.trim()
          ? normalizedData.highestAcademicQual.trim()
          : null,
      professionalQual:
        typeof normalizedData.professionalQual === 'string' &&
        normalizedData.professionalQual.trim()
          ? normalizedData.professionalQual.trim()
          : null,
      yearsOfCareerExperience:
        resolvedExperienceYears ??
        (typeof normalizedData.yearsOfCareerExperience === 'number'
          ? normalizedData.yearsOfCareerExperience
          : null),
      professionalSummary:
        typeof normalizedData.professionalSummary === 'string' &&
        normalizedData.professionalSummary.trim()
          ? normalizedData.professionalSummary.trim()
          : null,
      isProviderOrg: normalizedData.isProviderOrg === true,
      personalEmail: resolveProviderPersonalEmail(
        normalizedData.personalEmail,
        normalizedData.isProviderOrg === true,
        userEmail,
        false,
      ),
      organisation:
        normalizedData.isProviderOrg === true
          ? applyProviderOrganisationVerificationState(
              existingDraft?.organisation,
              normalizeProviderOrganisationForStorage(normalizedData.organisation),
            )
          : null,
      introducerEmail:
        typeof normalizedData.introducerEmail === 'string' &&
        normalizedData.introducerEmail.trim()
          ? normalizedData.introducerEmail.trim().toLowerCase()
          : null,
      referralCode:
        typeof (normalizedData as { referralCode?: unknown }).referralCode === 'string' &&
        (normalizedData as { referralCode?: string }).referralCode?.trim()
          ? (normalizedData as { referralCode: string }).referralCode.trim().toUpperCase()
          : null,
      agreedToTerms: normalizedData.agreedToTerms === true,
      profilePhotoName:
        typeof normalizedData.profilePhotoName === 'string' &&
        normalizedData.profilePhotoName.trim()
          ? normalizedData.profilePhotoName.trim()
          : null,
      cvName:
        typeof normalizedData.cvName === 'string' && normalizedData.cvName.trim()
          ? normalizedData.cvName.trim()
          : null,
      certificateNames: Array.isArray(normalizedData.certificateNames)
        ? normalizedData.certificateNames
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean)
        : [],
    };

    const draft = await this.draftModel.findOneAndUpdate(
      { userId },
      { $set: payload },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log(`Provider onboarding draft saved: ${userId}`);
    return draft;
  }

  async getOnboardingDraft(userId: string) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (existingApplication) {
      return null;
    }

    return this.draftModel.findByUserId(userId);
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
    const nextOrganisation = normalizeProviderOrganisationForStorage(rawOrganisation);
    if (!nextOrganisation?.email) {
      throw ApiException.badRequest('Official organization email is required.');
    }

    const now = new Date();
    const provider = await this.providerModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    const draft = provider
      ? null
      : await this.draftModel
          .findOne({ userId })
          .select('+organisation.emailVerificationCodeHash');
    const currentOrganisation = toPlainOrganisation(
      (provider?.organisation ?? draft?.organisation ?? null) as
        | (OrganisationVerificationState & Partial<ProviderOrganisation>)
        | null,
    );

    if (isOrganisationEmailVerified(currentOrganisation)) {
      if (providerOrganisationEmailMatches(currentOrganisation, nextOrganisation)) {
        return {
          ...organisationVerificationResponse(currentOrganisation),
          cooldownSeconds: 0,
          expiresInSeconds: 0,
        };
      }
      throw ApiException.forbidden(
        'Verified organization email cannot be changed. Please contact support.',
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
        now,
        secret: this.authSecret,
      }),
    };

    if (provider) {
      provider.set('organisation', organisation);
      await provider.save();
    } else {
      await this.draftModel.findOneAndUpdate(
        { userId },
        {
          $set: {
            userId,
            email: userEmail,
            isProviderOrg: true,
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
      idempotencyKey: `provider-organisation-email:${userId}:${Date.now()}`,
    });

    this.logger.log(
      `Provider organization email verification code sent: ${userId} ${organisation.emailDomain}`,
    );

    return {
      ...organisationVerificationResponse(organisation),
      cooldownSeconds: ORGANISATION_EMAIL_RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: Math.round(ORGANISATION_EMAIL_CODE_EXPIRES_MS / 1000),
    };
  }

  async confirmOrganisationEmailVerificationCode(
    userId: string,
    data: Record<string, unknown>,
  ) {
    const code = typeof data.code === 'string' ? data.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      throw ApiException.badRequest('Enter the 6-digit verification code.');
    }
    const { email } = assertOfficialOrganisationEmail(data.email);

    const provider = await this.providerModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    const draft = provider
      ? null
      : await this.draftModel
          .findOne({ userId })
          .select('+organisation.emailVerificationCodeHash');
    const target = provider ?? draft;
    if (!target?.organisation) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const currentOrganisation = toPlainOrganisation(
      target.organisation as OrganisationVerificationState & Partial<ProviderOrganisation>,
    );
    if (normalizeOrganisationEmail(currentOrganisation.email) !== email) {
      throw ApiException.badRequest(
        'Please request a new verification code for this email.',
      );
    }

    if (isOrganisationEmailVerified(currentOrganisation)) {
      return organisationVerificationResponse(currentOrganisation);
    }

    const attempts = currentOrganisation.emailVerificationAttemptCount ?? 0;
    if (attempts >= ORGANISATION_EMAIL_MAX_ATTEMPTS) {
      throw ApiException.badRequest(
        'Too many incorrect attempts. Please request a new code.',
      );
    }

    if (
      !currentOrganisation.emailVerificationCodeHash ||
      !currentOrganisation.emailVerificationCodeExpiresAt
    ) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const now = new Date();
    if (
      new Date(currentOrganisation.emailVerificationCodeExpiresAt).getTime() <
      now.getTime()
    ) {
      target.set(
        'organisation',
        expiredOrganisationEmailVerificationFields(currentOrganisation, now),
      );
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
      `Provider organization email verified: ${userId} ${verifiedOrganisation.emailDomain}`,
    );

    return organisationVerificationResponse(verifiedOrganisation);
  }

  async sendPersonalEmailVerificationCode(
    userId: string,
    userEmail: string,
    data: Record<string, unknown>,
  ) {
    await this.assertAuthUserEmailVerified(userId);

    const { email } = assertValidPersonalEmail(data.email);
    const now = new Date();

    const provider = await this.providerModel
      .findOne({ userId })
      .select('+personalEmailVerification.codeHash');
    const draft = provider ? null : await this.draftModel.findOne({ userId });
    const current = (provider?.personalEmailVerification ??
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
      now,
      secret: this.authSecret,
    });

    if (provider) {
      provider.set('personalEmail', email);
      provider.set('personalEmailVerification', verification);
      await provider.save();
    } else {
      await this.draftModel.findOneAndUpdate(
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
      idempotencyKey: `provider-personal-email:${userId}:${Date.now()}`,
    });

    this.logger.log(`Provider personal email verification code sent: ${userId}`);

    return {
      ...personalVerificationResponse(verification),
      cooldownSeconds: PERSONAL_EMAIL_RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: Math.round(PERSONAL_EMAIL_CODE_EXPIRES_MS / 1000),
    };
  }

  async confirmPersonalEmailVerificationCode(
    userId: string,
    data: Record<string, unknown>,
  ) {
    const code = typeof data.code === 'string' ? data.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      throw ApiException.badRequest('Enter the 6-digit verification code.');
    }
    const { email } = assertValidPersonalEmail(data.email);

    const provider = await this.providerModel
      .findOne({ userId })
      .select('+personalEmailVerification.codeHash');
    const draft = provider ? null : await this.draftModel.findOne({ userId });
    const target = provider ?? draft;
    const current = (target?.personalEmailVerification ??
      null) as PersonalEmailVerificationState | null;

    if (!current?.email) {
      throw ApiException.badRequest('Please request a verification code first.');
    }
    if (normalizePersonalEmail(current.email) !== email) {
      throw ApiException.badRequest(
        'Please request a new verification code for this email.',
      );
    }
    if (isPersonalEmailVerified(current)) {
      return personalVerificationResponse(current);
    }

    const attempts = current.attemptCount ?? 0;
    if (attempts >= PERSONAL_EMAIL_MAX_ATTEMPTS) {
      throw ApiException.badRequest(
        'Too many incorrect attempts. Please request a new code.',
      );
    }
    if (!current.codeHash || !current.codeExpiresAt) {
      throw ApiException.badRequest('Please request a verification code first.');
    }

    const now = new Date();
    if (new Date(current.codeExpiresAt).getTime() < now.getTime()) {
      target!.set(
        'personalEmailVerification',
        expiredPersonalEmailVerificationFields(current, now),
      );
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

    const verified = { ...current, ...verifiedPersonalEmailFields({ email, now }) };
    target!.set('personalEmailVerification', verified);
    target!.markModified('personalEmailVerification');
    await target!.save();

    this.logger.log(`Provider personal email verified: ${userId}`);
    return personalVerificationResponse(verified);
  }

  async uploadOnboardingDraftFiles(
    userId: string,
    userEmail: string,
    uploadedFiles: Record<string, Express.Multer.File | Express.Multer.File[]> = {},
  ) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (
      existingApplication &&
      existingApplication.providerStatus !== ProviderStatus.DRAFT
    ) {
      throw ApiException.conflict('Provider application already exists');
    }

    await this.assertAuthUserEmailVerified(userId);

    const draft = await this.draftModel.findByUserId(userId);
    const nextProfilePhoto =
      draft?.profilePhoto && !Array.isArray(draft.profilePhoto)
        ? draft.profilePhoto
        : null;
    const nextCv = draft?.cv && !Array.isArray(draft.cv) ? draft.cv : null;
    const nextCertificates = Array.isArray(draft?.certificates)
      ? [...draft.certificates]
      : [];

    let profilePhoto = nextProfilePhoto;
    if (uploadedFiles.profilePhoto && !Array.isArray(uploadedFiles.profilePhoto)) {
      if (profilePhoto?.storedName) {
        await this.files.deleteStoredFile(profilePhoto.storedName);
      }
      profilePhoto = (await this.files.storeFileFromMulter(uploadedFiles.profilePhoto, {
        ownerId: userId,
        category: 'profile-photo',
      })) as any;
    }

    let cv = nextCv;
    if (uploadedFiles.cv && !Array.isArray(uploadedFiles.cv)) {
      if (cv?.storedName) {
        await this.files.deleteStoredFile(cv.storedName);
      }
      cv = (await this.files.storeFileFromMulter(uploadedFiles.cv, {
        ownerId: userId,
        category: 'cv',
      })) as any;
    }

    if (uploadedFiles.documents) {
      const filesList = Array.isArray(uploadedFiles.documents)
        ? uploadedFiles.documents
        : [uploadedFiles.documents];
      const storedCertificates = await Promise.all(
        filesList.map((f) =>
          this.files.storeFileFromMulter(f, { ownerId: userId, category: 'documents' }),
        ),
      );
      nextCertificates.push(...(storedCertificates as any[]));
    }

    const updatedDraft = await this.draftModel.findOneAndUpdate(
      { userId },
      {
        $set: {
          userId,
          email: userEmail,
          profilePhoto,
          cv,
          certificates: nextCertificates,
          profilePhotoName: profilePhoto?.originalName ?? null,
          cvName: cv?.originalName ?? null,
          certificateNames: nextCertificates.map((file) => file.originalName),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log(`Provider onboarding draft files uploaded: ${userId}`);
    return updatedDraft;
  }

  async uploadOrgRegistrationDraftDocument(
    userId: string,
    userEmail: string,
    file: Express.Multer.File,
  ) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (
      existingApplication &&
      existingApplication.providerStatus !== ProviderStatus.DRAFT
    ) {
      throw ApiException.conflict('Provider application already exists');
    }

    await this.assertAuthUserEmailVerified(userId);

    const draft = await this.draftModel.findByUserId(userId);
    if (draft?.orgRegistrationDocument?.storedName) {
      await this.files.deleteStoredFile(draft.orgRegistrationDocument.storedName);
    }

    const storedFile = await this.files.storeFileFromMulter(file, {
      ownerId: userId,
      category: 'documents',
    });

    await this.draftModel.findOneAndUpdate(
      { userId },
      { $set: { userId, email: userEmail, orgRegistrationDocument: storedFile } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    this.logger.log(
      `Provider org registration draft document uploaded: ${userId} ${storedFile.originalName}`,
    );
    return storedFile;
  }

  async deleteOrgRegistrationDraftDocument(userId: string) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (
      existingApplication &&
      existingApplication.providerStatus !== ProviderStatus.DRAFT
    ) {
      throw ApiException.conflict('Provider application already exists');
    }

    const draft = await this.draftModel.findByUserId(userId);
    if (!draft?.orgRegistrationDocument) {
      return null;
    }

    await this.files.deleteStoredFile(draft.orgRegistrationDocument.storedName);
    draft.orgRegistrationDocument = null;
    await draft.save();

    this.logger.log(`Provider org registration draft document deleted: ${userId}`);
    return draft;
  }

  async deleteOnboardingDraftFile(
    userId: string,
    field: 'profilePhoto' | 'cv' | 'certificates',
    fileId?: string,
  ) {
    const existingApplication = await this.providerModel.findByUserId(userId);
    if (
      existingApplication &&
      existingApplication.providerStatus !== ProviderStatus.DRAFT
    ) {
      throw ApiException.conflict('Provider application already exists');
    }

    const draft = await this.draftModel.findByUserId(userId);
    if (!draft) {
      return null;
    }

    if (field === 'profilePhoto') {
      if (draft.profilePhoto?.storedName) {
        await this.files.deleteStoredFile(draft.profilePhoto.storedName);
      }
      draft.profilePhoto = null;
      draft.profilePhotoName = null;
    } else if (field === 'cv') {
      if (draft.cv?.storedName) {
        await this.files.deleteStoredFile(draft.cv.storedName);
      }
      draft.cv = null;
      draft.cvName = null;
    } else {
      if (!fileId) {
        throw ApiException.badRequest('fileId is required for certificates');
      }
      const target = draft.certificates.find((file) => file.storedName === fileId);
      if (!target) {
        throw ApiException.notFound('Certificate file not found');
      }
      await this.files.deleteStoredFile(target.storedName);
      draft.certificates = draft.certificates.filter(
        (file) => file.storedName !== fileId,
      );
      draft.certificateNames = draft.certificates.map((file) => file.originalName);
    }

    await draft.save();
    this.logger.log(`Provider onboarding draft file deleted: ${userId} ${field} ${fileId}`);
    return draft;
  }

  // ── Submit provider application ──────────────────────────
  async submitApplication(userId: string, userEmail: string, data: Partial<IProvider>) {
    const onboardingDraft = await this.draftModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    const draftCertificates = Array.isArray(onboardingDraft?.certificates)
      ? onboardingDraft.certificates
      : [];
    const uploadedDocuments = Array.isArray(data.documents)
      ? data.documents
      : data.documents
        ? [data.documents]
        : [];
    data = {
      ...data,
      ...(data.profilePhoto || onboardingDraft?.profilePhoto
        ? { profilePhoto: data.profilePhoto ?? onboardingDraft?.profilePhoto }
        : {}),
      ...(data.cv || onboardingDraft?.cv ? { cv: data.cv ?? onboardingDraft?.cv } : {}),
      ...(draftCertificates.length > 0 || uploadedDocuments.length > 0
        ? { documents: [...draftCertificates, ...uploadedDocuments] }
        : {}),
      orgRegistrationDocument: (data.isProviderOrg ?? onboardingDraft?.isProviderOrg)
        ? (data.orgRegistrationDocument ??
          onboardingDraft?.orgRegistrationDocument ??
          null)
        : null,
    };
    data = normalizeOrganisationForStorage(data);
    await this.assertAuthUserEmailVerified(userId);

    if (data.serviceCategories !== undefined) {
      data.serviceCategories = await this.categories.resolveCategoryInputs(
        data.serviceCategories,
      );
    }

    await this.normalizeProviderIndustryFields(data);

    if (data.contact?.countryCode && data.contact?.number) {
      const phoneInUse = await this.checkPhoneExists(
        data.contact.countryCode,
        data.contact.number,
        userId,
      );
      if (phoneInUse) {
        throw ApiException.conflict(
          'This phone number is already registered to another account',
        );
      }
    }

    await this.validateIntroducerEmail(data.introducerEmail, userEmail);

    const existing = await this.providerModel
      .findOne({ userId })
      .select('+organisation.emailVerificationCodeHash');
    if (existing) {
      await this.referrals.assertReferralLocked(
        existing.introducerEmail,
        data.introducerEmail,
      );
      if (data.introducerEmail !== undefined) {
        delete data.introducerEmail;
      }
      if (existing.providerStatus === ProviderStatus.PENDING) {
        throw ApiException.conflict('You already have a pending provider application');
      }
      if (existing.providerStatus === ProviderStatus.APPROVED) {
        throw ApiException.conflict('You are already an approved provider');
      }
      const nextIsProviderOrg = data.isProviderOrg ?? existing.isProviderOrg;
      data.isProviderOrg = nextIsProviderOrg;
      if (existing.isProviderOrg) {
        if (!nextIsProviderOrg) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        const submittedOrganisation = buildProviderOrganisationFromLoginEmail(
          data.organisation ?? existing.organisation,
          userEmail,
        );
        if (
          !providerOrganisationLockedFieldsMatch(
            existing.organisation,
            submittedOrganisation,
          )
        ) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        if (
          data.industry !== undefined &&
          cleanString(data.industry) !== cleanString(existing.industry)
        ) {
          throw ApiException.forbidden(
            'Organization industry cannot be changed after onboarding is completed.',
          );
        }
        if (
          data.industries !== undefined &&
          !sameIndustryList(data.industries, existing.industries)
        ) {
          throw ApiException.forbidden(
            'Organization industry cannot be changed after onboarding is completed.',
          );
        }
        data.organisation = existing.organisation;
        data.industry = existing.industry;
        data.industries = existing.industries;
      } else {
        data.organisation = nextIsProviderOrg
          ? buildProviderOrganisationFromLoginEmail(
              data.organisation ?? existing.organisation,
              userEmail,
            )
          : null;
      }
      if (nextIsProviderOrg) {
        await this.assertProviderOrganisationPhoneAvailable(
          data.organisation?.contactNumber,
          data.contact ?? existing.contact,
          userId,
        );
      }
      data.personalEmail = resolveProviderPersonalEmail(
        data.personalEmail ?? existing.personalEmail ?? onboardingDraft?.personalEmail,
        nextIsProviderOrg,
        userEmail,
        true,
      );
      (
        data as {
          personalEmailVerification?: PersonalEmailVerificationState | null;
        }
      ).personalEmailVerification = nextIsProviderOrg
        ? await this.assertAndCarryProviderPersonalEmailVerified(
            userId,
            data.personalEmail,
            existing,
          )
        : null;
      const membershipNo =
        existing.membershipNo ??
        (await this.memberships.generateMembershipNo({
          role: 'PV',
          nationality: data.nationality ?? existing.nationality,
          dialCode: data.contact?.countryCode ?? existing.contact?.countryCode,
          isOrganisation: data.isProviderOrg ?? existing.isProviderOrg,
          gender: data.gender ?? existing.gender,
        }));

      existing.set({
        ...data,
        email: userEmail,
        membershipNo,
        providerStatus: ProviderStatus.PENDING,
        rejectionReason: null,
        revisionFeedback: null,
        reviewedBy: null,
        reviewedAt: null,
      });
      await existing.save();

      await this.subscriptions.syncSubscriptionPlanSlugEverywhere(userId);

      const fullName = `${data.firstName} ${data.lastName}`;
      void this.notifications.publishNotificationToAdmins((adminId) => ({
        type: NotificationEvent.PROVIDER_APPLICATION,
        recipientId: adminId,
        data: {
          providerName: fullName,
          providerEmail: userEmail,
          reviewUrl: `${this.clientUrl}/admin/providers`,
          submittedAt: new Date().toISOString(),
        },
        idempotencyKey: `provider-app:admin:${existing._id}:resub:${adminId}`,
      }));
      this.notifications.publishNotification({
        type: NotificationEvent.PROVIDER_APP_RECEIVED,
        recipientId: userId,
        recipient: { email: userEmail, name: data.firstName ?? fullName },
        data: {
          recipientName: data.firstName ?? fullName,
          timeframe: this.providerReviewTimeframe,
          dashboardUrl: `${this.clientUrl}/provider/dashboard`,
        },
        idempotencyKey: `provider-app-received:${userId}:${existing._id}:resub`,
      });

      await this.draftModel.deleteOne({ userId });
      return this.toSafeResponseWithCategoryNames(existing as ProviderDocument);
    }

    data.organisation = data.isProviderOrg
      ? buildProviderOrganisationFromLoginEmail(data.organisation, userEmail)
      : null;
    if (data.isProviderOrg) {
      await this.assertProviderOrganisationPhoneAvailable(
        data.organisation?.contactNumber,
        data.contact,
        userId,
      );
    }
    data.personalEmail = resolveProviderPersonalEmail(
      data.personalEmail ?? onboardingDraft?.personalEmail,
      data.isProviderOrg,
      userEmail,
      true,
    );
    (
      data as { personalEmailVerification?: PersonalEmailVerificationState | null }
    ).personalEmailVerification = data.isProviderOrg
      ? await this.assertAndCarryProviderPersonalEmailVerified(
          userId,
          data.personalEmail,
          null,
        )
      : null;

    const membershipNo = await this.memberships.generateMembershipNo({
      role: 'PV',
      nationality: data.nationality,
      dialCode: data.contact?.countryCode,
      isOrganisation: data.isProviderOrg ?? false,
      gender: data.gender,
    });

    let provider: ProviderDocument | null = null;
    provider = await this.runWithOptionalTransaction(async (session) => {
      const [createdProvider] = await this.providerModel.create(
        [
          {
            ...data,
            userId,
            email: userEmail,
            membershipNo,
            providerStatus: ProviderStatus.PENDING,
          },
        ],
        { session },
      );

      try {
        await this.referrals.linkReferralFromOnboarding(
          userId,
          'provider',
          userEmail,
          {
            introducerEmail: data.introducerEmail,
            referralCode: (data as { referralCode?: string | null }).referralCode,
          },
          session,
        );
      } catch (error) {
        if (!session) {
          await this.providerModel.deleteOne({ _id: createdProvider._id });
        }
        throw error;
      }

      return createdProvider as ProviderDocument;
    });
    if (!provider) {
      throw ApiException.internal('Failed to create provider application');
    }
    const createdProvider = provider as ProviderDocument;

    const fullName = `${data.firstName} ${data.lastName}`;
    const businessName =
      data.isProviderOrg === true
        ? (cleanString(
            (data.organisation as { name?: unknown } | null | undefined)?.name,
          ) ?? fullName)
        : fullName;
    void this.notifications.publishNotificationToAdmins((adminId) => ({
      type: NotificationEvent.PROVIDER_APPLICATION,
      recipientId: adminId,
      data: {
        businessName,
        applicantName: fullName,
        email: userEmail,
        providerName: fullName,
        providerEmail: userEmail,
        reviewUrl: `${this.clientUrl}/admin/providers`,
        submittedAt: new Date().toISOString(),
      },
      idempotencyKey: `provider-app:admin:${createdProvider._id}:${adminId}`,
    }));
    this.notifications.publishNotification({
      type: NotificationEvent.PROVIDER_APP_RECEIVED,
      recipientId: userId,
      recipient: { email: userEmail, name: data.firstName ?? fullName },
      data: {
        recipientName: data.firstName ?? fullName,
        timeframe: this.providerReviewTimeframe,
        dashboardUrl: `${this.clientUrl}/provider/dashboard`,
      },
      idempotencyKey: `provider-app-received:${userId}:${createdProvider._id}`,
    });

    await this.subscriptions.syncSubscriptionPlanSlugEverywhere(userId);

    this.logger.log(`New provider application submitted: ${userId} ${userEmail}`);

    await this.draftModel.deleteOne({ userId });

    return this.toSafeResponseWithCategoryNames(createdProvider as ProviderDocument);
  }

  // ── Update my provider application (partial + files) ─────
  async updateMyApplication(
    userId: string,
    data: Record<string, unknown>,
    uploadedFiles: Record<string, Express.Multer.File | Express.Multer.File[]> = {},
    removals: Record<string, boolean | string | undefined> = {},
  ) {
    data = normalizeOrganisationForStorage(data as Partial<IProvider>) as Record<
      string,
      unknown
    >;
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('No provider application found');
    }

    if (provider.isProviderOrg) {
      if (data.isProviderOrg === false) {
        throw ApiException.forbidden(
          'Organization details cannot be changed after onboarding is completed.',
        );
      }

      if (Object.prototype.hasOwnProperty.call(data, 'organisation')) {
        const nextOrganisation = normalizeProviderOrganisationForStorage(data.organisation);
        if (
          !providerOrganisationLockedFieldsMatch(provider.organisation, nextOrganisation)
        ) {
          throw ApiException.forbidden(
            'Organization details cannot be changed after onboarding is completed.',
          );
        }
        delete data.organisation;
      }

      if (
        Object.prototype.hasOwnProperty.call(data, 'industry') &&
        cleanString(data.industry) !== cleanString(provider.industry)
      ) {
        throw ApiException.forbidden(
          'Organization industry cannot be changed after onboarding is completed.',
        );
      }
      delete data.industry;

      if (
        Object.prototype.hasOwnProperty.call(data, 'industries') &&
        !sameIndustryList(data.industries, provider.industries)
      ) {
        throw ApiException.forbidden(
          'Organization industry cannot be changed after onboarding is completed.',
        );
      }
      delete data.industries;
      delete data.isProviderOrg;
    }

    const updatesOrganisationState =
      Object.prototype.hasOwnProperty.call(data, 'organisation') ||
      Object.prototype.hasOwnProperty.call(data, 'isProviderOrg');
    if (updatesOrganisationState) {
      const nextIsProviderOrg =
        typeof data.isProviderOrg === 'boolean'
          ? data.isProviderOrg
          : provider.isProviderOrg;

      if (!nextIsProviderOrg) {
        data.organisation = null;
      } else {
        const nextOrganisationRaw =
          data.organisation !== undefined
            ? normalizeProviderOrganisationForStorage(data.organisation)
            : normalizeProviderOrganisationForStorage(provider.organisation);

        data.organisation = nextOrganisationRaw
          ? carryStoredProviderOrganisationEmail(provider.organisation, nextOrganisationRaw)
          : null;
      }
    }

    const nextOrganisationContact =
      data.organisation === null
        ? null
        : ((data.organisation as ProviderOrganisation | undefined)?.contactNumber ??
          provider.organisation?.contactNumber ??
          null);
    await this.assertProviderOrganisationPhoneAvailable(
      nextOrganisationContact,
      (data.contact as Partial<IProvider['contact']> | undefined) ?? provider.contact,
      userId,
    );

    if (removals.removeProfilePhoto && provider.profilePhoto) {
      await this.files.deleteStoredFile(provider.profilePhoto.storedName);
      provider.profilePhoto = null;
    }
    if (removals.removeCv && provider.cv) {
      await this.files.deleteStoredFile(provider.cv.storedName);
      provider.cv = null;
    }
    if (removals.removeVideo && provider.video) {
      await this.files.deleteStoredFile(provider.video.storedName);
      provider.video = null;
    }
    const removeDocFlag = removals.removeDocuments;
    if (removeDocFlag && provider.documents.length > 0) {
      if (typeof removeDocFlag === 'string') {
        const docToRemove = provider.documents.find(
          (doc) => doc.storedName === removeDocFlag,
        );
        if (docToRemove) {
          await this.files.deleteStoredFile(docToRemove.storedName);
          provider.documents = provider.documents.filter(
            (doc) => doc.storedName !== removeDocFlag,
          );
        }
      } else {
        await Promise.all(
          provider.documents.map((doc) => this.files.deleteStoredFile(doc.storedName)),
        );
        provider.documents = [];
      }
    }

    if (uploadedFiles.profilePhoto && !Array.isArray(uploadedFiles.profilePhoto)) {
      if (provider.profilePhoto)
        await this.files.deleteStoredFile(provider.profilePhoto.storedName);
      provider.profilePhoto = (await this.files.storeFileFromMulter(
        uploadedFiles.profilePhoto,
        {
          ownerId: userId,
          category: 'profile-photo',
        },
      )) as any;
    }
    if (uploadedFiles.cv && !Array.isArray(uploadedFiles.cv)) {
      if (provider.cv) await this.files.deleteStoredFile(provider.cv.storedName);
      provider.cv = (await this.files.storeFileFromMulter(uploadedFiles.cv, {
        ownerId: userId,
        category: 'cv',
      })) as any;
    }
    if (uploadedFiles.video && !Array.isArray(uploadedFiles.video)) {
      if (provider.video) await this.files.deleteStoredFile(provider.video.storedName);
      provider.video = (await this.files.storeFileFromMulter(uploadedFiles.video, {
        ownerId: userId,
        category: 'video',
      })) as any;
    }
    if (uploadedFiles.documents && Array.isArray(uploadedFiles.documents)) {
      const newDocs = await Promise.all(
        uploadedFiles.documents.map((f) =>
          this.files.storeFileFromMulter(f, { ownerId: userId, category: 'documents' }),
        ),
      );
      provider.documents = [...provider.documents, ...newDocs] as any;
    }

    if (provider.providerStatus === ProviderStatus.REJECTED) {
      provider.providerStatus = ProviderStatus.PENDING;
      provider.rejectionReason = null;
      provider.reviewedBy = null;
      provider.reviewedAt = null;
    }

    if (data.serviceCategories !== undefined) {
      data.serviceCategories = await this.categories.resolveCategoryInputs(
        data.serviceCategories,
      );
    }

    await this.normalizeProviderIndustryFields(data);

    const contactUpdate = data.contact as
      | { countryCode?: string; number?: string }
      | undefined;
    if (contactUpdate?.countryCode && contactUpdate?.number) {
      const phoneInUse = await this.checkPhoneExists(
        contactUpdate.countryCode,
        contactUpdate.number,
        provider.userId,
      );
      if (phoneInUse) {
        throw ApiException.conflict(
          'This phone number is already registered to another account',
        );
      }
    }

    await this.referrals.assertReferralLocked(
      provider.introducerEmail,
      data.introducerEmail as string | null | undefined,
    );
    if ('introducerEmail' in data) {
      delete data.introducerEmail;
    }

    provider.set(data);
    await provider.save();

    await this.subscriptions.syncSubscriptionPlanSlugEverywhere(userId);

    this.logger.log(`Provider application updated: ${userId}`);

    return this.toSafeResponseWithCategoryNames(provider);
  }

  async getMyApplication(userId: string) {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('No provider application found');
    }
    return this.toSafeResponseWithCategoryNames(provider);
  }

  async uploadProfilePhoto(userId: string, file: Express.Multer.File) {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('No provider application found');
    }

    if (provider.profilePhoto?.storedName) {
      await this.files.deleteStoredFile(provider.profilePhoto.storedName);
    }

    provider.profilePhoto = (await this.files.storeFileFromMulter(file, {
      ownerId: userId,
      category: 'profile-photo',
    })) as any;
    await provider.save();

    this.logger.log(`Provider profile photo uploaded: ${userId}`);
    return provider.profilePhoto;
  }

  async deleteProfilePhoto(userId: string) {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('No provider application found');
    }

    if (!provider.profilePhoto) {
      throw ApiException.notFound('No profile photo to delete');
    }

    await this.files.deleteStoredFile(provider.profilePhoto.storedName);
    provider.profilePhoto = null;
    await provider.save();

    this.logger.log(`Provider profile photo deleted: ${userId}`);
  }

  async deleteMyProfile(userId: string) {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('No provider application found');
    }

    await Promise.all([
      provider.profilePhoto
        ? this.files.deleteStoredFile(provider.profilePhoto.storedName)
        : Promise.resolve(),
      provider.cv
        ? this.files.deleteStoredFile(provider.cv.storedName)
        : Promise.resolve(),
      provider.video
        ? this.files.deleteStoredFile(provider.video.storedName)
        : Promise.resolve(),
      ...provider.documents.map((doc) => this.files.deleteStoredFile(doc.storedName)),
    ]);

    const db = this.connection.db!;
    await db
      .collection('user')
      .updateOne({ _id: toBetterAuthId(userId) } as Record<string, unknown>, {
        $set: { role: 'user', accountType: 'user' },
      });

    await provider.deleteOne();

    this.logger.log(
      `Provider profile deleted — reverted to regular user: ${userId}`,
    );
  }

  async listPendingApplications(page = 1, limit = 10, search?: string) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const skip = (safePage - 1) * safeLimit;
    const maxDocs = skip + safeLimit;
    const searchQuery = providerSearchQuery(search);
    const filter = { providerStatus: ProviderStatus.PENDING, ...searchQuery };
    const [docs, total, pendingRegistrations] = await Promise.all([
      this.providerModel.find(filter).sort({ createdAt: 1 }).limit(maxDocs),
      this.providerModel.countDocuments(filter),
      search?.trim()
        ? Promise.resolve({ docs: [], total: 0 })
        : this.listPendingProviderRegistrations(maxDocs, 1),
    ]);
    const pendingDocs = [...docs, ...pendingRegistrations.docs]
      .sort((a, b) => createdAtValue(a) - createdAtValue(b))
      .slice(skip, skip + safeLimit);

    return {
      docs: pendingDocs,
      total: total + pendingRegistrations.total,
      page: safePage,
      limit: safeLimit,
    };
  }

  async listAllApplications(
    page = 1,
    limit = 10,
    status?: string,
    search?: string,
  ) {
    if (status === ProviderStatus.PENDING) {
      return this.listPendingApplications(page, limit, search);
    }

    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const skip = (safePage - 1) * safeLimit;
    const maxDocs = skip + safeLimit;

    if (status === EMAIL_VERIFICATION_PENDING) {
      const pendingRegistrations = await this.listPendingProviderRegistrations(
        maxDocs,
        -1,
      );
      return {
        docs: pendingRegistrations.docs.slice(skip, skip + safeLimit),
        total: pendingRegistrations.total,
        page: safePage,
        limit: safeLimit,
      };
    }

    const searchQuery = providerSearchQuery(search);
    const filter: Record<string, unknown> = status
      ? { providerStatus: status, ...searchQuery }
      : { providerStatus: { $ne: ProviderStatus.DRAFT }, ...searchQuery };
    const [docs, total, pendingRegistrations] = await Promise.all([
      this.providerModel.find(filter).sort({ createdAt: -1 }).limit(maxDocs),
      this.providerModel.countDocuments(filter),
      status || search?.trim()
        ? Promise.resolve({ docs: [], total: 0 })
        : this.listPendingProviderRegistrations(maxDocs, -1),
    ]);
    const allDocs = [...docs, ...pendingRegistrations.docs]
      .sort((a, b) => createdAtValue(b) - createdAtValue(a))
      .slice(skip, skip + safeLimit);

    return {
      docs: allDocs,
      total: total + pendingRegistrations.total,
      page: safePage,
      limit: safeLimit,
    };
  }

  async reviewApplication(providerId: string, adminId: string, decision: ReviewAction) {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider application not found');
    }

    const allowedSources: ProviderStatus[] = [
      ProviderStatus.PENDING,
      ProviderStatus.REVISION_REQUESTED,
    ];
    if (!allowedSources.includes(provider.providerStatus)) {
      throw ApiException.conflict(
        `Cannot review an application with status "${provider.providerStatus}"`,
      );
    }

    if (decision.action === 'approve') {
      await this.assertAuthUserEmailVerified(provider.userId);

      provider.providerStatus = ProviderStatus.APPROVED;
      provider.revisionFeedback = null;

      const db = this.connection.db!;
      const result = await db
        .collection('user')
        .updateOne({ _id: toBetterAuthId(provider.userId) } as Record<string, unknown>, {
          $set: { role: 'provider', accountType: 'provider' },
        });

      if (result.matchedCount === 0) {
        this.logger.error(
          `Failed to update user role/accountType — user not found: ${provider.userId}`,
        );
        throw ApiException.internal('Failed to update user role');
      }

      await this.subscriptions.assignFreeSubscription(
        provider.userId,
        SubscriptionPlan.FREE_PROVIDER,
      );
      await this.subscriptions.syncSubscriptionPlanSlugEverywhere(provider.userId);

      this.notifications.publishNotification({
        type: NotificationEvent.PROVIDER_APPROVED,
        recipientId: provider.userId,
        recipient: { email: provider.email, name: provider.fullName },
        data: {
          recipientName: provider.fullName,
          businessName: provider.fullName,
          dashboardUrl: `${this.clientUrl}/provider/dashboard`,
        },
        idempotencyKey: `provider-approved:${provider.userId}`,
      });

      this.logger.log(
        `Provider approved — role updated, subscription assigned: ${providerId} ${provider.userId} ${adminId}`,
      );
      try {
        await this.referrals.processReferralQualification(
          provider.userId,
          'provider_approved',
        );
      } catch (error) {
        this.logger.error(
          `Referral qualification failed after provider approval: ${providerId} ${provider.userId}`,
          error as Error,
        );
      }
    } else if (decision.action === 'reject') {
      provider.providerStatus = ProviderStatus.REJECTED;
      provider.rejectionReason = decision.rejectionReason;
      provider.revisionFeedback = null;

      this.notifications.publishNotification({
        type: NotificationEvent.PROVIDER_REJECTED,
        recipientId: provider.userId,
        recipient: { email: provider.email, name: provider.fullName },
        data: {
          recipientName: provider.fullName,
          reason: provider.rejectionReason ?? '',
          reapplyUrl: `${this.clientUrl}/provider/apply`,
        },
        idempotencyKey: `provider-rejected:${provider.userId}`,
      });

      this.logger.log(
        `Provider rejected: ${providerId} ${provider.userId} ${adminId} ${provider.rejectionReason}`,
      );
    } else {
      provider.providerStatus = ProviderStatus.REVISION_REQUESTED;
      provider.revisionFeedback = decision.feedback;

      const preview =
        decision.feedback.length > 140
          ? `${decision.feedback.slice(0, 137).trimEnd()}…`
          : decision.feedback;

      const idempotencyKey = `provider-revision-requested:${provider._id}:${Date.now()}`;

      this.notifications.publishNotification({
        type: NotificationEvent.PROVIDER_REVISION_REQUESTED,
        recipientId: provider.userId,
        recipient: { email: provider.email, name: provider.fullName },
        data: {
          recipientName: provider.firstName || provider.fullName,
          feedback: decision.feedback,
          feedbackPreview: preview,
          actionUrl: `${this.clientUrl}/provider/dashboard/finish-setup`,
          providerId: String(provider._id),
        },
        idempotencyKey,
      });

      this.logger.log(
        `Provider revision requested: ${providerId} ${provider.userId} ${adminId}`,
      );
    }

    provider.reviewedBy = adminId;
    provider.reviewedAt = new Date();
    await provider.save();

    return provider;
  }

  async getProviderById(providerId: string) {
    let provider = mongoose.Types.ObjectId.isValid(providerId)
      ? await this.providerModel.findById(providerId)
      : null;

    if (!provider) {
      provider = await this.providerModel.findOne({ userId: providerId });
    }

    if (!provider) {
      throw ApiException.notFound('Provider application not found');
    }

    return this.toSafeResponse(provider);
  }

  async getProviderByUserId(id: string) {
    const provider = await this.findProviderForMessagingLookup(id);
    if (!provider) {
      throw ApiException.notFound('Provider application not found');
    }
    return this.toPublicProviderContact(provider);
  }

  async getProviderPaymentInfo(providerId: string) {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider application not found');
    }
    return provider.getDecryptedPaymentInfo();
  }

  async approvePaymentInfo(providerId: string, adminId: string): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    if (!provider.paymentInfo || !provider.paymentInfo.payableTo) {
      throw ApiException.badRequest('Provider has no payment information on file');
    }

    if (!provider.paymentInfo.verificationProof) {
      throw ApiException.badRequest('No verification proof has been uploaded');
    }

    if (
      provider.paymentInfo.verificationStatus !== PaymentInfoVerificationStatus.PENDING
    ) {
      throw ApiException.badRequest(
        `Cannot approve: verification status is "${provider.paymentInfo.verificationStatus}", expected "pending"`,
      );
    }

    provider.paymentInfo.verificationStatus = PaymentInfoVerificationStatus.VERIFIED;
    provider.paymentInfo.verifiedByAdminId = new mongoose.Types.ObjectId(adminId);
    provider.paymentInfo.verifiedAt = new Date();
    provider.paymentInfo.verificationRejectionReason = null;

    provider.markModified('paymentInfo');
    await provider.save();

    return provider.getDecryptedPaymentInfo();
  }

  async rejectPaymentInfo(
    providerId: string,
    adminId: string,
    reason: string,
  ): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    if (!provider.paymentInfo || !provider.paymentInfo.payableTo) {
      throw ApiException.badRequest('Provider has no payment information on file');
    }

    if (!provider.paymentInfo.verificationProof) {
      throw ApiException.badRequest('No verification proof has been uploaded');
    }

    if (
      provider.paymentInfo.verificationStatus !== PaymentInfoVerificationStatus.PENDING
    ) {
      throw ApiException.badRequest(
        `Cannot reject: verification status is "${provider.paymentInfo.verificationStatus}", expected "pending"`,
      );
    }

    provider.paymentInfo.verificationStatus = PaymentInfoVerificationStatus.REJECTED;
    provider.paymentInfo.verificationRejectionReason = reason;
    provider.paymentInfo.verifiedByAdminId = new mongoose.Types.ObjectId(adminId);
    provider.paymentInfo.verifiedAt = new Date();

    provider.markModified('paymentInfo');
    await provider.save();

    return provider.getDecryptedPaymentInfo();
  }

  async adminEditProvider(
    providerId: string,
    adminId: string,
    data: Partial<
      Pick<
        IProvider,
        | 'firstName'
        | 'lastName'
        | 'email'
        | 'nationality'
        | 'contact'
        | 'gender'
        | 'serviceLanguages'
        | 'professionalSummary'
        | 'yearsOfCareerExperience'
      >
    >,
  ) {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) throw ApiException.notFound('Provider not found');

    provider.set(data);
    await provider.save();

    this.logger.log(
      `Admin edited provider: ${providerId} ${adminId} ${Object.keys(data).join(',')}`,
    );
    return this.toSafeResponse(provider);
  }

  async adminSetTestProvider(
    providerId: string,
    isTestProvider: boolean,
    adminId: string,
  ) {
    const provider = await this.providerModel.findByIdAndUpdate(
      providerId,
      { isTestProvider },
      { new: true },
    );
    if (!provider) throw ApiException.notFound('Provider not found');

    const synced = await this.serviceListingModel.updateMany(
      { providerId: provider._id },
      { $set: { isTestProvider } },
    );

    this.logger.log(
      `Admin toggled test-provider flag: ${providerId} ${isTestProvider} ${adminId} synced=${synced.modifiedCount}`,
    );
    return this.toSafeResponse(provider);
  }

  async getAdminStats() {
    const [approved, pending, rejected, draft, revisionRequested, pendingRegistrations] =
      await Promise.all([
        this.providerModel.countDocuments({ providerStatus: ProviderStatus.APPROVED }),
        this.providerModel.countDocuments({ providerStatus: ProviderStatus.PENDING }),
        this.providerModel.countDocuments({ providerStatus: ProviderStatus.REJECTED }),
        this.providerModel.countDocuments({ providerStatus: ProviderStatus.DRAFT }),
        this.providerModel.countDocuments({
          providerStatus: ProviderStatus.REVISION_REQUESTED,
        }),
        this.listPendingProviderRegistrations(1, -1),
      ]);
    return {
      total:
        approved + pending + rejected + revisionRequested + pendingRegistrations.total,
      approved,
      pending: pending + pendingRegistrations.total,
      rejected,
      draft,
      revision_requested: revisionRequested,
      email_verification_pending: pendingRegistrations.total,
    };
  }

  async getMyPaymentInfo(providerId: string): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }
    return provider.getMaskedPaymentInfo();
  }

  async getMyPaymentInfoByUserId(userId: string) {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    const paymentInfo = provider.paymentInfo;
    if (
      !paymentInfo ||
      paymentInfo.verificationStatus === PaymentInfoVerificationStatus.NOT_SUBMITTED
    ) {
      return {
        paymentInfo: null,
        verificationStatus: PaymentInfoVerificationStatus.NOT_SUBMITTED,
      };
    }

    return {
      paymentInfo: provider.getSelfPaymentInfo(),
      verificationStatus: paymentInfo.verificationStatus,
    };
  }

  async updateMyPaymentInfo(
    providerId: string,
    dto: Partial<IPaymentInfo>,
    verificationProof?: Express.Multer.File,
  ): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findById(providerId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    await this.assertCanModifyPaymentInfo(provider._id as any);

    if (!dto) {
      throw ApiException.badRequest('Missing payment details');
    }

    const payableTo = dto.payableTo?.trim();
    const bankName = dto.bankName?.trim();
    const branchName = dto.branchName?.trim();
    const accountNumber = dto.accountNumber?.trim();

    const existingProof = provider.paymentInfo?.verificationProof;
    if (!verificationProof && !existingProof) {
      throw ApiException.badRequest('Verification proof is required');
    }

    if (!payableTo || !bankName || !branchName || !accountNumber) {
      throw ApiException.badRequest('All required bank information must be provided');
    }

    let storedProof = existingProof;
    if (verificationProof) {
      if (existingProof?.storedName) {
        await this.files.deleteStoredFile(existingProof.storedName);
      }
      storedProof = (await this.files.storeFileFromMulter(verificationProof)) as any;
    }

    provider.paymentInfo = {
      payableTo,
      bankName,
      branchName,
      accountNumber,
      accountType: dto.accountType || null,
      swiftCode: dto.swiftCode || null,
      verificationProof: storedProof,
      verificationStatus: PaymentInfoVerificationStatus.PENDING,
      verificationRejectionReason: null,
      verificationSubmittedAt: new Date(),
      verifiedByAdminId: null,
      verifiedAt: null,
    };

    provider.markModified('paymentInfo');
    await provider.save();

    return provider.getMaskedPaymentInfo();
  }

  async updateMyPaymentInfoDetails(
    userId: string,
    dto: {
      payableTo: string;
      bankName: string;
      branchName: string;
      accountNumber: string;
      accountType?: BankAccountType | null;
      swiftCode?: string | null;
    },
  ): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    await this.assertCanModifyPaymentInfo(provider._id as any);

    const currentPaymentInfo = provider.paymentInfo;

    let bankDetailsChanged = false;

    if (currentPaymentInfo && currentPaymentInfo.payableTo) {
      const decrypted = provider.getDecryptedPaymentInfo();
      const normalize = (v: string | null | undefined) => (v ?? '').trim() || null;

      const payableToDiff = normalize(dto.payableTo) !== normalize(decrypted.payableTo);
      const bankNameDiff = normalize(dto.bankName) !== normalize(decrypted.bankName);
      const branchNameDiff = normalize(dto.branchName) !== normalize(decrypted.branchName);
      const accountNumberDiff =
        normalize(dto.accountNumber) !== normalize(decrypted.accountNumber);
      const accountTypeDiff = normalize(dto.accountType) !== normalize(decrypted.accountType);
      const swiftCodeDiff = normalize(dto.swiftCode) !== normalize(decrypted.swiftCode);

      bankDetailsChanged =
        payableToDiff ||
        bankNameDiff ||
        branchNameDiff ||
        accountNumberDiff ||
        accountTypeDiff ||
        swiftCodeDiff;

      this.logger.log(
        `[updateMyPaymentInfoDetails] Evaluated bank details diff: ${userId} changed=${bankDetailsChanged}`,
      );
    } else {
      bankDetailsChanged = true;
    }

    if (bankDetailsChanged) {
      if (currentPaymentInfo?.verificationProof?.storedName) {
        try {
          await this.files.deleteStoredFile(
            currentPaymentInfo.verificationProof.storedName,
          );
        } catch (err) {
          this.logger.error(
            'Failed to delete previous verification proof file',
            err as Error,
          );
        }
      }

      provider.paymentInfo = {
        payableTo: dto.payableTo,
        bankName: dto.bankName,
        branchName: dto.branchName,
        accountNumber: dto.accountNumber,
        accountType: dto.accountType || null,
        swiftCode: dto.swiftCode || null,
        verificationProof: null,
        verificationStatus: PaymentInfoVerificationStatus.NOT_SUBMITTED,
        verificationRejectionReason: null,
        verificationSubmittedAt: null,
        verifiedByAdminId: null,
        verifiedAt: null,
      };
    } else {
      provider.paymentInfo = {
        payableTo: dto.payableTo,
        bankName: dto.bankName,
        branchName: dto.branchName,
        accountNumber: dto.accountNumber,
        accountType: dto.accountType || null,
        swiftCode: dto.swiftCode || null,
        verificationProof: currentPaymentInfo?.verificationProof || null,
        verificationStatus:
          currentPaymentInfo?.verificationStatus ||
          PaymentInfoVerificationStatus.NOT_SUBMITTED,
        verificationRejectionReason:
          currentPaymentInfo?.verificationRejectionReason || null,
        verificationSubmittedAt: currentPaymentInfo?.verificationSubmittedAt || null,
        verifiedByAdminId: currentPaymentInfo?.verifiedByAdminId || null,
        verifiedAt: currentPaymentInfo?.verifiedAt || null,
      };
    }

    provider.markModified('paymentInfo');
    await provider.save();

    return provider.getSelfPaymentInfo();
  }

  async uploadVerificationProof(
    userId: string,
    file: Express.Multer.File,
  ): Promise<IPaymentInfo> {
    const provider = await this.providerModel.findByUserId(userId);
    if (!provider) {
      throw ApiException.notFound('Provider not found');
    }

    if (!provider.paymentInfo || !provider.paymentInfo.payableTo) {
      throw ApiException.badRequest(
        'You must save your payment information before uploading a verification document',
      );
    }

    await this.assertCanModifyPaymentInfo(provider._id as any);

    const existingProof = provider.paymentInfo.verificationProof;
    if (existingProof?.storedName) {
      await this.files.deleteStoredFile(existingProof.storedName);
    }

    const storedProof = await this.files.storeFileFromMulter(file);

    provider.paymentInfo.verificationProof = storedProof as any;
    provider.paymentInfo.verificationStatus = PaymentInfoVerificationStatus.PENDING;
    provider.paymentInfo.verificationSubmittedAt = new Date();
    provider.paymentInfo.verifiedByAdminId = null;
    provider.paymentInfo.verifiedAt = null;
    provider.paymentInfo.verificationRejectionReason = null;

    provider.markModified('paymentInfo');
    await provider.save();

    return provider.getSelfPaymentInfo();
  }

  private async assertCanModifyPaymentInfo(
    providerId: string | mongoose.Types.ObjectId,
  ): Promise<void> {
    const activeRequest = await this.payoutRequestModel
      .findOne({
        providerId,
        status: {
          $in: [
            PayoutRequestStatus.REQUESTED,
            PayoutRequestStatus.ON_HOLD,
            PayoutRequestStatus.APPROVED,
            PayoutRequestStatus.PROCESSING,
          ],
        },
      })
      .lean();

    if (activeRequest) {
      throw ApiException.conflict(
        'Your payment information cannot be changed while a payout request is in progress. Please wait until the payout request is completed or rejected.',
      );
    }
  }
}
