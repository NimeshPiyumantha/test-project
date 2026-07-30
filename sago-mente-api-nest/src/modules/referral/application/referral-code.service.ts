/**
 * Ported from `sago-mente-backend/src/modules/referral/referral-code.service.ts`.
 * Logic copied verbatim; seams: `ApiError`→`ApiException`, the injected mongoose
 * models replace the module-global ones, `appConfig.clientUrl`→ ConfigService
 * (CLIENT_URL, which env.schema transforms to a string[] — the first entry is
 * used, matching the backend's `clientUrls[0]`), and `getReferralProgramConfig`
 * comes from the incentive seam.
 */
import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import {
  REFERRAL_CODE_MODEL,
  ReferralCodeOwnerType,
  ReferralCodeStatus,
  type IReferralRewardOverride,
  type ReferralCodeDocument,
} from '../domain/referral-code.schema';
import {
  MARKETING_MEMBER_MODEL,
  type IMarketingMember,
} from '../domain/marketing-member.schema';
import { IncentiveSeamService } from './incentive.seam';

// Unambiguous alphabet (no 0/O, 1/I/L) for human-readable, shareable codes.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_BODY_LENGTH = 7;
const MAX_GENERATION_ATTEMPTS = 6;

export type ReferralCodeCounter = 'clicks' | 'signups' | 'qualified' | 'rewarded';

/**
 * Reward-override as it arrives from the zod body (fields optional) or the DB
 * (fields present). Kept structurally loose so the validated body assigns
 * cleanly; mongoose fills the sub-schema defaults on write.
 */
type RewardOverrideInput =
  | (Partial<IReferralRewardOverride> & Record<string, unknown>)
  | IReferralRewardOverride
  | null;

