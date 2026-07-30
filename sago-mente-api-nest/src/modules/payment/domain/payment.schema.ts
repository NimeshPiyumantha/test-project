/**
 * Ported VERBATIM from `sago-mente-backend/src/modules/payment/payment.model.ts`.
 * This module OWNS the real `payments` collection. Registered via
 * MongooseModule.forFeature([{ name: PAYMENT_MODEL, schema: PaymentSchema }]).
 *
 * Seam substitutions:
 *   · `Currency` (backend `../service/service.model`) → currency-owned enum
 *   · `IStoredFile` (backend `../../lib/file-storage`) → FileStorageService type
 *
 * The `mongoose.model(...)` default export is dropped — Nest compiles the model
 * from the exported schema object. Enums/interfaces are exported unchanged (the
 * service compares against them). The internal/invoice/payout modules currently
 * register a LOOSE `payments` seam; synthesis retires those in favour of this.
 */
import { Schema, Document, Model, Types } from 'mongoose';
import crypto from 'crypto';
import type { IStoredFile } from '../../files/file-storage.service';
import { Currency } from '../../currency/domain/currency.enum';

// ── Enums ─────────────────────────────────────────────────
export enum PaymentOption {
  PAY_NOW = 'pay_now',
  PAY_LATER = 'pay_later',
}

export enum PaymentStatusEnum {
  PENDING = 'pending',
  PROCESSING = 'processing',
  AWAITING_PROOF = 'awaiting_proof',
  PAID = 'paid',
  FAILED = 'failed',
  REFUNDED = 'refunded',
  CANCELLED = 'cancelled',
}

export enum PayoutStatus {
  PENDING = 'pending',
  PAID = 'paid',
  HELD = 'held',
}

/**
 * Status of a user-initiated refund REQUEST (distinct from the actual
 * `status` field above which tracks the gateway/charge state).
 *
 * Three-party flow:
 *   user submits → PENDING_PROVIDER (provider must respond)
 *   provider responds → PENDING_ADMIN (admin investigates with both stories)
 *   admin decides → APPROVED (Stripe refund fires) or REJECTED (with reason)
 */
export enum RefundRequestStatus {
  NONE = 'none',
  PENDING_PROVIDER = 'pending_provider',
  PENDING_ADMIN = 'pending_admin',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

/** Provider's side of a refund dispute. */
export enum ProviderRefundDecision {
  AGREED = 'agreed',
  DISPUTED = 'disputed',
}

export enum RefundFlowOwner {
  USER = 'user',
  PROVIDER = 'provider',
}

// ── Sub-document interfaces ───────────────────────────────
export interface IBillingInfo {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  address?: string | null;
}

// ── Main interface ────────────────────────────────────────
export interface IPayment extends Document {
  paymentRef: string;
  bookingId: Types.ObjectId;
  userId: string;
  providerId: Types.ObjectId;

  // Amounts
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  totalAmount: number;
  currency: string;

  // Platform fee
  platformFeePercent: number;
  platformFeeAmount: number;
  providerPayoutAmount: number;

  // LKR equivalents — frozen at the booking's exchange rate so the figures
  // never drift after issue. Null when FX was unavailable (legacy/no rate).
  exchangeRateToLkr?: number | null;
  totalAmountLkr?: number | null;
  platformFeeAmountLkr?: number | null;
  providerPayoutAmountLkr?: number | null;

  // Payment method
  paymentOption: PaymentOption;
  paymentMethod: string | null;
  gatewayOrderId: string | null;
  gatewayTransactionId: string | null;

  // Reward fulfilment applied at checkout
  rewardFulfillmentId?: Types.ObjectId | null;
  rewardBenefitType?: string | null;
  rewardBenefitName?: string | null;
  rewardBenefitAmount?: number | null;
  rewardBenefitAmountLkr?: number | null;

  // Status
  status: PaymentStatusEnum;

  // Provider payout
  providerPayoutStatus: PayoutStatus;
  providerPaidAt: Date | null;
  settlementAvailableAt: Date | null;
  payoutRequestId?: Types.ObjectId | null;

  // Billing
  billingInfo: IBillingInfo | null;

  // Pay-later specific
  dueDate: Date | null;
  paymentProof: IStoredFile | null;
  reminderSentAt: Date | null;

  // Timestamps
  paidAt: Date | null;
  refundedAt: Date | null;
  refundReason: string | null;

  // Refund-request workflow (3-party; distinct from gateway `status`)
  refundFlowOwner: RefundFlowOwner | null;
  refundRequestStatus: RefundRequestStatus;
  refundRequestedAt: Date | null;
  // Provider's response between user-request and admin-decision
  providerRefundDecision: ProviderRefundDecision | null;
  providerRefundDecisionAt: Date | null;
  providerRefundResponseNote: string | null;
  // Admin's final decision
  refundReviewedBy: string | null;
  refundReviewedAt: Date | null;
  refundRejectionReason: string | null;
  /**
   * Cancellation-policy refund recommendation (auto-computed from days-to-service tier).
   * When set, the review approval issues this partial amount instead of a full refund.
   * `refundRequestAmount` is in the payment currency's major units (e.g. 50.00).
   */
  refundRequestPercent: number | null;
  refundRequestAmount: number | null;

