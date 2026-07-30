/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/redemption/redemption.model.ts`.
 * Raw mongoose Schema. Model name `Redemption` → collection `redemptions`
 * (frozen).
 */
import { Document, Model, Schema } from 'mongoose';

// ── Enums ─────────────────────────────────────────────────
export enum RedemptionStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  PROCESSED = 'processed',
  REJECTED = 'rejected',
}

// ── Main document interface ───────────────────────────────
export interface IRedemption {
  userId: string;
  accountType?: 'user' | 'provider' | null;
  rewardName: string;
  rewardType: string;
  pointsSpent: number;
  status: RedemptionStatus;
  description: string;
  adminNotes: string | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  processedAt: Date | null;
  rejectedAt: Date | null;
  redeemedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type RedemptionDocument = IRedemption & Document;

export type RedemptionModel = Model<IRedemption>;

// ── Schema ────────────────────────────────────────────────
const redemptionSchema = new Schema<IRedemption, RedemptionModel>(
  {
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      index: true,
    },
    accountType: {
      type: String,
      enum: ['user', 'provider', null],
      default: null,
      index: true,
    },
    rewardName: {
      type: String,
      required: [true, 'Reward name is required'],
      trim: true,
    },
    rewardType: {
      type: String,
      required: [true, 'Reward type is required'],
      trim: true,
    },
    pointsSpent: {
      type: Number,
      required: [true, 'Points spent is required'],
      min: [1, 'Points spent must be at least 1'],
    },
    status: {
      type: String,
      enum: Object.values(RedemptionStatus),
      default: RedemptionStatus.PENDING,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    adminNotes: { type: String, trim: true, default: null },
    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    processedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    redeemedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
redemptionSchema.index({ userId: 1, status: 1 });
redemptionSchema.index({ status: 1 });

export const REDEMPTION_MODEL = 'Redemption';
export const RedemptionSchema = redemptionSchema;
