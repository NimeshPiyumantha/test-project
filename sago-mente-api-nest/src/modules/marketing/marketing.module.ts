/**
 * The marketing module — the CRM + campaign + email-delivery area.
 *
 * PARTIAL PORT (largest module, ~11.8k backend lines). This pass lands:
 *   - the FULL domain layer: all 13 raw mongoose schemas (marketing_* collections),
 *     registered here via MongooseModule.forFeature. This retires any pass-1 raw
 *     `marketing_*` collection seams elsewhere — inject the real model instead.
 *   - the self-contained core services: SuppressionService, ConsentService,
 *     MarketingContactService (contact + notes + segments + suppression joins).
 *   - the CRM contacts + suppression-list controller routes.
 *
 * NOT yet ported (see marketing.module blockers in the port report): subscribers,
 * segments, templates, campaigns, mailcraft, imports, sender-identities, settings,
 * dashboard, users, SES/SMTP send, SNS webhook, CRM sync — and their routes.
 *
 * Every model name is registered so cross-collection reads and `.populate()`
 * refs (e.g. CampaignRecipient → EmailCampaign in getContactHistory) resolve now,
 * and so the remaining services can be added without touching this wiring.
 *
 * DOES NOT touch app.module.ts / env.schema.ts — synthesis wires those.
 */
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  MARKETING_CONTACT_MODEL,
  MarketingContactSchema,
} from './domain/marketing-contact.schema';
import {
  MARKETING_SUBSCRIBER_MODEL,
  MarketingSubscriberSchema,
} from './domain/marketing-subscriber.schema';
import {
  CONSENT_RECORD_MODEL,
  ConsentRecordSchema,
} from './domain/consent-record.schema';
import {
  SUPPRESSION_ENTRY_MODEL,
  SuppressionEntrySchema,
} from './domain/suppression-entry.schema';
import {
  CONTACT_NOTE_MODEL,
  ContactNoteSchema,
} from './domain/contact-note.schema';
import {
  IMPORT_BATCH_MODEL,
  ImportBatchSchema,
} from './domain/import-batch.schema';
import {
  MARKETING_SEGMENT_MODEL,
  MarketingSegmentSchema,
} from './domain/marketing-segment.schema';
import {
  EMAIL_CAMPAIGN_MODEL,
  EmailCampaignSchema,
} from './domain/email-campaign.schema';
import {
  CAMPAIGN_RECIPIENT_MODEL,
  CampaignRecipientSchema,
} from './domain/campaign-recipient.schema';
import {
  EMAIL_EVENT_MODEL,
  EmailEventSchema,
} from './domain/email-event.schema';
import {
  EMAIL_TEMPLATE_MODEL,
  EmailTemplateSchema,
} from './domain/email-template.schema';
import {
  SENDER_IDENTITY_MODEL,
  SenderIdentitySchema,
} from './domain/sender-identity.schema';
import {
  MARKETING_SETTINGS_MODEL,
  MarketingSettingsSchema,
} from './domain/marketing-settings.schema';

import { SuppressionService } from './application/suppression.service';
import { ConsentService } from './application/consent.service';
import { MarketingContactService } from './application/marketing-contact.service';
import { MarketingSegmentService } from './application/marketing-segment.service';
import { SnsSignatureService } from './application/sns-signature.service';
import { MarketingWebhookService } from './application/marketing-webhook.service';
import { MarketingSubscriberService } from './application/marketing-subscriber.service';
import { MarketingSettingsService } from './application/marketing-settings.service';
import { MarketingMailService } from './application/marketing-mail.service';
import { SenderIdentityService } from './application/sender-identity.service';
import { AdminAuditSeamService } from './application/admin-audit.seam';
import { MarketingController } from './api/marketing.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MARKETING_CONTACT_MODEL, schema: MarketingContactSchema },
      { name: MARKETING_SUBSCRIBER_MODEL, schema: MarketingSubscriberSchema },
      { name: CONSENT_RECORD_MODEL, schema: ConsentRecordSchema },
      { name: SUPPRESSION_ENTRY_MODEL, schema: SuppressionEntrySchema },
      { name: CONTACT_NOTE_MODEL, schema: ContactNoteSchema },
      { name: IMPORT_BATCH_MODEL, schema: ImportBatchSchema },
      { name: MARKETING_SEGMENT_MODEL, schema: MarketingSegmentSchema },
      { name: EMAIL_CAMPAIGN_MODEL, schema: EmailCampaignSchema },
      { name: CAMPAIGN_RECIPIENT_MODEL, schema: CampaignRecipientSchema },
      { name: EMAIL_EVENT_MODEL, schema: EmailEventSchema },
      { name: EMAIL_TEMPLATE_MODEL, schema: EmailTemplateSchema },
      { name: SENDER_IDENTITY_MODEL, schema: SenderIdentitySchema },
      { name: MARKETING_SETTINGS_MODEL, schema: MarketingSettingsSchema },
    ]),
  ],
  controllers: [MarketingController],
  providers: [
    SuppressionService,
    ConsentService,
    MarketingContactService,
    MarketingSegmentService,
    SnsSignatureService,
    MarketingWebhookService,
    MarketingSubscriberService,
    MarketingSettingsService,
    MarketingMailService,
    SenderIdentityService,
    AdminAuditSeamService,
  ],
  // Export the ported services + the registered models so the remaining
  // marketing services (added in later passes) and other modules can inject them.
  // MarketingSegmentService is exported because the (not-yet-ported) campaign and
  // MailCraft services reuse its resolveAudience/resolveSegment audience engine.
  exports: [
    SuppressionService,
    ConsentService,
    MarketingContactService,
    MarketingSegmentService,
    MarketingSubscriberService,
    MarketingSettingsService,
    MarketingMailService,
    SenderIdentityService,
    MongooseModule,
  ],
})
export class MarketingModule {}
