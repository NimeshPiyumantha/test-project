/**
 * Ported verbatim from `sago-mente-backend/src/modules/referral/marketing-member.model.ts`.
 * Raw mongoose Schema; the embedded commissionModel + payout sub-schemas are
 * preserved byte-for-byte. Registered via `MongooseModule.forFeature`. Model name
 * `MarketingMember` → collection `marketingmembers` (default, frozen).
 *
 * A marketing member / partner — a NAMED referrer who earns COMMISSION (money),
 * not incentive points. They have no login account (managed entirely from the
 * admin panel); each member owns one or more referral codes. This replaces the
 * old anonymous `ownerType="team"` code with an attributable, payable entity.
 */
import { Document, Model, Schema } from 'mongoose';

export enum MarketingMemberStatus {
  ACTIVE = 'active',
  DISABLED = 'disabled',
}

/** How this member's commission is calculated (per-member choice). */
export enum CommissionModelType {
  /** A flat currency amount per qualified referral. */
  FIXED = 'fixed',
  /** A percentage of the referred account's first payment. */
  PERCENT = 'percent',
}

export interface ICommissionModel {
  type: CommissionModelType;
  /** FIXED → currency amount; PERCENT → percentage (e.g. 10 = 10%). */
  value: number;
  /** Currency for FIXED amounts (ISO 4217). PERCENT inherits the payment's currency. */
  currency: string;
  /** Optional per-referral cap (currency) for PERCENT models. Null = no cap. */
  maxPerReferral?: number | null;
}

export interface IMarketingMemberPayout {
  bankName?: string | null;
  accountName?: string | null;
  accountNumber?: string | null;
  notes?: string | null;
}

export interface IMarketingMember extends Document {
  name: string;
  email: string | null;
  phone: string | null;
  status: MarketingMemberStatus;
  commissionModel: ICommissionModel;
  payout: IMarketingMemberPayout;
  notes: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type MarketingMemberDocument = IMarketingMember;
export type MarketingMemberModelType = Model<IMarketingMember>;

const commissionModelSchema = new Schema<ICommissionModel>(
  {
    type: {
      type: String,
      enum: Object.values(CommissionModelType),
      required: true,
    },
    value: { type: Number, required: true, min: 0 },
    currency: { type: String, trim: true, uppercase: true, default: 'LKR' },
    maxPerReferral: { type: Number, default: null, min: 0 },
  },
  { _id: false },
);

const payoutSchema = new Schema<IMarketingMemberPayout>(
  {
    bankName: { type: String, trim: true, default: null },
    accountName: { type: String, trim: true, default: null },
    accountNumber: { type: String, trim: true, default: null },
    notes: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const marketingMemberSchema = new Schema<
  IMarketingMember,
  MarketingMemberModelType
>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: null },
    phone: { type: String, trim: true, default: null },
    status: {
      type: String,
      enum: Object.values(MarketingMemberStatus),
      default: MarketingMemberStatus.ACTIVE,
      index: true,
    },
    commissionModel: { type: commissionModelSchema, required: true },
    payout: { type: payoutSchema, default: () => ({}) },
    notes: { type: String, trim: true, default: null },
    createdBy: { type: String, default: null },
  },
  { timestamps: true },
);

export const MARKETING_MEMBER_MODEL = 'MarketingMember';
export const MarketingMemberSchema = marketingMemberSchema;
