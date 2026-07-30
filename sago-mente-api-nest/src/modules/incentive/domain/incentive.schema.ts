/**
 * Ported verbatim from `sago-mente-backend/src/modules/incentive/incentive.model.ts`.
 * Kept as a RAW mongoose Schema so the compound + partial-unique indexes and the
 * `findByUserId` / `getBalance` statics survive byte-for-byte. Registered via
 * `MongooseModule.forFeature([{ name: 'IncentivePoint', schema: ... }])`.
 * Model name `IncentivePoint` → collection `incentivepoints` (frozen).
 */
import mongoose, { Document, Model, Schema } from 'mongoose';
import { PointActionType } from '../incentive.types';

// ── Main document interface ───────────────────────────────
export interface IIncentivePoint {
  userId: string;
  bookingId: mongoose.Types.ObjectId | null;
  sourceKey?: string;
  points: number;
  type: PointActionType;
  description: string;
  discount5pctEarned: boolean;
  discount5pctUsed: boolean;
  earnedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type IncentivePointDocument = IIncentivePoint & Document;

export interface IncentivePointModel extends Model<IIncentivePoint> {
  findByUserId(userId: string): Promise<IncentivePointDocument[]>;
  getBalance(userId: string): Promise<number>;
}

// ── Schema ────────────────────────────────────────────────
const incentivePointSchema = new Schema<IIncentivePoint, IncentivePointModel>(
  {
    userId: {
      type: String,
      required: [true, 'User ID is required'],
      index: true,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
    sourceKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    points: {
      type: Number,
      required: [true, 'Points value is required'],
    },
    type: {
      type: String,
      enum: Object.values(PointActionType),
      required: [true, 'Point action type is required'],
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    discount5pctEarned: {
      type: Boolean,
      default: false,
    },
    discount5pctUsed: {
      type: Boolean,
      default: false,
    },
    earnedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
incentivePointSchema.index({ userId: 1, type: 1 });
incentivePointSchema.index({ earnedAt: -1 });
incentivePointSchema.index(
  { userId: 1, type: 1, sourceKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sourceKey: { $exists: true, $type: 'string' },
    },
  },
);

// ── Statics ───────────────────────────────────────────────
incentivePointSchema.statics.findByUserId = function (
  userId: string,
): Promise<IncentivePointDocument[]> {
  return this.find({ userId }).sort({ earnedAt: -1 });
};

incentivePointSchema.statics.getBalance = async function (userId: string): Promise<number> {
  const result = await this.aggregate([
    { $match: { userId } },
    { $group: { _id: '$userId', total: { $sum: '$points' } } },
  ]);
  return result.length > 0 ? result[0].total : 0;
};

export const INCENTIVE_POINT_MODEL = 'IncentivePoint';
export const IncentivePointSchema = incentivePointSchema;
