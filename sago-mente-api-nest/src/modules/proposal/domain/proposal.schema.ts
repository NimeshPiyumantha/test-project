/**
 * Ported verbatim from `sago-mente-backend/src/modules/proposal/proposal.model.ts`.
 * Kept as a RAW mongoose Schema (not @Schema/@Prop) so the sub-schemas, the
 * `proposalRef` default generator, the compound/unique indexes and every field
 * default are preserved byte-for-byte. Registered via
 * `MongooseModule.forFeature([{ name: 'Proposal', schema: ProposalSchema }])`.
 * Model name `Proposal` → collection `proposals` (frozen).
 *
 * Seam: the backend imports `Currency` from `../service/service.model`; here it
 * comes from the currency module's canonical enum (its one home).
 */
import mongoose, { Schema, Document, Model } from 'mongoose';
import crypto from 'crypto';
import { Currency } from '../../currency/domain/currency.enum';

// ── Enums ─────────────────────────────────────────────────
export enum ProposalStatus {
  PENDING_REVIEW = 'pending_review',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  ACCEPTED = 'accepted',
  DISABLED = 'disabled',
}

// Schedule / budget / location negotiation modes
export type NegotiationMode = 'accept' | 'propose';

// ── Sub-document: a provider-proposed time slot ──
export interface IProposedSlot {
  date: string;
  time: string;
  meridiem: 'AM' | 'PM';
}

// ── Sub-document: uploaded file (reuse shape from provider) ──
export interface IProposalFile {
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: Date;
}

// ── Main interface ────────────────────────────────────────
export interface IProposal extends Document {
  proposalRef: string;
  customRequestId: mongoose.Types.ObjectId;
  providerId: mongoose.Types.ObjectId;
  providerUserId: string;

  // Proposal content
  coverLetter: string;
  proposalDocument: IProposalFile | null;
  proposedBudget?: number | null;
  currency?: string | null;
  estimatedDuration?: string | null;

  // Structured negotiation (optional — coverLetter still carries the
  // human-readable summary; these power future structured UI without a
  // breaking change).
  scheduleMode?: NegotiationMode | null;
  proposedSlots?: IProposedSlot[];
  budgetMode?: NegotiationMode | null;
  budgetJustification?: string | null;
  locationMode?: NegotiationMode | null;
  proposedLocation?: string | null;
  locationReason?: string | null;

  // Status
  status: ProposalStatus;

  // Admin moderation
  adminReviewedBy?: string | null;
  adminReviewedAt?: Date | null;
  adminRejectionReason?: string | null;

  // User acceptance
  acceptedAt?: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export interface ProposalModel extends Model<IProposal> {}

// ── Helper: generate proposal reference ─────────────────
function generateProposalRef(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PR-${date}-${rand}`;
}

// ── File sub-schema ──────────────────────────────────────
const proposalFileSchema = new Schema<IProposalFile>(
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

// ── Proposed time-slot sub-schema ────────────────────────
const proposedSlotSchema = new Schema<IProposedSlot>(
  {
    date: { type: String, required: true, trim: true },
    time: { type: String, required: true, trim: true },
    meridiem: { type: String, enum: ['AM', 'PM'], required: true },
  },
  { _id: false },
);

// ── Schema ────────────────────────────────────────────────
const proposalSchema = new Schema<IProposal, ProposalModel>(
  {
    proposalRef: {
      type: String,
      unique: true,
      default: generateProposalRef,
    },
    customRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'CustomRequest',
      required: [true, 'Custom request ID is required'],
      index: true,
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
      required: [true, 'Provider ID is required'],
      index: true,
    },
    providerUserId: {
      type: String,
      required: [true, 'Provider user ID is required'],
      index: true,
    },

    // Proposal content
    coverLetter: {
      type: String,
      required: [true, 'Cover letter is required'],
      trim: true,
    },
    proposalDocument: {
      type: proposalFileSchema,
      default: null,
    },
    proposedBudget: { type: Number, default: null, min: 0 },
    currency: {
      type: String,
      enum: Object.values(Currency),
      default: Currency.LKR,
    },
    estimatedDuration: { type: String, trim: true, default: null },

    // Structured negotiation (optional)
    scheduleMode: { type: String, enum: ['accept', 'propose'], default: null },
    proposedSlots: { type: [proposedSlotSchema], default: undefined },
    budgetMode: { type: String, enum: ['accept', 'propose'], default: null },
    budgetJustification: { type: String, trim: true, default: null },
    locationMode: { type: String, enum: ['accept', 'propose'], default: null },
    proposedLocation: { type: String, trim: true, default: null },
    locationReason: { type: String, trim: true, default: null },

    // Status
    status: {
      type: String,
      enum: Object.values(ProposalStatus),
      default: ProposalStatus.PENDING_REVIEW,
      index: true,
    },

    // Admin moderation
    adminReviewedBy: { type: String, default: null },
    adminReviewedAt: { type: Date, default: null },
    adminRejectionReason: { type: String, trim: true, default: null },

    // User acceptance
    acceptedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// ── Indexes ───────────────────────────────────────────────
proposalSchema.index({ customRequestId: 1, status: 1 });
proposalSchema.index({ providerUserId: 1, status: 1 });
proposalSchema.index({ status: 1, createdAt: -1 });
// One provider can only submit one proposal per custom request
proposalSchema.index({ customRequestId: 1, providerId: 1 }, { unique: true });

export const PROPOSAL_MODEL = 'Proposal';
export const ProposalSchema = proposalSchema;
