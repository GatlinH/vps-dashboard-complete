import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const overviewUrl = new URL('../../src/pages/overviewPage.js', import.meta.url);
const calculatorFxUrl = new URL('../../src/utils/calculatorFx.js', import.meta.url);
const nowMs = Date.parse('2026-12-03T00:00:00.000Z');

describe('premium calculator daily-reference regression', () => {
  it('opens in local CNY with plain native currency controls, independent of global currency', () => {
    const source = readFileSync(overviewUrl, 'utf8').split('function openPremiumCalculator(')[1];
    expect(source).toContain("let selected = 'CNY'");
    expect(source).toContain("const currencies = ['CNY', 'USD', 'EUR']");
    expect(source).toContain('currency-switch premium-calc-currencies');
    expect(source).toContain("class=\"currency-btn${currency === selected ? ' active' : ''}\"");
    expect(source).toContain('aria-pressed="${currency === selected}">${currency}</button>');
    expect(source).not.toContain('premium-calc-coin');
  });
  it('emits currency controls and FX status without reconverting inverse input', () => {
    const source = readFileSync(overviewUrl, 'utf8');
    const functionStart = source.search(
      /function\s+openPremiumCalculator\s*\(\s*\{\s*id\s*,\s*name\s*,\s*base\s*\}\s*\)/,
    );

    expect(functionStart).toBeGreaterThanOrEqual(0);

    const calculatorRegion = source.slice(functionStart);

    expect(calculatorRegion).toContain('data-calc-currency');
    expect(calculatorRegion).toContain('premiumFxStatus');
    expect(calculatorRegion).not.toMatch(/\btoDisplay\s*\(\s*final\s*\)/);
  });
});

