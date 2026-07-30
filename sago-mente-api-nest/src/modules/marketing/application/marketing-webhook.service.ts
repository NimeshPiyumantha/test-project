/**
 * Ported from `sago-mente-backend/src/modules/marketing/marketing-webhook.service.ts`.
 * Logic copied VERBATIM; seams are the function-module → @Injectable class shape,
 * the model statics → injected models (CampaignRecipient / EmailCampaign /
 * EmailEvent / MarketingSubscriber / MarketingContact), the `suppressEmail` free
 * function → the injected SuppressionService, `verifySnsMessage` → the injected
 * SnsSignatureService, and the backend `logger` → Nest's `Logger`.
 *
 * OWNS the providerEventId partial-unique index REPAIR: `ensureIndexes()`, run
 * from `onModuleInit`, is the port of `ensureMarketingEventIndexes()` (backend
 * db.config.ts). It drops the old `{ unique, sparse }` index so existing
 * environments repair themselves, then rebuilds the partial index the schema
 * declares. This is the module that now owns the collection, so it owns the repair.
 */
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  CAMPAIGN_RECIPIENT_MODEL,
  RecipientStatus,
  type ICampaignRecipient,
} from '../domain/campaign-recipient.schema';
import { EMAIL_CAMPAIGN_MODEL, type IEmailCampaign } from '../domain/email-campaign.schema';
import {
  EMAIL_EVENT_MODEL,
  EmailEventType,
  type IEmailEvent,
} from '../domain/email-event.schema';
import {
  MARKETING_SUBSCRIBER_MODEL,
  SubscriberStatus,
  type IMarketingSubscriber,
} from '../domain/marketing-subscriber.schema';
import {
  MARKETING_CONTACT_MODEL,
  ContactStatus,
  type IMarketingContact,
} from '../domain/marketing-contact.schema';
import { SuppressionReason } from '../domain/suppression-entry.schema';
import { SuppressionService } from './suppression.service';
import { SnsSignatureService, type SnsMessage } from './sns-signature.service';

/**
 * Ingests Amazon SES event notifications delivered via SNS (spec §11, §14).
 *
 * EVERY message must carry a valid SNS signature from our own topic — see
 * SnsSignatureService for why that is load-bearing rather than ceremonial. A raw
 * SES event posted directly to this endpoint is REJECTED: accepting one would
 * make the signature check pointless, since an attacker would simply skip the
 * envelope and post the inner event.
 *
 * SNS guarantees AT-LEAST-ONCE delivery, so every handler here must be
 * idempotent. Two mechanisms provide that:
 *
 *   1. EmailEvent.providerEventId is uniquely indexed — a redelivered event
 *      fails to insert, and we bail out before touching any counter.
 *   2. Recipient timestamps are written with $eq:null guards, so a second
 *      "delivered" cannot overwrite the first one's timestamp.
 *
 * A hard bounce or complaint ALWAYS results in a suppression entry. SES will
 * suspend an account whose bounce/complaint rate stays high, so this is not
 * merely good manners — it is what keeps the sending domain alive.
 */

interface SesEventRecord {
  eventType?: string;
  mail?: {
    messageId?: string;
    destination?: string[];
    tags?: Record<string, string[]>;
  };
  bounce?: {
    bounceType?: string;
    bounceSubType?: string;
    bouncedRecipients?: { emailAddress?: string }[];
    feedbackId?: string;
  };
  complaint?: {
    complainedRecipients?: { emailAddress?: string }[];
    feedbackId?: string;
    complaintFeedbackType?: string;
  };
  delivery?: { recipients?: string[]; timestamp?: string };
  open?: { timestamp?: string; ipAddress?: string; userAgent?: string };
  click?: { link?: string; timestamp?: string; userAgent?: string };
}

export interface WebhookResult {
  handled: boolean;
  /** Set when SNS is asking us to confirm a topic subscription. */
  subscribeUrl?: string;
  eventType?: string;
  duplicate?: boolean;
  /** Set when the message failed verification — the caller answers 403. */
  rejected?: string;
}

