/**
 * Ported VERBATIM from `marketing-subscriber.model.ts`. Raw mongoose Schema.
 * Model name `MarketingSubscriber` → collection `marketing_subscribers` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * A public marketing subscriber — someone who gave us their email on the website
 * (footer form, landing page, event, …) and consented to marketing contact.
 *
 * Distinct from a platform `user`: a subscriber has no login and may never become
 * a customer. Distinct from a MarketingContact, which is a CRM record for a
 * company/person the marketing team manages.
 */

export enum SubscriberStatus {
  /** Signed up, verification email sent, link not yet clicked. Not mailable. */
  PENDING = 'pending',
  /** Double opt-in complete. The only status that receives campaigns. */
  VERIFIED = 'verified',
  UNSUBSCRIBED = 'unsubscribed',
  /** Hard bounce — the address does not exist. */
  BOUNCED = 'bounced',
  /** Marked us as spam. Never mail again; SES will suspend us if we do. */
  COMPLAINED = 'complained',
  /** Manually blocked by an admin. */
  SUPPRESSED = 'suppressed',
}

/** Statuses that may receive a marketing campaign. Everything else is excluded. */
export const MAILABLE_SUBSCRIBER_STATUSES: SubscriberStatus[] = [SubscriberStatus.VERIFIED];

export enum SubscriberSource {
  FOOTER = 'footer',
  LANDING_PAGE = 'landing_page',
  SOCIAL_MEDIA = 'social_media',
  EVENT = 'event',
  WEBINAR = 'webinar',
  CAMPAIGN = 'campaign',
  IMPORT = 'import',
  MANUAL = 'manual',
}

export interface IMarketingSubscriber extends Document {
  /** Always lowercased — duplicate detection depends on it (spec §8 Database Rule). */
  email: string;
  name: string | null;
  status: SubscriberStatus;
  source: SubscriberSource;
  interests: string[];
  country: string | null;

  /** Consent record — kept for the lifetime of the subscriber (spec §6.3). */
  consentAccepted: boolean;
  consentTimestamp: Date | null;
  consentIp: string | null;
  consentUserAgent: string | null;

  /** SHA-256 of the double-opt-in token. The raw token only ever exists in the email. */
  verifyTokenHash: string | null;
  verifyTokenExpiresAt: Date | null;
  verifiedAt: Date | null;

  unsubscribedAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;

  lastCampaignAt: Date | null;
  /**
   * A test fixture, not a real person. EXCLUDED from every audience.
   * See the same field on MarketingContact for the full reasoning.
   */
  isTest: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const marketingSubscriberSchema = new Schema<IMarketingSubscriber>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    name: { type: String, default: null, trim: true },
    status: {
      type: String,
      enum: Object.values(SubscriberStatus),
      default: SubscriberStatus.PENDING,
      index: true,
    },
    source: {
      type: String,
      enum: Object.values(SubscriberSource),
      default: SubscriberSource.FOOTER,
      index: true,
    },
    interests: { type: [String], default: [] },
    country: { type: String, default: null },

    consentAccepted: { type: Boolean, default: true },
    consentTimestamp: { type: Date, default: null },
    consentIp: { type: String, default: null },
    consentUserAgent: { type: String, default: null },

    verifyTokenHash: { type: String, default: null },
    verifyTokenExpiresAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },

    unsubscribedAt: { type: Date, default: null },
    bouncedAt: { type: Date, default: null },
    complainedAt: { type: Date, default: null },

    lastCampaignAt: { type: Date, default: null },
    isTest: { type: Boolean, default: false, index: true },
  },
  { timestamps: true, collection: 'marketing_subscribers' },
);

// Audience queries always filter on status, usually narrowed by source/interests.
marketingSubscriberSchema.index({ status: 1, createdAt: -1 });
marketingSubscriberSchema.index({ status: 1, interests: 1 });

export const MARKETING_SUBSCRIBER_MODEL = 'MarketingSubscriber';
export const MarketingSubscriberSchema = marketingSubscriberSchema;
