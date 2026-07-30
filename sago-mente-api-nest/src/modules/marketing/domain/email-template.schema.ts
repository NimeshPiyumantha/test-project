/**
 * Ported VERBATIM from `email-template.model.ts`. Raw mongoose Schema.
 * Model name `EmailTemplate` → collection `marketing_email_templates` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * A reusable marketing email template (spec §6.7).
 *
 * `htmlBody` supports personalization tokens ({{firstName}}, {{email}}, …) and
 * MUST contain — or will be auto-injected with — an {{unsubscribeUrl}} footer
 * before any send. See injectUnsubscribeFooter() in marketing-email.service:
 * a marketing email without an unsubscribe link is a CAN-SPAM/GDPR violation and
 * gets us blacklisted, so the injection is enforced at send time rather than
 * trusted to whoever authored the template.
 */

export enum TemplateCategory {
  WELCOME = 'welcome',
  NEWSLETTER = 'newsletter',
  EVENT_INVITATION = 'event_invitation',
  PROMOTION = 'promotion',
  PLATFORM_UPDATE = 'platform_update',
  PROVIDER_ONBOARDING = 'provider_onboarding',
  CORPORATE_PROPOSAL = 'corporate_proposal',
  FOLLOW_UP = 'follow_up',
  APPRECIATION = 'appreciation',
  RE_ENGAGEMENT = 're_engagement',
  WEBINAR_INVITATION = 'webinar_invitation',
  /** Both required by the SAGO Mailer spec §3.3 template list. */
  REMINDER = 'reminder',
  GENERAL_ANNOUNCEMENT = 'general_announcement',
  /** MailCraft's own categories — its library filters on these three. */
  HIRING = 'hiring',
  SALES = 'sales',
}

/** The three categories MailCraft's template sidebar filters by. */
export const MAILCRAFT_CATEGORIES: TemplateCategory[] = [
  TemplateCategory.HIRING,
  TemplateCategory.PROMOTION,
  TemplateCategory.SALES,
];

/** A file pinned to a template — auto-loads whenever the template is opened. */
export interface ITemplateAttachment {
  filename: string;
  contentBase64: string;
  contentType: string;
  size: number;
}

/**
 * Pinned attachments are persisted on the template document, and BSON caps a
 * document at 16 MB. base64 inflates by ~33%, so the raw cap must stay well
 * under that or saving a template would fail.
 */
export const MAX_TEMPLATE_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export enum TemplateStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  ARCHIVED = 'archived',
}

export interface IEmailTemplate extends Document {
  name: string;
  category: TemplateCategory;
  subject: string;
  /** Inbox preview snippet shown after the subject line. */
  previewText: string | null;
  htmlBody: string;
  /** Plain-text alternative. Auto-derived from the HTML when not supplied. */
  textBody: string | null;
  status: TemplateStatus;

  /**
   * MailCraft "defaults": prefilled recipients and pinned attachments that load
   * automatically whenever the template is opened. The point is the CV-assignment
   * PDF you re-send every week — you pin it once instead of re-attaching it.
   */
  defaultTo: string | null;
  defaultCc: string | null;
  defaultBcc: string | null;
  defaultAttachments: ITemplateAttachment[];

  /**
   * Builder blocks — the source of truth when present (SAGO Mailer spec §3.3).
   *
   * When blocks exist, htmlBody is DERIVED from them at save time and must never
   * be edited directly: the next save would regenerate it and silently discard
   * the edit. Legacy templates authored before the builder have blocks:null and
   * keep their hand-written htmlBody, which is why both fields coexist.
   */
  blocks: unknown[] | null;
  /** "Hi {firstName}," — rendered above the blocks. */
  greeting: string | null;
  /** Sender sign-off, rendered below the blocks. */
  signature: string | null;
  /** Sender contact details, rendered below the signature. */
  contactInfo: string | null;

  createdBy: string;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const emailTemplateSchema = new Schema<IEmailTemplate>(
  {
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: Object.values(TemplateCategory),
      required: true,
      index: true,
    },
    subject: { type: String, required: true, trim: true },
    previewText: { type: String, default: null, trim: true },
    htmlBody: { type: String, required: true },
    textBody: { type: String, default: null },
    status: {
      type: String,
      enum: Object.values(TemplateStatus),
      default: TemplateStatus.DRAFT,
      index: true,
    },

    defaultTo: { type: String, default: null, trim: true },
    defaultCc: { type: String, default: null, trim: true },
    defaultBcc: { type: String, default: null, trim: true },
    defaultAttachments: {
      // Typed sub-schema, not [Mixed] — Mongoose's types reject an array of Mixed.
      type: [
        new Schema<ITemplateAttachment>(
          {
            filename: { type: String, required: true },
            contentBase64: { type: String, required: true },
            contentType: { type: String, required: true },
            size: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    /**
     * Schema.Types.Mixed because the block union is validated by zod
     * (template-blocks.ts) before it ever reaches Mongoose. Expressing a
     * discriminated union as a Mongoose sub-schema would mean maintaining the
     * shape twice, in two dialects, and letting them drift.
     */
    blocks: { type: Schema.Types.Mixed, default: null },
    greeting: { type: String, default: null, trim: true },
    signature: { type: String, default: null, trim: true },
    contactInfo: { type: String, default: null, trim: true },

    createdBy: { type: String, required: true },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true, collection: 'marketing_email_templates' },
);

emailTemplateSchema.index({ status: 1, category: 1, updatedAt: -1 });

export const EMAIL_TEMPLATE_MODEL = 'EmailTemplate';
export const EmailTemplateSchema = emailTemplateSchema;
