/**
 * Ported from `sago-mente-backend/src/modules/currency/currency.service.ts`.
 * The rate-resolution logic (live fetch → Redis cache → memory cache → static
 * fallback) is copied unchanged; only the framework seams differ:
 *   appConfig.currencyRates.*  → ConfigService
 *   getRedisConnection()       → injected ioredis (nullable-tolerant)
 *   logger                     → Nest Logger
 *
 * The pure helpers are exported so they can be unit-tested directly.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { REDIS } from '../../../config/redis.module';
import type { Env } from '../../../config/env.schema';
import { Currency } from '../domain/currency.enum';

export type SupportedCurrency = Currency;
export type RatesToLkrMap = Record<SupportedCurrency, number>;

export interface CurrencyRatesSnapshot {
  baseCurrency: Currency.LKR;
  rates: RatesToLkrMap;
  updatedAt: string;
  source: string;
}

interface CachedRatesEnvelope {
  snapshot: CurrencyRatesSnapshot;
  expiresAt: number;
}

export interface PriceCompanion {
  amountLkr: number | null;
  exchangeRateToLkr: number | null;
  exchangeRateUpdatedAt: string | null;
}

const CACHE_KEY = 'currency:rates:lkr:v1';
const CACHE_IO_TIMEOUT_MS = 500;

export const SUPPORTED_CURRENCIES: SupportedCurrency[] = [
  Currency.LKR,
  Currency.MYR,
  Currency.USD,
  Currency.EUR,
  Currency.GBP,
  Currency.SGD,
];

// Rates as of 2026-04-26 — used only when all live sources fail.
export const FALLBACK_RATES_TO_LKR: RatesToLkrMap = {
  LKR: 1,
  MYR: 80.37,
  USD: 318.23,
  EUR: 361.82,
  GBP: 424.51,
  SGD: 242.17,
};

export function roundMoney(value: number): number {
  return Number(value.toFixed(2));
}

export function isSupportedCurrency(
  value: string | null | undefined,
): value is SupportedCurrency {
  if (!value) return false;
  return SUPPORTED_CURRENCIES.includes(value.toUpperCase() as SupportedCurrency);
}

export function normalizeRatesToLkr(
  base: string | null | undefined,
  rawRates: Record<string, unknown>,
): RatesToLkrMap | null {
  const baseCode = (base ?? '').toUpperCase();
  const parsedRates = Object.fromEntries(
    Object.entries(rawRates).map(([code, value]) => [
      code.toUpperCase(),
      Number(value),
    ]),
  );

  if (!Number.isFinite(parsedRates.LKR) && baseCode !== Currency.LKR) {
    return null;
  }

  const normalized = {} as RatesToLkrMap;
  for (const currency of SUPPORTED_CURRENCIES) {
    if (currency === Currency.LKR) {
      normalized[currency] = 1;
      continue;
    }

    const quoted = parsedRates[currency];
    if (!Number.isFinite(quoted) || quoted <= 0) return null;

    if (baseCode === Currency.LKR) {
      normalized[currency] = roundMoney(1 / quoted);
      continue;
    }
    if (baseCode === currency) {
      if (!Number.isFinite(parsedRates.LKR) || parsedRates.LKR <= 0) return null;
      normalized[currency] = roundMoney(parsedRates.LKR);
      continue;
    }
    const lkrRate = parsedRates.LKR;
    if (!Number.isFinite(lkrRate) || lkrRate <= 0) return null;
    normalized[currency] = roundMoney(lkrRate / quoted);
  }

  return normalized;
}

export function convertAmountToLkr(
  amount: number | null | undefined,
  currencyCode: string | null | undefined,
  snapshot: CurrencyRatesSnapshot,
): PriceCompanion {
  if (!Number.isFinite(amount) || !isSupportedCurrency(currencyCode)) {
    return { amountLkr: null, exchangeRateToLkr: null, exchangeRateUpdatedAt: null };
  }
  const rate = snapshot.rates[currencyCode];
  if (!Number.isFinite(rate) || rate <= 0) {
    return {
      amountLkr: null,
      exchangeRateToLkr: null,
      exchangeRateUpdatedAt: snapshot.updatedAt,
    };
  }
  return {
    amountLkr: roundMoney((amount as number) * rate),
    exchangeRateToLkr: rate,
    exchangeRateUpdatedAt: snapshot.updatedAt,
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
}

@Injectable()
export class CurrencyService {
  private readonly logger = new Logger(CurrencyService.name);
  private memoryCache: CachedRatesEnvelope | null = null;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private cacheTtlSeconds(): number {
    return this.config.get('CURRENCY_RATES_CACHE_TTL', { infer: true });
  }

  private buildFallbackSnapshot(source = 'fallback'): CurrencyRatesSnapshot {
    return {
      baseCurrency: Currency.LKR,
      rates: { ...FALLBACK_RATES_TO_LKR },
      updatedAt: new Date().toISOString(),
      source,
    };
  }

  private toEnvelope(snapshot: CurrencyRatesSnapshot): CachedRatesEnvelope {
    return {
      snapshot,
      expiresAt: Date.now() + this.cacheTtlSeconds() * 1000,
    };
  }

  private readFreshMemoryCache(): CurrencyRatesSnapshot | null {
    if (!this.memoryCache) return null;
    if (this.memoryCache.expiresAt <= Date.now()) return null;
    return { ...this.memoryCache.snapshot, source: 'memory' };
  }

  private readStaleMemoryCache(): CurrencyRatesSnapshot | null {
    if (!this.memoryCache) return null;
    return { ...this.memoryCache.snapshot, source: 'stale-memory' };
  }

  private async readRedisCache(): Promise<CachedRatesEnvelope | null> {
    try {
      const raw = await withTimeout(
        this.redis.get(CACHE_KEY),
        CACHE_IO_TIMEOUT_MS,
        'Currency Redis cache read timed out',
      );
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedRatesEnvelope;
      if (!parsed?.snapshot?.rates || !parsed?.expiresAt) return null;
      return parsed;
    } catch (err) {
      this.logger.warn({ err }, 'Failed to read currency rates from Redis cache');
      return null;
    }
  }

  private async writeRedisCache(envelope: CachedRatesEnvelope): Promise<void> {
    try {
      await withTimeout(
        this.redis.set(
          CACHE_KEY,
          JSON.stringify(envelope),
          'EX',
          this.cacheTtlSeconds(),
        ),
        CACHE_IO_TIMEOUT_MS,
        'Currency Redis cache write timed out',
      );
    } catch (err) {
      this.logger.warn({ err }, 'Failed to write currency rates to Redis cache');
    }
  }

  private async fetchFromUrl(url: string): Promise<CurrencyRatesSnapshot> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.get('CURRENCY_RATES_TIMEOUT_MS', { infer: true }),
    );
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`Currency API responded with status ${response.status}`);
      }
      const payload = (await response.json()) as Record<string, unknown>;
      const base = (
        typeof payload.base === 'string'
          ? payload.base
          : typeof payload.base_code === 'string'
            ? payload.base_code
            : Currency.LKR
      ).toUpperCase();

      const rawRates = (
        payload.rates && typeof payload.rates === 'object'
          ? payload.rates
          : payload.conversion_rates && typeof payload.conversion_rates === 'object'
            ? payload.conversion_rates
            : payload[base.toLowerCase()] &&
                typeof payload[base.toLowerCase()] === 'object'
              ? payload[base.toLowerCase()]
              : null
      ) as Record<string, unknown> | null;

      if (!rawRates) {
        throw new Error('Currency API response did not include recognized rates');
      }
      const normalized = normalizeRatesToLkr(base, rawRates);
      if (!normalized) {
        throw new Error('Currency API response could not be normalized to LKR base');
      }
      return {
        baseCurrency: Currency.LKR,
        rates: normalized,
        updatedAt: new Date().toISOString(),
        source: 'live',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async fetchLiveRates(): Promise<CurrencyRatesSnapshot> {
    const urls = [
      this.config.get('CURRENCY_RATES_API_URL', { infer: true }),
      this.config.get('CURRENCY_RATES_FALLBACK_URL', { infer: true }),
    ].filter(Boolean);
    if (!urls.length) throw new Error('No currency API sources configured');

    const results = await Promise.allSettled(
      urls.map((url) => this.fetchFromUrl(url)),
    );
    for (const result of results) {
      if (result.status === 'fulfilled') return result.value;
    }
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        this.logger.warn(
          { err: result.reason, url: urls[index] },
          'Currency API source failed',
        );
      }
    });
    throw (
      results.find((r) => r.status === 'rejected')?.reason ??
      new Error('All currency API sources failed')
    );
  }

  async getCurrencyRatesSnapshot(
    forceRefresh = false,
  ): Promise<CurrencyRatesSnapshot> {
    let redisEnvelope: CachedRatesEnvelope | null = null;

    if (!forceRefresh) {
      const freshMemory = this.readFreshMemoryCache();
      if (freshMemory) return freshMemory;

      redisEnvelope = await this.readRedisCache();
      if (redisEnvelope && redisEnvelope.expiresAt > Date.now()) {
        this.memoryCache = redisEnvelope;
        return { ...redisEnvelope.snapshot, source: 'redis' };
      }
    } else {
      redisEnvelope = await this.readRedisCache();
    }

    try {
      const liveSnapshot = await this.fetchLiveRates();
      const envelope = this.toEnvelope(liveSnapshot);
      this.memoryCache = envelope;
      await this.writeRedisCache(envelope);
      return liveSnapshot;
    } catch (err) {
      this.logger.warn({ err }, 'Falling back to cached or static currency rates');

      if (redisEnvelope?.snapshot) {
        this.memoryCache = redisEnvelope;
        return { ...redisEnvelope.snapshot, source: 'stale-redis' };
      }
      const staleMemory = this.readStaleMemoryCache();
      if (staleMemory) return staleMemory;

      const fallback = this.buildFallbackSnapshot();
      this.memoryCache = this.toEnvelope(fallback);
      return fallback;
    }
  }

  async getPublicCurrencyRates(forceRefresh = false): Promise<{
    baseCurrency: Currency.LKR;
    rates: RatesToLkrMap;
    updatedAt: string;
    source: string;
  }> {
    const snapshot = await this.getCurrencyRatesSnapshot(forceRefresh);
    return {
      baseCurrency: snapshot.baseCurrency,
      rates: snapshot.rates,
      updatedAt: snapshot.updatedAt,
      source: snapshot.source,
    };
  }
}
