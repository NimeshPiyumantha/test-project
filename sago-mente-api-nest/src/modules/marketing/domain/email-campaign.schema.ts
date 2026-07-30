/**
 * Ported VERBATIM from `email-campaign.model.ts`. Raw mongoose Schema.
 * Model name `EmailCampaign` → collection `marketing_campaigns` (frozen).
 */
import mongoose, { Document, Schema } from 'mongoose';
import { AudienceSource, type ISegmentRules } from './marketing-segment.schema';

/**
 * A marketing campaign (spec §6.8 / §6.9).
 *
 * Status is a strict one-way ladder — DRAFT → (PENDING_APPROVAL) → APPROVED →
 * QUEUED → SENDING → SENT. The transition into QUEUED is the point of no return
 * and is guarded by an atomic findOneAndUpdate in the service: this Mongo has no
 * transactions, so a compare-and-set on `status` is the only thing preventing a
 * double-click from queueing the same blast twice.
 */

export enum CampaignStatus {
  DRAFT = 'draft',
  /** Recipient count crossed the approval threshold; waiting on a manager. */
  PENDING_APPROVAL = 'pending_approval',
  APPROVED = 'approved',
  /** Scheduled for a future time; the worker picks it up when due. */
  SCHEDULED = 'scheduled',
  /** Handed to the queue. Recipients are frozen at this point. */
  QUEUED = 'queued',
  SENDING = 'sending',
  SENT = 'sent',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
}

/** Statuses from which a campaign may still be edited. */
export const EDITABLE_CAMPAIGN_STATUSES: CampaignStatus[] = [
  CampaignStatus.DRAFT,
  CampaignStatus.PENDING_APPROVAL,
  CampaignStatus.APPROVED,
  CampaignStatus.SCHEDULED,
];

export enum SendMode {
  NOW = 'now',
  SCHEDULED = 'scheduled',
}

/** Aggregate counters, incremented atomically from webhook events. */
export interface ICampaignStats {
  totalRecipients: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  failed: number;
  /** Excluded BEFORE sending (suppressed/duplicate/invalid) — never mailed. */
  suppressed: number;
}

/** A file attached to every email in a campaign (MailCraft). */
export interface ICampaignAttachment {
  filename: string;
  contentBase64: string;
  contentType: string;
  size: number;
}

/**
 * Total RAW attachment bytes allowed on a BULK campaign.
 *
 * Hard-capped well below MailCraft's own 25 MB because these are persisted on
 * the campaign document, and a BSON document cannot exceed 16 MB — base64
 * inflates by ~33%, so 25 MB of files would be ~33 MB of document and the save
 * would fail at send time, after the operator thought the campaign was ready.
 * Individual (one-off) sends are not persisted and keep the full 25 MB.
 */
export const MAX_BULK_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/**
 * Per-campaign send throttle — MailCraft's speed controls, persisted so the
 * worker paces THIS campaign the way the operator asked, rather than every
 * campaign sharing one global rate.
 */
export interface ICampaignThrottle {
  /** Milliseconds between recipients. The main rate control. */
  delayMs: number;
  /**
   * Random 0..jitterMs added to each delay. Perfectly regular sending is itself
   * a spam signal — jitter makes the cadence look human.
   */
  jitterMs: number;
  /** Retries for a TRANSIENT failure (4xx / throttling). Permanent ones never retry. */
  maxRetries: number;
  /** Base backoff, doubled per attempt. */
  backoffMs: number;
}

/** MailCraft's three presets, verbatim. */
export const THROTTLE_PRESETS: Record<string, ICampaignThrottle> = {
  safe: { delayMs: 15000, jitterMs: 5000, maxRetries: 2, backoffMs: 60000 },
  balanced: { delayMs: 8000, jitterMs: 2000, maxRetries: 2, backoffMs: 30000 },
  fast: { delayMs: 3000, jitterMs: 1000, maxRetries: 1, backoffMs: 15000 },
};

