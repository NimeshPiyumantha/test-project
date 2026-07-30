/**
 * Ported verbatim from `billing-history.model.ts`. Model `BillingHistory` →
 * collection `billinghistories` (frozen).
 */
import { Document, Model, Schema, Types } from 'mongoose';
import { Currency } from '../../currency/domain/currency.enum';

export enum BillingStatus {
  SUCCESS = 'success',
  FAILED = 'failed',
  PENDING = 'pending',
}
export enum BillingAction {
  UPGRADE = 'upgrade',
  DOWNGRADE = 'downgrade',
  RENEWAL = 'renewal',
  CANCELLATION = 'cancellation',
  REFUND = 'refund',
  NEW_SUBSCRIPTION = 'new_subscription',
}

export interface IBillingHistory {
  userId: string;
  subscriptionId: Types.ObjectId;
  planSlug: string;
  planName: string;
  action: BillingAction;
  details: string;
  amount: number;
  currency: string;
  status: BillingStatus;
  paymentMethod: string | null;
  transactionId: string | null;
  periodStart: Date;
  periodEnd: Date;
  billingDate: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type BillingHistoryDocument = IBillingHistory & Document;
export type BillingHistoryModelType = Model<IBillingHistory>;

const billingHistorySchema = new Schema<IBillingHistory, BillingHistoryModelType>(
  {
    userId: { type: String, required: [true, 'User ID is required'], index: true },
    subscriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Subscription',
      required: true,
    },
    planSlug: { type: String, required: true, trim: true },
    planName: { type: String, required: true, trim: true },
    action: { type: String, enum: Object.values(BillingAction), required: true },
    details: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      default: Currency.MYR,
      trim: true,
    },
    status: {
      type: String,
      enum: Object.values(BillingStatus),
      default: BillingStatus.PENDING,
      index: true,
    },
    paymentMethod: { type: String, default: null, trim: true },
    transactionId: { type: String, default: null, trim: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    billingDate: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

billingHistorySchema.index({ userId: 1, billingDate: -1 });
billingHistorySchema.index({ subscriptionId: 1, billingDate: -1 });
billingHistorySchema.index({ status: 1, billingDate: -1 });

export const BILLING_HISTORY_MODEL = 'BillingHistory';
export const BillingHistorySchema = billingHistorySchema;
