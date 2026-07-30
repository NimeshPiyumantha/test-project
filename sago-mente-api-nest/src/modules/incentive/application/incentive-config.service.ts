/**
 * Ported from
 * `sago-mente-backend/src/modules/incentive/incentive-config.service.ts`.
 * Logic verbatim; seams: the `IncentiveConfigModel` static → injected model,
 * `logger` → Nest Logger, and the module-level `cachedConfig`/`cachedAt` become
 * per-instance fields (the service is a singleton, so the 30s runtime cache
 * behaves identically).
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  INCENTIVE_CONFIG_MODEL,
  type IncentiveConfigDocument,
} from '../domain/incentive-config.schema';
import {
  DEFAULT_REFERRAL_CONFIG,
  POINT_RULES,
  REWARD_CATALOG,
  TIER_CONFIG,
  type IReferralProgramConfig,
  type IRewardDefinition,
} from '../incentive.types';

type PointRule = { user: number; provider: number; description: string };
type TierEntry = { tier: string; minPoints: number; benefits: string[] };

export interface IncentiveRuntimeConfig {
  pointRules: Record<string, PointRule>;
  tierConfig: Record<string, TierEntry[]>;
  rewardCatalog: IRewardDefinition[];
  referralConfig: IReferralProgramConfig;
  updatedAt: Date | null;
}

const CONFIG_KEY = 'default';
const CACHE_TTL_MS = 30_000;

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

function clonePointRules(): Record<string, PointRule> {
  return Object.fromEntries(Object.entries(POINT_RULES).map(([key, rule]) => [key, { ...rule }]));
}

function isSupportedPointRuleKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(POINT_RULES, key);
}

function cloneTierConfig(): Record<string, TierEntry[]> {
  return Object.fromEntries(
    Object.entries(TIER_CONFIG).map(([role, entries]) => [
      role,
      entries.map((entry) => ({ ...entry })),
    ]),
  );
}

function cloneRewardCatalog(): IRewardDefinition[] {
  return REWARD_CATALOG.map((reward) => ({
    ...reward,
    roles: [...reward.roles],
  }));
}

function buildDefaultRuntimeConfig(): IncentiveRuntimeConfig {
  return {
    pointRules: clonePointRules(),
    tierConfig: cloneTierConfig(),
    rewardCatalog: cloneRewardCatalog(),
    referralConfig: cloneReferralConfig(),
    updatedAt: null,
  };
}

@Injectable()
export class IncentiveConfigService {
  private readonly logger = new Logger(IncentiveConfigService.name);
  private cachedConfig: IncentiveRuntimeConfig | null = null;
  private cachedAt = 0;

  constructor(
    @InjectModel(INCENTIVE_CONFIG_MODEL)
    private readonly configModel: Model<IncentiveConfigDocument>,
  ) {}

  private normalizeConfig(
    raw?: Partial<IncentiveRuntimeConfig> | null,
  ): IncentiveRuntimeConfig {
    const defaults = buildDefaultRuntimeConfig();
    const normalizedPointRules = clonePointRules();

    for (const [key, rule] of Object.entries(raw?.pointRules ?? {})) {
      if (!isSupportedPointRuleKey(key)) {
        this.logger.warn({ pointRuleKey: key }, 'Ignoring unsupported incentive point rule key');
        continue;
      }

      normalizedPointRules[key] = {
        user: Number(rule?.user ?? normalizedPointRules[key]?.user ?? 0),
        provider: Number(rule?.provider ?? normalizedPointRules[key]?.provider ?? 0),
        description:
          String(rule?.description ?? '').trim() || normalizedPointRules[key]?.description || '',
      };
    }

    const normalizedRewardCatalog = (raw?.rewardCatalog ?? defaults.rewardCatalog)
      .map((reward) => ({
        name: String(reward.name ?? '').trim(),
        type: String(reward.type ?? '').trim(),
        pointsCost: Number(reward.pointsCost ?? 0),
        description: String(reward.description ?? '').trim(),
        enabled: reward.enabled !== false,
        roles: Array.isArray(reward.roles)
          ? reward.roles.map((role) => String(role).trim()).filter(Boolean)
          : [],
      }))
      .filter(
        (reward) =>
          reward.name &&
          reward.type &&
          Number.isFinite(reward.pointsCost) &&
          reward.pointsCost >= 0 &&
          reward.description &&
          reward.roles.length > 0,
      );

    return {
      pointRules: normalizedPointRules,
      tierConfig: {
        user: (raw?.tierConfig?.user ?? defaults.tierConfig.user).map((entry) => ({
          tier: String(entry.tier),
          minPoints: Number(entry.minPoints ?? 0),
          benefits: Array.isArray(entry.benefits)
            ? entry.benefits.map((benefit) => String(benefit).trim()).filter(Boolean)
            : [],
        })),
        provider: (raw?.tierConfig?.provider ?? defaults.tierConfig.provider).map((entry) => ({
          tier: String(entry.tier),
          minPoints: Number(entry.minPoints ?? 0),
          benefits: Array.isArray(entry.benefits)
            ? entry.benefits.map((benefit) => String(benefit).trim()).filter(Boolean)
            : [],
        })),
      },
      rewardCatalog:
        normalizedRewardCatalog.length > 0 ? normalizedRewardCatalog : defaults.rewardCatalog,
      referralConfig: normalizeReferralConfig(raw?.referralConfig),
      updatedAt: raw?.updatedAt ?? null,
    };
  }

  private setCache(config: IncentiveRuntimeConfig) {
    this.cachedConfig = this.normalizeConfig(config);
    this.cachedAt = Date.now();
  }

  async getRuntimeIncentiveConfig(): Promise<IncentiveRuntimeConfig> {
    if (this.cachedConfig && Date.now() - this.cachedAt < CACHE_TTL_MS) {
      return this.normalizeConfig(this.cachedConfig);
    }

    try {
      const doc = (await this.configModel
        .findOne({ key: CONFIG_KEY })
        .lean()
        .exec()) as IncentiveConfigDocument | null;
      const config = this.normalizeConfig(
        doc
          ? {
              pointRules: doc.pointRules,
              tierConfig: {
                user: (doc.tierConfig?.user ?? []).map((entry) => ({
                  tier: entry.tier,
                  minPoints: entry.minPoints,
                  benefits: entry.benefits ?? [],
                })),
                provider: (doc.tierConfig?.provider ?? []).map((entry) => ({
                  tier: entry.tier,
                  minPoints: entry.minPoints,
                  benefits: entry.benefits ?? [],
                })),
              },
              rewardCatalog: doc.rewardCatalog,
              referralConfig: doc.referralConfig ?? undefined,
              updatedAt: doc.updatedAt,
            }
          : null,
      );

      this.setCache(config);
      return config;
    } catch (error) {
      this.logger.error(
        { err: error },
        'Failed to load runtime incentive configuration; using fallback config',
      );

      const fallback = this.cachedConfig
        ? this.normalizeConfig(this.cachedConfig)
        : buildDefaultRuntimeConfig();
      this.setCache(fallback);
      return fallback;
    }
  }

  async updateRuntimeIncentiveConfig(payload: {
    pointRules?: Record<string, PointRule>;
    tierConfig?: Record<string, TierEntry[]>;
    rewardCatalog?: IRewardDefinition[];
    referralConfig?: Partial<IReferralProgramConfig>;
  }): Promise<IncentiveRuntimeConfig> {
    const current = await this.getRuntimeIncentiveConfig();
    const next = this.normalizeConfig({
      pointRules: payload.pointRules ?? current.pointRules,
      tierConfig: payload.tierConfig ?? current.tierConfig,
      rewardCatalog: payload.rewardCatalog ?? current.rewardCatalog,
      referralConfig: payload.referralConfig
        ? { ...current.referralConfig, ...payload.referralConfig }
        : current.referralConfig,
      updatedAt: new Date(),
    });

    await this.configModel.findOneAndUpdate(
      { key: CONFIG_KEY },
      {
        $set: {
          key: CONFIG_KEY,
          pointRules: next.pointRules,
          tierConfig: next.tierConfig,
          rewardCatalog: next.rewardCatalog,
          referralConfig: next.referralConfig,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      },
    );

    this.setCache(next);
    return next;
  }

  async getReferralProgramConfig(): Promise<IReferralProgramConfig> {
    const config = await this.getRuntimeIncentiveConfig();
    return {
      ...config.referralConfig,
      points: { ...config.referralConfig.points },
    };
  }

  async getPointRule(type: string): Promise<PointRule | undefined> {
    const config = await this.getRuntimeIncentiveConfig();
    return config.pointRules[type];
  }

  async getRewardCatalog(): Promise<IRewardDefinition[]> {
    const config = await this.getRuntimeIncentiveConfig();
    return config.rewardCatalog.map((reward) => ({
      ...reward,
      roles: [...reward.roles],
    }));
  }

  async getTierConfigForRole(role: string): Promise<TierEntry[]> {
    const config = await this.getRuntimeIncentiveConfig();
    const tiers = config.tierConfig[role] ?? config.tierConfig.user ?? [];
    return tiers.map((entry) => ({ ...entry }));
  }
}
