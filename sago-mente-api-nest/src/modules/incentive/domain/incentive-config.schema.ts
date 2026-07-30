/**
 * Ported verbatim from
 * `sago-mente-backend/src/modules/incentive/incentive-config.model.ts`.
 * Raw mongoose Schema (nested sub-schemas + Mixed pointRules). Explicit
 * collection `incentive_configs` (frozen). Model name `IncentiveConfig`.
 */
import { Document, Schema } from 'mongoose';
import type { IReferralProgramConfig } from '../incentive.types';

export interface IncentiveConfigDocument extends Document {
  key: string;
  pointRules: Record<string, { user: number; provider: number; description: string }>;
  tierConfig: Record<string, { tier: string; minPoints: number; benefits?: string[] }[]>;
  rewardCatalog: {
    name: string;
    type: string;
    pointsCost: number;
    description: string;
    roles: string[];
    enabled?: boolean;
  }[];
  referralConfig: IReferralProgramConfig | null;
  createdAt: Date;
  updatedAt: Date;
}

const rewardDefinitionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, required: true, trim: true },
    pointsCost: { type: Number, required: true, min: 0 },
    description: { type: String, required: true, trim: true },
    roles: { type: [String], required: true, default: [] },
    enabled: { type: Boolean, required: true, default: true },
  },
  { _id: false },
);

const tierEntrySchema = new Schema(
  {
    tier: { type: String, required: true, trim: true },
    minPoints: { type: Number, required: true, min: 0 },
    benefits: { type: [String], default: [] },
  },
  { _id: false },
);

const referralConfigSchema = new Schema(
  {
    enabled: { type: Boolean, required: true, default: true },
    rewardKind: {
      type: String,
      enum: ['points', 'gift', 'both'],
      required: true,
      default: 'points',
    },
    points: {
      team: { type: Number, required: true, default: 0, min: 0 },
    },
    giftRewardName: { type: String, default: null, trim: true },
    codePrefix: { type: String, required: true, default: 'SAGO', trim: true, uppercase: true },
    commissionClawbackDays: { type: Number, required: true, default: 30, min: 0 },
  },
  { _id: false },
);

const incentiveConfigSchema = new Schema<IncentiveConfigDocument>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'default',
      trim: true,
    },
    pointRules: {
      type: Schema.Types.Mixed,
      required: true,
      default: {},
    },
    tierConfig: {
      type: {
        user: { type: [tierEntrySchema], default: [] },
        provider: { type: [tierEntrySchema], default: [] },
      },
      required: true,
      default: { user: [], provider: [] },
    },
    rewardCatalog: {
      type: [rewardDefinitionSchema],
      required: true,
      default: [],
    },
    referralConfig: {
      type: referralConfigSchema,
      default: null,
    },
  },
  {
    collection: 'incentive_configs',
    timestamps: true,
  },
);

export const INCENTIVE_CONFIG_MODEL = 'IncentiveConfig';
export const IncentiveConfigSchema = incentiveConfigSchema;
