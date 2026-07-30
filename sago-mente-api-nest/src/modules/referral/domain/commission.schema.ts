/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/commission.model.ts`.
 * Raw mongoose Schema. Registered via `MongooseModule.forFeature`. Model name
 * `Commission` → collection `commissions` (default, frozen). `CommissionModelType`
 * is imported from the sibling marketing-member schema.
 *
 * Money-denominated commission ledger for MARKETING MEMBER referrals — the
 * separate "rail" from user/provider incentive points. One row per qualified
 * referral, settled manually by an admin. Lifecycle:
 *
 *   ACCRUED ──(admin, after clawback window)──▶ APPROVED ──(admin pays)──▶ PAID
 *      │
 *      └──(referred first-payment refunded within window)──▶ REVERSED
 */
import mongoose, { Document, Model, Schema } from 'mongoose';
import { CommissionModelType } from './marketing-member.schema';

export enum CommissionStatus {
  /** Earned; held until the clawback window passes. */
  ACCRUED = 'accrued',
  /** Admin approved for payout (window elapsed, no refund). */
  APPROVED = 'approved',
  /** Paid out (manual bank transfer; `payoutReference` records it). */
  PAID = 'paid',
  /** Clawed back — the qualifying payment was refunded/cancelled in-window. */
  REVERSED = 'reversed',
}

export interface ICommission extends Document {
  marketingMemberId: mongoose.Types.ObjectId;
  referralId: mongoose.Types.ObjectId;
  referralCode: string | null;
  referredUserId: string;
  referredAccountType: 'user' | 'provider';

  /** Snapshot of the member's commission model at accrual time. */
  modelType: CommissionModelType;
  modelValue: number;
  /** The referred account's first-payment amount that the commission is based on. */
  baseAmount: number;
  amount: number;
  currency: string;

  status: CommissionStatus;
  /** The booking/payment that qualified this commission (idempotency + audit). */
  sourcePaymentRef: string | null;

  qualifiedAt: Date;
  /** Earliest date the commission may be approved/paid (qualifiedAt + window). */
  clawbackEligibleAt: Date;
  approvedAt: Date | null;
  paidAt: Date | null;
  reversedAt: Date | null;

  payoutReference: string | null;
  reversedReason: string | null;
  approvedBy: string | null;
  paidBy: string | null;

  /** One commission per referral. */
  idempotencyKey: string;

  createdAt: Date;
  updatedAt: Date;
}

export type CommissionDocument = ICommission;
export type CommissionModel = Model<ICommission>;

const commissionSchema = new Schema<ICommission, CommissionModel>(
  {
    marketingMemberId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingMember',
      required: true,
      index: true,
    },
    referralId: { type: Schema.Types.ObjectId, ref: 'Referral', required: true },
    referralCode: { type: String, default: null },
    referredUserId: { type: String, required: true, index: true },
    referredAccountType: { type: String, enum: ['user', 'provider'], required: true },

    modelType: { type: String, enum: Object.values(CommissionModelType), required: true },
    modelValue: { type: Number, required: true },
    baseAmount: { type: Number, default: 0 },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, trim: true, uppercase: true, required: true },

    status: {
      type: String,
      enum: Object.values(CommissionStatus),
      default: CommissionStatus.ACCRUED,
      index: true,
    },
    sourcePaymentRef: { type: String, default: null },

    qualifiedAt: { type: Date, required: true },
    clawbackEligibleAt: { type: Date, required: true },
    approvedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    reversedAt: { type: Date, default: null },

    payoutReference: { type: String, trim: true, default: null },
    reversedReason: { type: String, trim: true, default: null },
    approvedBy: { type: String, default: null },
    paidBy: { type: String, default: null },

    idempotencyKey: { type: String, required: true, unique: true },
  },
  { timestamps: true },
);

export const COMMISSION_MODEL = 'Commission';
export const CommissionSchema = commissionSchema;
