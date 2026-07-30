/**
 * Ported verbatim from `sago-mente-backend/src/modules/user/user.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop decorators) so the sub-schemas,
 * `select:false` fields, partial/sparse indexes, the `fullName` virtual, the
 * `agreedAt` pre-save hook and the `findByUserId` static are preserved byte-for-byte.
 * Registered with @nestjs/mongoose via `MongooseModule.forFeature([{ name:
 * 'UserProfile', schema: UserProfileSchema }])`. Model name → collection
 * `userprofiles` (frozen).
 */
import { Document, Model, Schema } from 'mongoose';

export enum Salutation {
  MR = 'Mr',
  MRS = 'Mrs',
  MS = 'Ms',
  MISS = 'Miss',
  DR = 'Dr',
  PROF = 'Prof',
}

export enum Gender {
  MALE = 'Male',
  FEMALE = 'Female',
  NON_BINARY = 'Non-binary',
  PREFER_NOT_TO_SAY = 'Prefer not to say',
}

export interface IContact {
  countryCode: string | null;
  number: string | null;
}

export interface IAddress {
  line1: string | null;
  line2: string | null;
  line3: string | null;
  postalCode: string | null;
}

export interface IOrganisation {
  name: string | null;
  contactNumber: string | null;
  address: IAddress;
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

export interface IPersonalEmailVerification {
  email?: string | null;
  verified?: boolean;
  verifiedAt?: Date | null;
  status?: 'not_required' | 'pending' | 'verified';
  codeHash?: string | null;
  codeExpiresAt?: Date | null;
  codeSentAt?: Date | null;
  attemptCount?: number;
  lastAttemptAt?: Date | null;
}

export interface IProfilePhoto {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}

export enum AccountStatus {
  ACTIVE = 'active',
  DISABLED = 'disabled',
  PENDING_DELETION = 'pending_deletion',
}

export enum UserReviewStatus {
  NOT_REQUIRED = 'not_required',
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export interface IUserProfile {
  userId: string;
  membershipNo: string | null;
  subscriptionPlanSlug: string | null;
  firstName: string;
  lastName: string;
  salutation: Salutation | null;
  gender: Gender | null;
  email: string;
  nationality: string | null;
  nationalityOther: string | null;
  contact: IContact;
  designation: string | null;
  isOrganisation: boolean;
  organisation: IOrganisation | null;
  industry: string | null;
  personalEmail: string | null;
  personalEmailVerification?: IPersonalEmailVerification | null;
  profilePhoto: IProfilePhoto | null;
  orgRegistrationDocument: IProfilePhoto | null;
  introducerEmail: string | null;
  isTestUser: boolean;
  reviewStatus: UserReviewStatus;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  accountStatus: AccountStatus;
  disabledAt: Date | null;
  disableReason: string | null;
  scheduledDeletionAt: Date | null;
  agreedToTerms: boolean;
  agreedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IUserProfileMethods {
  readonly fullName: string;
}

export type UserProfileDocument = IUserProfile & IUserProfileMethods & Document;

export interface UserProfileModel
  extends Model<IUserProfile, object, IUserProfileMethods> {
  findByUserId(userId: string): Promise<UserProfileDocument | null>;
}

const addressSchema = new Schema<IAddress>(
  {
    line1: { type: String, trim: true, default: null },
    line2: { type: String, trim: true, default: null },
    line3: { type: String, trim: true, default: null },
    postalCode: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const organisationSchema = new Schema<IOrganisation>(
  {
    name: { type: String, trim: true, default: null },
    contactNumber: { type: String, trim: true, default: null },
    address: { type: addressSchema, default: () => ({}) },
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

const personalEmailVerificationSchema = new Schema<IPersonalEmailVerification>(
  {
    email: { type: String, trim: true, lowercase: true, default: null },
    verified: { type: Boolean, default: false },
    verifiedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['not_required', 'pending', 'verified'],
      default: 'not_required',
    },
    codeHash: { type: String, default: null, select: false },
    codeExpiresAt: { type: Date, default: null },
    codeSentAt: { type: Date, default: null },
    attemptCount: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
  },
  { _id: false },
);

const contactSchema = new Schema<IContact>(
  {
    countryCode: { type: String, trim: true, default: null },
    number: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const profilePhotoSchema = new Schema<IProfilePhoto>(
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

const userProfileSchema = new Schema<
  IUserProfile,
  UserProfileModel,
  IUserProfileMethods
>(
  {
    userId: { type: String, required: [true, 'User ID is required'], unique: true },
    membershipNo: { type: String, trim: true, default: null },
    subscriptionPlanSlug: { type: String, trim: true, default: null },
    firstName: { type: String, required: [true, 'First name is required'], trim: true },
    lastName: { type: String, required: [true, 'Last name is required'], trim: true },
    salutation: { type: String, enum: Object.values(Salutation), default: null },
    gender: { type: String, enum: Object.values(Gender), default: null },
    email: {
      type: String,
      required: [true, 'Email is required'],
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    nationality: { type: String, trim: true, default: null },
    nationalityOther: { type: String, trim: true, default: null },
    contact: { type: contactSchema, default: () => ({}) },
    designation: { type: String, trim: true, default: null },
    isOrganisation: { type: Boolean, default: false },
    organisation: { type: organisationSchema, default: null },
    industry: { type: String, trim: true, default: null },
    personalEmail: { type: String, trim: true, lowercase: true, default: null },
    personalEmailVerification: {
      type: personalEmailVerificationSchema,
      default: null,
    },
    profilePhoto: { type: profilePhotoSchema, default: null },
    orgRegistrationDocument: { type: profilePhotoSchema, default: null },
    isTestUser: { type: Boolean, default: false, index: true },
    reviewStatus: {
      type: String,
      enum: Object.values(UserReviewStatus),
      default: UserReviewStatus.NOT_REQUIRED,
      index: true,
    },
    rejectionReason: { type: String, trim: true, default: null },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
    accountStatus: {
      type: String,
      enum: Object.values(AccountStatus),
      default: AccountStatus.ACTIVE,
    },
    disabledAt: { type: Date, default: null },
    disableReason: { type: String, trim: true, default: null },
    scheduledDeletionAt: { type: Date, default: null },
    introducerEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid introducer email'],
    },
    agreedToTerms: {
      type: Boolean,
      required: [true, 'You must agree to the Terms of Service'],
      default: false,
    },
    agreedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

userProfileSchema.index(
  { membershipNo: 1 },
  { unique: true, partialFilterExpression: { membershipNo: { $type: 'string' } } },
);
userProfileSchema.index({ 'organisation.registrationNo': 1 }, { sparse: true });
userProfileSchema.index({ 'organisation.email': 1 }, { sparse: true });
userProfileSchema.index({ introducerEmail: 1 }, { sparse: true });
userProfileSchema.index(
  { accountStatus: 1, scheduledDeletionAt: 1 },
  { sparse: true },
);
userProfileSchema.index(
  { 'contact.countryCode': 1, 'contact.number': 1 },
  {
    unique: true,
    partialFilterExpression: {
      'contact.countryCode': { $type: 'string' },
      'contact.number': { $type: 'string' },
    },
    name: 'contact_phone_unique',
  },
);

userProfileSchema
  .virtual('fullName')
  .get(function (this: UserProfileDocument): string {
    const prefix = this.salutation ? `${this.salutation} ` : '';
    return `${prefix}${this.firstName} ${this.lastName}`;
  });

userProfileSchema.pre<UserProfileDocument>('save', function (next) {
  if (this.isModified('agreedToTerms') && this.agreedToTerms) {
    this.agreedAt = new Date();
  }
  next();
});

userProfileSchema.statics.findByUserId = function (
  userId: string,
): Promise<UserProfileDocument | null> {
  return this.findOne({ userId });
};

export const USER_PROFILE_MODEL = 'UserProfile';
export const UserProfileSchema = userProfileSchema;
