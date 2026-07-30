/**
 * Ported VERBATIM from `suppression-entry.model.ts`. Raw mongoose Schema.
 * Model name `SuppressionEntry` → collection `marketing_suppressions` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * The do-not-email list. This is the compliance backstop for the whole module.
 *
 * Spec §6.11: "Do not remove unsubscribe history even if the contact is
 * re-imported later." That is exactly why suppression lives in its OWN
 * collection keyed by email, rather than as a status on the subscriber/contact:
 * those records can be deleted, re-imported, or edited, and the suppression must
 * survive all of it. Every send path checks here LAST, after every other filter.
 */

export enum SuppressionReason {
  UNSUBSCRIBED = 'unsubscribed',
  /** Hard bounce reported by SES. */
  BOUNCED = 'bounced',
  /** Spam complaint reported by SES. Legally and reputationally the worst one. */
  COMPLAINED = 'complained',
  /** Blocked by hand from the admin panel. */
  MANUAL = 'manual',
}

export interface ISuppressionEntry extends Document {
  /** Lowercased. The unique key — one entry per address, ever. */
  email: string;
  reason: SuppressionReason;
  /** Free-text origin: campaign id, "sns:bounce", "admin:<id>", "import", … */
  source: string | null;
  /** Admin user id when reason = MANUAL. */
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const suppressionEntrySchema = new Schema<ISuppressionEntry>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    reason: {
      type: String,
      enum: Object.values(SuppressionReason),
      required: true,
      index: true,
    },
    source: { type: String, default: null },
    createdBy: { type: String, default: null },
  },
  { timestamps: true, collection: 'marketing_suppressions' },
);

export const SUPPRESSION_ENTRY_MODEL = 'SuppressionEntry';
export const SuppressionEntrySchema = suppressionEntrySchema;
