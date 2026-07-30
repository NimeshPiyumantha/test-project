/**
 * Ported VERBATIM from `consent-record.model.ts`. Raw mongoose Schema.
 * Model name `ConsentRecord` → collection `marketing_consent_records` (frozen).
 */
import mongoose, { Schema } from 'mongoose';

/**
 * Consent evidence (spec §11, §14 P2; redesign plan §4.4).
 *
 * WHY A RECORD AND NOT A FIELD
 *
 * MarketingSubscriber already has consentAccepted/consentTimestamp/consentIp.
 * Those are single-valued and overwritten, so they answer "does this address
 * consent NOW" but not "on what basis were they emailed in AUGUST" — which is
 * the only question that matters when someone complains, and the one a regulator
 * asks. Consent has a history: granted, withdrawn, re-granted under a different
 * basis. A field cannot express that; an append-only log can.
 *
 * WHY LEGITIMATE INTEREST EXISTS HERE
 *
 * Registered Users and Providers only ever agreed to the Terms of Service —
 * there is no marketing-consent field on their accounts. The approved basis for
 * emailing them about the platform they signed up for is legitimate interest /
 * existing relationship, with a working opt-out on every send. That is a real
 * lawful basis, but it is only defensible if it is RECORDED: what basis, from
 * what source, when, and against which consent text. Asserting it after the fact
 * is not evidence.
 *
 * Global suppression always wins over anything recorded here (spec §10.12). This
 * model records WHY someone was eligible, never that they must be mailed.
 */

export enum ConsentBasis {
  /** Verified double opt-in. The strongest basis we hold. */
  EXPLICIT_OPT_IN = 'explicit_opt_in',
  /** Existing relationship with a registered account, with opt-out. */
  LEGITIMATE_INTEREST = 'legitimate_interest',
  /** Consent asserted by whoever supplied an imported list. Weakest — the claim
   *  is the importer's, not ours, so the actor is recorded alongside it. */
  IMPORTED_DECLARED = 'imported_declared',
  /** Staff recorded consent obtained offline (an event sign-up sheet, a call). */
  MANUAL = 'manual',
}

export enum ConsentAction {
  GRANTED = 'granted',
  WITHDRAWN = 'withdrawn',
}

export interface IConsentRecord {
  _id: mongoose.Types.ObjectId;
  email: string;
  action: ConsentAction;
  basis: ConsentBasis;
  /** Where it came from: "platform_registration", "footer", "import:<batchId>"… */
  source: string;
  /**
   * The exact wording shown at the time, and its version.
   *
   * Stored as TEXT, not a reference: "they agreed to consent text v3" is
   * worthless once v3 has been edited. The evidence has to be a snapshot.
   */
  consentText: string | null;
  consentTextVersion: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  /** Staff member, when recorded on someone's behalf. */
  actorId: string | null;
  /** The campaign that prompted a withdrawal, when known. */
  campaignId: mongoose.Types.ObjectId | null;
  createdAt: Date;
}

const consentRecordSchema = new Schema<IConsentRecord>(
  {
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    action: { type: String, enum: Object.values(ConsentAction), required: true },
    basis: { type: String, enum: Object.values(ConsentBasis), required: true, index: true },
    source: { type: String, required: true },
    consentText: { type: String, default: null },
    consentTextVersion: { type: String, default: null },
    ipAddress: { type: String, default: null },
    userAgent: { type: String, default: null },
    actorId: { type: String, default: null },
    campaignId: { type: Schema.Types.ObjectId, ref: 'EmailCampaign', default: null },
  },
  {
    // createdAt only. This log is APPEND-ONLY — an updatable consent record is
    // not evidence of anything, because it can be rewritten after the complaint.
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'marketing_consent_records',
  },
);

/** "What is the current consent state for this address" — the hot path. */
consentRecordSchema.index({ email: 1, createdAt: -1 });

export const CONSENT_RECORD_MODEL = 'ConsentRecord';
export const ConsentRecordSchema = consentRecordSchema;
