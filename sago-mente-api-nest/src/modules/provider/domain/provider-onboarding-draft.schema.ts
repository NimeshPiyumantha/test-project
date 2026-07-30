/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/provider/provider-onboarding-draft.model.ts`.
 * Raw mongoose Schema (matches provider.schema.ts style). Model name
 * `ProviderOnboardingDraft` → collection `provideronboardingdrafts` (frozen).
 * The `findByUserId` static is preserved so the service can call it on the
 * injected model exactly as the backend did.
 */
import { Document, Model, Schema } from 'mongoose';
import { Gender, type IUploadedFile } from './provider.schema';
import type { PersonalEmailVerificationState } from '../application/lib/personal-email-verification';

interface IContactDraft {
  countryCode: string | null;
  number: string | null;
}

interface IOrganisationDraft {
  name: string | null;
  registrationNo: string | null;
  addressLine: string | null;
  postalCode: string | null;
  countryCode: string | null;
  contactNumber: string | null;
  email?: string | null;
  emailDomain?: string | null;
  emailVerified?: boolean;
  emailVerifiedAt?: Date | null;
  emailVerificationStatus?: 'not_required' | 'pending' | 'email_verified';
  emailVerificationCodeHash?: string | null;
  emailVerificationCodeExpiresAt?: Date | null;
  emailVerificationCodeSentAt?: Date | null;
  emailVerificationAttemptCount?: number;
  emailVerificationLastAttemptAt?: Date | null;
  detailsLockedAt?: Date | null;
}

export interface IProviderOnboardingDraft {
  userId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  contact: IContactDraft;
  gender: Gender | null;
  nationality: string | null;
  industry: string | null;
  industries: string[];
  serviceCategories: string[];
  serviceLanguages: string[];
  location: 'local' | 'international' | 'both' | null;
  serviceCountry: string | null;
  highestAcademicQual: string | null;
  professionalQual: string | null;
  yearsOfCareerExperience: number | null;
  industryExperiences: Array<{
    industry: string;
    yearsOfExperience: number | null;
  }>;
  professionalSummary: string | null;
  isProviderOrg: boolean;
  organisation: IOrganisationDraft | null;
  personalEmail: string | null;
  personalEmailVerification?: PersonalEmailVerificationState | null;
  introducerEmail: string | null;
  referralCode: string | null;
  agreedToTerms: boolean;
  profilePhotoName: string | null;
  cvName: string | null;
  certificateNames: string[];
  profilePhoto: IUploadedFile | null;
  cv: IUploadedFile | null;
  certificates: IUploadedFile[];
  orgRegistrationDocument: IUploadedFile | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ProviderOnboardingDraftDocument = IProviderOnboardingDraft & Document;

export interface ProviderOnboardingDraftModel
  extends Model<IProviderOnboardingDraft> {
  findByUserId(userId: string): Promise<ProviderOnboardingDraftDocument | null>;
}

const contactDraftSchema = new Schema<IContactDraft>(
  {
    countryCode: { type: String, trim: true, default: null },
    number: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const organisationDraftSchema = new Schema<IOrganisationDraft>(
  {
    name: { type: String, trim: true, default: null },
    registrationNo: { type: String, trim: true, default: null },
    addressLine: { type: String, trim: true, default: null },
    postalCode: { type: String, trim: true, default: null },
    countryCode: { type: String, trim: true, default: null },
    contactNumber: { type: String, trim: true, default: null },
    email: { type: String, trim: true, lowercase: true, default: null },
    emailDomain: { type: String, trim: true, lowercase: true, default: null },
    emailVerified: { type: Boolean, default: false },
    emailVerifiedAt: { type: Date, default: null },
    emailVerificationStatus: {
      type: String,
      enum: ['not_required', 'pending', 'email_verified'],
      default: 'not_required',
    },
    emailVerificationCodeHash: { type: String, default: null, select: false },
    emailVerificationCodeExpiresAt: { type: Date, default: null },
    emailVerificationCodeSentAt: { type: Date, default: null },
    emailVerificationAttemptCount: { type: Number, default: 0 },
    emailVerificationLastAttemptAt: { type: Date, default: null },
    detailsLockedAt: { type: Date, default: null },
  },
  { _id: false },
);

const uploadedFileDraftSchema = new Schema<IUploadedFile>(
  {
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    url: { type: String, required: true },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const industryExperienceDraftSchema = new Schema(
  {
    industry: { type: String, trim: true, required: true },
    yearsOfExperience: { type: Number, min: 0, default: null },
  },
  { _id: false },
);

const providerOnboardingDraftSchema = new Schema<
  IProviderOnboardingDraft,
  ProviderOnboardingDraftModel
>(
  {
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      unique: true,
      index: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      lowercase: true,
      trim: true,
    },
    firstName: { type: String, trim: true, default: null },
    lastName: { type: String, trim: true, default: null },
    contact: { type: contactDraftSchema, default: () => ({}) },
    gender: {
      type: String,
      enum: Object.values(Gender),
      default: null,
    },
    nationality: { type: String, trim: true, default: null },
    industry: { type: String, trim: true, default: null },
    industries: { type: [String], default: [] },
    serviceCategories: { type: [String], default: [] },
    serviceLanguages: { type: [String], default: [] },
    location: {
      type: String,
      enum: ['local', 'international', 'both'],
      default: null,
    },
    serviceCountry: { type: String, trim: true, default: null },
    highestAcademicQual: { type: String, trim: true, default: null },
    professionalQual: { type: String, trim: true, default: null },
    yearsOfCareerExperience: { type: Number, default: null },
    industryExperiences: { type: [industryExperienceDraftSchema], default: [] },
    professionalSummary: { type: String, trim: true, default: null },
    isProviderOrg: { type: Boolean, default: false },
    organisation: { type: organisationDraftSchema, default: null },
    personalEmail: { type: String, trim: true, lowercase: true, default: null },
    personalEmailVerification: { type: Schema.Types.Mixed, default: null },
    introducerEmail: { type: String, trim: true, lowercase: true, default: null },
    referralCode: { type: String, trim: true, uppercase: true, default: null },
    agreedToTerms: { type: Boolean, default: false },
    profilePhotoName: { type: String, trim: true, default: null },
    cvName: { type: String, trim: true, default: null },
    certificateNames: { type: [String], default: [] },
    profilePhoto: { type: uploadedFileDraftSchema, default: null },
    cv: { type: uploadedFileDraftSchema, default: null },
    certificates: { type: [uploadedFileDraftSchema], default: [] },
    orgRegistrationDocument: { type: uploadedFileDraftSchema, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

providerOnboardingDraftSchema.statics.findByUserId = function (
  userId: string,
): Promise<ProviderOnboardingDraftDocument | null> {
  return this.findOne({ userId });
};

export const PROVIDER_ONBOARDING_DRAFT_MODEL = 'ProviderOnboardingDraft';
export const ProviderOnboardingDraftSchema = providerOnboardingDraftSchema;
