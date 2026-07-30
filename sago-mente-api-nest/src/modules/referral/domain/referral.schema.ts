/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/referral.model.ts`.
 * Kept as a RAW mongoose Schema (see the user schema for why): the conditional
 * `required` function, the compound indexes and the partial/unique indexes are
 * preserved byte-for-byte. Registered with @nestjs/mongoose via
 * `MongooseModule.forFeature([{ name: REFERRAL_MODEL, schema: ReferralSchema }])`.
 * Model name `Referral` → collection `referrals` (frozen).
 */
import mongoose, { Document, Model, Schema } from 'mongoose';

export enum ReferralStatus {
  LINKED = 'linked',
  REWARD_PROCESSING = 'reward_processing',
  PENDING_RETRY = 'pending_retry',
  QUALIFIED_NO_REWARD = 'qualified_no_reward',
  REWARDED = 'rewarded',
}

export type ReferralAccountType = 'user' | 'provider';

/** Referrers can also be a standalone team/campaign code with no login account. */
export type ReferralReferrerType = 'user' | 'provider' | 'team';

export type ReferralLinkSource = 'email' | 'code';

export interface IReferral {
  /** Owner account of the referrer; null for standalone team/campaign codes. */
  referrerUserId: string | null;
  referrerAccountType: ReferralReferrerType;
  referredUserId: string;
  referredAccountType: ReferralAccountType;
  status: ReferralStatus;
  /** How the referral was attributed: an introducer email or a referral code/link. */
  linkSource: ReferralLinkSource;
  /** The referral code used (when linkSource === "code"); null for email links. */
  referralCode: string | null;
  referralCodeId: mongoose.Types.ObjectId | null;
  idempotencyKey: string;
  qualificationSource: string | null;
  qualifiedAt: Date | null;
  rewardedAt: Date | null;
  awardedPoints: number | null;
  finalizedReason: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ReferralDocument = IReferral & Document;

export interface ReferralModel extends Model<IReferral> {}

const referralSchema = new Schema<IReferral, ReferralModel>(
  {
    referrerUserId: {
      type: String,
      // Required for account-owned referrals; null for standalone team codes.
      required: function (this: IReferral) {
        return this.referrerAccountType !== 'team';
      },
      default: null,
      trim: true,
      index: true,
    },
    referrerAccountType: {
      type: String,
      enum: ['user', 'provider', 'team'],
      required: true,
    },
    referredUserId: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    referredAccountType: {
      type: String,
      enum: ['user', 'provider'],
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(ReferralStatus),
      default: ReferralStatus.LINKED,
      required: true,
    },
    linkSource: {
      type: String,
      enum: ['email', 'code'],
      default: 'email',
      required: true,
    },
    referralCode: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
    },
    referralCodeId: {
      type: Schema.Types.ObjectId,
      ref: 'ReferralCode',
      default: null,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    qualificationSource: {
      type: String,
      trim: true,
      default: null,
    },
    qualifiedAt: {
      type: Date,
      default: null,
    },
    rewardedAt: {
      type: Date,
      default: null,
    },
    awardedPoints: {
      type: Number,
      default: null,
      min: 0,
    },
    finalizedReason: {
      type: String,
      trim: true,
      default: null,
    },
    lastError: {
      type: String,
      trim: true,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

referralSchema.index({ referrerUserId: 1, createdAt: -1 });
referralSchema.index({ referredUserId: 1, status: 1 });
referralSchema.index({ referralCode: 1, status: 1 });
referralSchema.index({ referralCodeId: 1, createdAt: -1 });

export const REFERRAL_MODEL = 'Referral';
export const ReferralSchema = referralSchema;
