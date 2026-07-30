/**
 * Mail settings read/write slice ported from the Express marketing module.
 * Database settings override environment settings; SMTP secrets are encrypted
 * at rest and are never returned through the API.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import nodemailer from 'nodemailer';
import { ApiException } from '../../../common/errors/api.exception';
import { decrypt, encrypt } from '../../../common/crypto/encryption';
import type { Env } from '../../../config/env.schema';
import {
  MARKETING_SETTINGS_MODEL,
  type IMarketingSettings,
  type MarketingTransportSetting,
} from '../domain/marketing-settings.schema';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SaveSettingsInput {
  transport: MarketingTransportSetting;
  fromEmail: string;
  fromName?: string;
  replyTo?: string | null;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  sesRegion?: string;
  sesConfigurationSet?: string;
  updatedBy: string;
}

export interface ResolvedMailConfig {
  transport: MarketingTransportSetting;
  fromEmail: string;
  fromName: string;
  replyTo: string;
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
  };
  ses: { region: string; configurationSet: string };
  fromDatabase: boolean;
}

@Injectable()
export class MarketingSettingsService {
  private readonly logger = new Logger(MarketingSettingsService.name);
  private cache: ResolvedMailConfig | null = null;

  constructor(
    @InjectModel(MARKETING_SETTINGS_MODEL)
    private readonly model: Model<IMarketingSettings>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async resolveMailConfig(): Promise<ResolvedMailConfig> {
    if (this.cache) return this.cache;

    const row = await this.model.findOne({ key: 'default' }).lean();
    const useDb = Boolean(row?.fromEmail);
    let smtpPass = this.config.get('MARKETING_SMTP_PASS', { infer: true });

    if (useDb && row?.smtpPass) {
      try {
        smtpPass = decrypt(row.smtpPass);
      } catch (err) {
        this.logger.error(
          'marketing settings: could not decrypt SMTP password',
          err as Error,
        );
        throw ApiException.internal(
          'Stored SMTP password could not be decrypted (the encryption key may have changed). Re-enter it in Settings.',
        );
      }
    }

    this.cache = {
      transport: useDb
        ? row!.transport
        : this.config.get('MARKETING_SES_ENABLED', { infer: true }) === 'true'
          ? 'ses'
          : 'smtp',
      fromEmail: useDb
        ? row!.fromEmail
        : this.config.get('MARKETING_FROM_EMAIL', { infer: true }),
      fromName: useDb
        ? row!.fromName
        : this.config.get('MARKETING_FROM_NAME', { infer: true }),
      replyTo: useDb
        ? (row!.replyTo ?? '')
        : this.config.get('MARKETING_REPLY_TO', { infer: true }),
      smtp: {
        host: useDb
          ? row!.smtpHost
          : this.config.get('MARKETING_SMTP_HOST', { infer: true }),
        port: useDb
          ? row!.smtpPort
          : this.config.get('MARKETING_SMTP_PORT', { infer: true }),
        secure: useDb
          ? row!.smtpSecure
          : this.config.get('MARKETING_SMTP_SECURE', { infer: true }) ===
            'true',
        user: useDb
          ? row!.smtpUser
          : this.config.get('MARKETING_SMTP_USER', { infer: true }),
        pass: smtpPass,
      },
      ses: {
        region: useDb
          ? row!.sesRegion
          : this.config.get('MARKETING_SES_REGION', { infer: true }),
        configurationSet: useDb
          ? row!.sesConfigurationSet
          : this.config.get('MARKETING_SES_CONFIGURATION_SET', { infer: true }),
      },
      fromDatabase: useDb,
    };
    return this.cache;
  }

  async getSettingsForAdmin() {
    const row = await this.model.findOne({ key: 'default' }).lean();
    const sesEnabled =
      this.config.get('MARKETING_SES_ENABLED', { infer: true }) === 'true';
    const source = row?.fromEmail ? 'database' : 'environment';

    return {
      source,
      transport: row?.transport ?? (sesEnabled ? 'ses' : 'smtp'),
      fromEmail:
        row?.fromEmail ??
        this.config.get('MARKETING_FROM_EMAIL', { infer: true }),
      fromName:
        row?.fromName ??
        this.config.get('MARKETING_FROM_NAME', { infer: true }),
      replyTo:
        row?.replyTo ?? this.config.get('MARKETING_REPLY_TO', { infer: true }),
      smtpHost:
        row?.smtpHost ??
        this.config.get('MARKETING_SMTP_HOST', { infer: true }),
      smtpPort:
        row?.smtpPort ??
        this.config.get('MARKETING_SMTP_PORT', { infer: true }),
      smtpSecure:
        row?.smtpSecure ??
        this.config.get('MARKETING_SMTP_SECURE', { infer: true }) === 'true',
      smtpUser:
        row?.smtpUser ??
        this.config.get('MARKETING_SMTP_USER', { infer: true }),
      smtpPassSet: Boolean(
        row?.smtpPass ||
        this.config.get('MARKETING_SMTP_PASS', { infer: true }),
      ),
      sesRegion:
        row?.sesRegion ??
        this.config.get('MARKETING_SES_REGION', { infer: true }),
      sesConfigurationSet:
        row?.sesConfigurationSet ??
        this.config.get('MARKETING_SES_CONFIGURATION_SET', { infer: true }),
      lastTestedAt: row?.lastTestedAt ?? null,
      lastTestOk: row?.lastTestOk ?? null,
      lastTestError: row?.lastTestError ?? null,
    };
  }

  async saveSettings(input: SaveSettingsInput) {
    const fromEmail = input.fromEmail?.trim().toLowerCase();
    if (!fromEmail || !EMAIL_RE.test(fromEmail)) {
      throw ApiException.badRequest('A valid sender email address is required');
    }

    if (input.transport === 'smtp') {
      if (!input.smtpHost?.trim()) {
        throw ApiException.badRequest('SMTP host is required');
      }
      if (!input.smtpUser?.trim()) {
        throw ApiException.badRequest('SMTP username is required');
      }
    }

    const existing = await this.model.findOne({ key: 'default' });
    let smtpPass = existing?.smtpPass ?? '';
    if (input.smtpPass?.trim()) smtpPass = encrypt(input.smtpPass.trim());

    if (input.transport === 'smtp' && !smtpPass) {
      throw ApiException.badRequest('An SMTP password is required');
    }

    await this.model.findOneAndUpdate(
      { key: 'default' },
      {
        key: 'default',
        transport: input.transport,
        fromEmail,
        fromName: input.fromName?.trim() || 'SAGO Mente',
        replyTo: input.replyTo?.trim() || null,
        smtpHost: input.smtpHost?.trim() ?? '',
        smtpPort: input.smtpPort ?? 587,
        smtpSecure: input.smtpSecure ?? false,
        smtpUser: input.smtpUser?.trim() ?? '',
        smtpPass,
        sesRegion: input.sesRegion?.trim() || 'us-east-1',
        sesConfigurationSet: input.sesConfigurationSet?.trim() ?? '',
        updatedBy: input.updatedBy,
      },
      { upsert: true, new: true },
    );

    this.cache = null;
    return this.getSettingsForAdmin();
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    const cfg = await this.resolveMailConfig();
    if (cfg.transport === 'ses') {
      return {
        ok: true,
        error:
          'SES is selected. Credentials are validated by AWS on the first send — use SAGO Mailer to send yourself a test email.',
      };
    }
    if (!cfg.smtp.host || !cfg.smtp.user || !cfg.smtp.pass) {
      return {
        ok: false,
        error: 'SMTP host, username and password are all required.',
      };
    }

    const transporter = nodemailer.createTransport({
      host: cfg.smtp.host,
      port: cfg.smtp.port,
      secure: cfg.smtp.secure,
      auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });
    let ok = false;
    let error: string | undefined;
    try {
      await transporter.verify();
      ok = true;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Connection failed';
      error = this.explainSmtpError(error, cfg.smtp.port, cfg.smtp.secure);
    } finally {
      transporter.close();
    }

    await this.model.updateOne(
      { key: 'default' },
      {
        $set: {
          lastTestedAt: new Date(),
          lastTestOk: ok,
          lastTestError: ok ? null : (error ?? null),
        },
      },
      { upsert: true },
    );
    return ok ? { ok } : { ok, error };
  }

  private explainSmtpError(
    message: string,
    port: number,
    secure: boolean,
  ): string {
    if (/wrong version number|ssl.*record|routines/i.test(message)) {
      return secure
        ? `${message} — this usually means TLS is on but the port expects STARTTLS. Try port 587 with "Use SSL/TLS" turned OFF.`
        : `${message} — this usually means the port expects implicit TLS. Try port 465 with "Use SSL/TLS" turned ON.`;
    }
    if (/invalid login|authentication failed|535|auth/i.test(message)) {
      return `${message} — the username or password was rejected. Check the mailbox password, and note some hosts require an app-specific password.`;
    }
    if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(message)) {
      return `${message} — could not reach the mail server on port ${port}. Check the hostname, and that the port is not firewalled.`;
    }
    return message;
  }
}