function recipientEmailsFor(event: SesEventRecord): string[] {
  if (event.bounce?.bouncedRecipients?.length) {
    return event.bounce.bouncedRecipients
      .map((r) => r.emailAddress)
      .filter((e): e is string => Boolean(e));
  }
  if (event.complaint?.complainedRecipients?.length) {
    return event.complaint.complainedRecipients
      .map((r) => r.emailAddress)
      .filter((e): e is string => Boolean(e));
  }
  if (event.delivery?.recipients?.length) return event.delivery.recipients;
  return event.mail?.destination ?? [];
}

/**
 * SES gives every notification type a different id field. We normalise to one
 * idempotency key; falling back to `messageId:eventType` is safe because a given
 * message can only be delivered/opened-first/bounced once in a way we count.
 */
function providerEventId(event: SesEventRecord, type: string): string | null {
  const messageId = event.mail?.messageId;
  const feedbackId = event.bounce?.feedbackId ?? event.complaint?.feedbackId;
  if (feedbackId) return feedbackId;
  if (!messageId) return null;

  // Opens and clicks legitimately repeat, so they must NOT collapse onto a
  // single id — we want the counts. Timestamp makes each one distinct.
  if (type === EmailEventType.OPENED || type === EmailEventType.CLICKED) {
    const ts = event.open?.timestamp ?? event.click?.timestamp ?? '';
    const link = event.click?.link ?? '';
    return `${messageId}:${type}:${ts}:${link}`;
  }

  return `${messageId}:${type}`;
}

function mapEventType(raw: string | undefined): EmailEventType | null {
  switch ((raw ?? '').toLowerCase()) {
    case 'send':
      return EmailEventType.SENT;
    case 'delivery':
      return EmailEventType.DELIVERED;
    case 'open':
      return EmailEventType.OPENED;
    case 'click':
      return EmailEventType.CLICKED;
    case 'bounce':
      return EmailEventType.BOUNCED;
    case 'complaint':
      return EmailEventType.COMPLAINED;
    case 'reject':
    case 'renderingfailure':
    case 'deliverydelay':
      return EmailEventType.FAILED;
    default:
      return null;
  }
}

@Injectable()
export class MarketingWebhookService implements OnModuleInit {
  private readonly logger = new Logger(MarketingWebhookService.name);

  constructor(
    @InjectModel(CAMPAIGN_RECIPIENT_MODEL)
    private readonly recipientModel: Model<ICampaignRecipient>,
    @InjectModel(EMAIL_CAMPAIGN_MODEL)
    private readonly campaignModel: Model<IEmailCampaign>,
    @InjectModel(EMAIL_EVENT_MODEL)
    private readonly eventModel: Model<IEmailEvent>,
    @InjectModel(MARKETING_SUBSCRIBER_MODEL)
    private readonly subscriberModel: Model<IMarketingSubscriber>,
    @InjectModel(MARKETING_CONTACT_MODEL)
    private readonly contactModel: Model<IMarketingContact>,
    private readonly suppression: SuppressionService,
    private readonly sns: SnsSignatureService,
  ) {}

  /**
   * Repairs the marketing_email_events unique index (port of the backend
   * `ensureMarketingEventIndexes()` startup task).
   *
   * The original index was `{ providerEventId: 1 }, { unique: true, sparse: true }`.
   * `sparse` exempts documents where the field is ABSENT, but the field defaults
   * to `null` and so is always present — so every internal event (campaign send,
   * MailCraft send, unsubscribe) collided on `{ providerEventId: null }` and the
   * second one written failed with E11000. Mongo cannot change index options in
   * place, so the old index has to go before `createIndexes()` can build the
   * partial one the schema declares.
   */
  async onModuleInit(): Promise<void> {
    try {
      const collection = this.eventModel.collection;
      const indexes = await collection.indexes();

      for (const index of indexes) {
        const keys = Object.keys(index.key ?? {});
        const isProviderEventIdIndex = keys.length === 1 && keys[0] === 'providerEventId';
        // Only the broken shape: unique, and not already partial.
        const isBroken =
          isProviderEventIdIndex && index.unique === true && !index.partialFilterExpression;

        if (isBroken && index.name) {
          await collection.dropIndex(index.name);
          this.logger.log(
            `Dropped sparse+unique providerEventId index (${index.name}) — sparse does not exempt nulls`,
          );
        }
      }

      await this.eventModel.createIndexes();
    } catch (err) {
      this.logger.warn(
        `Could not verify marketing email-event indexes at startup: ${(err as Error)?.message}`,
      );
    }
  }