function randomCodeBody(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function normalizeUserId(userId: string): string {
  return String(userId).trim();
}

function normalizePrefix(prefix: string): string {
  const cleaned = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return cleaned.slice(0, 12) || 'SAGO';
}

export interface CreateCampaignCodeInput {
  label: string;
  ownerType?: ReferralCodeOwnerType;
  /** Optional account to attribute payouts to (else company-side/manual). */
  ownerUserId?: string | null;
  campaignId?: string | null;
  customCode?: string | null;
  rewardOverride?: RewardOverrideInput;
  notes?: string | null;
  /** For team codes: the MarketingMember that owns this code and earns commission. */
  marketingMemberId?: string | null;
}

export interface ListReferralCodesFilters {
  page?: number;
  limit?: number;
  ownerType?: ReferralCodeOwnerType;
  status?: ReferralCodeStatus;
  campaignId?: string;
  search?: string;
}

@Injectable()
export class ReferralCodeService {
  private readonly logger = new Logger(ReferralCodeService.name);

  constructor(
    @InjectModel(REFERRAL_CODE_MODEL)
    private readonly referralCodeModel: Model<ReferralCodeDocument>,
    @InjectModel(MARKETING_MEMBER_MODEL)
    private readonly marketingMemberModel: Model<IMarketingMember>,
    private readonly incentive: IncentiveSeamService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private async generateUniqueCode(prefix: string): Promise<string> {
    const safePrefix = normalizePrefix(prefix);

    for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
      const candidate = `${safePrefix}-${randomCodeBody(CODE_BODY_LENGTH)}`;
      const exists = await this.referralCodeModel.exists({ code: candidate });
      if (!exists) {
        return candidate;
      }
    }

    // Extremely unlikely; widen the body to guarantee uniqueness.
    return `${safePrefix}-${randomCodeBody(CODE_BODY_LENGTH + 4)}`;
  }

  /** Builds the shareable registration link for a referral code. */
  buildReferralLink(code: string): string {
    const clientUrls = this.config.get('CLIENT_URL', { infer: true }) as unknown as string[];
    const base = String(clientUrls[0] ?? '').replace(/\/+$/, '');
    return `${base}/register?ref=${encodeURIComponent(code)}`;
  }

  /**
   * Idempotently returns the self-serve referral code for a user/provider account,
   * creating one on first access. Safe under concurrent calls (handles the unique
   * index race by re-reading on duplicate-key).
   */
  async ensureReferralCodeForAccount(
    userId: string,
    ownerType: ReferralCodeOwnerType.USER | ReferralCodeOwnerType.PROVIDER,
  ): Promise<ReferralCodeDocument> {
    const normalizedUserId = normalizeUserId(userId);

    const existing = await this.referralCodeModel
      .findOne({ ownerUserId: normalizedUserId })
      .exec();
    if (existing) {
      return existing;
    }

    const { codePrefix } = await this.incentive.getReferralProgramConfig();
    const code = await this.generateUniqueCode(codePrefix);

    try {
      return await this.referralCodeModel.create({
        code,
        ownerType,
        ownerUserId: normalizedUserId,
        status: ReferralCodeStatus.ACTIVE,
      });
    } catch (error) {
      const duplicate =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;

      if (duplicate) {
        const found = await this.referralCodeModel
          .findOne({ ownerUserId: normalizedUserId })
          .exec();
        if (found) return found;
      }
      throw error;
    }
  }

  async getReferralCodeForOwner(userId: string): Promise<ReferralCodeDocument | null> {
    return this.referralCodeModel.findOne({ ownerUserId: normalizeUserId(userId) }).exec();
  }

  /** Resolves an active code string to its document; null if missing/disabled. */
  async resolveActiveReferralCode(
    code: string | null | undefined,
  ): Promise<ReferralCodeDocument | null> {
    if (!code) return null;
    const normalized = code.trim().toUpperCase();
    if (!normalized) return null;

    return this.referralCodeModel
      .findOne({
        code: normalized,
        status: ReferralCodeStatus.ACTIVE,
      })
      .exec();
  }

  async incrementReferralCodeCounter(
    codeId: Types.ObjectId | string | null | undefined,
    field: ReferralCodeCounter,
    amount = 1,
    session?: ClientSession,
  ): Promise<void> {
    if (!codeId) return;
    try {
      await this.referralCodeModel
        .updateOne(
          { _id: codeId },
          { $inc: { [field]: amount } },
          session ? { session } : undefined,
        )
        .exec();
    } catch (error) {
      // Counters are denormalized/best-effort; never fail the caller over them.
      this.logger.warn(
        `Failed to increment referral code counter (codeId=${String(codeId)}, field=${field}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Records a click on a referral link (best-effort, public endpoint). */
  async trackReferralCodeClick(code: string): Promise<boolean> {
    const resolved = await this.resolveActiveReferralCode(code);
    if (!resolved) return false;
    await this.incrementReferralCodeCounter(resolved._id as Types.ObjectId, 'clicks');
    return true;
  }

  /**
   * Admin-created standalone code (team member / marketing campaign / partner).
   * These are not tied to a self-serve account unless ownerUserId is supplied.
   */
  async createCampaignCode(
    input: CreateCampaignCodeInput,
    adminId: string,
  ): Promise<ReferralCodeDocument> {
    const ownerType = input.ownerType ?? ReferralCodeOwnerType.TEAM;
    const ownerUserId = input.ownerUserId ? normalizeUserId(input.ownerUserId) : null;

    // A marketing/team referral code MUST be attributed to a marketing member —
    // anonymous team codes are no longer allowed (they can't earn commission).
    if (ownerType === ReferralCodeOwnerType.TEAM) {
      if (!input.marketingMemberId || !Types.ObjectId.isValid(input.marketingMemberId)) {
        throw ApiException.badRequest(
          'A marketing member is required for a marketing referral code',
        );
      }
      const memberExists = await this.marketingMemberModel.exists({
        _id: input.marketingMemberId,
      });
      if (!memberExists) {
        throw ApiException.badRequest('Selected marketing member does not exist');
      }
    }

    if (ownerUserId) {
      const clash = await this.referralCodeModel.findOne({ ownerUserId }).exec();
      if (clash) {
        throw ApiException.conflict('That account already has a referral code');
      }
    }

    let code: string;
    if (input.customCode) {
      code = input.customCode.trim().toUpperCase();
      const exists = await this.referralCodeModel.exists({ code });
      if (exists) {
        throw ApiException.conflict('That referral code is already in use');
      }
    } else {
      const { codePrefix } = await this.incentive.getReferralProgramConfig();
      code = await this.generateUniqueCode(codePrefix);
    }

    try {
      return await this.referralCodeModel.create({
        code,
        ownerType,
        ownerUserId,
        marketingMemberId:
          input.marketingMemberId && Types.ObjectId.isValid(input.marketingMemberId)
            ? new Types.ObjectId(input.marketingMemberId)
            : null,
        label: input.label?.trim() || null,
        campaignId: input.campaignId?.trim() || null,
        rewardOverride: input.rewardOverride ?? null,
        notes: input.notes?.trim() || null,
        status: ReferralCodeStatus.ACTIVE,
        createdBy: normalizeUserId(adminId),
      });
    } catch (error) {
      const duplicate =
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: number }).code === 11000;
      if (duplicate) {
        throw ApiException.conflict('That referral code is already in use');
      }
      throw error;
    }
  }

  async listReferralCodes(filters: ListReferralCodesFilters): Promise<{
    docs: ReferralCodeDocument[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 20)));

    const query: Record<string, unknown> = {};
    if (filters.ownerType) query.ownerType = filters.ownerType;
    if (filters.status) query.status = filters.status;
    if (filters.campaignId) query.campaignId = filters.campaignId;
    if (filters.search) {
      const rx = new RegExp(
        filters.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      query.$or = [{ code: rx }, { label: rx }, { campaignId: rx }];
    }

    const [docs, total] = await Promise.all([
      this.referralCodeModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.referralCodeModel.countDocuments(query),
    ]);

    return { docs, total, page, limit };
  }

  async setReferralCodeStatus(
    codeId: string,
    status: ReferralCodeStatus,
  ): Promise<ReferralCodeDocument> {
    const updated = await this.referralCodeModel
      .findByIdAndUpdate(codeId, { $set: { status } }, { new: true })
      .exec();

    if (!updated) {
      throw ApiException.notFound('Referral code not found');
    }
    return updated;
  }

  async updateReferralCode(
    codeId: string,
    updates: {
      label?: string | null;
      campaignId?: string | null;
      notes?: string | null;
      rewardOverride?: RewardOverrideInput;
    },
  ): Promise<ReferralCodeDocument> {
    const $set: Record<string, unknown> = {};
    if (updates.label !== undefined) $set.label = updates.label?.trim() || null;
    if (updates.campaignId !== undefined) $set.campaignId = updates.campaignId?.trim() || null;
    if (updates.notes !== undefined) $set.notes = updates.notes?.trim() || null;
    if (updates.rewardOverride !== undefined) $set.rewardOverride = updates.rewardOverride;

    const updated = await this.referralCodeModel
      .findByIdAndUpdate(codeId, { $set }, { new: true })
      .exec();
    if (!updated) {
      throw ApiException.notFound('Referral code not found');
    }
    return updated;
  }
}
