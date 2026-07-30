/**
 * Ported verbatim from `sago-mente-backend/src/modules/subscription/subscription.model.ts`.
 * Raw schema; `Currency` comes from the currency module (its canonical home in
 * the port). Model `Subscription` → collection `subscriptions` (frozen).
 */
import { Document, Model, Schema } from 'mongoose';
import { Currency } from '../../currency/domain/currency.enum';

export enum SubscriptionPlan {
  FREE_USER = 'free_user',
  PREMIUM_USER = 'premium_user',
  FREE_PROVIDER = 'free_provider',
  PREMIUM_PROVIDER = 'premium_provider',
  PRO_USER = 'pro_user',
  PRO_PROVIDER = 'pro_provider',
}
export enum SubscriptionStatus {
  ACTIVE = 'active',
  EXPIRED = 'expired',
  CANCELLED = 'cancelled',
  SUSPENDED = 'suspended',
}
export enum PaymentStatus {
  PENDING = 'pending',
  PAID = 'paid',
  FAILED = 'failed',
  REFUNDED = 'refunded',
}

export interface IPaymentRecord {
  amount: number;
  currency: string;
  paymentStatus: PaymentStatus;
  paymentMethod: string | null;
  transactionId: string | null;
  paidAt: Date | null;
  periodStart: Date;
  periodEnd: Date;
}

export interface ISubscription {
  userId: string;
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelledAt: Date | null;
  cancelAtPeriodEnd: boolean;
  cancellationReason: string | null;
  autoRenew: boolean;
  retryCount: number;
  payments: IPaymentRecord[];
  createdAt: Date;
  updatedAt: Date;
}

export type SubscriptionDocument = ISubscription & Document;

export interface SubscriptionModelType extends Model<ISubscription> {
  findByUserId(userId: string): Promise<SubscriptionDocument | null>;
  findActiveByUserId(userId: string): Promise<SubscriptionDocument | null>;
}

const paymentRecordSchema = new Schema<IPaymentRecord>(
  {
    amount: { type: Number, required: true },
    currency: { type: String, enum: Object.values(Currency), default: Currency.MYR },
    paymentStatus: {
      type: String,
      enum: Object.values(PaymentStatus),
      default: PaymentStatus.PENDING,
    },
    paymentMethod: { type: String, default: null },
    transactionId: { type: String, default: null },
    paidAt: { type: Date, default: null },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
  },
  { _id: true, timestamps: false },
);

const subscriptionSchema = new Schema<ISubscription, SubscriptionModelType>(
  {
    userId: { type: String, required: [true, 'User ID is required'], index: true },
    plan: {
      type: String,
      enum: Object.values(SubscriptionPlan),
      required: [true, 'Subscription plan is required'],
    },
    status: {
      type: String,
      enum: Object.values(SubscriptionStatus),
      default: SubscriptionStatus.ACTIVE,
    },
    stripeSubscriptionId: { type: String, default: null },
    stripeCustomerId: { type: String, default: null },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, required: true },
    cancelledAt: { type: Date, default: null },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    cancellationReason: { type: String, default: null },
    autoRenew: { type: Boolean, default: true },
    retryCount: { type: Number, default: 0 },
    payments: { type: [paymentRecordSchema], default: [] },
  },
  { timestamps: true },
);

subscriptionSchema.index({ userId: 1, status: 1 });
subscriptionSchema.index({ currentPeriodEnd: 1, status: 1 });
subscriptionSchema.index({ stripeSubscriptionId: 1 }, { sparse: true });
subscriptionSchema.index({ stripeCustomerId: 1 }, { sparse: true });

subscriptionSchema.statics.findByUserId = function (
  userId: string,
): Promise<SubscriptionDocument | null> {
  return this.findOne({ userId }).sort({ createdAt: -1 });
};
subscriptionSchema.statics.findActiveByUserId = function (
  userId: string,
): Promise<SubscriptionDocument | null> {
  return this.findOne({ userId, status: SubscriptionStatus.ACTIVE }).sort({
    createdAt: -1,
  });
};

export const SUBSCRIPTION_MODEL = 'Subscription';
export const SubscriptionSchema = subscriptionSchema;