  /**
   * Entry point. Accepts ONLY a signature-verified SNS envelope.
   *
   * The signature is checked before anything else — before parsing the inner
   * event, before any database read, and long before any suppression write.
   */
  async handleProviderWebhook(body: unknown): Promise<WebhookResult> {
    const envelope = (body ?? {}) as SnsMessage;

    if (!envelope.Type) {
      // Almost always the body parser, not an attacker: SNS posts
      // `Content-Type: text/plain`, which express.json() ignores by default and
      // leaves as an empty body. The route mounts its own parser for exactly this
      // reason; if this fires, that parser is missing or misconfigured.
      this.logger.warn(
        'marketing: provider webhook received a body with no SNS Type — check the body parser',
      );
      return { handled: false, rejected: 'not an SNS message' };
    }

    const verified = await this.sns.verifySnsMessage(envelope);
    if (!verified.ok) {
      // Security-relevant, so it is logged — but WITHOUT the payload. A forged
      // message's body is attacker-controlled and must not be written to logs a
      // human will later read (spec §17.2: "no payload secrets").
      this.logger.warn(
        `marketing: SNS message REJECTED — signature or topic verification failed (${verified.reason}) topic=${envelope.TopicArn} messageId=${envelope.MessageId}`,
      );
      return { handled: false, rejected: verified.reason };
    }

    // SNS handshake: AWS posts this once when the subscription is created. We
    // return the URL rather than auto-confirming.
    if (envelope.Type === 'SubscriptionConfirmation' && envelope.SubscribeURL) {
      this.logger.warn(
        `marketing: SNS subscription confirmation received — confirm this URL manually (${envelope.SubscribeURL}) topic=${envelope.TopicArn}`,
      );
      return { handled: true, subscribeUrl: envelope.SubscribeURL };
    }

    if (envelope.Type !== 'Notification' || typeof envelope.Message !== 'string') {
      return { handled: false };
    }

    let event: SesEventRecord;
    try {
      event = JSON.parse(envelope.Message) as SesEventRecord;
    } catch {
      this.logger.warn('marketing: SNS notification had an unparseable Message body');
      return { handled: false };
    }

    return this.processSesEvent(event);
  }

  private async processSesEvent(event: SesEventRecord): Promise<WebhookResult> {
    const eventType = mapEventType(event.eventType);
    if (!eventType) {
      this.logger.debug(`marketing: ignoring unknown SES event type (${event.eventType})`);
      return { handled: false };
    }

    const messageId = event.mail?.messageId ?? null;
    const emails = recipientEmailsFor(event);
    if (emails.length === 0) return { handled: false };

    for (const rawEmail of emails) {
      const email = rawEmail.trim().toLowerCase();

      // Join back to the recipient row via the SES message id we stored at send.
      const recipient = messageId
        ? await this.recipientModel.findOne({ providerMessageId: messageId, email })
        : null;

      const eventId = providerEventId(event, eventType);

      // Idempotency gate. The unique index on providerEventId does the work; a
      // duplicate throws E11000 and we stop before mutating any counter.
      try {
        await this.eventModel.create({
          campaignId: recipient?.campaignId ?? null,
          recipientId: recipient?._id ?? null,
          email,
          eventType,
          providerEventId: eventId,
          providerMessageId: messageId,
          metadata: {
            bounceType: event.bounce?.bounceType,
            bounceSubType: event.bounce?.bounceSubType,
            complaintType: event.complaint?.complaintFeedbackType,
            link: event.click?.link,
            userAgent: event.open?.userAgent ?? event.click?.userAgent,
          },
        });
      } catch (err) {
        const isDuplicate =
          typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
        if (isDuplicate) {
          this.logger.debug(`marketing: duplicate SES event ignored (${eventId})`);
          return { handled: true, duplicate: true, eventType };
        }
        throw err;
      }

      await this.applyEvent(eventType, email, recipient, event);
    }

    return { handled: true, eventType };
  }

