/**
 * Subscriber administration slice ported from
 * `sago-mente-backend/src/modules/marketing/marketing-subscriber.service.ts`.
 *
 * Public double-opt-in and resend-verification remain with the marketing mail
 * transport slice. This service owns the two operations that do not send mail:
 * paginated administration and status changes.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  MARKETING_SUBSCRIBER_MODEL,
  SubscriberSource,
  SubscriberStatus,
  type IMarketingSubscriber,
} from '../domain/marketing-subscriber.schema';
import { SuppressionReason } from '../domain/suppression-entry.schema';
import { SuppressionService } from './suppression.service';
import { MarketingMailService } from './marketing-mail.service';
import { ConsentService, CONSENT_TEXTS } from './consent.service';
import { ConsentBasis } from '../domain/consent-record.schema';
import {
  MARKETING_CONTACT_MODEL,
  ContactStatus,
  type IMarketingContact,
} from '../domain/marketing-contact.schema';
import {
  CAMPAIGN_RECIPIENT_MODEL,
  type ICampaignRecipient,
} from '../domain/campaign-recipient.schema';
import {
  EMAIL_CAMPAIGN_MODEL,
  type IEmailCampaign,
} from '../domain/email-campaign.schema';
import {
  EMAIL_EVENT_MODEL,
  EmailEventType,
  type IEmailEvent,
} from '../domain/email-event.schema';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SubscribeInput {
  email: string;
  name?: string | null;
  source?: SubscriberSource;
  interests?: string[];
  country?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export type SubscribeOutcome =
  'created' | 'resent' | 'resubscribed' | 'already_verified' | 'suppressed';

@Injectable()
export class MarketingSubscriberService {
  private readonly logger = new Logger(MarketingSubscriberService.name);

  constructor(
    @InjectModel(MARKETING_SUBSCRIBER_MODEL)
    private readonly model: Model<IMarketingSubscriber>,
    private readonly suppression: SuppressionService,
    private readonly mail: MarketingMailService,
    private readonly consent: ConsentService,
    @InjectModel(MARKETING_CONTACT_MODEL)
    private readonly contactModel: Model<IMarketingContact>,
    @InjectModel(CAMPAIGN_RECIPIENT_MODEL)
    private readonly recipientModel: Model<ICampaignRecipient>,
    @InjectModel(EMAIL_CAMPAIGN_MODEL)
    private readonly campaignModel: Model<IEmailCampaign>,
    @InjectModel(EMAIL_EVENT_MODEL)
    private readonly eventModel: Model<IEmailEvent>,
  ) {}

  async subscribe(input: SubscribeInput): Promise<SubscribeOutcome> {
    const email = input.email.trim().toLowerCase();
    if (!email || !EMAIL_RE.test(email)) {
      throw ApiException.badRequest('Enter a valid email address');
    }

    const reason = await this.suppression.getSuppressionReason(email);
    let reOptIn = false;
    if (reason) {
      if (reason !== SuppressionReason.UNSUBSCRIBED) return 'suppressed';
      await this.suppression.unsuppressEmail(email);
      reOptIn = true;
    }

    const existing = await this.model.findOne({ email });
    if (existing?.status === SubscriberStatus.VERIFIED) {
      return 'already_verified';
    }

    const { token, hash, expiresAt } = this.mail.createVerifyToken();
    if (existing) {
      existing.status = SubscriberStatus.PENDING;
      existing.verifyTokenHash = hash;
      existing.verifyTokenExpiresAt = expiresAt;
      if (input.name) existing.name = input.name;
      await existing.save();
      await this.sendVerificationEmail(email, existing.name, token);
      return reOptIn ? 'resubscribed' : 'resent';
    }

    await this.model.create({
      email,
      name: input.name ?? null,
      status: SubscriberStatus.PENDING,
      source: input.source ?? SubscriberSource.FOOTER,
      interests: input.interests ?? [],
      country: input.country ?? null,
      consentAccepted: true,
      consentTimestamp: new Date(),
      consentIp: input.ip ?? null,
      consentUserAgent: input.userAgent ?? null,
      verifyTokenHash: hash,
      verifyTokenExpiresAt: expiresAt,
    });
    await this.sendVerificationEmail(email, input.name ?? null, token);
    return reOptIn ? 'resubscribed' : 'created';
  }

  async verifySubscriber(token: string): Promise<IMarketingSubscriber> {
    if (!token?.trim()) {
      throw ApiException.badRequest('Verification token is required');
    }
    const subscriber = await this.model.findOne({
      verifyTokenHash: this.mail.hashVerifyToken(token.trim()),
      verifyTokenExpiresAt: { $gt: new Date() },
    });
    if (!subscriber) {
      throw ApiException.badRequest(
        'This verification link is invalid or has expired',
      );
    }
    if (await this.suppression.isSuppressed(subscriber.email)) {
      throw ApiException.badRequest('This email address has been unsubscribed');
    }

    subscriber.status = SubscriberStatus.VERIFIED;
    subscriber.verifiedAt = new Date();
    subscriber.verifyTokenHash = null;
    subscriber.verifyTokenExpiresAt = null;
    await subscriber.save();

    await this.consent
      .recordConsent({
        email: subscriber.email,
        basis: ConsentBasis.EXPLICIT_OPT_IN,
        source: subscriber.source,
        consentText: CONSENT_TEXTS.newsletter_v1.text,
        consentTextVersion: CONSENT_TEXTS.newsletter_v1.version,
        ipAddress: subscriber.consentIp,
        userAgent: subscriber.consentUserAgent,
      })
      .catch((err) =>
        this.logger.error(
          `marketing: consent record failed (${subscriber.email})`,
          err as Error,
        ),
      );
    await this.sendWelcomeEmail(subscriber.email, subscriber.name);
    return subscriber;
  }

  async unsubscribeContext(email: string, token: string) {
    const normalized = email.trim().toLowerCase();
    if (
      !normalized ||
      !EMAIL_RE.test(normalized) ||
      !this.mail.verifyUnsubscribeToken(normalized, token)
    ) {
      return { valid: false, email: null, alreadyUnsubscribed: false };
    }
    return {
      valid: true,
      email: normalized,
      alreadyUnsubscribed: await this.suppression.isSuppressed(normalized),
    };
  }

  async unsubscribe(
    email: string,
    token: string,
    source = 'unsubscribe-link',
    campaignId?: string | null,
  ): Promise<void> {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !EMAIL_RE.test(normalized)) {
      throw ApiException.badRequest('A valid email address is required');
    }
    if (!this.mail.verifyUnsubscribeToken(normalized, token)) {
      throw ApiException.badRequest('This unsubscribe link is invalid');
    }

    // Compliance backstop first: a crash after this write remains fail-safe.
    await this.suppression.suppressEmail(
      normalized,
      SuppressionReason.UNSUBSCRIBED,
      { source },
    );
    await Promise.all([
      this.model.updateOne(
        { email: normalized },
        {
          $set: {
            status: SubscriberStatus.UNSUBSCRIBED,
            unsubscribedAt: new Date(),
          },
        },
      ),
      this.contactModel.updateOne(
        { email: normalized },
        { $set: { status: ContactStatus.UNSUBSCRIBED } },
      ),
    ]);
    await Promise.all([
      this.recordUnsubscribeEvent(normalized, campaignId ?? null),
      this.consent.recordWithdrawal({
        email: normalized,
        source,
        campaignId: campaignId ?? null,
      }),
    ]);
  }

  async resendVerification(id: string): Promise<void> {
    const subscriber = await this.model.findById(id);
    if (!subscriber) throw ApiException.notFound('Subscriber not found');
    if (subscriber.status === SubscriberStatus.VERIFIED) {
      throw ApiException.badRequest('This subscriber is already verified');
    }
    if (await this.suppression.isSuppressed(subscriber.email)) {
      throw ApiException.badRequest('This email address is suppressed');
    }
    const { token, hash, expiresAt } = this.mail.createVerifyToken();
    subscriber.verifyTokenHash = hash;
    subscriber.verifyTokenExpiresAt = expiresAt;
    subscriber.status = SubscriberStatus.PENDING;
    await subscriber.save();
    await this.sendVerificationEmail(subscriber.email, subscriber.name, token);
  }

  async listSubscribers(filters: {
    status?: string;
    source?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const query: Record<string, unknown> = {};
    if (filters.status) query.status = filters.status;
    if (filters.source) query.source = filters.source;
    if (filters.search?.trim()) {
      const safe = filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(safe, 'i');
      query.$or = [{ email: rx }, { name: rx }];
    }

    const [docs, total] = await Promise.all([
      this.model
        .find(query)
        .select('-verifyTokenHash')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.model.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  /**
   * Moving a subscriber to an opted-out status also writes the suppression
   * entry. Campaign audience construction trusts that durable list, not merely
   * the subscriber status.
   */
  async updateSubscriberStatus(
    id: string,
    status: SubscriberStatus,
    adminId: string,
  ): Promise<IMarketingSubscriber> {
    const subscriber = await this.model.findById(id);
    if (!subscriber) throw ApiException.notFound('Subscriber not found');

    const optedOut = [
      SubscriberStatus.UNSUBSCRIBED,
      SubscriberStatus.SUPPRESSED,
      SubscriberStatus.BOUNCED,
      SubscriberStatus.COMPLAINED,
    ];

    if (optedOut.includes(status)) {
      const reason =
        status === SubscriberStatus.BOUNCED
          ? SuppressionReason.BOUNCED
          : status === SubscriberStatus.COMPLAINED
            ? SuppressionReason.COMPLAINED
            : status === SubscriberStatus.UNSUBSCRIBED
              ? SuppressionReason.UNSUBSCRIBED
              : SuppressionReason.MANUAL;
      await this.suppression.suppressEmail(subscriber.email, reason, {
        source: 'admin',
        createdBy: adminId,
      });
      if (status === SubscriberStatus.UNSUBSCRIBED) {
        subscriber.unsubscribedAt = new Date();
      }
    } else if (status === SubscriberStatus.VERIFIED) {
      // Re-verifying by hand explicitly overrides the durable block.
      await this.suppression.unsuppressEmail(subscriber.email);
      subscriber.verifiedAt = subscriber.verifiedAt ?? new Date();
    }

    subscriber.status = status;
    await subscriber.save();
    return subscriber;
  }

  private async sendVerificationEmail(
    email: string,
    name: string | null,
    token: string,
  ): Promise<void> {
    if (!(await this.mail.isConfigured())) {
      this.logger.warn(
        `marketing: mail not configured — verification email skipped (${email})`,
      );
      return;
    }
    const greeting = name ? `Hi ${name},` : 'Hi,';
    try {
      await this.mail.send({
        to: email,
        subject: 'Confirm your SAGO subscription',
        html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.6;"><h1 style="font-size:20px;margin:0 0 16px;">Confirm your subscription</h1><p>${greeting}</p><p>Please confirm your email address to start receiving SAGO updates.</p><p><a href="${this.mail.verifyUrl(token)}">Confirm subscription</a></p><p>If you didn't request this, you can safely ignore this email.</p></div>`,
      });
    } catch (err) {
      this.logger.error(
        `marketing: verification email failed (${email})`,
        err as Error,
      );
    }
  }

  private async sendWelcomeEmail(
    email: string,
    name: string | null,
  ): Promise<void> {
    if (!(await this.mail.isConfigured())) return;
    try {
      await this.mail.send({
        to: email,
        subject: 'Welcome to SAGO',
        html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.6;"><h1>You're subscribed 🎉</h1><p>${name ? `Hi ${name},` : 'Hi,'}</p><p>Thanks for confirming. You'll now receive SAGO news, events and offers.</p></div>`,
      });
    } catch (err) {
      this.logger.error(
        `marketing: welcome email failed (${email})`,
        err as Error,
      );
    }
  }

  private async recordUnsubscribeEvent(
    email: string,
    campaignId: string | null,
  ): Promise<void> {
    try {
      const recipient =
        campaignId && mongoose.isValidObjectId(campaignId)
          ? await this.recipientModel.findOne({ campaignId, email })
          : null;
      await this.eventModel.create({
        campaignId: recipient?.campaignId ?? null,
        recipientId: recipient?._id ?? null,
        email,
        eventType: EmailEventType.UNSUBSCRIBED,
        providerEventId: recipient
          ? `unsub:${recipient._id}`
          : `unsub:${email}`,
        providerMessageId: null,
        metadata: { source: 'unsubscribe-link' },
      });
      if (recipient) {
        await Promise.all([
          this.recipientModel.updateOne(
            { _id: recipient._id, unsubscribedAt: null },
            { $set: { unsubscribedAt: new Date() } },
          ),
          this.campaignModel.updateOne(
            { _id: recipient.campaignId },
            { $inc: { 'stats.unsubscribed': 1 } },
          ),
        ]);
      }
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: number }).code === 11000
      ) {
        return;
      }
      this.logger.error(
        `marketing: failed to record unsubscribe event (${email})`,
        err as Error,
      );
    }
  }
}
