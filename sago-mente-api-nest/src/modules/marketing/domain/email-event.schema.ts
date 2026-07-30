/**
 * Ported VERBATIM from `email-event.model.ts`. Raw mongoose Schema.
 * Model name `EmailEvent` → collection `marketing_email_events` (frozen).
 *
 * KEEPS the providerEventId partial-unique index repair — this module now owns
 * it. `ensureMarketingEventIndexes()` (a DB-config startup task in the backend)
 * drops the old `{ unique, sparse }` index so existing environments repair
 * themselves; that startup repair belongs to this module post-migration.
 */
import mongoose, { Document, Schema } from 'mongoose';

/**
 * Raw delivery/engagement events from SES (spec §11).
 *
 * This is an append-only log kept ALONGSIDE the aggregate counters on the
 * campaign. The counters are what the dashboard reads (fast); this log is what
 * you use to prove what actually happened, and to rebuild the counters if they
 * ever drift.
 *
 * `providerEventId` is uniquely indexed because SNS delivers AT LEAST ONCE —
 * the same bounce can legitimately arrive twice, and without this a single
 * bounce would be counted repeatedly. The duplicate insert failing IS the
 * dedupe mechanism.
 */

export enum EmailEventType {
  SENT = 'sent',
  DELIVERED = 'delivered',
  OPENED = 'opened',
  CLICKED = 'clicked',
  BOUNCED = 'bounced',
  COMPLAINED = 'complained',
  UNSUBSCRIBED = 'unsubscribed',
  FAILED = 'failed',
}

export interface IEmailEvent extends Document {
  campaignId: mongoose.Types.ObjectId | null;
  recipientId: mongoose.Types.ObjectId | null;
  email: string;
  eventType: EmailEventType;
  /** Provider's unique id for THIS event. The idempotency key for SNS retries. */
  providerEventId: string | null;
  providerMessageId: string | null;
  /** Raw provider payload — bounce subtype, clicked link, user agent, … */
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const emailEventSchema = new Schema<IEmailEvent>(
  {
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'EmailCampaign',
      default: null,
      index: true,
    },
    recipientId: {
      type: Schema.Types.ObjectId,
      ref: 'CampaignRecipient',
      default: null,
    },
    email: { type: String, required: true, lowercase: true, index: true },
    eventType: {
      type: String,
      enum: Object.values(EmailEventType),
      required: true,
      index: true,
    },
    providerEventId: { type: String, default: null },
    providerMessageId: { type: String, default: null },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'marketing_email_events' },
);

/**
 * Unique on providerEventId — but ONLY for real provider events.
 *
 * This was `{ unique: true, sparse: true }`, which does not work here and broke
 * sending outright. `sparse` exempts documents where the field is ABSENT; the
 * field above has `default: null`, so it is always PRESENT. Every internally
 * generated event — campaign sends, MailCraft sends, unsubscribes, none of which
 * have a provider id — therefore indexed under the same `null` key, and the
 * SECOND one ever written died with:
 *
 *   E11000 duplicate key error ... index: providerEventId_1 dup key: { providerEventId: null }
 *
 * One send worked; the next did not. `partialFilterExpression` indexes only
 * documents whose providerEventId is a string, so nulls are genuinely exempt
 * while SNS redeliveries still dedupe — which is the whole point of the index.
 *
 * `default: null` is deliberately kept: the field is part of the document's
 * shape (IEmailEvent types it `string | null`) and readers rely on it. The index
 * is what had to change, not the data.
 *
 * Changing index OPTIONS is not something Mongo does in place — the old index
 * must be dropped first. `ensureMarketingEventIndexes()` in db.config.ts does
 * that at startup, so existing environments repair themselves.
 */
emailEventSchema.index(
  { providerEventId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerEventId: { $type: 'string' } },
  },
);
emailEventSchema.index({ campaignId: 1, eventType: 1 });

export const EMAIL_EVENT_MODEL = 'EmailEvent';
export const EmailEventSchema = emailEventSchema;
