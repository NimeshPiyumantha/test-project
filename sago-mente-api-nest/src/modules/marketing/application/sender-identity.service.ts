import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  SESv2Client,
} from '@aws-sdk/client-sesv2';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import {
  SENDER_IDENTITY_MODEL,
  SenderVerificationStatus,
  type ISenderIdentity,
} from '../domain/sender-identity.schema';
import { MarketingSettingsService } from './marketing-settings.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalize = (email: string) => email.trim().toLowerCase();

@Injectable()
export class SenderIdentityService {
  private readonly logger = new Logger(SenderIdentityService.name);

  constructor(
    @InjectModel(SENDER_IDENTITY_MODEL)
    private readonly model: Model<ISenderIdentity>,
    private readonly settings: MarketingSettingsService,
  ) {}

  async refreshVerification(id: string): Promise<ISenderIdentity> {
    const identity = await this.model.findById(id);
    if (!identity) throw ApiException.notFound('Sender identity not found');
    const cfg = await this.settings.resolveMailConfig();

    if (cfg.transport !== 'ses') {
      identity.lastCheckedAt = new Date();
      identity.lastCheckError =
        'Verification can only be checked when the transport is SES. On SMTP, whether this address may send is between you and your SMTP provider.';
      await identity.save();
      return identity;
    }

    try {
      const result = await this.querySesStatus(identity.email, cfg.ses.region);
      identity.verificationStatus = result.status;
      identity.lastCheckError = result.error;
    } catch (err) {
      this.logger.error(
        `marketing: SES identity check failed (${identity.email})`,
        err as Error,
      );
      identity.lastCheckError =
        err instanceof Error
          ? `Could not reach SES: ${err.message}`
          : 'Could not reach SES';
    }
    identity.lastCheckedAt = new Date();
    await identity.save();
    return identity;
  }

  async requestSesVerification(id: string) {
    const identity = await this.model.findById(id);
    if (!identity) throw ApiException.notFound('Sender identity not found');
    const cfg = await this.settings.resolveMailConfig();
    if (cfg.transport !== 'ses') {
      throw ApiException.badRequest(
        'Switch the transport to SES before requesting verification.',
      );
    }
    try {
      const result = await new SESv2Client({ region: cfg.ses.region }).send(
        new CreateEmailIdentityCommand({ EmailIdentity: identity.domain }),
      );
      const dkimTokens = result.DkimAttributes?.Tokens ?? [];
      identity.verificationStatus = SenderVerificationStatus.PENDING;
      identity.lastCheckedAt = new Date();
      await identity.save();
      return {
        status: SenderVerificationStatus.PENDING,
        dkimTokens,
        message: `Add these three CNAME records to ${identity.domain}'s DNS, then re-check. Propagation can take up to 72 hours.`,
      };
    } catch (err) {
      if ((err as { name?: string }).name === 'AlreadyExistsException') {
        const refreshed = await this.refreshVerification(id);
        return {
          status: refreshed.verificationStatus,
          dkimTokens: [],
          message: `${identity.domain} is already a SES identity. Current status: ${refreshed.verificationStatus}.`,
        };
      }
      throw err;
    }
  }

  async hasIdentities(): Promise<boolean> {
    return (await this.model.estimatedDocumentCount()) > 0;
  }

  async list(includeInactive = true) {
    return this.model
      .find(includeInactive ? {} : { active: true })
      .sort({ isDefault: -1, email: 1 })
      .lean();
  }

  async listSendable(actorRole?: string | null) {
    const cfg = await this.settings.resolveMailConfig();
    const query: Record<string, unknown> = { active: true };
    if (cfg.transport === 'ses') {
      query.verificationStatus = SenderVerificationStatus.VERIFIED;
    }
    const rows = await this.model
      .find(query)
      .sort({ isDefault: -1, email: 1 })
      .lean();
    return rows.filter(
      (row) =>
        row.allowedRoles.length === 0 ||
        !actorRole ||
        row.allowedRoles.includes(actorRole),
    );
  }

