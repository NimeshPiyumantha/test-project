/**
 * Ported verbatim from `sago-mente-backend/src/modules/provider/provider.model.ts`.
 * Raw mongoose Schema (see the user schema for why). Preserves the AES-256-GCM
 * pre-save encryption of bank details and the masked/decrypted/self payment-info
 * instance methods. Model name `Provider` → collection `providers` (frozen).
 */
import { Document, Model, Schema, Types } from 'mongoose';
import { encrypt, decrypt, maskString } from '../../../common/crypto/encryption';

export enum IdDocumentType {
  IC = 'IC',
  PASSPORT = 'Passport',
}
export enum PaymentMethod {
  WITHIN_48_HOURS = 'Payment within 48 hours',
  TERM_BY_USER = 'Payment term by user',
  THIRD_PARTY_PAYER = 'Third party payer with payment term',
}
export enum ProviderStatus {
  DRAFT = 'draft',
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  REVISION_REQUESTED = 'revision_requested',
}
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
}
export enum BankAccountType {
  SAVINGS = 'savings',
  CURRENT = 'current',
}
export enum PaymentInfoVerificationStatus {
  NOT_SUBMITTED = 'not_submitted',
  PENDING = 'pending',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
}

export interface IContact {
  countryCode: string | null;
  number: string | null;
}
export interface IIdentity {
  documentType: IdDocumentType | null;
  documentNumber: string | null;
}
export interface IOrganisation {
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
export interface IQualification {
  name: string | null;
  yearAwarded: string | null;
}
export interface IIndustryExperience {
  industry: string;
  yearsOfExperience: number | null;
}
export interface IUploadedFile {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}
export interface IPaymentInfo {
  payableTo: string | null;
  bankName: string | null;
  branchName: string | null;
  accountNumber: string | null;
  accountType?: BankAccountType | null;
  swiftCode?: string | null;
  verificationProof?: IUploadedFile | null;
  verificationStatus: PaymentInfoVerificationStatus;
  verificationRejectionReason?: string | null;
  verificationSubmittedAt?: Date | null;
  verifiedByAdminId?: Types.ObjectId | null;
  verifiedAt?: Date | null;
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

export interface IProvider {
  userId: string;
  membershipNo: string | null;
  subscriptionPlanSlug: string | null;
  isTestProvider: boolean;
  providerStatus: ProviderStatus;
  rejectionReason: string | null;
  revisionFeedback: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  industry: string | null;
  industries: string[];
  serviceCategories: string[];
  isProviderOrg: boolean;
  organisation: IOrganisation | null;
  personalEmail: string | null;
  personalEmailVerification?: IPersonalEmailVerification | null;
  salutation: Salutation | null;
  firstName: string;
  lastName: string;
  email: string;
  sstRegistrationNo: string | null;
  nationality: string | null;
  nationalityOther: string | null;
  identity: IIdentity;
  contact: IContact;
  gender: Gender | null;
  serviceLanguages: string[];
  highestAcademicQual: IQualification;
  professionalQual: IQualification;
  yearsOfCareerExperience: number | null;
  industryExperiences: IIndustryExperience[];
  professionalSummary: string | null;
  subCategory: string | null;
  location: 'local' | 'international' | 'both' | null;
  serviceCountry: string | null;
  introducerEmail: string | null;
  referralCode: string | null;
  paymentMethod: PaymentMethod | null;
  optOutPremiumAutoUpgrade: boolean;
  documents: IUploadedFile[];
  cv: IUploadedFile | null;
  profilePhoto: IUploadedFile | null;
  video: IUploadedFile | null;
  orgRegistrationDocument: IUploadedFile | null;
  paymentInfo: IPaymentInfo;
  agreedToTerms: boolean;
  agreedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IProviderMethods {
  readonly fullName: string;
  getMaskedPaymentInfo(): IPaymentInfo;
  getDecryptedPaymentInfo(): IPaymentInfo;
  getSelfPaymentInfo(): IPaymentInfo;
}

export type ProviderDocument = IProvider & IProviderMethods & Document;

export interface ProviderModel
  extends Model<IProvider, object, IProviderMethods> {
  findByUserId(userId: string): Promise<ProviderDocument | null>;
}

const contactSchema = new Schema<IContact>(
  {
    countryCode: { type: String, trim: true, default: null },
    number: { type: String, trim: true, default: null },
  },
  { _id: false },
);
const identitySchema = new Schema<IIdentity>(
  {
    documentType: { type: String, enum: Object.values(IdDocumentType), default: null },
    documentNumber: { type: String, trim: true, default: null },
  },
  { _id: false },
);
const organisationSchema = new Schema<IOrganisation>(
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
const qualificationSchema = new Schema<IQualification>(
  {
    name: { type: String, trim: true, default: null },
    yearAwarded: { type: String, trim: true, default: null },
  },
  { _id: false },
);
export const uploadedFileSchema = new Schema<IUploadedFile>(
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
const industryExperienceSchema = new Schema<IIndustryExperience>(
  {
    industry: { type: String, trim: true, required: true },
    yearsOfExperience: { type: Number, min: 0, default: null },
  },
  { _id: false },
);
const paymentInfoSchema = new Schema<IPaymentInfo>(
  {
    payableTo: { type: String, trim: true, default: null },
    bankName: { type: String, trim: true, default: null },
    branchName: { type: String, trim: true, default: null },
    accountNumber: { type: String, trim: true, default: null },
    accountType: { type: String, enum: Object.values(BankAccountType), default: null },
    swiftCode: { type: String, trim: true, default: null },
    verificationProof: { type: uploadedFileSchema, default: null },
    verificationStatus: {
      type: String,
      enum: Object.values(PaymentInfoVerificationStatus),
      default: PaymentInfoVerificationStatus.NOT_SUBMITTED,
    },
    verificationRejectionReason: { type: String, trim: true, default: null },
    verificationSubmittedAt: { type: Date, default: null },
    verifiedByAdminId: { type: Schema.Types.ObjectId, default: null },
    verifiedAt: { type: Date, default: null },
  },
  { _id: false },
);

const providerSchema = new Schema<IProvider, ProviderModel, IProviderMethods>(
  {
    userId: { type: String, required: [true, 'User ID is required'], unique: true },
    membershipNo: { type: String, trim: true, default: null },
    subscriptionPlanSlug: { type: String, trim: true, default: null },
    isTestProvider: { type: Boolean, default: false, index: true },
    providerStatus: {
      type: String,
      enum: Object.values(ProviderStatus),
      default: ProviderStatus.PENDING,
    },
    rejectionReason: { type: String, trim: true, default: null },
    revisionFeedback: { type: String, trim: true, default: null, maxlength: 2000 },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
    industry: { type: String, trim: true, default: null },
    industries: { type: [String], default: [] },
    serviceCategories: {
      type: [String],
      required: [true, 'At least one service category is required'],
      validate: {
        validator: (v: string[]) => v.length > 0,
        message: 'At least one service category must be selected',
      },
    },
    isProviderOrg: { type: Boolean, default: false },
    organisation: { type: organisationSchema, default: null },
    personalEmail: { type: String, trim: true, lowercase: true, default: null },
    personalEmailVerification: {
      type: personalEmailVerificationSchema,
      default: null,
    },
    salutation: { type: String, enum: Object.values(Salutation), default: null },
    firstName: { type: String, required: [true, 'First name is required'], trim: true },
    lastName: { type: String, required: [true, 'Last name is required'], trim: true },
    email: {
      type: String,
      required: [true, 'Email is required'],
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    sstRegistrationNo: { type: String, trim: true, default: null },
    nationality: { type: String, trim: true, default: null },
    nationalityOther: { type: String, trim: true, default: null },
    identity: { type: identitySchema, default: () => ({}) },
    contact: { type: contactSchema, default: () => ({}) },
    gender: { type: String, enum: Object.values(Gender), default: null },
    serviceLanguages: { type: [String], default: [] },
    highestAcademicQual: { type: qualificationSchema, default: () => ({}) },
    professionalQual: { type: qualificationSchema, default: () => ({}) },
    yearsOfCareerExperience: { type: Number, min: 0, default: null },
    industryExperiences: { type: [industryExperienceSchema], default: [] },
    professionalSummary: { type: String, trim: true, default: null },
    subCategory: { type: String, trim: true, default: null },
    location: {
      type: String,
      enum: ['local', 'international', 'both', null],
      default: null,
    },
    serviceCountry: { type: String, trim: true, default: null },
    introducerEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid introducer email'],
    },
    referralCode: { type: String, uppercase: true, trim: true, default: null },
    paymentMethod: { type: String, enum: Object.values(PaymentMethod), default: null },
    optOutPremiumAutoUpgrade: { type: Boolean, default: false },
    documents: { type: [uploadedFileSchema], default: [] },
    cv: { type: uploadedFileSchema, default: null },
    profilePhoto: { type: uploadedFileSchema, default: null },
    video: { type: uploadedFileSchema, default: null },
    orgRegistrationDocument: { type: uploadedFileSchema, default: null },
    paymentInfo: { type: paymentInfoSchema, default: () => ({}) },
    agreedToTerms: {
      type: Boolean,
      required: [true, 'You must agree to the Terms of Service'],
      default: false,
    },
    agreedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

providerSchema.index(
  { membershipNo: 1 },
  { unique: true, partialFilterExpression: { membershipNo: { $type: 'string' } } },
);
providerSchema.index({ providerStatus: 1 });
providerSchema.index({ serviceCategories: 1 });
providerSchema.index({ 'organisation.registrationNo': 1 }, { sparse: true });
providerSchema.index({ 'organisation.email': 1 }, { sparse: true });
providerSchema.index({ introducerEmail: 1 }, { sparse: true });

providerSchema
  .virtual('fullName')
  .get(function (this: ProviderDocument): string {
    const prefix = this.salutation ? `${this.salutation} ` : '';
    return `${prefix}${this.firstName} ${this.lastName}`;
  });

function isEncrypted(val: string): boolean {
  return val.length > 44 && /^[A-Za-z0-9+/=]+$/.test(val);
}

providerSchema.pre<ProviderDocument>('save', function (next) {
  if (this.isModified('agreedToTerms') && this.agreedToTerms) {
    this.agreedAt = new Date();
  }
  if (this.isModified('paymentInfo') && this.paymentInfo) {
    if (this.paymentInfo.accountNumber && !isEncrypted(this.paymentInfo.accountNumber)) {
      this.paymentInfo.accountNumber = encrypt(this.paymentInfo.accountNumber);
    }
    if (this.paymentInfo.swiftCode && !isEncrypted(this.paymentInfo.swiftCode)) {
      this.paymentInfo.swiftCode = encrypt(this.paymentInfo.swiftCode);
    }
  }
  next();
});

function decryptSafe(value: string | null | undefined): string | null {
  try {
    return value ? decrypt(value) : null;
  } catch {
    return value ?? null;
  }
}

providerSchema.methods.getMaskedPaymentInfo = function (
  this: ProviderDocument,
): IPaymentInfo {
  const info = this.paymentInfo;
  if (!info) return info;
  return {
    payableTo: info.payableTo,
    bankName: info.bankName,
    branchName: info.branchName || null,
    accountNumber: maskString(decryptSafe(info.accountNumber), 4),
    accountType: info.accountType || null,
    swiftCode: maskString(decryptSafe(info.swiftCode), 3),
    verificationProof: info.verificationProof || null,
    verificationStatus:
      info.verificationStatus || PaymentInfoVerificationStatus.NOT_SUBMITTED,
    verificationRejectionReason: info.verificationRejectionReason || null,
    verificationSubmittedAt: info.verificationSubmittedAt || null,
    verifiedByAdminId: info.verifiedByAdminId || null,
    verifiedAt: info.verifiedAt || null,
  };
};

providerSchema.methods.getDecryptedPaymentInfo = function (
  this: ProviderDocument,
): IPaymentInfo {
  const info = this.paymentInfo;
  if (!info) return info;
  return {
    payableTo: info.payableTo,
    bankName: info.bankName,
    branchName: info.branchName || null,
    accountNumber: decryptSafe(info.accountNumber),
    accountType: info.accountType || null,
    swiftCode: decryptSafe(info.swiftCode),
    verificationProof: info.verificationProof || null,
    verificationStatus:
      info.verificationStatus || PaymentInfoVerificationStatus.NOT_SUBMITTED,
    verificationRejectionReason: info.verificationRejectionReason || null,
    verificationSubmittedAt: info.verificationSubmittedAt || null,
    verifiedByAdminId: info.verifiedByAdminId || null,
    verifiedAt: info.verifiedAt || null,
  };
};

providerSchema.methods.getSelfPaymentInfo = function (
  this: ProviderDocument,
): IPaymentInfo {
  return this.getMaskedPaymentInfo();
};

providerSchema.statics.findByUserId = function (
  userId: string,
): Promise<ProviderDocument | null> {
  return this.findOne({ userId });
};

export const PROVIDER_MODEL = 'Provider';
export const ProviderSchema = providerSchema;
