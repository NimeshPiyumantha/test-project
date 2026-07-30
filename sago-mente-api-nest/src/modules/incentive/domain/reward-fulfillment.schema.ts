/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/fulfillment/reward-fulfillment.model.ts`.
 * Raw mongoose Schema. Explicit collection `reward_fulfillments` (frozen).
 * Model name `RewardFulfillment`.
 */
import mongoose, { Document, Model, Schema } from 'mongoose';

export enum RewardFulfillmentType {
  PERCENTAGE_DISCOUNT = 'percentage_discount',
  PLATFORM_CREDIT = 'platform_credit',
  FEATURED_LISTING = 'featured_listing',
  PROFILE_BADGE = 'profile_badge',
  PRIORITY_SUPPORT = 'priority_support',
  STRATEGY_SESSION = 'strategy_session',
  CASH_BONUS = 'cash_bonus',
}

export enum RewardFulfillmentStatus {
  ACTIVE = 'active',
  RESERVED = 'reserved',
  USED = 'used',
  EXPIRED = 'expired',
  PENDING_SCHEDULE = 'pending_schedule',
  PENDING_FINANCE_REVIEW = 'pending_finance_review',
}

export interface IRewardFulfillment {
  redemptionId: mongoose.Types.ObjectId;
  userId: string;
  providerId: mongoose.Types.ObjectId | null;
  accountType: 'user' | 'provider';
  rewardType: string;
  rewardName: string;
  fulfillmentType: RewardFulfillmentType;
  status: RewardFulfillmentStatus;
  expiresAt: Date | null;
  usedAt: Date | null;
  reservedAt: Date | null;
  reservedForPaymentId: mongoose.Types.ObjectId | null;
  usageLimit: number;
  usedCount: number;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export type RewardFulfillmentDocument = IRewardFulfillment & Document;

export type RewardFulfillmentModel = Model<IRewardFulfillment>;

const rewardFulfillmentSchema = new Schema<IRewardFulfillment, RewardFulfillmentModel>(
  {
    redemptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Redemption',
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      default: null,
      index: true,
    },
    accountType: {
      type: String,
      enum: ['user', 'provider'],
      required: true,
      index: true,
    },
    rewardType: {
      type: String,
      required: true,
      trim: true,
    },
    rewardName: {
      type: String,
      required: true,
      trim: true,
    },
    fulfillmentType: {
      type: String,
      enum: Object.values(RewardFulfillmentType),
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(RewardFulfillmentStatus),
      required: true,
      index: true,
    },
    expiresAt: { type: Date, default: null, index: true },
    usedAt: { type: Date, default: null },
    reservedAt: { type: Date, default: null },
    reservedForPaymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
      index: true,
    },
    usageLimit: { type: Number, required: true, default: 1, min: 1 },
    usedCount: { type: Number, required: true, default: 0, min: 0 },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    collection: 'reward_fulfillments',
    timestamps: true,
  },
);

rewardFulfillmentSchema.index({
  userId: 1,
  accountType: 1,
  status: 1,
  fulfillmentType: 1,
  createdAt: 1,
});

export const REWARD_FULFILLMENT_MODEL = 'RewardFulfillment';
export const RewardFulfillmentSchema = rewardFulfillmentSchema;