  async resolve(input: {
    fromEmail?: string | null;
    actorRole?: string | null;
  }) {
    const requested = input.fromEmail ? normalize(input.fromEmail) : null;
    const identity = requested
      ? await this.model.findOne({ email: requested })
      : await this.model.findOne({ isDefault: true, active: true });
    if (!identity) {
      throw ApiException.badRequest(
        requested
          ? `"${requested}" is not a configured sender identity. Add it under Marketing → Settings → Sender identities.`
          : 'No default sender identity is configured. Add one under Marketing → Settings → Sender identities.',
      );
    }
    if (!identity.active) {
      throw ApiException.badRequest(
        `The sender identity ${identity.email} is deactivated.`,
      );
    }
    const cfg = await this.settings.resolveMailConfig();
    if (
      cfg.transport === 'ses' &&
      identity.verificationStatus !== SenderVerificationStatus.VERIFIED
    ) {
      throw ApiException.badRequest(
        `The sender identity ${identity.email} is not verified (${identity.verificationStatus}). SES rejects mail from an unverified address. ${identity.lastCheckError ?? ''}`.trim(),
      );
    }
    if (
      identity.allowedRoles.length > 0 &&
      input.actorRole &&
      !identity.allowedRoles.includes(input.actorRole)
    ) {
      throw ApiException.forbidden(
        `You are not permitted to send as ${identity.email}.`,
      );
    }
    return {
      fromEmail: identity.email,
      fromName: identity.displayName,
      replyTo: identity.replyTo,
    };
  }

  async create(input: {
    email: string;
    displayName: string;
    replyTo?: string | null;
    isDefault?: boolean;
    allowedRoles?: string[];
    createdBy: string;
  }): Promise<ISenderIdentity> {
    const email = normalize(input.email ?? '');
    if (!email || !EMAIL_RE.test(email)) {
      throw ApiException.badRequest('Enter a valid sender address');
    }
    if (!input.displayName?.trim()) {
      throw ApiException.badRequest('A display name is required');
    }
    if (input.replyTo && !EMAIL_RE.test(normalize(input.replyTo))) {
      throw ApiException.badRequest('Enter a valid reply-to address');
    }
    if (await this.model.exists({ email })) {
      throw ApiException.badRequest(`${email} is already a sender identity.`);
    }
    if (input.isDefault) {
      await this.model.updateMany({ isDefault: true }, { isDefault: false });
    }
    const identity = await this.model.create({
      email,
      displayName: input.displayName.trim(),
      replyTo: input.replyTo ? normalize(input.replyTo) : null,
      isDefault: Boolean(input.isDefault),
      allowedRoles: input.allowedRoles ?? [],
      createdBy: input.createdBy,
    });
    try {
      return await this.refreshVerification(String(identity._id));
    } catch {
      return identity;
    }
  }

  async update(
    id: string,
    updates: {
      displayName?: string;
      replyTo?: string | null;
      isDefault?: boolean;
      active?: boolean;
      allowedRoles?: string[];
    },
  ): Promise<ISenderIdentity> {
    const identity = await this.model.findById(id);
    if (!identity) throw ApiException.notFound('Sender identity not found');
    if (updates.replyTo && !EMAIL_RE.test(normalize(updates.replyTo))) {
      throw ApiException.badRequest('Enter a valid reply-to address');
    }
    if (updates.isDefault) {
      await this.model.updateMany(
        { _id: { $ne: identity._id } },
        { isDefault: false },
      );
      identity.isDefault = true;
    } else if (updates.isDefault === false) {
      identity.isDefault = false;
    }
    if (updates.active === false && identity.isDefault) {
      throw ApiException.badRequest(
        'This is the default sender identity. Make another identity the default before deactivating it.',
      );
    }
    if (updates.displayName !== undefined) {
      identity.displayName = updates.displayName.trim();
    }
    if (updates.replyTo !== undefined) {
      identity.replyTo = updates.replyTo ? normalize(updates.replyTo) : null;
    }
    if (updates.active !== undefined) identity.active = updates.active;
    if (updates.allowedRoles !== undefined) {
      identity.allowedRoles = updates.allowedRoles;
    }
    await identity.save();
    return identity;
  }

  deactivate(id: string): Promise<ISenderIdentity> {
    return this.update(id, { active: false });
  }

  private async querySesStatus(email: string, region: string) {
    const client = new SESv2Client({ region });
    const domain = email.split('@')[1] ?? '';
    for (const candidate of [email, domain]) {
      if (!candidate) continue;
      try {
        const result = await client.send(
          new GetEmailIdentityCommand({ EmailIdentity: candidate }),
        );
        if (result.VerifiedForSendingStatus) {
          return { status: SenderVerificationStatus.VERIFIED, error: null };
        }
        return {
          status: SenderVerificationStatus.PENDING,
          error: `SES knows ${candidate} but it is not verified for sending yet. Check the DKIM/SPF records have propagated.`,
        };
      } catch (err) {
        if ((err as { name?: string }).name === 'NotFoundException') continue;
        throw err;
      }
    }
    return {
      status: SenderVerificationStatus.UNVERIFIED,
      error: `Neither ${email} nor the domain ${domain} is a verified identity in SES (${region}). Create a domain identity for ${domain} and add its DKIM records.`,
    };
  }
}
