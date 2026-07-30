/**
 * DOCUMENTED SEAM — the `incentive` module is not ported yet.
 *
 * The backend referral flow depends on the incentive module for three things:
 *   1. the runtime referral-program config  (incentive-config.service.getReferralProgramConfig)
 *   2. the per-action point rule            (incentive-config.service.getPointRule)
 *   3. crediting incentive points + balance (incentive.service.ensureBalanceSnapshot/applyPointsDelta
 *      and IncentivePoint.create)
 *
 * Because that module has not been ported, this seam reproduces exactly those
 * pieces against the RAW collections (`incentive_configs`, `incentivepoints`,
 * `incentivebalances`, legacy `incentives`) via the injected connection —
 * including the normalization of the config document and the two-collection
 * balance seeding — so the referral outputs are byte-identical. The config
 * normalization (DEFAULT_REFERRAL_CONFIG, POINT_RULES, normalizeReferralConfig,
 * the pointRules merge) is ported inline from `incentive.types` /
 * `incentive-config.service`.
 *
 * REPLACE-ME: once the incentive module lands, delete this and inject
 * IncentiveConfigService.getReferralProgramConfig/getPointRule and
 * IncentiveService.ensureBalanceSnapshot/applyPointsDelta/credit.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';

// ── Ported from `incentive.types` ───────────────────────────────────────────
export enum PointActionType {
  BOOKING_COMPLETED = 'booking_completed',
  REVIEW_POSTED = 'review_posted',
  REFERRAL_BONUS = 'referral_bonus',
  FIVE_STAR_RATING = 'five_star_rating',
  QUICK_RESPONSE = 'quick_response',
  JOBS_MILESTONE = 'jobs_milestone',
  COMPLETE_TRAINING = 'complete_training',
  MONTHLY_ACHIEVEMENT = 'monthly_achievement',
  ADMIN_ADJUSTMENT = 'admin_adjustment',
  SUBSCRIPTION_UPGRADE = 'subscription_upgrade',
  PAYMENT_SUCCESS = 'payment_success',
  FIRST_BOOKING = 'first_booking',
  REDEMPTION = 'redemption',
  REDEMPTION_REFUND = 'redemption_refund',
}

export type ReferralRewardKindSetting = 'points' | 'gift' | 'both';

export interface IReferralProgramConfig {
  enabled: boolean;
  rewardKind: ReferralRewardKindSetting;
  points: { team: number };
  giftRewardName: string | null;
  codePrefix: string;
  commissionClawbackDays: number;
}

type PointRule = { user: number; provider: number; description: string };

const DEFAULT_REFERRAL_CONFIG: IReferralProgramConfig = {
  enabled: true,
  rewardKind: 'points',
  points: { team: 0 },
  giftRewardName: null,
  codePrefix: 'SAGO',
  commissionClawbackDays: 30,
};

const POINT_RULES: Record<string, PointRule> = {
  [PointActionType.BOOKING_COMPLETED]: { user: 50, provider: 100, description: 'Complete a booking' },
  [PointActionType.REVIEW_POSTED]: { user: 20, provider: 0, description: 'Leave a review' },
  [PointActionType.REFERRAL_BONUS]: { user: 0, provider: 0, description: 'Refer a friend' },
  [PointActionType.FIVE_STAR_RATING]: { user: 0, provider: 100, description: '5-star rating received' },
  [PointActionType.QUICK_RESPONSE]: { user: 0, provider: 50, description: 'Quick response bonus' },
  [PointActionType.JOBS_MILESTONE]: { user: 0, provider: 500, description: 'Complete 10 jobs milestone' },
  [PointActionType.COMPLETE_TRAINING]: { user: 25, provider: 25, description: 'Complete training' },
  [PointActionType.MONTHLY_ACHIEVEMENT]: { user: 50, provider: 50, description: 'Monthly achievement' },
  [PointActionType.SUBSCRIPTION_UPGRADE]: { user: 0, provider: 0, description: 'Premium Plan Upgrade' },
  [PointActionType.PAYMENT_SUCCESS]: { user: 10, provider: 15, description: 'Successful payment' },
  [PointActionType.FIRST_BOOKING]: { user: 100, provider: 0, description: 'Complete your first booking' },
  [PointActionType.ADMIN_ADJUSTMENT]: { user: 0, provider: 0, description: 'Admin adjustment' },
};

const CONFIG_COLLECTION = 'incentive_configs';
const INCENTIVE_POINTS_COLLECTION = 'incentivepoints';
const INCENTIVE_BALANCES_COLLECTION = 'incentivebalances';
const LEGACY_INCENTIVES_COLLECTION = 'incentives';
const CONFIG_KEY = 'default';
const CACHE_TTL_MS = 30_000;

function clonePointRules(): Record<string, PointRule> {
  return Object.fromEntries(Object.entries(POINT_RULES).map(([key, rule]) => [key, { ...rule }]));
}

function isSupportedPointRuleKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(POINT_RULES, key);
}

function cloneReferralConfig(): IReferralProgramConfig {
  return {
    ...DEFAULT_REFERRAL_CONFIG,
    points: { ...DEFAULT_REFERRAL_CONFIG.points },
  };
}

function normalizeReferralConfig(
  raw?: Partial<IReferralProgramConfig> | null,
): IReferralProgramConfig {
  const defaults = cloneReferralConfig();
  if (!raw) return defaults;

  const rewardKind =
    raw.rewardKind === 'gift' || raw.rewardKind === 'both' || raw.rewardKind === 'points'
      ? raw.rewardKind
      : defaults.rewardKind;

  const gift = raw.giftRewardName != null ? String(raw.giftRewardName).trim() : null;

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    rewardKind,
    points: {
      team: Math.max(0, Number(raw.points?.team ?? defaults.points.team) || 0),
    },
    giftRewardName: gift || null,
    codePrefix:
      (String(raw.codePrefix ?? '').trim().toUpperCase() || defaults.codePrefix).slice(0, 12),
    commissionClawbackDays:
      raw.commissionClawbackDays != null && Number(raw.commissionClawbackDays) >= 0
        ? Math.floor(Number(raw.commissionClawbackDays))
        : defaults.commissionClawbackDays,
  };
}

function normalizePointRules(raw?: Record<string, Partial<PointRule>> | null): Record<string, PointRule> {
  const normalized = clonePointRules();
  for (const [key, rule] of Object.entries(raw ?? {})) {
    if (!isSupportedPointRuleKey(key)) continue;
    normalized[key] = {
      user: Number(rule?.user ?? normalized[key]?.user ?? 0),
      provider: Number(rule?.provider ?? normalized[key]?.provider ?? 0),
      description:
        String(rule?.description ?? '').trim() || normalized[key]?.description || '',
    };
  }
  return normalized;
}

function normalizeUserId(userId: string): string {
  return String(userId).trim();
}

function buildUserIdMatch(userId: string): Record<string, unknown> {
  const normalizedUserId = normalizeUserId(userId);
  if (!Types.ObjectId.isValid(normalizedUserId)) {
    return { userId: normalizedUserId };
  }
  return {
    userId: {
      $in: [normalizedUserId, new Types.ObjectId(normalizedUserId)],
    },
  };
}

@Injectable()
export class IncentiveSeamService {
  private readonly logger = new Logger(IncentiveSeamService.name);
  private cachedReferral: IReferralProgramConfig | null = null;
  private cachedPointRules: Record<string, PointRule> | null = null;
  private cachedAt = 0;

  constructor(@InjectConnection() private readonly connection: Connection) {}

  private async loadNormalized(): Promise<{
    referralConfig: IReferralProgramConfig;
    pointRules: Record<string, PointRule>;
  }> {
    if (
      this.cachedReferral &&
      this.cachedPointRules &&
      Date.now() - this.cachedAt < CACHE_TTL_MS
    ) {
      return {
        referralConfig: {
          ...this.cachedReferral,
          points: { ...this.cachedReferral.points },
        },
        pointRules: this.cachedPointRules,
      };
    }

    try {
      const db = this.connection.db;
      const doc = db
        ? ((await db
            .collection(CONFIG_COLLECTION)
            .findOne({ key: CONFIG_KEY })) as {
            pointRules?: Record<string, Partial<PointRule>>;
            referralConfig?: Partial<IReferralProgramConfig> | null;
          } | null)
        : null;

      const referralConfig = normalizeReferralConfig(doc?.referralConfig ?? undefined);
      const pointRules = normalizePointRules(doc?.pointRules);
      this.cachedReferral = referralConfig;
      this.cachedPointRules = pointRules;
      this.cachedAt = Date.now();
      return {
        referralConfig: { ...referralConfig, points: { ...referralConfig.points } },
        pointRules,
      };
    } catch (error) {
      this.logger.error(
        'Failed to load runtime incentive configuration; using fallback config',
        error instanceof Error ? error.stack : undefined,
      );
      const fallbackReferral = this.cachedReferral ?? cloneReferralConfig();
      const fallbackRules = this.cachedPointRules ?? clonePointRules();
      this.cachedReferral = fallbackReferral;
      this.cachedPointRules = fallbackRules;
      this.cachedAt = Date.now();
      return {
        referralConfig: { ...fallbackReferral, points: { ...fallbackReferral.points } },
        pointRules: fallbackRules,
      };
    }
  }

  async getReferralProgramConfig(): Promise<IReferralProgramConfig> {
    const { referralConfig } = await this.loadNormalized();
    return {
      ...referralConfig,
      points: { ...referralConfig.points },
    };
  }

  async getPointRule(type: string): Promise<PointRule | undefined> {
    const { pointRules } = await this.loadNormalized();
    return pointRules[type];
  }

  // ── Points / balance (ported from incentive.service) ──────────────────────
  private async sumPointsAcrossCollections(
    match: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<number> {
    const db = this.connection.db!;
    const opts = session ? { session } : undefined;
    const [currentResult, legacyResult] = await Promise.all([
      db
        .collection(INCENTIVE_POINTS_COLLECTION)
        .aggregate(
          [{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }],
          opts,
        )
        .toArray(),
      db
        .collection(LEGACY_INCENTIVES_COLLECTION)
        .aggregate(
          [{ $match: match }, { $group: { _id: null, total: { $sum: '$points' } } }],
          opts,
        )
        .toArray(),
    ]);
    return (currentResult[0]?.total ?? 0) + (legacyResult[0]?.total ?? 0);
  }

  async ensureBalanceSnapshot(userId: string, session?: ClientSession): Promise<void> {
    const normalizedUserId = normalizeUserId(userId);
    const db = this.connection.db!;
    const balances = db.collection(INCENTIVE_BALANCES_COLLECTION);

    const existing = await balances.findOne(
      { userId: normalizedUserId },
      session ? { session } : undefined,
    );
    if (existing) return;

    const seededBalance = await this.sumPointsAcrossCollections(
      buildUserIdMatch(normalizedUserId),
      session,
    );

    const now = new Date();
    await balances.findOneAndUpdate(
      { userId: normalizedUserId },
      {
        $setOnInsert: {
          userId: normalizedUserId,
          balance: seededBalance,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true, ...(session ? { session } : {}) },
    );
  }

  async applyPointsDelta(
    userId: string,
    delta: number,
    session?: ClientSession,
  ): Promise<void> {
    const normalizedUserId = normalizeUserId(userId);
    await this.ensureBalanceSnapshot(normalizedUserId, session);

    const db = this.connection.db!;
    await db.collection(INCENTIVE_BALANCES_COLLECTION).updateOne(
      { userId: normalizedUserId },
      { $inc: { balance: delta }, $set: { updatedAt: new Date() } },
      session ? { session } : {},
    );
  }

  /** Mirrors `IncentivePoint.create({...})` — applies the schema defaults. */
  async createReferralIncentivePoint(
    args: { userId: string; points: number; type: string; description: string },
    session?: ClientSession,
  ): Promise<Types.ObjectId> {
    const db = this.connection.db!;
    const _id = new Types.ObjectId();
    const now = new Date();
    await db.collection(INCENTIVE_POINTS_COLLECTION).insertOne(
      {
        _id,
        userId: args.userId,
        bookingId: null,
        points: args.points,
        type: args.type,
        description: args.description,
        discount5pctEarned: false,
        discount5pctUsed: false,
        earnedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      session ? { session } : {},
    );
    return _id;
  }

  async deleteIncentivePoint(id: Types.ObjectId): Promise<void> {
    const db = this.connection.db!;
    await db.collection(INCENTIVE_POINTS_COLLECTION).deleteOne({ _id: id });
  }
}
