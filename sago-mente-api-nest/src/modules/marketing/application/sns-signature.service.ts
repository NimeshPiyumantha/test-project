/**
 * Ported from `sago-mente-backend/src/modules/marketing/sns-signature.ts`.
 * Logic copied VERBATIM; seams are the function-module → @Injectable class shape,
 * `appConfig.marketing.snsTopicArn` → `ConfigService.get('MARKETING_SNS_TOPIC_ARN')`,
 * and the backend `logger` → Nest's `Logger`. The signing-field order, host
 * allow-list, replay bound and canonical-string construction are unchanged.
 */
import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema';

/**
 * Amazon SNS message signature verification (spec §14, P0).
 *
 * The webhook that consumes SES delivery events is necessarily public — AWS has
 * no session and sends no cookies — and it is CSRF-exempt for the same reason.
 * Signature verification is therefore the ONLY thing standing between the open
 * internet and our suppression list.
 *
 * The stakes are concrete. `applyEvent` suppresses an address permanently on a
 * hard bounce or complaint. An unverified endpoint lets anyone POST a forged
 * complaint for any address and silently blacklist it — a targeted denial of
 * email against arbitrary users, with no audit trail distinguishing it from a
 * real one. Forged open/click events additionally corrupt campaign analytics.
 *
 * The verification is standard SNS:
 *
 *   1. SigningCertURL must be HTTPS on an AWS-controlled host. This check comes
 *      FIRST and is not negotiable: without it an attacker supplies their own
 *      cert URL, signs the payload with their own key, and every subsequent step
 *      passes happily.
 *   2. The signature is checked over a canonical string built from a FIXED field
 *      list in a FIXED order — not over the raw body. Fields outside the list
 *      are unsigned and must never be trusted.
 *   3. TopicArn must match the one we expect, so a valid signature from some
 *      other SNS topic (anyone's — the cert is public) cannot feed us events.
 *   4. Timestamp must be recent, to bound replay of a captured message.
 *
 * Certificates are cached: SES sends one notification per recipient per event
 * type, so a campaign to 50,000 people would otherwise mean 50,000 cert fetches
 * of the same handful of URLs.
 */

/** Canonical signing field order, per SNS. Order is part of the protocol. */
const SIGNING_FIELDS: Record<string, string[]> = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: [
    'Message',
    'MessageId',
    'SubscribeURL',
    'Timestamp',
    'Token',
    'TopicArn',
    'Type',
  ],
  UnsubscribeConfirmation: [
    'Message',
    'MessageId',
    'SubscribeURL',
    'Timestamp',
    'Token',
    'TopicArn',
    'Type',
  ],
};

/** How old a message may be before we treat it as a replay. */
const MAX_MESSAGE_AGE_MS = 60 * 60 * 1000; // 1 hour

const CERT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CERT_FETCH_TIMEOUT_MS = 5_000;
const MAX_CERT_BYTES = 32 * 1024;

export interface SnsMessage {
  Type?: string;
  MessageId?: string;
  Token?: string;
  TopicArn?: string;
  Subject?: string;
  Message?: string;
  Timestamp?: string;
  SignatureVersion?: string;
  Signature?: string;
  SigningCertURL?: string;
  SigningCertUrl?: string;
  SubscribeURL?: string;
  [key: string]: unknown;
}

export type SnsVerifyResult = { ok: true } | { ok: false; reason: string };

/**
 * Only AWS may host the signing certificate.
 *
 * Matches `sns.<region>.amazonaws.com` and the China / GovCloud equivalents.
 * A substring check like `url.includes("amazonaws.com")` would be trivially
 * defeated by `https://evil.com/?x=amazonaws.com`, so this parses the URL and
 * tests the HOST — the only field an attacker cannot spoof.
 */
function isTrustedCertUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (url.protocol !== 'https:') return false;

  return /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname);
}

/**
 * Builds the exact string SNS signed.
 *
 * Every present field contributes "Name\nValue\n". Absent optional fields
 * (Subject on a Notification without one) are SKIPPED entirely rather than
 * emitted empty — emitting them would produce a different string and every
 * signature would fail.
 */
function canonicalString(message: SnsMessage, fields: string[]): string {
  let out = '';
  for (const field of fields) {
    const value = message[field];
    if (value === undefined || value === null) continue;
    out += `${field}\n${String(value)}\n`;
  }
  return out;
}

