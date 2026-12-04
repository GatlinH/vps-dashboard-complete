import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cacheKey = 'vps:fx:usd-reference:v1';
const endpoint = '/api/v1/exchange/rates?base=USD';
const defaults = { USD: 1, CNY: 7.26, EUR: 0.92 };
const quote = {
  base: 'USD',
  rates: { USD: 1, CNY: 6.674984, EUR: 0.921906 },
  time_last_update: 'Thu, 03 Dec 2026 00:02:31 +0000',
  from_cache: false,
};

let storage;
let display;
let currency;
let state;

function response(payload = quote) {
  return { ok: true, json: async () => payload };
}

function deferred() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function importCurrency() {
  currency = await import('../../src/utils/currency.js');
  ({ state } = await import('../../src/store/state.js'));
  return currency;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-06-10T12:00:00Z'));
  storage = new Map();
  display = { textContent: '', style: { setProperty: vi.fn() } };
  const localStorage = {
    getItem: vi.fn((key) => storage.get(key) ?? null),
    setItem: vi.fn((key, value) => storage.set(key, String(value))),
    removeItem: vi.fn((key) => storage.delete(key)),
  };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', { __DBG__: {}, localStorage });
  vi.stubGlobal('document', { getElementById: () => display });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response()),
  );
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Real currency reference transport and provenance', () => {
  it('renders the original Frankfurter date-only without an imaginary UTC hour', async () => {
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    fetch.mockResolvedValue(
      response({
        kind: 'daily_reference',
        provider: 'frankfurter',
        base: 'USD',
        rates: { ...quote.rates, GBP: 0.8, JPY: 150, HKD: 7.8 },
        rate_date: '2026-12-03',
        stale: false,
        from_cache: false,
      }),
    );
    await importCurrency();
    await currency.refreshExchangeRates();
    expect(display.textContent, 'daily reference keeps its provider date').toContain('2026-12-03');
    expect(display.textContent).toContain('Frankfurter');
    expect(display.textContent).not.toMatch(/UTC|00:00|默认估算/);
  });
  it('uses only the existing same-origin USD GET and retains the raw provider quote', async () => {
    await importCurrency();
    await currency.refreshExchangeRates();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      endpoint,
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) }),
    );
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(state.exchangeRatesUpdatedAt).toBe(quote.time_last_update);
    expect(state.exchangeRatesStatus).toBe('live_ref');
    expect([...storage.keys()]).toEqual([cacheKey]);
    expect(JSON.parse(storage.get(cacheKey))).toEqual(quote);
  });

  it.each([false, true])('accepts valid daily references with from_cache=%s', async (fromCache) => {
    fetch.mockResolvedValue(response({ ...quote, from_cache: fromCache }));
    await importCurrency();
    await currency.refreshExchangeRates();
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(display.textContent).toContain('参考价');
    expect(display.textContent).toContain('2026-12-03');
    expect(display.textContent).toContain('00:02:31');
    expect(display.textContent).toContain('UTC');
    expect(display.textContent).not.toMatch(/2030|实时|盘中|24\/7/);
  });

  it('keeps currency labels and source time across display/theme repaint and remount', async () => {
    await importCurrency();
    await currency.refreshExchangeRates();
    for (const selected of ['USD', 'EUR', 'CNY']) {
      state.currency = selected;
      display = { textContent: '', style: { setProperty: vi.fn() } };
      currency.updateRateDisplay();
      currency.updateRateDisplay();
      expect(display.textContent).toContain('参考价');
      expect(display.textContent).toContain(selected);
      expect(display.textContent).toContain('2026-12-03');
      expect(display.textContent).toContain('UTC');
    }
    expect(display.style.setProperty).not.toHaveBeenCalled();
  });

  it('preserves full conversion precision in both directions and rounds only presentation', async () => {
    await importCurrency();
    await currency.refreshExchangeRates();
    expect(currency.sourceAmountToCny(100, 'USD')).toBe(100 * quote.rates.CNY);
    expect(currency.sourceAmountToCny(100, 'EUR')).toBe((100 / quote.rates.EUR) * quote.rates.CNY);
    expect(currency.sourceAmountToCny(12.3456, 'CNY')).toBe(12.3456);
    state.currency = 'USD';
    expect(currency.toDisplay(10000)).toBe(`$${(10000 / quote.rates.CNY).toFixed(2)}`);
    state.currency = 'EUR';
    expect(currency.toDisplay(10000)).toBe(
      `€${((10000 / quote.rates.CNY) * quote.rates.EUR).toFixed(2)}`,
    );
    state.currency = 'CNY';
    expect(currency.toDisplay(currency.sourceAmountToCny(100, '$'))).toBe('¥667');
  });

  it.each([
    ['marked fallback despite otherwise valid fields', { ...quote, fallback: true }],
    [
      'actual backend CNY fallback',
      { fallback: true, base: 'CNY', rates: { CNY: 1, USD: 0.14 }, time_last_update: 'fallback' },
    ],
    ['wrong base', { ...quote, base: 'EUR' }],
    ['missing base', { rates: quote.rates, time_last_update: quote.time_last_update }],
    ['non-unit USD', { ...quote, rates: { ...quote.rates, USD: 0.14 } }],
    ['string USD', { ...quote, rates: { ...quote.rates, USD: '1' } }],
    ['missing EUR', { ...quote, rates: { USD: 1, CNY: 7 } }],
    ['string CNY', { ...quote, rates: { ...quote.rates, CNY: '6.674984' } }],
    ['zero CNY', { ...quote, rates: { ...quote.rates, CNY: 0 } }],
    ['negative EUR', { ...quote, rates: { ...quote.rates, EUR: -0.9 } }],
    ['NaN CNY', { ...quote, rates: { ...quote.rates, CNY: NaN } }],
    ['infinite EUR', { ...quote, rates: { ...quote.rates, EUR: Infinity } }],
    ['missing source time', { ...quote, time_last_update: undefined }],
    ['fallback source time', { ...quote, time_last_update: 'fallback' }],
    ['invalid source time', { ...quote, time_last_update: 'not a date' }],
    ['numeric source time', { ...quote, time_last_update: 12345 }],
    ['null payload', null],
    ['array payload', []],
  ])(
    'rejects %s without inventing a timestamp or persisting an estimate',
    async (_name, payload) => {
      fetch.mockResolvedValue(response(payload));
      await importCurrency();
      await currency.refreshExchangeRates();
      expect(state.exchangeRates).toEqual(defaults);
      expect(display.textContent).toContain('默认估算');
      expect(display.textContent).toContain('7.26 CNY');
      expect(display.textContent).not.toMatch(/参考价|旧报价|2030|2026|报价时间/);
      expect(state.exchangeRatesUpdatedAt).toBeNull();
      expect(storage.has(cacheKey)).toBe(false);
    },
  );
});

