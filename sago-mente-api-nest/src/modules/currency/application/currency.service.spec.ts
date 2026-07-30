
import {
  CurrencyService,
  FALLBACK_RATES_TO_LKR,
  convertAmountToLkr,
  isSupportedCurrency,
  normalizeRatesToLkr,
  roundMoney,
  type CurrencyRatesSnapshot,
} from './currency.service';
import { Currency } from '../domain/currency.enum';

const CONFIG_DEFAULTS: Record<string, unknown> = {
  CURRENCY_RATES_API_URL: 'https://example.test/a.json',
  CURRENCY_RATES_FALLBACK_URL: 'https://example.test/b.json',
  CURRENCY_RATES_CACHE_TTL: 1800,
  CURRENCY_RATES_TIMEOUT_MS: 1200,
};

const fakeConfig = {
  get: (key: string) => CONFIG_DEFAULTS[key],
} as never;

// Redis that never has anything cached and accepts writes.
const emptyRedis = {
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue('OK'),
} as never;

describe('currency pure helpers', () => {
  it('roundMoney rounds to 2dp', () => {
    expect(roundMoney(1 / 3)).toBe(0.33);
    expect(roundMoney(318.235)).toBe(318.24);
  });

  it('isSupportedCurrency is case-insensitive and rejects unknowns', () => {
    expect(isSupportedCurrency('usd')).toBe(true);
    expect(isSupportedCurrency('LKR')).toBe(true);
    expect(isSupportedCurrency('JPY')).toBe(false);
    expect(isSupportedCurrency(null)).toBe(false);
  });

  it('normalizeRatesToLkr inverts an LKR-based quote map', () => {
    // base LKR, quotes are "1 LKR = X foreign" → LKR rate is 1/X. Every supported
    // currency must be present or the whole snapshot is rejected (returns null).
    const out = normalizeRatesToLkr('LKR', {
      usd: 0.003125,
      myr: 0.0125,
      eur: 0.00276,
      gbp: 0.00235,
      sgd: 0.00413,
    });
    expect(out).not.toBeNull();
    expect(out!.LKR).toBe(1);
    expect(out!.USD).toBe(roundMoney(1 / 0.003125)); // 320
    expect(out!.MYR).toBe(roundMoney(1 / 0.0125)); // 80
  });

  it('normalizeRatesToLkr rejects the map when a supported currency is missing', () => {
    expect(normalizeRatesToLkr('LKR', { usd: 0.003125, myr: 0.0125 })).toBeNull();
  });

  it('normalizeRatesToLkr rejects a non-positive quote', () => {
    expect(
      normalizeRatesToLkr('LKR', {
        usd: 0,
        myr: 0.0125,
        eur: 0.00276,
        gbp: 0.00235,
        sgd: 0.00413,
      }),
    ).toBeNull();
  });

  it('convertAmountToLkr multiplies by the rate, null for unsupported', () => {
    const snap: CurrencyRatesSnapshot = {
      baseCurrency: Currency.LKR,
      rates: { ...FALLBACK_RATES_TO_LKR },
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: 'test',
    };
    expect(convertAmountToLkr(2, 'USD', snap).amountLkr).toBe(
      roundMoney(2 * FALLBACK_RATES_TO_LKR.USD),
    );
    expect(convertAmountToLkr(2, 'JPY', snap).amountLkr).toBeNull();
    expect(convertAmountToLkr(null, 'USD', snap).amountLkr).toBeNull();
  });
});

describe('CurrencyService live-fetch fallback', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('returns the static fallback when every source fails and nothing is cached', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as never;
    const svc = new CurrencyService(emptyRedis, fakeConfig);

    const first = await svc.getPublicCurrencyRates();
    expect(first.source).toBe('fallback');
    expect(first.rates).toEqual(FALLBACK_RATES_TO_LKR);
    expect(first.baseCurrency).toBe(Currency.LKR);
  });

  it('serves the fresh memory cache on the next call without refetching', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as never;
    const svc = new CurrencyService(emptyRedis, fakeConfig);

    await svc.getPublicCurrencyRates(); // seeds memory cache with the fallback
    const second = await svc.getPublicCurrencyRates();
    expect(second.source).toBe('memory');
    expect(second.rates).toEqual(FALLBACK_RATES_TO_LKR);
  });

  it('normalises a successful live response to an LKR snapshot', async () => {
    // normalizeRatesToLkr requires every supported currency to be present.
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        lkr: {
          usd: 0.003125,
          myr: 0.0125,
          eur: 0.00276,
          gbp: 0.00235,
          sgd: 0.00413,
        },
      }),
    }) as never;
    const svc = new CurrencyService(emptyRedis, fakeConfig);

    const out = await svc.getPublicCurrencyRates(true);
    expect(out.source).toBe('live');
    expect(out.rates.USD).toBe(roundMoney(1 / 0.003125));
    expect(out.rates.LKR).toBe(1);
  });
});
