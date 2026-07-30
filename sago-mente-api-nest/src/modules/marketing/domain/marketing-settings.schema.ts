/**
 * Ported VERBATIM from `marketing-settings.model.ts`. Raw mongoose Schema.
 * Model name `MarketingSettings` → collection `marketing_settings` (frozen).
 */
import { Document, Schema } from 'mongoose';

/**
 * Marketing mail-server settings, editable from the admin UI.
 *
 * A SINGLETON — there is exactly one row, found by `key: "default"`. Modelled as
 * a collection rather than a config file because the whole point is that an
 * operator can fix a bad password without a deploy.
 *
 * These OVERRIDE the MARKETING_* environment variables when present. Env stays
 * as the fallback so a fresh install (or a CI environment with no database
 * settings row) still works exactly as before.
 *
 * SECURITY: `smtpPass` is stored AES-256-GCM encrypted (see lib/encryption) and
 * is never returned to the client — the API sends a masked placeholder instead.
 * A plaintext SMTP password in a database dump is a mail-server takeover.
 */

export type MarketingTransportSetting = 'smtp' | 'ses';

export interface IMarketingSettings extends Document {
  /** Always "default" — enforces the singleton via a unique index. */
  key: string;

  /** Which transport to use. SES gives real analytics; SMTP just sends. */
  transport: MarketingTransportSetting;

  fromEmail: string;
  fromName: string;
  replyTo: string | null;

  smtpHost: string;
  smtpPort: number;
  /** true for port 465 (implicit TLS); false for 587 (STARTTLS). */
  smtpSecure: boolean;
  smtpUser: string;
  /** AES-256-GCM ciphertext. NEVER returned to the client. */
  smtpPass: string;

  sesRegion: string;
  /** Without this SES delivers but publishes no open/click/bounce events. */
  sesConfigurationSet: string;

  /** Result of the last "Test connection" run, so the UI can show it. */
  lastTestedAt: Date | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;

  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const marketingSettingsSchema = new Schema<IMarketingSettings>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },

    transport: {
      type: String,
      enum: ['smtp', 'ses'],
      default: 'smtp',
    },

    fromEmail: { type: String, default: '', trim: true },
    fromName: { type: String, default: 'SAGO Mente', trim: true },
    replyTo: { type: String, default: null, trim: true },

    smtpHost: { type: String, default: '', trim: true },
    smtpPort: { type: Number, default: 587 },
    smtpSecure: { type: Boolean, default: false },
    smtpUser: { type: String, default: '', trim: true },
    smtpPass: { type: String, default: '' },

    sesRegion: { type: String, default: 'us-east-1' },
    sesConfigurationSet: { type: String, default: '' },

    lastTestedAt: { type: Date, default: null },
    lastTestOk: { type: Boolean, default: null },
    lastTestError: { type: String, default: null },

    updatedBy: { type: String, default: null },
  },
  { timestamps: true, collection: 'marketing_settings' },
);

export const MARKETING_SETTINGS_MODEL = 'MarketingSettings';
export const MarketingSettingsSchema = marketingSettingsSchema;
