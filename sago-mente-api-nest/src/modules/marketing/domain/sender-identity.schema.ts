/**
 * Ported VERBATIM from `sender-identity.model.ts`. Raw mongoose Schema —
 * keeps the pre('validate') domain-deriving hook and the partial-unique
 * default index. Model name `SenderIdentity` → collection
 * `marketing_sender_identities` (frozen).
 */
import mongoose, { Schema } from 'mongoose';

/**
 * A verified address marketing may send FROM (redesign plan §4.1).
 *
 * WHY THIS EXISTS
 *
 * Sender configuration used to be a singleton: one `fromEmail` on one settings
 * row. Campaigns could override it with a free-text string that was validated
 * against nothing — so "send as nuha@globaltna.com" was a hope, not a fact, and
 * an address SES had never heard of failed at transport time, mid-campaign,
 * per recipient.
 *
 * Pre-launch, marketing sends as several real people (Nuha, Kulakshi, Chathu…).
 * After launch everything moves to marketing@sagomente.com. With this model that
 * switch is a DATA change — add one row, mark it default, deactivate the rest.
 * No deploy.
 *
 * DOMAINS ARE NOT INTERCHANGEABLE. globaltna.com and sagomente.com each need
 * their own SES domain identity with their own DKIM/SPF/DMARC records; verifying
 * one does nothing for the other. `verificationStatus` is synced FROM SES rather
 * than set by hand, because an operator ticking "verified" on an unverified
 * domain is exactly the failure this model exists to prevent.
 */

export enum SenderVerificationStatus {
  /** Never checked against the provider. */
  UNVERIFIED = 'unverified',
  /** SES knows the identity but DNS has not propagated / been confirmed yet. */
  PENDING = 'pending',
  VERIFIED = 'verified',
  /** SES verified it once and has since revoked it (DNS records removed). */
  FAILED = 'failed',
}

export interface ISenderIdentity {
  _id: mongoose.Types.ObjectId;
  email: string;
  displayName: string;
  replyTo: string | null;
  /** Derived from email on save — SES verifies DOMAINS, so we group by it. */
  domain: string;
  verificationStatus: SenderVerificationStatus;
  lastCheckedAt: Date | null;
  lastCheckError: string | null;
  /** Used when a send names no identity. Exactly one row may hold this. */
  isDefault: boolean;
  active: boolean;
  /**
   * Marketing roles permitted to send as this identity. Empty = any role that
   * may send at all. Lets an Executive send as themselves but not as the CEO.
   */
  allowedRoles: string[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const senderIdentitySchema = new Schema<ISenderIdentity>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    displayName: { type: String, required: true, trim: true },
    replyTo: { type: String, default: null, lowercase: true, trim: true },
    domain: { type: String, required: true, lowercase: true, trim: true, index: true },
    verificationStatus: {
      type: String,
      enum: Object.values(SenderVerificationStatus),
      default: SenderVerificationStatus.UNVERIFIED,
      index: true,
    },
    lastCheckedAt: { type: Date, default: null },
    lastCheckError: { type: String, default: null },
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true, index: true },
    allowedRoles: { type: [String], default: [] },
    createdBy: { type: String, required: true },
  },
  { timestamps: true, collection: 'marketing_sender_identities' },
);

/**
 * Keep `domain` in step with `email` automatically.
 *
 * Derived rather than supplied: a hand-entered domain that disagrees with the
 * address would silently break the SES verification lookup, and the mismatch
 * would be invisible in the UI.
 */
senderIdentitySchema.pre('validate', function (next) {
  if (this.email) this.domain = this.email.split('@')[1] ?? '';
  next();
});

/**
 * At most one default.
 *
 * A partial unique index, not application logic: two concurrent "make this the
 * default" requests would both pass a findOne-then-write check and leave two
 * defaults, after which which identity a campaign sends as depends on document
 * order. The database is the only place this can be enforced honestly.
 */
senderIdentitySchema.index(
  { isDefault: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } },
);

export const SENDER_IDENTITY_MODEL = 'SenderIdentity';
export const SenderIdentitySchema = senderIdentitySchema;
