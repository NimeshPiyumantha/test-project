/**
 * Ported VERBATIM from `campaign-recipient.model.ts`. Raw mongoose Schema.
 * Model name `CampaignRecipient` → collection `marketing_campaign_recipients` (frozen).
 */
import mongoose, { Document, Schema } from 'mongoose';

/**
 * One person's copy of one campaign — the unit of delivery and of analytics.
 *
 * TWO invariants make bulk sending safe, and both matter because this Mongo is a
 * standalone server with no transactions:
 *
 *  1. UNIQUE (campaignId, email). Recipients are materialised up front with an
 *     unordered insertMany; duplicates inside a segment collide on this index
 *     and are dropped rather than mailed twice.
 *
 *  2. The worker claims each row with an atomic findOneAndUpdate on
 *     status: PENDING → SENDING. A retried or double-delivered job therefore
 *     cannot re-send an address that another worker already claimed. Spec §13:
 *     "Failed email jobs should retry safely without duplicate sends."
 *
 * The email/name are DENORMALISED on purpose (spec §8): the campaign history must
 * still read correctly years later even if the subscriber is deleted or renamed.
 */

export enum RecipientStatus {
  /** Materialised, not yet claimed by a worker. */
  PENDING = 'pending',
  /** Claimed by a worker; the SES call is in flight. */
  SENDING = 'sending',
  /** SES accepted it. Not proof of delivery. */
  SENT = 'sent',
  /** SES confirmed delivery to the recipient's mail server. */
  DELIVERED = 'delivered',
  BOUNCED = 'bounced',
  COMPLAINED = 'complained',
  /** The SES call itself failed (throttling, bad identity, network). */
  FAILED = 'failed',
}

export interface ICampaignRecipient extends Document {
  campaignId: mongoose.Types.ObjectId;
  /** Whichever record this recipient came from; either may be null. */
  subscriberId: mongoose.Types.ObjectId | null;
  contactId: mongoose.Types.ObjectId | null;

  email: string;
  name: string | null;
  /**
   * Per-recipient personalization values, e.g. { name: "Jane", role_title: "CTO" }.
   * Populated from a MailCraft CSV/Excel upload, where each column becomes a
   * token. Frozen at queue time alongside the rest of the recipient record, so
   * editing the source contact later cannot retroactively change what was sent.
   */
  tokens: Record<string, string>;
  status: RecipientStatus;

  /** SES message id — the join key for incoming SNS event notifications. */
  providerMessageId: string | null;

  sentAt: Date | null;
  deliveredAt: Date | null;
  /** First open only; repeat opens bump openCount instead. */
  openedAt: Date | null;
  openCount: number;
  clickedAt: Date | null;
  clickCount: number;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  unsubscribedAt: Date | null;

  failureReason: string | null;
  attempts: number;

  createdAt: Date;
  updatedAt: Date;
}

const campaignRecipientSchema = new Schema<ICampaignRecipient>(
  {
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'EmailCampaign',
      required: true,
      index: true,
    },
    subscriberId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingSubscriber',
      default: null,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingContact',
      default: null,
    },

    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, default: null },
    tokens: { type: Schema.Types.Mixed, default: {} },
    status: {
      type: String,
      enum: Object.values(RecipientStatus),
      default: RecipientStatus.PENDING,
      index: true,
    },

    providerMessageId: { type: String, default: null },

    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    openedAt: { type: Date, default: null },
    openCount: { type: Number, default: 0 },
    clickedAt: { type: Date, default: null },
    clickCount: { type: Number, default: 0 },
    bouncedAt: { type: Date, default: null },
    complainedAt: { type: Date, default: null },
    unsubscribedAt: { type: Date, default: null },

    failureReason: { type: String, default: null },
    attempts: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'marketing_campaign_recipients' },
);

/** Invariant 1: one send per address per campaign. Never remove this. */
campaignRecipientSchema.index({ campaignId: 1, email: 1 }, { unique: true });
/** The worker's claim query. */
campaignRecipientSchema.index({ campaignId: 1, status: 1 });
/** SNS events arrive keyed only by SES message id. */
campaignRecipientSchema.index({ providerMessageId: 1 });

export const CAMPAIGN_RECIPIENT_MODEL = 'CampaignRecipient';
export const CampaignRecipientSchema = campaignRecipientSchema;
