/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/incentive-balance.model.ts`.
 * Raw mongoose Schema. Model name `IncentiveBalance` → collection
 * `incentivebalances` (frozen). The unique `userId` is the atomic-counter anchor
 * for the race-safe balance updates.
 */
import { Document, Model, Schema } from 'mongoose';

export interface IIncentiveBalance {
  userId: string;
  balance: number;
  createdAt: Date;
  updatedAt: Date;
}

export type IncentiveBalanceDocument = IIncentiveBalance & Document;
export type IncentiveBalanceModel = Model<IIncentiveBalance>;

const incentiveBalanceSchema = new Schema<IIncentiveBalance, IncentiveBalanceModel>(
  {
    userId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    balance: {
      type: Number,
      required: true,
      default: 0,
    },
  },
  {
    timestamps: true,
  },
);

export const INCENTIVE_BALANCE_MODEL = 'IncentiveBalance';
export const IncentiveBalanceSchema = incentiveBalanceSchema;