@Injectable()
export class SnsSignatureService {
  private readonly logger = new Logger(SnsSignatureService.name);
  private readonly certCache = new Map<string, { pem: string; fetchedAt: number }>();

  constructor(private readonly config: ConfigService<Env, true>) {}

  private expectedTopicArn(): string {
    return this.config.get('MARKETING_SNS_TOPIC_ARN', { infer: true });
  }

  private async fetchCertificate(url: string): Promise<string> {
    const cached = this.certCache.get(url);
    if (cached && Date.now() - cached.fetchedAt < CERT_CACHE_TTL_MS) {
      return cached.pem;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CERT_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`certificate fetch returned ${res.status}`);

      const pem = await res.text();
      if (pem.length > MAX_CERT_BYTES) throw new Error('certificate is implausibly large');
      if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
        throw new Error('certificate response is not PEM');
      }

      this.certCache.set(url, { pem, fetchedAt: Date.now() });
      return pem;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Verifies an SNS envelope. Returns a reason rather than throwing so the caller
   * can log precisely which control rejected the message without leaking the
   * payload.
   */
  async verifySnsMessage(message: SnsMessage): Promise<SnsVerifyResult> {
    const type = message.Type;
    if (!type || !SIGNING_FIELDS[type]) {
      return { ok: false, reason: `unsupported SNS message type: ${type ?? 'missing'}` };
    }

    const signature = message.Signature;
    // AWS spells this SigningCertURL; some SDKs and older docs use SigningCertUrl.
    const certUrl = message.SigningCertURL ?? message.SigningCertUrl;

    if (!signature) return { ok: false, reason: 'missing Signature' };
    if (!certUrl) return { ok: false, reason: 'missing SigningCertURL' };

    if (!isTrustedCertUrl(certUrl)) {
      return { ok: false, reason: 'SigningCertURL is not an AWS SNS host' };
    }

    // Topic pinning. Without this, ANY AWS customer could point an SNS topic at
    // this endpoint and their messages would carry a perfectly valid signature.
    const expectedArn = this.expectedTopicArn();
    if (!expectedArn) {
      return {
        ok: false,
        reason:
          'MARKETING_SNS_TOPIC_ARN is not configured — refusing to trust provider events',
      };
    }
    if (message.TopicArn !== expectedArn) {
      return { ok: false, reason: 'TopicArn does not match the configured topic' };
    }

    // Replay bound. A captured message stays validly signed forever, so age is the
    // only thing limiting how long it can be replayed. Event-level dedupe
    // (EmailEvent.providerEventId) is the second layer.
    const timestamp = message.Timestamp ? Date.parse(message.Timestamp) : NaN;
    if (Number.isNaN(timestamp)) return { ok: false, reason: 'missing or unparseable Timestamp' };
    const age = Date.now() - timestamp;
    if (age > MAX_MESSAGE_AGE_MS) return { ok: false, reason: 'message is too old' };
    // Tolerate small negative skew (our clock behind AWS's), reject the absurd.
    if (age < -MAX_MESSAGE_AGE_MS)
      return { ok: false, reason: 'message is timestamped in the future' };

    const version = message.SignatureVersion ?? '1';
    // SNS signature version 1 = SHA1, version 2 = SHA256. Anything else is not a
    // thing AWS produces, so refuse rather than guess an algorithm.
    const algorithm =
      version === '1' ? 'RSA-SHA1' : version === '2' ? 'RSA-SHA256' : null;
    if (!algorithm) return { ok: false, reason: `unsupported SignatureVersion: ${version}` };

    let pem: string;
    try {
      pem = await this.fetchCertificate(certUrl);
    } catch (err) {
      this.logger.error(`marketing: SNS certificate fetch failed (${certUrl})`, err as Error);
      return { ok: false, reason: 'could not fetch the signing certificate' };
    }

    const payload = canonicalString(message, SIGNING_FIELDS[type]);

    let valid: boolean;
    try {
      const verifier = crypto.createVerify(algorithm);
      verifier.update(payload, 'utf8');
      valid = verifier.verify(pem, signature, 'base64');
    } catch (err) {
      this.logger.error('marketing: SNS signature verification threw', err as Error);
      return { ok: false, reason: 'signature could not be verified' };
    }

    if (!valid) return { ok: false, reason: 'signature does not match' };

    return { ok: true };
  }

  /** Test seam — the cert cache is process-global and would leak between tests. */
  clearCertCache(): void {
    this.certCache.clear();
  }
}