if (existsSync(calculatorFxUrl)) {
  const storage = { getItem: () => null };
  vi.stubGlobal('window', { localStorage: storage });
  vi.stubGlobal('localStorage', storage);
  afterAll(() => vi.unstubAllGlobals());
  const { nominalResidual, validateDailyQuote, convertAmount } = await import(calculatorFxUrl.href);

  it('converts a typed Frankfurter daily reference without a fabricated timestamp', () => {
    const daily = {
      kind: 'daily_reference',
      provider: 'frankfurter',
      base: 'USD',
      rates: { USD: 1, CNY: 7.2, EUR: 0.9, GBP: 0.8, JPY: 150, HKD: 7.8 },
      rate_date: '2026-12-02',
      stale: false,
      from_cache: false,
    };
    const validated = validateDailyQuote(daily, nowMs);
    expect(validated, 'canonical daily reference must be accepted').not.toBeNull();
    expect(convertAmount(72, 'CNY', 'EUR', validated, nowMs)).toBeCloseTo(9, 12);
  });

  function server(overrides = {}) {
    return {
      price: 19,
      currency: 'USD',
      period: 'monthly',
      expiry: '2026-12-17T00:00:00.000Z',
      ...overrides,
    };
  }

  function dailyPayload(overrides = {}) {
    return {
      kind: 'daily_reference',
      provider: 'frankfurter',
      base: 'USD',
      rates: { USD: 1, CNY: 7.2, EUR: 0.9, GBP: 0.8, JPY: 150, HKD: 7.8 },
      rate_date: '2026-12-02',
      stale: false,
      from_cache: false,
      ...overrides,
    };
  }

  describe('nominalResidual', () => {
    it('preserves the source unit and unrounded nominal residual', () => {
      const residual = nominalResidual(server(), nowMs);

      expect(residual).toEqual({
        currency: 'USD',
        amount: (19 * 14) / 30,
      });
      expect(residual.amount).not.toBe(8.87);
    });

    it.each(['CNY', 'USD', 'EUR'])('recognizes %s without performing FX', (currency) => {
      expect(nominalResidual(server({ currency }), nowMs)).toEqual({
        currency,
        amount: (19 * 14) / 30,
      });
    });

    it.each([
      ['¥', 'CNY'],
      ['$', 'USD'],
      ['€', 'EUR'],
    ])('recognizes currency_sym %s without performing FX', (currencySym, currency) => {
      expect(
        nominalResidual(server({ currency: undefined, currency_sym: currencySym }), nowMs),
      ).toEqual({
        currency,
        amount: (19 * 14) / 30,
      });
    });

    it('preserves the non-CNY unit from nested billing currency', () => {
      expect(
        nominalResidual(
          server({
            currency: undefined,
            agent_config: { billing: { currency: 'EUR' } },
          }),
          nowMs,
        ),
      ).toEqual({
        currency: 'EUR',
        amount: (19 * 14) / 30,
      });
    });

    it('defaults an omitted billing period to monthly', () => {
      const pricedServer = server();
      delete pricedServer.period;

      expect(nominalResidual(pricedServer, nowMs)).toEqual({
        currency: 'USD',
        amount: (19 * 14) / 30,
      });
    });

    it('retains ceil-day accounting for a partial remaining day', () => {
      expect(nominalResidual(server({ expiry: '2026-12-03T00:00:00.001Z' }), nowMs)).toEqual({
        currency: 'USD',
        amount: 19 / 30,
      });
    });

    it.each([
      ['monthly', 30],
      ['quarterly', 92],
      ['semiannual', 183],
      ['yearly', 365],
    ])('caps the %s billing period at %s days', (period, days) => {
      const oneDayRemaining = server({
        period,
        expiry: '2026-12-04T00:00:00.000Z',
      });
      const beyondPeriod = server({
        period,
        expiry: '2030-12-03T00:00:00.000Z',
      });

      expect(nominalResidual(oneDayRemaining, nowMs)).toEqual({
        currency: 'USD',
        amount: 19 / days,
      });
      expect(nominalResidual(beyondPeriod, nowMs)).toEqual({
        currency: 'USD',
        amount: 19,
      });
    });

    it.each([
      null,
      {},
      server({ price: null }),
      server({ price: '' }),
      server({ price: 'not a price' }),
      server({ price: -19 }),
      server({ currency: 'GBP' }),
      server({ currency: undefined, currency_sym: '£' }),
      server({ expiry: 'not a date' }),
      server({ expiry: null }),
    ])('returns null for an unpriceable term: %j', (pricedServer) => {
      expect(nominalResidual(pricedServer, nowMs)).toBeNull();
    });

    it.each(['2026-12-02T23:59:59.999Z', '2026-12-03T00:00:00.000Z'])(
      'returns numeric zero for an expired priced term at %s',
      (expiry) => {
        expect(nominalResidual(server({ expiry }), nowMs)).toEqual({
          currency: 'USD',
          amount: 0,
        });
      },
    );

    it('does not disguise invalid expired pricing as zero', () => {
      expect(
        nominalResidual(
          server({
            currency: 'GBP',
            expiry: '2026-12-02T00:00:00.000Z',
          }),
          nowMs,
        ),
      ).toBeNull();
    });
  });

  describe('validateDailyQuote', () => {
    it.each([false, true])(
      'preserves the exact canonical date and rates with stale=%s',
      (stale) => {
        const payload = dailyPayload({ stale });
        expect(validateDailyQuote(payload, nowMs)).toEqual(payload);
        expect(validateDailyQuote(payload, nowMs)).not.toHaveProperty('quotedAt');
        expect(validateDailyQuote(payload, nowMs)).not.toHaveProperty('expiresAt');
      },
    );

    it.each([
      null,
      {},
      [],
      { status: 503, error: 'Provider unavailable' },
      { status: 503, data: dailyPayload() },
      dailyPayload({ kind: 'live', provider: 'twelvedata' }),
      dailyPayload({ kind: undefined }),
      dailyPayload({ provider: undefined }),
      dailyPayload({ provider: 'other' }),
      dailyPayload({ base: 'EUR' }),
      dailyPayload({ fallback: true }),
      dailyPayload({ stale: undefined }),
      dailyPayload({ stale: 'false' }),
      dailyPayload({ from_cache: undefined }),
      dailyPayload({ from_cache: 1 }),
      dailyPayload({ rates: { USD: 1, CNY: 7.2, EUR: 0.9 } }),
      ...['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'HKD'].flatMap((currency) =>
        [undefined, '1', 0, -1, Infinity, NaN].map((value) =>
          dailyPayload({ rates: { ...dailyPayload().rates, [currency]: value } }),
        ),
      ),
      dailyPayload({ rates: { ...dailyPayload().rates, USD: 2 } }),
      ...[
        undefined,
        12345,
        '',
        '2026-12-02T00:00:00Z',
        '2026-2-03',
        '2026-02-30',
        '2026-11-31',
        '2026-12-04',
        '2026-11-25',
        '2020-01-01',
      ].map((rate_date) => dailyPayload({ rate_date })),
    ])('rejects unavailable, legacy, missing-provenance or malformed references: %j', (payload) => {
      expect(validateDailyQuote(payload, nowMs)).toBeNull();
    });

    it('uses the Beijing calendar for future dates and the inclusive seven-day validity', () => {
      const beijingMidnight = Date.parse('2026-12-03T16:00:00Z');
      expect(
        validateDailyQuote(dailyPayload({ rate_date: '2026-12-04' }), beijingMidnight - 1),
      ).toBeNull();
      expect(
        validateDailyQuote(dailyPayload({ rate_date: '2026-12-04' }), beijingMidnight),
      ).not.toBeNull();
      const oldest = dailyPayload({ rate_date: '2026-11-26', stale: true });
      expect(validateDailyQuote(oldest, beijingMidnight - 1)).not.toBeNull();
      expect(validateDailyQuote(oldest, beijingMidnight)).toBeNull();
    });

    it('validates real leap dates and rejects non-finite clocks', () => {
      const leapNow = Date.parse('2024-03-01T00:00:00Z');
      expect(validateDailyQuote(dailyPayload({ rate_date: '2024-02-29' }), leapNow)).not.toBeNull();
      expect(
        validateDailyQuote(dailyPayload({ rate_date: '2026-02-29' }), Date.parse('2026-03-01')),
      ).toBeNull();
      for (const clock of [NaN, Infinity, -Infinity])
        expect(validateDailyQuote(dailyPayload(), clock)).toBeNull();
    });
  });

  describe('convertAmount', () => {
    it.each(['CNY', 'USD', 'EUR'])(
      'preserves same-unit %s input without needing a quote',
      (currency) => {
        expect(convertAmount(5, currency, currency, null, nowMs)).toBe(5);
        expect(convertAmount(0, currency, currency, null, nowMs)).toBe(0);
      },
    );

    it('keeps same-unit input independent of an expired quote', () => {
      const quote = validateDailyQuote(dailyPayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(5, 'USD', 'USD', quote, nowMs + 10 * 86_400_000)).toBe(5);
    });

    it('converts both cross directions using non-unit USD-based rates', () => {
      const quote = validateDailyQuote(dailyPayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(72, 'CNY', 'EUR', quote, nowMs)).toBeCloseTo(9, 12);
      expect(convertAmount(9, 'EUR', 'CNY', quote, nowMs)).toBeCloseTo(72, 12);
      expect(convertAmount(5, 'USD', 'CNY', quote, nowMs)).toBeCloseTo(36, 12);
      expect(convertAmount(36, 'CNY', 'USD', quote, nowMs)).toBeCloseTo(5, 12);
    });

    it('preserves genuine zero when cross-currency conversion is available', () => {
      const quote = validateDailyQuote(dailyPayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(0, 'USD', 'EUR', quote, nowMs)).toBe(0);
    });

    it('returns null rather than a guessed rate when a quote is unavailable', () => {
      expect(convertAmount(5, 'USD', 'CNY', null, nowMs)).toBeNull();
      expect(convertAmount(0, 'USD', 'CNY', null, nowMs)).toBeNull();
    });

    it('rechecks calendar validity on every use without a 120-second expiry', () => {
      const quote = validateDailyQuote(dailyPayload(), nowMs);
      const expiry = Date.parse('2026-12-09T16:00:00Z');
      expect(convertAmount(5, 'USD', 'CNY', quote, nowMs + 120_001)).toBeCloseTo(36, 12);
      expect(convertAmount(5, 'USD', 'CNY', quote, expiry - 1)).toBeCloseTo(36, 12);
      expect(convertAmount(5, 'USD', 'CNY', quote, expiry)).toBeNull();
    });

    it('keeps cross-inverse precision and rejects overflow rather than displaying false amounts', () => {
      const quote = validateDailyQuote(
        dailyPayload({ rates: { ...dailyPayload().rates, CNY: 6.674984, EUR: 0.921906 } }),
        nowMs,
      );
      const nominal = (19 * 14) / 30;
      const euros = convertAmount(nominal, 'USD', 'EUR', quote, nowMs);
      expect(convertAmount(euros, 'EUR', 'USD', quote, nowMs)).toBeCloseTo(nominal, 14);
      expect(euros).toBe(nominal * quote.rates.EUR);
      expect(convertAmount(Number.MAX_VALUE, 'EUR', 'CNY', quote, nowMs)).toBeNull();
      expect(convertAmount(-1, 'USD', 'USD', null, nowMs)).toBeNull();
      expect(convertAmount(5, 'USD', 'CNY', dailyPayload({ kind: 'live' }), nowMs)).toBeNull();
    });

    it.each([NaN, Infinity, -Infinity])(
      'rejects non-finite amounts, including same-unit input: %s',
      (amount) => {
        const quote = validateDailyQuote(dailyPayload(), nowMs);

        expect(convertAmount(amount, 'USD', 'CNY', quote, nowMs)).toBeNull();
        expect(convertAmount(amount, 'USD', 'USD', null, nowMs)).toBeNull();
      },
    );

    it('rejects unknown currencies even for same-unit input', () => {
      const quote = validateDailyQuote(dailyPayload(), nowMs);

      expect(convertAmount(5, 'GBP', 'USD', quote, nowMs)).toBeNull();
      expect(convertAmount(5, 'USD', 'GBP', quote, nowMs)).toBeNull();
      expect(convertAmount(5, 'GBP', 'GBP', null, nowMs)).toBeNull();
    });
  });
}
