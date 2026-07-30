import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import nodemailer, { type Transporter } from 'nodemailer';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import {
  MarketingSettingsService,
  type ResolvedMailConfig,
} from './marketing-settings.service';

export interface SendMarketingEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string | null;
  campaignId?: string;
}

@Injectable()
export class MarketingMailService {
  private readonly logger = new Logger(MarketingMailService.name);
  private smtpTransport: Transporter | null = null;
  private smtpKey: string | null = null;
  private sesClient: SESv2Client | null = null;
  private sesRegion: string | null = null;

  constructor(
    private readonly settings: MarketingSettingsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  unsubscribeToken(email: string): string {
    const secret =
      this.config.get('MARKETING_TOKEN_SECRET', { infer: true }) ||
      this.config.get('BETTER_AUTH_SECRET', { infer: true }) ||
      'dev-secret-change-me-in-production';
    return crypto
      .createHmac('sha256', secret)
      .update(email.trim().toLowerCase())
      .digest('hex');
  }

  verifyUnsubscribeToken(email: string, token: string): boolean {
    const expected = this.unsubscribeToken(email);
    const a = Buffer.from(expected);
    const b = Buffer.from(token ?? '');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  createVerifyToken(): { token: string; hash: string; expiresAt: Date } {
    const token = crypto.randomBytes(32).toString('hex');
    const seconds = this.parseDurationSeconds(
      this.config.get('MARKETING_VERIFY_EXPIRES', { infer: true }),
    );
    return {
      token,
      hash: this.hashVerifyToken(token),
      expiresAt: new Date(Date.now() + seconds * 1000),
    };
  }

  hashVerifyToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  verifyUrl(token: string): string {
    return `${this.clientUrl}/marketing/verify?token=${encodeURIComponent(token)}`;
  }

  unsubscribeUrl(email: string, campaignId?: string | null): string {
    const params = new URLSearchParams({
      email,
      token: this.unsubscribeToken(email),
    });
    if (campaignId) params.set('c', campaignId);
    return `${this.clientUrl}/unsubscribe?${params.toString()}`;
  }

  async isConfigured(): Promise<boolean> {
    const cfg = await this.settings.resolveMailConfig();
    if (!cfg.fromEmail) return false;
    if (cfg.transport === 'ses') return true;
    return Boolean(cfg.smtp.host && cfg.smtp.user && cfg.smtp.pass);
  }

  async send(input: SendMarketingEmailInput): Promise<{ messageId: string }> {
    if (!(await this.isConfigured())) {
      throw ApiException.badRequest(
        'Marketing email is not configured. Open Marketing → Settings and add your mail server details.',
      );
    }
    const cfg = await this.settings.resolveMailConfig();
    const html = this.injectUnsubscribeFooter(
      input.html,
      input.to,
      input.campaignId,
    );
    const text = input.text?.trim() || this.htmlToText(html);

    try {
      if (cfg.transport === 'smtp') {
        const info = await this.getSmtpTransport(cfg).sendMail({
          from: `${cfg.fromName} <${cfg.fromEmail}>`,
          to: input.to,
          replyTo: cfg.replyTo || undefined,
          subject: input.subject,
          html,
          text,
        });
        return { messageId: info.messageId ?? '' };
      }

      const result = await this.getSesClient(cfg.ses.region).send(
        new SendEmailCommand({
          FromEmailAddress: `${cfg.fromName} <${cfg.fromEmail}>`,
          Destination: { ToAddresses: [input.to] },
          ...(cfg.replyTo ? { ReplyToAddresses: [cfg.replyTo] } : {}),
          ...(cfg.ses.configurationSet
            ? { ConfigurationSetName: cfg.ses.configurationSet }
            : {}),
          EmailTags: input.campaignId
            ? [{ Name: 'campaignId', Value: input.campaignId }]
            : undefined,
          Content: {
            Simple: {
              Subject: { Data: input.subject, Charset: 'UTF-8' },
              Body: {
                Html: { Data: html, Charset: 'UTF-8' },
                Text: { Data: text, Charset: 'UTF-8' },
              },
            },
          },
        }),
      );
      return { messageId: result.MessageId ?? '' };
    } catch (err) {
      this.logger.error(
        `marketing email send failed (${input.to})`,
        err as Error,
      );
      throw err;
    }
  }

  private get clientUrl(): string {
    return this.config.get('CLIENT_URL', { infer: true })[0]!;
  }

  private parseDurationSeconds(value: string): number {
    const match = String(value)
      .trim()
      .match(/^(\d+)\s*(s|m|h|d)?$/i);
    if (!match) return 172_800;
    const amount = Number(match[1]);
    const multiplier = { s: 1, m: 60, h: 3600, d: 86_400 }[
      (match[2]?.toLowerCase() || 's') as 's' | 'm' | 'h' | 'd'
    ];
    return amount * multiplier;
  }

  private getSmtpTransport(cfg: ResolvedMailConfig): Transporter {
    const key = `${cfg.smtp.host}:${cfg.smtp.port}:${cfg.smtp.secure}:${cfg.smtp.user}:${cfg.smtp.pass}`;
    if (!this.smtpTransport || this.smtpKey !== key) {
      this.smtpTransport?.close();
      this.smtpKey = key;
      this.smtpTransport = nodemailer.createTransport({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
        pool: true,
        maxConnections: 1,
        maxMessages: 100,
      });
    }
    return this.smtpTransport;
  }

  private getSesClient(region: string): SESv2Client {
    if (!this.sesClient || this.sesRegion !== region) {
      this.sesClient = new SESv2Client({ region });
      this.sesRegion = region;
    }
    return this.sesClient;
  }

  private injectUnsubscribeFooter(
    html: string,
    email: string,
    campaignId?: string | null,
  ): string {
    const url = this.unsubscribeUrl(email, campaignId);
    if (html.includes('{{unsubscribeUrl}}')) {
      return html.replace(/\{\{\s*unsubscribeUrl\s*\}\}/g, url);
    }
    const footer = `<div style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:12px;line-height:1.6;font-family:Arial,Helvetica,sans-serif;"><p style="margin:0 0 4px 0;">You are receiving this because you subscribed to SAGO updates.</p><p style="margin:0;"><a href="${url}" style="color:#6b7280;text-decoration:underline;">Unsubscribe</a></p></div>`;
    return /<\/body>/i.test(html)
      ? html.replace(/<\/body>/i, `${footer}</body>`)
      : html + footer;
  }

  private htmlToText(html: string): string {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, ' $2 ($1) ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}
