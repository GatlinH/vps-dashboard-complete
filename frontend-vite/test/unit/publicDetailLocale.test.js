import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { PUBLIC_LOCALE_PACKS } from '../../src/core/publicLocalePacks.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LANGUAGE_PACKS, setLanguage, t } from '../../src/core/preferences.js';
import {
  detailLoadingShell,
  renderDetailConsole,
  renderDetailNotFound,
} from '../../src/pages/detailPage.js';
import { escapeHtmlText } from '../../src/utils/escapeHtml.js';

vi.mock('../../src/store/state.js', () => ({ state: { currency: 'CNY' } }));
beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: { getItem: () => null, setItem: vi.fn() },
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal(
    'CustomEvent',
    class {
      constructor(type) {
        this.type = type;
      }
    },
  );
  vi.stubGlobal('document', {
    documentElement: { getAttribute: () => 'dark', setAttribute: vi.fn() },
    querySelectorAll: () => [],
    getElementById: () => null,
  });
});
afterEach(() => {
  setLanguage('zh');
  vi.unstubAllGlobals();
});
it('renders English startup and not-found text through the real translator', () => {
  setLanguage('en');
  const shell = detailLoadingShell({
    name: 'Node <7>',
    city: '洛杉矶',
    ip: '10.*.*.7',
    status: 'online',
  });
  expect(shell).toContain('Synchronizing realtime and historical metrics');
  expect(shell).toContain('aria-label="Loading VPS details"');
  expect(shell).toContain('洛杉矶');
  expect(shell).toContain('Node &lt;7&gt;');
  expect(renderDetailNotFound('<7>', escapeHtmlText)).toContain('VPS not found: </span>&lt;7&gt;');
});
it.each(Object.keys(LANGUAGE_PACKS))(
  'localizes loaded detail labels and ARIA on each %s render',
  (locale) => {
    setLanguage(locale);
    const helpers = new Proxy({}, { get: () => () => '—' });
    const html = renderDetailConsole({
      resolvedServer: { id: 7, name: 'Node 7', city: '洛杉矶' },
      processMeta: { count: 12, countText: '12' },
      helpers,
    });
    expect(html).toContain(`aria-label="${t('detailHistoryRange')}"`);
    expect(html).toContain(`data-i18n="detailStarmap">${t('detailStarmap')}`);
    expect(html).toContain(`data-i18n="detailPeer">${t('detailPeer')}`);
    expect(html).toContain('洛杉矶');
    expect(html).toContain('id="detailGlobeStarmapMount"');
  },
);

it('provides every new detail key explicitly in all eight locale packs', () => {
  const keys = Object.keys(PUBLIC_LOCALE_PACKS.en).filter((key) => key.startsWith('detail'));
  expect(keys.length).toBeGreaterThan(25);
  for (const pack of Object.values(PUBLIC_LOCALE_PACKS)) {
    for (const key of keys) {
      expect(Object.hasOwn(pack, key), key).toBe(true);
      expect(pack[key].trim().length, key).toBeGreaterThan(0);
    }
  }
});
it('uses the current language on each actual peer-row render and preserves measurements', () => {
  const source = readFileSync(new URL('../../src/modules/serverTable.js', import.meta.url), 'utf8');
  const syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const declaration = syntax.body.find(
    (node) => node.type === 'FunctionDeclaration' && node.id.name === 'renderGlobalVpsProbeRows',
  );
  const render = vm.runInNewContext(`(${source.slice(declaration.start, declaration.end)})`, {
    t,
    probeLinkBar: () => 'link-bar',
  });
  for (const locale of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'ru', 'zh', 'en']) {
    setLanguage(locale);
    expect(render({ targets: [] })).toContain(t('detailOnlyOne'));
    expect(render({ unavailable: true })).toContain(t('detailPeerWaiting'));
    const populated = render({
      targets: [{ key: 'vps-7', label: '洛杉矶', stats: { avg_ms: 42, loss_pct: 3 } }],
    });
    expect(populated).toContain('洛杉矶</td><td>42</td><td>3%</td>');
  }
});
