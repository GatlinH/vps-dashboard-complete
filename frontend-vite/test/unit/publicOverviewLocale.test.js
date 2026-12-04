import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LANGUAGE_PACKS, setLanguage, t } from '../../src/core/preferences.js';

const missingKeys =
  'overviewTitle overviewKicker dataUpdated totalNodes expiresToday within3Days within7Days monthlyTotalCost yearlyTotalCost expiringNodes abnormalNodes monthlyByRegion monthlyByProvider noExpiring noAbnormal noData noAssets unknownNode unknownProvider unknownRegion residualValue networkDetails nodeNetworkDetails tableNodeId geoLocation operator monthlyTraffic packetLoss noNetworkData dataFreshness sampleInterval overviewStatusFilter overviewSortLabel overviewSort_default overviewSort_cpu overviewSort_ram overviewSort_speed overviewSort_expiry overviewSort_traffic mobileNavAdmin mobileNavAssets mobileNavDetails mobileNavEarth mobileNavLoading mobileNavEmpty mobileNavSelect'.split(
    ' ',
  );
let nodes;
let display;
beforeEach(() => {
  nodes = ['aria', 'title', 'placeholder'].map((kind) => ({
    dataset: { [`i18n${kind[0].toUpperCase()}${kind.slice(1)}`]: 'overviewTitle' },
    children: [{}],
    value: '172.25',
    setAttribute: vi.fn(),
    getAttribute: () => 'overviewTitle',
  }));
  display = { textContent: '' };
  const storage = { getItem: () => null, setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage, dispatchEvent: vi.fn(), __DBG__: {} });
  vi.stubGlobal(
    'CustomEvent',
    class {
      constructor(type, options) {
        this.type = type;
        this.detail = options.detail;
      }
    },
  );
  vi.stubGlobal('document', {
    documentElement: { setAttribute: vi.fn(), getAttribute: () => 'dark' },
    getElementById: (id) => (id === 'rateDisplay' ? display : null),
    querySelectorAll: (selector) =>
      selector === '[data-i18n]'
        ? []
        : nodes.filter((node) =>
            selector.includes(
              Object.keys(node.dataset)[0].replace(
                /[A-Z]/g,
                (letter) => `-${letter.toLowerCase()}`,
              ),
            ),
          ),
  });
});
afterEach(() => {
  setLanguage('zh');
  vi.unstubAllGlobals();
});

it('owns every public key in all eight packs instead of falling back', () => {
  for (const locale of ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'ru']) {
    setLanguage(locale);
    for (const key of [
      ...missingKeys,
      ...Object.keys(LANGUAGE_PACKS.en).filter((key) => /^(overviewSummary|calc|fx)/.test(key)),
    ]) {
      expect(Object.hasOwn(LANGUAGE_PACKS[locale], key), `${locale}.${key}`).toBe(true);
      expect(t(key)).toBe(LANGUAGE_PACKS[locale][key]);
    }
  }
  expect(LANGUAGE_PACKS.ja.mobileNavAssets).toBe('資産');
  expect(LANGUAGE_PACKS.de.overviewSummaryMissing).toBe('Nicht gemeldet');
});

it('retains empty units and fallback only for a genuinely unavailable isolated key', () => {
  const previous = LANGUAGE_PACKS.en;
  LANGUAGE_PACKS.en = { processUnit: '' };
  try {
    setLanguage('en');
    expect(t('processUnit')).toBe('');
    expect(t('overviewTitle')).toBe(LANGUAGE_PACKS.zh.overviewTitle);
    expect(t('outOfScopeFixtureKey')).toBe('outOfScopeFixtureKey');
  } finally {
    LANGUAGE_PACKS.en = previous;
  }
});

it('renders actual card labels without translating identifiers or stored locations', async () => {
  vi.stubGlobal('location', { port: '', origin: 'http://localhost' });
  const { renderOverviewNodeCard } = await import('../../src/pages/overviewPage.js');
  const server = {
    id: 172,
    name: '172',
    location: '洛杉矶',
    group: 'User group',
    role: 'controller',
    status: 'online',
    cpu: 2,
    __rawPresentFlags: { cpu: true },
  };
  for (const locale of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'ru']) {
    setLanguage(locale);
    const html = renderOverviewNodeCard(server);
    expect(html).toContain('data-id="172"');
    expect(html).toContain('洛杉矶');
    expect(html).toContain('User group');
    for (const key of [
      'calculator',
      'overviewHostname',
      'overviewSystem',
      'overviewExpiry',
      'overviewUptime',
      'overviewCost',
      'overviewCycleTraffic',
    ]) {
      expect(html).toContain(t(key).replaceAll('&', '&amp;').replaceAll("'", '&#39;'));
    }
    expect(html).not.toMatch(/计算器|主机名|在线时长|资费|本月 \/ 本周期流量/);
  }
});

it('switches literal attributes without replacing children or numeric drafts', () => {
  const children = nodes.map((node) => node.children);
  for (const locale of ['en', 'ja']) {
    setLanguage(locale);
    nodes.forEach((node, index) => {
      expect(node.setAttribute).toHaveBeenLastCalledWith(
        ['aria-label', 'title', 'placeholder'][index],
        t('overviewTitle'),
      );
      expect(node.children).toBe(children[index]);
      expect(node.value).toBe('172.25');
    });
  }
});

it('localizes actual FX phases while retaining the provider timestamp and rounded rates', async () => {
  const currency = await import('../../src/utils/currency.js');
  const { state } = await import('../../src/store/state.js');
  setLanguage('en');
  state.currency = 'USD';
  currency.updateRateDisplay();
  expect(display.textContent).toContain('Default estimate');
  expect(display.textContent).toContain('Base currency USD');
  expect(display.textContent).toContain('Quote not synchronized');
  const sourceTime = 'Thu, 03 Dec 2026 00:02:31 +0000';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        base: 'USD',
        rates: { USD: 1, CNY: 6.674984, EUR: 0.921906 },
        time_last_update: sourceTime,
      }),
    })),
  );
  await currency.refreshExchangeRates();
  expect(display.textContent).toContain('Reference rate');
  expect(display.textContent).toContain('Quote 2026-12-03 00:02:31 UTC');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('fixture unavailable');
    }),
  );
  await currency.refreshExchangeRates();
  expect(display.textContent).toContain('Cached quote');
  setLanguage('ja');
  state.currency = 'CNY';
  currency.updateRateDisplay();
  expect(display.textContent).toContain('過去の参考値');
  expect(display.textContent).toContain('6.67 CNY');
  expect(display.textContent).toContain('2026-12-03 00:02:31 UTC');
  expect(state.exchangeRatesUpdatedAt).toBe(sourceTime);
});
