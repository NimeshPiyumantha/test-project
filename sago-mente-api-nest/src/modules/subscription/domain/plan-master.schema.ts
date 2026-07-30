/**
 * Ported verbatim from `plan-master.model.ts`. Model `PlanMaster` → collection
 * `planmasters` (frozen).
 */
import { Document, Model, Schema } from 'mongoose';
import { Currency } from '../../currency/domain/currency.enum';

export enum TargetRole {
  USER = 'user',
  PROVIDER = 'provider',
}
export enum PlanTier {
  FREE = 'free',
  PRO = 'pro',
}
export enum BillingInterval {
  MONTHLY = 'monthly',
  ANNUALLY = 'annually',
}

export interface IPlanMaster {
  name: string;
  slug: string;
  description: string;
  targetRole: TargetRole;
  tier: PlanTier;
  price: number;
  currency: string;
  durationDays: number;
  stripePriceId?: string;
  annualPrice: number;
  stripePriceIdAnnual?: string;
  savingsPercent: number;
  storageMB: number;
  features: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type PlanMasterDocument = IPlanMaster & Document;

export interface PlanMasterModelType extends Model<IPlanMaster> {
  findBySlug(slug: string): Promise<PlanMasterDocument | null>;
  findActive(): Promise<PlanMasterDocument[]>;
}

const planMasterSchema = new Schema<IPlanMaster, PlanMasterModelType>(
  {
    name: { type: String, required: [true, 'Plan name is required'], trim: true },
    slug: {
      type: String,
      required: [true, 'Plan slug is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },
    description: { type: String, default: '', trim: true },
    targetRole: {
      type: String,
      enum: Object.values(TargetRole),
      required: [true, 'Target role is required'],
    },
    tier: {
      type: String,
      enum: Object.values(PlanTier),
      required: [true, 'Plan tier is required'],
    },
    price: { type: Number, required: true, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      default: Currency.MYR,
      trim: true,
    },
    durationDays: { type: Number, required: true, min: 1 },
    stripePriceId: { type: String, default: null, trim: true },
    annualPrice: { type: Number, default: 0, min: 0 },
    stripePriceIdAnnual: { type: String, default: null, trim: true },
    savingsPercent: { type: Number, default: 0, min: 0, max: 100 },
    storageMB: { type: Number, default: 100, min: 0 },
    features: { type: [String], default: [] },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

planMasterSchema.index({ targetRole: 1, tier: 1 });
planMasterSchema.index({ isActive: 1, sortOrder: 1 });

planMasterSchema.statics.findBySlug = function (
  slug: string,
): Promise<PlanMasterDocument | null> {
  return this.findOne({ slug });
};
planMasterSchema.statics.findActive = function (): Promise<PlanMasterDocument[]> {
  return this.find({ isActive: true }).sort({ sortOrder: 1 });
};

export const PLAN_MASTER_MODEL = 'PlanMaster';
export const PlanMasterSchema = planMasterSchema;
