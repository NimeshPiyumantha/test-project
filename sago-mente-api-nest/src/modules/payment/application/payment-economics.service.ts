/**
 * Ported VERBATIM from
 * `sago-mente-backend/src/modules/payment/payment-economics.service.ts`.
 * Runtime (admin-editable) platform commission with a 30s in-process cache,
 * falling back to the env default. Seams:
 *   · `ApiError`  → `ApiException`
 *   · `logger`    → Nest `Logger`
 *   · `appConfig.payment.platformFeePercent` → ConfigService (PLATFORM_FEE_PERCENT)
 *   · `PaymentEconomicsConfigModel` → injected model
 * The module-level cache becomes instance state (the service is a singleton).
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiException } from '../../../common/errors/api.exception';
import type { Env } from '../../../config/env.schema';
import {
  PAYMENT_ECONOMICS_CONFIG_MODEL,
  PaymentEconomicsConfigDocument,
} from '../domain/payment-economics.schema';

export interface PaymentEconomicsRuntimeConfig {
  platformFeePercent: number;
  source: 'database' | 'environment';
  updatedAt: Date | null;
}

type LeanPaymentEconomicsConfig = {
  platformFeePercent?: number;
  updatedAt?: Date;
};

const CONFIG_KEY = 'default';
const CACHE_TTL_MS = 30_000;
const DEFAULT_PLATFORM_FEE_PERCENT = 30;

function normalizePercent(value: unknown, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.round(Math.min(100, Math.max(0, numeric)) * 100) / 100;
}

@Injectable()
export class PaymentEconomicsService {
  private readonly logger = new Logger(PaymentEconomicsService.name);

  private cachedConfig: PaymentEconomicsRuntimeConfig | null = null;
  private cachedAt = 0;

  constructor(
    private readonly config: ConfigService<Env, true>,
    @InjectModel(PAYMENT_ECONOMICS_CONFIG_MODEL)
    private readonly PaymentEconomicsConfigModel: Model<PaymentEconomicsConfigDocument>,
  ) {}

  private defaultConfig(): PaymentEconomicsRuntimeConfig {
    return {
      platformFeePercent: normalizePercent(
        // PLATFORM_FEE_PERCENT is added to env.schema by synthesis (see returned
        // envSchemaSnippet); read untyped until then.
        (this.config as unknown as ConfigService).get<number>('PLATFORM_FEE_PERCENT'),
        DEFAULT_PLATFORM_FEE_PERCENT,
      ),
      source: 'environment',
      updatedAt: null,
    };
  }

  private setCache(
    config: PaymentEconomicsRuntimeConfig,
  ): PaymentEconomicsRuntimeConfig {
    this.cachedConfig = {
      platformFeePercent: normalizePercent(
        config.platformFeePercent,
        DEFAULT_PLATFORM_FEE_PERCENT,
      ),
      source: config.source,
      updatedAt: config.updatedAt,
    };
    this.cachedAt = Date.now();
    return this.cachedConfig;
  }

  async getRuntimePaymentEconomicsConfig(): Promise<PaymentEconomicsRuntimeConfig> {
    if (this.cachedConfig && Date.now() - this.cachedAt < CACHE_TTL_MS) {
      return { ...this.cachedConfig };
    }

    try {
      const doc = (await this.PaymentEconomicsConfigModel.findOne({
        key: CONFIG_KEY,
      })
        .lean()
        .exec()) as LeanPaymentEconomicsConfig | null;

      if (!doc) {
        return this.setCache(this.defaultConfig());
      }

      return this.setCache({
        platformFeePercent: normalizePercent(
          doc.platformFeePercent,
          this.defaultConfig().platformFeePercent,
        ),
        source: 'database',
        updatedAt: doc.updatedAt ?? null,
      });
    } catch (error) {
      this.logger.error(
        { err: error },
        'Failed to load payment economics config; using environment fallback',
      );
      return this.setCache(this.cachedConfig ?? this.defaultConfig());
    }
  }

  async updateRuntimePaymentEconomicsConfig(
    payload: { platformFeePercent: unknown },
    updatedBy?: string,
  ): Promise<PaymentEconomicsRuntimeConfig> {
    const rawPercent = Number(payload.platformFeePercent);
    if (!Number.isFinite(rawPercent) || rawPercent < 0 || rawPercent > 100) {
      throw ApiException.badRequest(
        'Platform commission must be between 0 and 100.',
      );
    }

    const platformFeePercent = normalizePercent(
      rawPercent,
      DEFAULT_PLATFORM_FEE_PERCENT,
    );
    const updated = (await this.PaymentEconomicsConfigModel.findOneAndUpdate(
      { key: CONFIG_KEY },
      {
        $set: {
          key: CONFIG_KEY,
          platformFeePercent,
          updatedBy: updatedBy ?? null,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      },
    )
      .lean()
      .exec()) as LeanPaymentEconomicsConfig | null;

    return this.setCache({
      platformFeePercent: normalizePercent(
        updated?.platformFeePercent,
        platformFeePercent,
      ),
      source: 'database',
      updatedAt: updated?.updatedAt ?? new Date(),
    });
  }
}
