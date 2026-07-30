/**
 * Ported from `sago-mente-backend/src/modules/user/user-draft.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the sub-schemas,
 * `select:false` code-hash field, the `Mixed` personalEmailVerification and the
 * `findByUserId` static are preserved byte-for-byte. Registered with
 * @nestjs/mongoose via `MongooseModule.forFeature`. Model name →
 * collection `useronboardingdrafts` (frozen).
 */
import { Document, Model, Schema } from 'mongoose';
import { Gender, Salutation, type IProfilePhoto } from './user-profile.schema';
import type { PersonalEmailVerificationState } from '../application/personal-email-verification';

interface IContactDraft {
  countryCode: string | null;
  number: string | null;
}

interface IAddressDraft {
  line1: string | null;
  line2: string | null;
  line3: string | null;
  postalCode: string | null;
}

interface IOrganisationDraft {
  name: string | null;
  contactNumber: string | null;
  address: IAddressDraft;
  registrationNo: string | null;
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

type IProfilePhotoDraft = IProfilePhoto;

export interface IUserOnboardingDraft {
  userId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  salutation: Salutation | null;
  gender: Gender | null;
  nationality: string | null;
  industry: string | null;
  contact: IContactDraft;
  designation: string | null;
  isOrganisation: boolean;
  organisation: IOrganisationDraft | null;
  personalEmail: string | null;
  personalEmailVerification?: PersonalEmailVerificationState | null;
  introducerEmail: string | null;
  agreedToTerms: boolean;
  profilePhotoName: string | null;
  profilePhoto: IProfilePhotoDraft | null;
  orgRegistrationDocument: IProfilePhotoDraft | null;
  createdAt: Date;
  updatedAt: Date;
}

export type UserOnboardingDraftDocument = IUserOnboardingDraft & Document;

export interface UserOnboardingDraftModel extends Model<IUserOnboardingDraft> {
  findByUserId(userId: string): Promise<UserOnboardingDraftDocument | null>;
}

const addressDraftSchema = new Schema<IAddressDraft>(
  {
    line1: { type: String, trim: true, default: null },
    line2: { type: String, trim: true, default: null },
    line3: { type: String, trim: true, default: null },
    postalCode: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const organisationDraftSchema = new Schema<IOrganisationDraft>(
  {
    name: { type: String, trim: true, default: null },
    contactNumber: { type: String, trim: true, default: null },
    address: { type: addressDraftSchema, default: () => ({}) },
    registrationNo: { type: String, trim: true, default: null },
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

const contactDraftSchema = new Schema<IContactDraft>(
  {
    countryCode: { type: String, trim: true, default: null },
    number: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const profilePhotoDraftSchema = new Schema<IProfilePhotoDraft>(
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

const userOnboardingDraftSchema = new Schema<IUserOnboardingDraft, UserOnboardingDraftModel>(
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
    salutation: {
      type: String,
      enum: Object.values(Salutation),
      default: null,
    },
    gender: {
      type: String,
      enum: Object.values(Gender),
      default: null,
    },
    nationality: { type: String, trim: true, default: null },
    industry: { type: String, trim: true, default: null },
    contact: { type: contactDraftSchema, default: () => ({}) },
    designation: { type: String, trim: true, default: null },
    isOrganisation: { type: Boolean, default: false },
    organisation: { type: organisationDraftSchema, default: null },
    personalEmail: { type: String, trim: true, lowercase: true, default: null },
    personalEmailVerification: { type: Schema.Types.Mixed, default: null },
    introducerEmail: { type: String, trim: true, lowercase: true, default: null },
    agreedToTerms: { type: Boolean, default: false },
    profilePhotoName: { type: String, trim: true, default: null },
    profilePhoto: { type: profilePhotoDraftSchema, default: null },
    orgRegistrationDocument: { type: profilePhotoDraftSchema, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

userOnboardingDraftSchema.statics.findByUserId = function (
  userId: string,
): Promise<UserOnboardingDraftDocument | null> {
  return this.findOne({ userId });
};

export const USER_ONBOARDING_DRAFT_MODEL = 'UserOnboardingDraft';
export const UserOnboardingDraftSchema = userOnboardingDraftSchema;
