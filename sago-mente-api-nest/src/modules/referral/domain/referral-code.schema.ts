/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/referral-code.model.ts`.
 * Raw mongoose Schema; the embedded rewardOverride sub-schema, the denormalized
 * counters and the partial-unique `ownerUserId` index are preserved byte-for-byte.
 * Registered via `MongooseModule.forFeature`. Model name `ReferralCode` →
 * collection `referral_codes` (explicit, frozen).
 */
import mongoose, { Document, Model, Schema } from 'mongoose';

export enum ReferralCodeOwnerType {
  USER = 'user',
  PROVIDER = 'provider',
  TEAM = 'team',
}

export enum ReferralCodeStatus {
  ACTIVE = 'active',
  DISABLED = 'disabled',
}

/**
 * Optional per-code reward override. When present, it takes precedence over the
 * global referralConfig for referrals attributed to this code. Use it for
 * campaign/team codes that pay out differently from the default user/provider
 * rules. A `null` field means "fall back to the global config".
 */
export interface IReferralRewardOverride {
  points: number | null;
  giftRewardName: string | null;
}

export interface IReferralCode {
  code: string;
  ownerType: ReferralCodeOwnerType;
  /** Better Auth user id of the owner; null for standalone team/campaign codes. */
  ownerUserId: string | null;
  /** For `ownerType="team"` codes: the MarketingMember that owns this code and
   *  earns COMMISSION on its referrals. Null for legacy anonymous team codes. */
  marketingMemberId: mongoose.Types.ObjectId | null;
  /** Human-friendly label — campaign name, team member name, partner, etc. */
  label: string | null;
  /** Optional grouping key so several codes can roll up into one campaign. */
  campaignId: string | null;
  rewardOverride: IReferralRewardOverride | null;
  status: ReferralCodeStatus;
  // Denormalized counters, incremented atomically; recomputable from Referral.
  clicks: number;
  signups: number;
  qualified: number;
  rewarded: number;
  /** Admin id that created the code (set for team/campaign codes). */
  createdBy: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ReferralCodeDocument = IReferralCode & Document;

export interface ReferralCodeModel extends Model<IReferralCode> {}

const rewardOverrideSchema = new Schema<IReferralRewardOverride>(
  {
    points: { type: Number, default: null, min: 0 },
    giftRewardName: { type: String, default: null, trim: true },
  },
  { _id: false },
);

const referralCodeSchema = new Schema<IReferralCode, ReferralCodeModel>(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    ownerType: {
      type: String,
      enum: Object.values(ReferralCodeOwnerType),
      required: true,
      index: true,
    },
    ownerUserId: {
      type: String,
      default: null,
      trim: true,
    },
    marketingMemberId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingMember',
      default: null,
      index: true,
    },
    label: {
      type: String,
      default: null,
      trim: true,
    },
    campaignId: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    rewardOverride: {
      type: rewardOverrideSchema,
      default: null,
    },
    status: {
      type: String,
      enum: Object.values(ReferralCodeStatus),
      default: ReferralCodeStatus.ACTIVE,
      required: true,
      index: true,
    },
    clicks: { type: Number, default: 0, min: 0 },
    signups: { type: Number, default: 0, min: 0 },
    qualified: { type: Number, default: 0, min: 0 },
    rewarded: { type: Number, default: 0, min: 0 },
    createdBy: {
      type: String,
      default: null,
      trim: true,
    },
    notes: {
      type: String,
      default: null,
      trim: true,
    },
  },
  {
    collection: 'referral_codes',
    timestamps: true,
  },
);

// One self-serve code per account; team/campaign codes (ownerUserId === null) are exempt.
referralCodeSchema.index(
  { ownerUserId: 1 },
  {
    unique: true,
    partialFilterExpression: { ownerUserId: { $type: 'string' } },
  },
);

export const REFERRAL_CODE_MODEL = 'ReferralCode';
export const ReferralCodeSchema = referralCodeSchema;
