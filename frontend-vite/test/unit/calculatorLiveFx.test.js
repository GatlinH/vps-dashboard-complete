import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const overviewUrl = new URL('../../src/pages/overviewPage.js', import.meta.url);
const calculatorFxUrl = new URL('../../src/utils/calculatorFx.js', import.meta.url);
const nowMs = Date.parse('2026-12-03T00:00:00.000Z');

describe('premium calculator live-FX regression', () => {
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
  const { nominalResidual, validateLiveQuote, convertAmount } = await import(calculatorFxUrl.href);

  function server(overrides = {}) {
    return {
      price: 19,
      currency: 'USD',
      period: 'monthly',
      expiry: '2026-12-17T00:00:00.000Z',
      ...overrides,
    };
  }

  function livePayload(overrides = {}) {
    const {
      quotedAt = '2026-12-02T23:59:30.000Z',
      expiresAt = nowMs + 60_000,
      ...remainingOverrides
    } = overrides;

    return {
      kind: 'live',
      provider: 'twelvedata',
      base: 'USD',
      rates: { USD: 1, CNY: 7.2, EUR: 0.9 },
      quoted_at: quotedAt,
      expires_at:
        typeof expiresAt === 'number' && Number.isFinite(expiresAt)
          ? new Date(expiresAt).toISOString()
          : expiresAt,
      ...remainingOverrides,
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

  describe('validateLiveQuote', () => {
    it('returns validated rates and preserves the source timestamp', () => {
      const payload = livePayload();

      expect(validateLiveQuote(payload, nowMs)).toEqual({
        rates: { USD: 1, CNY: 7.2, EUR: 0.9 },
        quotedAt: payload.quoted_at,
        expiresAt: Date.parse(payload.expires_at),
      });
    });

    it.each([
      null,
      {},
      { status: 503, error: 'Provider unavailable' },
      { status: 503, data: livePayload() },
      livePayload({ kind: 'daily' }),
      livePayload({ provider: 'other' }),
      livePayload({ base: 'EUR' }),
      livePayload({ rates: { USD: 2, CNY: 7.2, EUR: 0.9 } }),
      livePayload({ rates: { USD: 1, CNY: 7.2 } }),
      livePayload({ rates: { USD: 1, CNY: 0, EUR: 0.9 } }),
      livePayload({ rates: { USD: 1, CNY: 7.2, EUR: -0.9 } }),
      livePayload({ rates: { USD: 1, CNY: Infinity, EUR: 0.9 } }),
      livePayload({ rates: { USD: 1, CNY: 7.2, EUR: NaN } }),
      livePayload({ quotedAt: 'not a date' }),
      livePayload({ expiresAt: NaN }),
      livePayload({ expiresAt: nowMs }),
      livePayload({ expiresAt: nowMs - 1 }),
    ])('rejects unavailable, non-live, or invalid payloads: %j', (payload) => {
      expect(validateLiveQuote(payload, nowMs)).toBeNull();
    });

    it('rejects a source older than 120 seconds despite a future expiry', () => {
      expect(
        validateLiveQuote(
          livePayload({
            quotedAt: new Date(nowMs - 120_001).toISOString(),
            expiresAt: nowMs + 1_000,
          }),
          nowMs,
        ),
      ).toBeNull();
    });

    it('accepts five seconds of future source clock skew, but no more', () => {
      expect(
        validateLiveQuote(
          livePayload({
            quotedAt: new Date(nowMs + 5_000).toISOString(),
          }),
          nowMs,
        ),
      ).not.toBeNull();

      expect(
        validateLiveQuote(
          livePayload({
            quotedAt: new Date(nowMs + 5_001).toISOString(),
          }),
          nowMs,
        ),
      ).toBeNull();
    });

    it('does not allow expiry to extend the source freshness window', () => {
      const quotedAt = new Date(nowMs - 30_000).toISOString();

      expect(
        validateLiveQuote(livePayload({ quotedAt, expiresAt: nowMs + 90_000 }), nowMs),
      ).not.toBeNull();

      expect(
        validateLiveQuote(livePayload({ quotedAt, expiresAt: nowMs + 90_001 }), nowMs),
      ).toBeNull();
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
      const quote = validateLiveQuote(livePayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(5, 'USD', 'USD', quote, quote.expiresAt)).toBe(5);
    });

    it('converts both cross directions using non-unit USD-based rates', () => {
      const quote = validateLiveQuote(livePayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(72, 'CNY', 'EUR', quote, nowMs)).toBeCloseTo(9, 12);
      expect(convertAmount(9, 'EUR', 'CNY', quote, nowMs)).toBeCloseTo(72, 12);
      expect(convertAmount(5, 'USD', 'CNY', quote, nowMs)).toBeCloseTo(36, 12);
      expect(convertAmount(36, 'CNY', 'USD', quote, nowMs)).toBeCloseTo(5, 12);
    });

    it('preserves genuine zero when cross-currency conversion is available', () => {
      const quote = validateLiveQuote(livePayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(0, 'USD', 'EUR', quote, nowMs)).toBe(0);
    });

    it('returns null rather than a guessed rate when a quote is unavailable', () => {
      expect(convertAmount(5, 'USD', 'CNY', null, nowMs)).toBeNull();
      expect(convertAmount(0, 'USD', 'CNY', null, nowMs)).toBeNull();
    });

    it('rechecks expiry on every use of an already validated quote', () => {
      const quote = validateLiveQuote(livePayload(), nowMs);

      expect(quote).not.toBeNull();
      expect(convertAmount(5, 'USD', 'CNY', quote, quote.expiresAt - 1)).toBeCloseTo(36, 12);
      expect(convertAmount(5, 'USD', 'CNY', quote, quote.expiresAt)).toBeNull();
      expect(convertAmount(5, 'USD', 'CNY', quote, quote.expiresAt + 1)).toBeNull();
    });

    it.each([NaN, Infinity, -Infinity])(
      'rejects non-finite amounts, including same-unit input: %s',
      (amount) => {
        const quote = validateLiveQuote(livePayload(), nowMs);

        expect(convertAmount(amount, 'USD', 'CNY', quote, nowMs)).toBeNull();
        expect(convertAmount(amount, 'USD', 'USD', null, nowMs)).toBeNull();
      },
    );

    it('rejects unknown currencies even for same-unit input', () => {
      const quote = validateLiveQuote(livePayload(), nowMs);

      expect(convertAmount(5, 'GBP', 'USD', quote, nowMs)).toBeNull();
      expect(convertAmount(5, 'USD', 'GBP', quote, nowMs)).toBeNull();
      expect(convertAmount(5, 'GBP', 'GBP', null, nowMs)).toBeNull();
    });
  });
}
