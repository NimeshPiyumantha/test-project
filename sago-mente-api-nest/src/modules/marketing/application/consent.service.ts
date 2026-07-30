/**
 * Ported from `sago-mente-backend/src/modules/marketing/consent.service.ts`.
 * Logic copied VERBATIM; seams are the function-module → @Injectable class shape,
 * `ConsentRecord.<static>` → the injected model, and the backend `logger` →
 * Nest's `Logger`. CONSENT_TEXTS and all method bodies are unchanged.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  CONSENT_RECORD_MODEL,
  ConsentAction,
  ConsentBasis,
  type IConsentRecord,
} from '../domain/consent-record.schema';

/**
 * Consent evidence (spec §14.1; redesign plan §4.4).
 *
 * This module records WHY an address was eligible. It never decides that one
 * must be mailed — global suppression outranks everything here (spec §10.12).
 */

function normalize(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The wording shown to registered accounts, versioned.
 *
 * Snapshotted onto every record rather than referenced, so editing this constant
 * cannot retroactively change what we claim someone agreed to. BUMP THE VERSION
 * when the text changes — an unversioned edit silently rewrites history.
 */
export const CONSENT_TEXTS = {
  legitimate_interest_v1: {
    version: 'legitimate-interest-v1',
    text:
      'You are receiving this because you hold a registered SAGO Mente account. ' +
      'We email registered members about the platform, its launch, and services ' +
      'relevant to their account. You can opt out at any time using the ' +
      'unsubscribe link in any email, and you will still receive essential ' +
      'account emails such as booking and payment confirmations.',
  },
  newsletter_v1: {
    version: 'newsletter-v1',
    text:
      'You asked to receive SAGO Mente news, events and offers, and confirmed ' +
      'your email address. You can unsubscribe at any time.',
  },
} as const;

export interface RecordConsentInput {
  email: string;
  basis: ConsentBasis;
  source: string;
  consentText?: string | null;
  consentTextVersion?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  actorId?: string | null;
}

@Injectable()
export class ConsentService {
  private readonly logger = new Logger(ConsentService.name);

  constructor(
    @InjectModel(CONSENT_RECORD_MODEL)
    private readonly model: Model<IConsentRecord>,
  ) {}

  /**
   * Appends a GRANTED record.
   *
   * Never de-duplicated: two grants from different sources are two facts, and
   * collapsing them would lose the history the log exists to hold.
   */
  async recordConsent(input: RecordConsentInput): Promise<IConsentRecord> {
    return this.model.create({
      email: normalize(input.email),
      action: ConsentAction.GRANTED,
      basis: input.basis,
      source: input.source,
      consentText: input.consentText ?? null,
      consentTextVersion: input.consentTextVersion ?? null,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      actorId: input.actorId ?? null,
    });
  }

  /** Appends a WITHDRAWN record. The suppression entry is what stops the mail. */
  async recordWithdrawal(input: {
    email: string;
    source: string;
    campaignId?: string | null;
    actorId?: string | null;
  }): Promise<IConsentRecord | null> {
    try {
      return await this.model.create({
        email: normalize(input.email),
        action: ConsentAction.WITHDRAWN,
        // A withdrawal revokes whatever basis applied; recording a basis on it
        // would imply we are still asserting one.
        basis: ConsentBasis.MANUAL,
        source: input.source,
        campaignId: input.campaignId ?? null,
        actorId: input.actorId ?? null,
      });
    } catch (err) {
      // Best-effort: the opt-out itself has already succeeded, and failing the
      // request over an audit write would tell the user their unsubscribe broke.
      this.logger.error(
        `marketing: consent withdrawal record failed (${input.email})`,
        err as Error,
      );
      return null;
    }
  }

  /**
   * Records the legitimate-interest basis for a registered account.
   *
   * Idempotent per (email, source): the CRM sync runs nightly, and a fresh record
   * on every pass would bury the real history under thousands of duplicates. The
   * FIRST assertion is the one that matters — it is when the relationship began.
   */
  async recordPlatformConsent(input: {
    email: string;
    source: string;
    actorId?: string | null;
  }): Promise<IConsentRecord | null> {
    const email = normalize(input.email);

    const existing = await this.model.findOne({
      email,
      action: ConsentAction.GRANTED,
      basis: ConsentBasis.LEGITIMATE_INTEREST,
      source: input.source,
    });
    if (existing) return existing;

    const copy = CONSENT_TEXTS.legitimate_interest_v1;
    return this.recordConsent({
      email,
      basis: ConsentBasis.LEGITIMATE_INTEREST,
      source: input.source,
      consentText: copy.text,
      consentTextVersion: copy.version,
      actorId: input.actorId ?? null,
    });
  }

  /** Full history for one address, newest first — the audit view. */
  async getConsentHistory(email: string): Promise<IConsentRecord[]> {
    return this.model.find({ email: normalize(email) }).sort({ createdAt: -1 }).lean();
  }

  /**
   * The current basis for an address, or null if none was ever recorded.
   *
   * Reads the newest record and reports null when it is a WITHDRAWAL — a withdrawn
   * address has no basis, even though earlier grants remain in the log.
   */
  async getCurrentBasis(email: string): Promise<ConsentBasis | null> {
    const latest = await this.model
      .findOne({ email: normalize(email) })
      .sort({ createdAt: -1 })
      .lean();

    if (!latest || latest.action === ConsentAction.WITHDRAWN) return null;
    return latest.basis;
  }
}
