import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimeControls } from '../../src/components/solar/TimeControls.js';
import { LANGUAGE_PACKS, setLanguage, t } from '../../src/core/preferences.js';

class NativeElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.attributes = {};
    this.style = {};
    this.children = [];
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  appendChild(child) {
    this.children.push(child);
    child.parent = this;
  }
  append(...children) {
    children.forEach((child) => this.appendChild(child));
  }
  remove() {
    this.parent.children = this.parent.children.filter((child) => child !== this);
  }
}
let controls;
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', {
    createElement: (tag) => new NativeElement(tag),
    documentElement: { setAttribute() {}, getAttribute: () => 'dark' },
    querySelectorAll: () => [],
    getElementById: () => null,
  });
  setLanguage('zh');
});
afterEach(() => {
  controls?.dispose();
  setLanguage('zh');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ['en', 'Ephemeris time controls', '7 days/s', 'Synchronizing', 'Manual simulation'],
  ['ja', '天体暦の時刻操作', '7日/秒', '同期中', '手動シミュレーション'],
  ['ko', '천체력 시간 제어', '7일/초', '동기화 중', '수동 시뮬레이션'],
  ['es', 'Controles de tiempo de efemérides', '7 días/s', 'Sincronizando', 'Simulación manual'],
  [
    'fr',
    'Commandes temporelles des éphémérides',
    '7 jours/s',
    'Synchronisation',
    'Simulation manuelle',
  ],
  ['de', 'Zeitsteuerung der Ephemeriden', '7 Tage/s', 'Synchronisierung', 'Manuelle Simulation'],
  ['ru', 'Управление временем эфемерид', '7 дней/с', 'Синхронизация', 'Ручное моделирование'],
])(
  'updates mounted controls and actual phase in %s without changing clock or rates',
  (locale, aria, rate, phase, mode) => {
    const onRate = vi.fn();
    controls = new TimeControls(new NativeElement('div'), onRate);
    const sample = { utcMs: 1796256000000, jdTdb: 2461377.500800741, rate: 604800, mode: 'manual' };
    const status = { status: 'loading', lastAppliedJd: null, lastAppliedUtcMs: null };
    controls.update(sample, status);
    const nodes = [...controls.element.children];
    const buttons = [...nodes[2].children];
    const clock = controls.time.dateTime;
    const pressed = controls.buttons.map((button) => button.attributes['aria-pressed']);
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    setLanguage(locale);
    expect(controls.element.attributes['aria-label']).toBe(aria);
    expect(controls.buttons[2].textContent).toBe(rate);
    expect(controls.mode.textContent).toContain(mode);
    expect(controls.status.textContent).toContain(phase);
    expect(controls.status.textContent).toContain(t('solarNoRecord'));
    expect(controls.time.textContent).toContain(t('solarExtrapolated'));
    expect(controls.source.children[0].textContent).toBe(t('solarSummary'));
    expect(controls.source.children[1].textContent).toContain('JPL DE440');
    expect(nodes[2].attributes['aria-label']).toBe(t('solarRateAria'));
    expect(buttons[4].textContent).toBe(t('solarReality'));
    nodes.forEach((node, index) => expect(controls.element.children[index]).toBe(node));
    buttons.forEach((node, index) => expect(nodes[2].children[index]).toBe(node));
    expect(controls.time.dateTime).toBe(clock);
    expect(controls.element.dataset.status).toBe('loading');
    expect(controls.element.dataset.appliedJd).toBe('');
    expect(controls.buttons.map((button) => button.dataset.rate)).toEqual([
      '1',
      '86400',
      '604800',
      '2592000',
    ]);
    expect(controls.buttons.map((button) => button.attributes['aria-pressed'])).toEqual(pressed);
    buttons.forEach((button) => button.dispatchEvent(new Event('click')));
    expect(onRate.mock.calls.map(([value]) => value)).toEqual([1, 86400, 604800, 2592000, 1]);
    controls.update(sample, { ...status, status: 'error', error: 'opaque backend error' });
    expect(controls.status.textContent).toContain(t('solarError'));
    expect(controls.status.textContent).not.toContain('opaque backend error');
    expect(controls.element.dataset.error).toBe('opaque backend error');
    const jd = sample.jdTdb;
    controls.update(sample, {
      status: 'ready',
      lastAppliedJd: jd,
      lastAppliedUtcMs: sample.utcMs,
      playbackReason: '加速已停止 / loading timeout 加载超时 · 已回到现实 1×',
    });
    expect(controls.status.textContent).toContain(t('solarReady'));
    expect(controls.status.textContent).toContain(t('solarReturnTimeout'));
    expect(controls.status.textContent).toContain(jd.toFixed(9));
    expect(controls.element.dataset.appliedJd).toBe(jd);
    expect(add).not.toHaveBeenCalled();
    controls.dispose();
    expect(remove).toHaveBeenCalledWith('vps-language-changed', controls.onLanguageChanged);
    const oldLabel = controls.buttons[2].textContent;
    setLanguage('zh');
    expect(controls.buttons[2].textContent).toBe(oldLabel);
    controls = null;
  },
);

it('provides explicit nonempty Solar translations in every locale', () => {
  const keys = Object.keys(LANGUAGE_PACKS.en).filter((key) => key.startsWith('solar'));
  expect(keys.length).toBeGreaterThan(20);
  for (const locale of ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'ru']) {
    for (const key of keys)
      expect(LANGUAGE_PACKS[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
  }
});

it('refreshes static labels before the first sample and unregisters the sole listener', () => {
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  controls = new TimeControls(new NativeElement('div'), vi.fn());
  expect(add).toHaveBeenCalledTimes(1);
  setLanguage('en');
  expect(controls.element.attributes['aria-label']).toBe('Ephemeris time controls');
  expect(controls.now.textContent).toBe('Return to reality');
  const sample = { utcMs: 1796256000000, jdTdb: 2461377.500800741, rate: 1, mode: 'realtime' };
  const status = { status: 'ready', lastAppliedJd: sample.jdTdb, lastAppliedUtcMs: sample.utcMs };
  controls.update(sample, status);
  const utc = controls.time.textContent;
  setLanguage('ja');
  expect(controls.time.textContent).toBe(utc);
  expect(controls.mode.textContent).toBe('リアルタイム 1×');
  expect(controls.status.textContent).toContain('準備完了');
  expect(controls.status.textContent).toContain('LSK を仮定');
  expect(sample.rate).toBe(1);
  expect(status.status).toBe('ready');
  expect(add).toHaveBeenCalledTimes(1);
  controls.dispose();
  expect(remove).toHaveBeenCalledTimes(1);
  controls = null;
});