  // Audit
  gatewayWebhookData: Record<string, unknown> | null;

  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentModel extends Model<IPayment> {}

// ── Helpers ───────────────────────────────────────────────
function generatePaymentRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${date}-${rand}`;
}

// ── File sub-document schema ──────────────────────────────
const storedFileSchema = new Schema(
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

// ── Billing info sub-schema ───────────────────────────────
const billingInfoSchema = new Schema<IBillingInfo>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: null },
    company: { type: String, trim: true, default: null },
    address: { type: String, trim: true, default: null },
  },
  { _id: false },
);

// ── Schema ────────────────────────────────────────────────
export const PaymentSchema = new Schema<IPayment, PaymentModel>(
  {
    paymentRef: {
      type: String,
      unique: true,
      default: generatePaymentRef,
    },
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
    },
    userId: {
      type: String,
      required: true,
      index: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      required: true,
      index: true,
    },

    // Amounts
    subtotal: { type: Number, required: true, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    discountAmount: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      required: true,
      default: Currency.MYR,
    },

    // Platform fee
    platformFeePercent: { type: Number, default: 30, min: 0, max: 100 },
    platformFeeAmount: { type: Number, default: 0, min: 0 },
    providerPayoutAmount: { type: Number, default: 0, min: 0 },

    // LKR equivalents (frozen at the booking's exchange rate)
    exchangeRateToLkr: { type: Number, default: null, min: 0 },
    totalAmountLkr: { type: Number, default: null, min: 0 },
    platformFeeAmountLkr: { type: Number, default: null, min: 0 },
    providerPayoutAmountLkr: { type: Number, default: null, min: 0 },

    // Payment method
    paymentOption: {
      type: String,
      enum: Object.values(PaymentOption),
      required: true,
    },
    paymentMethod: { type: String, default: null },
    gatewayOrderId: { type: String, default: null },
    gatewayTransactionId: { type: String, default: null },

    rewardFulfillmentId: {
      type: Schema.Types.ObjectId,
      ref: 'RewardFulfillment',
      default: null,
      index: true,
    },
    rewardBenefitType: { type: String, trim: true, default: null },
    rewardBenefitName: { type: String, trim: true, default: null },
    rewardBenefitAmount: { type: Number, default: null, min: 0 },
    rewardBenefitAmountLkr: { type: Number, default: null, min: 0 },

    // Status
    status: {
      type: String,
      enum: Object.values(PaymentStatusEnum),
      default: PaymentStatusEnum.PENDING,
      index: true,
    },

    // Provider payout
    providerPayoutStatus: {
      type: String,
      enum: Object.values(PayoutStatus),
      default: PayoutStatus.PENDING,
    },
    providerPaidAt: { type: Date, default: null },
    settlementAvailableAt: { type: Date, default: null },
    payoutRequestId: { type: Schema.Types.ObjectId, ref: 'PayoutRequest', default: null },

    // Billing
    billingInfo: { type: billingInfoSchema, default: null },

    // Pay-later
    dueDate: { type: Date, default: null },
    paymentProof: { type: storedFileSchema, default: null },
    reminderSentAt: { type: Date, default: null },

    // Timestamps
    paidAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
    refundReason: { type: String, trim: true, default: null },

    // Refund-request workflow
    refundFlowOwner: {
      type: String,
      enum: Object.values(RefundFlowOwner),
      default: null,
      index: true,
    },
    refundRequestStatus: {
      type: String,
      enum: Object.values(RefundRequestStatus),
      default: RefundRequestStatus.NONE,
      index: true,
    },
    refundRequestedAt: { type: Date, default: null },
    providerRefundDecision: {
      type: String,
      enum: Object.values(ProviderRefundDecision),
      default: null,
    },
    providerRefundDecisionAt: { type: Date, default: null },
    providerRefundResponseNote: { type: String, trim: true, default: null },
    refundReviewedBy: { type: String, default: null },
    refundRequestPercent: { type: Number, default: null, min: 0, max: 100 },
    refundRequestAmount: { type: Number, default: null, min: 0 },
    refundReviewedAt: { type: Date, default: null },
    refundRejectionReason: { type: String, trim: true, default: null },

    // Audit
    gatewayWebhookData: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
PaymentSchema.index({ userId: 1, status: 1 });
PaymentSchema.index({ providerId: 1, providerPayoutStatus: 1 });
// Gateway identifier lookups: hit on every confirm/failed callback (the $or in
// confirmPaymentFromGateway) and by the reconciler. Sparse — many rows are null.
PaymentSchema.index({ gatewayTransactionId: 1 }, { sparse: true });
PaymentSchema.index({ gatewayOrderId: 1 }, { sparse: true });
PaymentSchema.index({ refundRequestStatus: 1, refundRequestedAt: -1 });
// Partial unique index: only enforce one active payment per booking
// (cancelled/failed payments don't block new payment attempts)
PaymentSchema.index(
  { bookingId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $nin: ['cancelled', 'failed'] },
    },
  },
);

export const PAYMENT_MODEL = 'Payment';