describe('Validated previous references and safe storage', () => {
  it('initializes a verified raw cache synchronously, even when ancient, and labels it old', async () => {
    const previous = { ...quote, time_last_update: '2020-01-02T03:04:05Z' };
    storage.set(cacheKey, JSON.stringify(previous));
    await importCurrency();
    currency.updateRateDisplay();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(state.exchangeRatesStatus).toBe('cached_ref');
    expect(display.textContent).toContain('旧报价');
    expect(display.textContent).toContain('2020-01-02');
    expect(display.textContent).not.toContain('参考价');
  });

  it.each([
    'not JSON',
    JSON.stringify({ ...quote, base: 'EUR' }),
    JSON.stringify({ ...quote, rates: { USD: 1, CNY: 7 } }),
    JSON.stringify({ ...quote, rates: { ...quote.rates, CNY: -1 } }),
    JSON.stringify({ ...quote, fallback: true }),
    JSON.stringify({ ...quote, time_last_update: undefined, savedAt: '2030-06-10T12:00:00Z' }),
  ])('discards damaged cache safely: %s', async (saved) => {
    storage.set(cacheKey, saved);
    await importCurrency();
    currency.updateRateDisplay();
    expect(state.exchangeRates).toEqual(defaults);
    expect(display.textContent).toContain('默认估算');
    expect(state.exchangeRatesUpdatedAt).toBeNull();
    expect(storage.has(cacheKey)).toBe(false);
  });

  it('works when all storage access throws, including initial state import', async () => {
    localStorage.getItem.mockImplementation(() => {
      throw new Error('storage denied');
    });
    localStorage.setItem.mockImplementation(() => {
      throw new Error('storage denied');
    });
    await importCurrency();
    currency.updateRateDisplay();
    expect(display.textContent).toContain('默认估算');
    await currency.refreshExchangeRates();
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(display.textContent).toContain('参考价');
  });

  it('survives denied removal of a damaged cache', async () => {
    storage.set(cacheKey, '{broken');
    localStorage.removeItem.mockImplementation(() => {
      throw new Error('storage denied');
    });
    await importCurrency();
    currency.updateRateDisplay();
    expect(display.textContent).toContain('默认估算');
    expect(state.exchangeRates).toEqual(defaults);
  });
});

