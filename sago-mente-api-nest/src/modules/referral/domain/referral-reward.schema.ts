/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/referral-reward.model.ts`.
 * Raw mongoose Schema. Registered via `MongooseModule.forFeature`. Model name
 * `ReferralReward` → collection `referral_rewards` (explicit, frozen). The
 * `ReferralCodeOwnerType` enum is imported from the sibling referral-code schema.
 */
import mongoose, { Document, Model, Schema } from 'mongoose';
import { ReferralCodeOwnerType } from './referral-code.schema';

export enum ReferralRewardKind {
  POINTS = 'points',
  GIFT = 'gift',
}

export enum ReferralRewardStatus {
  /** Awaiting manual/company-side fulfillment (gifts, team payouts). */
  PENDING = 'pending',
  /** Points credited to the beneficiary's incentive balance. */
  GRANTED = 'granted',
  /** Gift handed over / fulfilled (manually marked or auto-fulfilled). */
  FULFILLED = 'fulfilled',
  /** Reversed or voided by an admin. */
  CANCELLED = 'cancelled',
}

/**
 * Append-only ledger of everything paid out through the referral programme —
 * incentive points and gifts alike. This is the company-side reconciliation
 * record the admin panel reads for the payout/gift ledger view.
 */
export interface IReferralReward {
  referralId: mongoose.Types.ObjectId;
  referralCode: string | null;
  /** Beneficiary account (referrer); null for standalone team/campaign codes. */
  beneficiaryUserId: string | null;
  beneficiaryType: ReferralCodeOwnerType;
  kind: ReferralRewardKind;
  // Points payout
  points: number | null;
  incentivePointId: mongoose.Types.ObjectId | null;
  // Gift payout
  giftRewardName: string | null;
  giftRewardType: string | null;
  rewardFulfillmentId: mongoose.Types.ObjectId | null;
  status: ReferralRewardStatus;
  idempotencyKey: string;
  /** Admin id that fulfilled/cancelled the reward. */
  fulfilledBy: string | null;
  fulfilledAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ReferralRewardDocument = IReferralReward & Document;

export interface ReferralRewardModel extends Model<IReferralReward> {}

const referralRewardSchema = new Schema<IReferralReward, ReferralRewardModel>(
  {
    referralId: {
      type: Schema.Types.ObjectId,
      ref: 'Referral',
      required: true,
      index: true,
    },
    referralCode: { type: String, default: null, trim: true, index: true },
    beneficiaryUserId: { type: String, default: null, trim: true, index: true },
    beneficiaryType: {
      type: String,
      enum: Object.values(ReferralCodeOwnerType),
      required: true,
    },
    kind: {
      type: String,
      enum: Object.values(ReferralRewardKind),
      required: true,
      index: true,
    },
    points: { type: Number, default: null, min: 0 },
    incentivePointId: {
      type: Schema.Types.ObjectId,
      ref: 'IncentivePoint',
      default: null,
    },
    giftRewardName: { type: String, default: null, trim: true },
    giftRewardType: { type: String, default: null, trim: true },
    rewardFulfillmentId: {
      type: Schema.Types.ObjectId,
      ref: 'RewardFulfillment',
      default: null,
    },
    status: {
      type: String,
      enum: Object.values(ReferralRewardStatus),
      required: true,
      default: ReferralRewardStatus.PENDING,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    fulfilledBy: { type: String, default: null, trim: true },
    fulfilledAt: { type: Date, default: null },
    notes: { type: String, default: null, trim: true },
  },
  {
    collection: 'referral_rewards',
    timestamps: true,
  },
);

referralRewardSchema.index({ createdAt: -1 });
referralRewardSchema.index({ status: 1, kind: 1, createdAt: -1 });

export const REFERRAL_REWARD_MODEL = 'ReferralReward';
export const ReferralRewardSchema = referralRewardSchema;