export interface IEmailCampaign extends Document {
  name: string;
  templateId: mongoose.Types.ObjectId;
  /** Files attached to every email in this campaign. */
  attachments: ICampaignAttachment[];
  /** Saved segment, or null when the campaign carries its own inline rules. */
  segmentId: mongoose.Types.ObjectId | null;
  /** Inline audience rules — used when segmentId is null. */
  audienceRules: ISegmentRules;

  /** Snapshot of the template's subject at send time; editable per campaign. */
  subject: string;
  previewText: string | null;
  fromName: string | null;
  fromEmail: string | null;
  replyTo: string | null;
  /** Applied to every email in the campaign (MailCraft supports bulk CC/BCC). */
  cc: string | null;
  bcc: string | null;
  /** How fast to send. Null falls back to the global config. */
  throttle: ICampaignThrottle | null;

  status: CampaignStatus;
  sendMode: SendMode;
  scheduledAt: Date | null;
  timezone: string;

  approvedBy: string | null;
  approvedAt: Date | null;
  createdBy: string;

  stats: ICampaignStats;

  queuedAt: Date | null;
  startedAt: Date | null;
  sentAt: Date | null;
  failureReason: string | null;

  createdAt: Date;
  updatedAt: Date;
}

const statsSchema = new Schema<ICampaignStats>(
  {
    totalRecipients: { type: Number, default: 0 },
    sent: { type: Number, default: 0 },
    delivered: { type: Number, default: 0 },
    opened: { type: Number, default: 0 },
    clicked: { type: Number, default: 0 },
    bounced: { type: Number, default: 0 },
    complained: { type: Number, default: 0 },
    unsubscribed: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    suppressed: { type: Number, default: 0 },
  },
  { _id: false },
);

const emailCampaignSchema = new Schema<IEmailCampaign>(
  {
    name: { type: String, required: true, trim: true },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: 'EmailTemplate',
      required: true,
    },
    attachments: {
      // A typed sub-schema, not [Mixed]: Mongoose's types reject an array of
      // Mixed here, and this also stops a malformed attachment being persisted.
      type: [
        new Schema<ICampaignAttachment>(
          {
            filename: { type: String, required: true },
            contentBase64: { type: String, required: true },
            contentType: { type: String, required: true },
            size: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    segmentId: {
      type: Schema.Types.ObjectId,
      ref: 'MarketingSegment',
      default: null,
    },
    audienceRules: {
      type: Schema.Types.Mixed,
      default: () => ({ audienceSource: AudienceSource.SUBSCRIBERS }),
    },

    subject: { type: String, required: true, trim: true },
    previewText: { type: String, default: null },
    fromName: { type: String, default: null },
    fromEmail: { type: String, default: null },
    replyTo: { type: String, default: null },
    cc: { type: String, default: null },
    bcc: { type: String, default: null },
    throttle: {
      type: new Schema<ICampaignThrottle>(
        {
          delayMs: { type: Number, required: true },
          jitterMs: { type: Number, default: 0 },
          maxRetries: { type: Number, default: 2 },
          backoffMs: { type: Number, default: 30000 },
        },
        { _id: false },
      ),
      default: null,
    },

    status: {
      type: String,
      enum: Object.values(CampaignStatus),
      default: CampaignStatus.DRAFT,
      index: true,
    },
    sendMode: {
      type: String,
      enum: Object.values(SendMode),
      default: SendMode.NOW,
    },
    scheduledAt: { type: Date, default: null },
    timezone: { type: String, default: 'Asia/Colombo' },

    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    createdBy: { type: String, required: true },

    stats: { type: statsSchema, default: () => ({}) },

    queuedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
  },
  { timestamps: true, collection: 'marketing_campaigns' },
);

// The scheduler worker polls this: "scheduled campaigns whose time has come".
emailCampaignSchema.index({ status: 1, scheduledAt: 1 });
emailCampaignSchema.index({ createdAt: -1 });

export const EMAIL_CAMPAIGN_MODEL = 'EmailCampaign';
export const EmailCampaignSchema = emailCampaignSchema;