describe('Bounded refresh, retention and race protection', () => {
  it('deduplicates normal concurrent refreshes', async () => {
    const pending = deferred();
    fetch.mockReturnValue(pending.promise);
    await importCurrency();
    const first = currency.refreshExchangeRates();
    const second = currency.refreshExchangeRates();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    pending.resolve(response());
    await first;
    expect(state.exchangeRates).toEqual(quote.rates);
  });

  it('does not let a late older request overwrite a newer valid request', async () => {
    const firstResponse = deferred();
    const secondResponse = deferred();
    fetch.mockReturnValueOnce(firstResponse.promise).mockReturnValueOnce(secondResponse.promise);
    await importCurrency();
    const first = currency.refreshExchangeRates();
    const second = currency.refreshExchangeRates({ force: true });
    secondResponse.resolve(response());
    await second;
    firstResponse.resolve(
      response({ ...quote, rates: defaults, time_last_update: '2026-12-02T00:00:00Z' }),
    );
    await first;
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(state.exchangeRatesUpdatedAt).toBe(quote.time_last_update);
    expect(state.exchangeRatesStatus).toBe('live_ref');
    expect(JSON.parse(storage.get(cacheKey))).toEqual(quote);
  });

  it('rejects an older source timestamp even from a later request', async () => {
    await importCurrency();
    await currency.refreshExchangeRates();
    fetch.mockResolvedValue(
      response({ ...quote, rates: defaults, time_last_update: '2026-12-01T00:00:00Z' }),
    );
    await currency.refreshExchangeRates();
    expect(state.exchangeRates).toEqual(quote.rates);
    expect(state.exchangeRatesUpdatedAt).toBe(quote.time_last_update);
    expect(JSON.parse(storage.get(cacheKey))).toEqual(quote);
  });

  it.each(['network', 'http', 'parse', 'fallback'])(
    'retains the last validated quote as old on %s failure',
    async (failure) => {
      await importCurrency();
      await currency.refreshExchangeRates();
      if (failure === 'network') fetch.mockRejectedValue(new Error('offline'));
      if (failure === 'http') fetch.mockResolvedValue({ ok: false, status: 503 });
      if (failure === 'parse')
        fetch.mockResolvedValue({
          ok: true,
          json: async () => {
            throw new Error('bad JSON');
          },
        });
      if (failure === 'fallback') fetch.mockResolvedValue(response({ ...quote, fallback: true }));
      await currency.refreshExchangeRates();
      expect(state.exchangeRates).toEqual(quote.rates);
      expect(state.exchangeRatesStatus).toBe('cached_ref');
      expect(display.textContent).toContain('旧报价');
      expect(display.textContent).toContain('2026-12-03');
      expect(display.textContent).not.toContain('2030');
      expect(vi.getTimerCount()).toBe(0);
      expect(JSON.parse(storage.get(cacheKey))).toEqual(quote);
    },
  );

  it.each([false, true])(
    'bounds even an abort-ignoring transport and retains reference=%s',
    async (hasQuote) => {
      await importCurrency();
      if (hasQuote) await currency.refreshExchangeRates();
      fetch.mockImplementation(() => new Promise(() => {}));
      let settled = false;
      const pending = currency.refreshExchangeRates().then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(4000);
      expect(settled).toBe(true);
      await pending;
      expect(state.exchangeRates).toEqual(hasQuote ? quote.rates : defaults);
      expect(display.textContent).toContain(hasQuote ? '旧报价' : '默认估算');
      expect(vi.getTimerCount()).toBe(0);
      expect(fetch.mock.calls.at(-1)[1].signal.aborted).toBe(true);
    },
  );

  it('times out stalled JSON parsing and ignores its eventual late payload', async () => {
    const parsing = deferred();
    fetch.mockResolvedValue({ ok: true, json: () => parsing.promise });
    await importCurrency();
    let settled = false;
    const pending = currency.refreshExchangeRates().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(settled).toBe(true);
    await pending;
    parsing.resolve(quote);
    await Promise.resolve();
    expect(state.exchangeRates).toEqual(defaults);
    expect(display.textContent).toContain('默认估算');
    expect(storage.has(cacheKey)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