  /** Applies one deduplicated event to the recipient, campaign counters and suppression list. */
  private async applyEvent(
    eventType: EmailEventType,
    email: string,
    recipient: ICampaignRecipient | null,
    event: SesEventRecord,
  ): Promise<void> {
    const now = new Date();
    const campaignId = recipient?.campaignId;

    const bumpCampaign = async (field: string) => {
      if (!campaignId) return;
      await this.campaignModel.updateOne(
        { _id: campaignId },
        { $inc: { [`stats.${field}`]: 1 } },
      );
    };

    switch (eventType) {
      case EmailEventType.DELIVERED: {
        if (recipient) {
          await this.recipientModel.updateOne(
            { _id: recipient._id, deliveredAt: null },
            { $set: { status: RecipientStatus.DELIVERED, deliveredAt: now } },
          );
        }
        await bumpCampaign('delivered');
        break;
      }

      case EmailEventType.OPENED: {
        if (recipient) {
          // openedAt records the FIRST open only; openCount counts them all.
          //
          // The first-open decision MUST come from the atomic update's own
          // pre-image, not from the `recipient` doc read earlier: that read
          // happened before this update, so two opens arriving together would both
          // see openedAt:null and both bump the unique-open counter, inflating the
          // open rate above 100%. findOneAndUpdate returns the pre-update document,
          // so exactly one concurrent caller can observe the null.
          const before = await this.recipientModel.findOneAndUpdate(
            { _id: recipient._id },
            { $inc: { openCount: 1 }, $min: { openedAt: now } },
            { new: false },
          );
          if (before && !before.openedAt) await bumpCampaign('opened');
        }
        break;
      }

      case EmailEventType.CLICKED: {
        if (recipient) {
          const before = await this.recipientModel.findOneAndUpdate(
            { _id: recipient._id },
            { $inc: { clickCount: 1 }, $min: { clickedAt: now } },
            { new: false },
          );
          if (before && !before.clickedAt) await bumpCampaign('clicked');
        }
        break;
      }

      case EmailEventType.BOUNCED: {
        const isHard = (event.bounce?.bounceType ?? '').toLowerCase() === 'permanent';

        if (recipient) {
          await this.recipientModel.updateOne(
            { _id: recipient._id },
            { $set: { status: RecipientStatus.BOUNCED, bouncedAt: now } },
          );
        }
        await bumpCampaign('bounced');

        // Only HARD bounces suppress. A soft bounce is a full mailbox or a
        // temporary server problem — suppressing on that would permanently discard
        // a perfectly valid subscriber over a transient blip.
        if (isHard) {
          await this.suppression.suppressEmail(email, SuppressionReason.BOUNCED, {
            source: 'ses:bounce',
          });
          await Promise.all([
            this.subscriberModel.updateOne(
              { email },
              { $set: { status: SubscriberStatus.BOUNCED, bouncedAt: now } },
            ),
            this.contactModel.updateOne(
              { email },
              { $set: { status: ContactStatus.BLACKLISTED } },
            ),
          ]);
        }
        break;
      }

      case EmailEventType.COMPLAINED: {
        if (recipient) {
          await this.recipientModel.updateOne(
            { _id: recipient._id },
            { $set: { status: RecipientStatus.COMPLAINED, complainedAt: now } },
          );
        }
        await bumpCampaign('complained');

        // Always suppress. A complaint is someone hitting "spam"; mailing them
        // again is what gets the sending domain suspended.
        await this.suppression.suppressEmail(email, SuppressionReason.COMPLAINED, {
          source: 'ses:complaint',
        });
        await Promise.all([
          this.subscriberModel.updateOne(
            { email },
            { $set: { status: SubscriberStatus.COMPLAINED, complainedAt: now } },
          ),
          this.contactModel.updateOne(
            { email },
            { $set: { status: ContactStatus.BLACKLISTED } },
          ),
        ]);
        break;
      }

      case EmailEventType.FAILED: {
        if (recipient) {
          await this.recipientModel.updateOne(
            { _id: recipient._id },
            {
              $set: {
                status: RecipientStatus.FAILED,
                failureReason: 'Rejected by the email provider',
              },
            },
          );
        }
        await bumpCampaign('failed');
        break;
      }

      default:
        break;
    }
  }
}
