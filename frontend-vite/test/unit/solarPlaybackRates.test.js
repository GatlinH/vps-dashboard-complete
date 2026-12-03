import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { RealTimeClock } from '../../src/components/solar/RealTimeClock.js';
import { SolarSystem } from '../../src/components/SolarSystem.js';

class NativeElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.children = [];
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  appendChild(child) {
    this.children.push(child);
  }
  append(...children) {
    children.forEach((child) => this.appendChild(child));
  }
  click() {
    this.dispatchEvent(new Event('click', { bubbles: true }));
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  let wall = Date.UTC(2026, 11, 3);
  let monotonic = 0;
  vi.stubGlobal('document', { createElement: (tag) => new NativeElement(tag) });
  const clock = new RealTimeClock({ wallNow: () => wall, monotonicNow: () => monotonic });
  const base = clock.sample().jdTdb;
  const ready = new Set(['0']);
  const requests = [];
  const sample = vi.fn((jd) => ({ ok: true, position: [1 + jd - base, 1, 0] }));
  const provider = {
    range: [base - 1000, base + 1000],
    providers: { earth: { sample } },
    getEpochKey: vi.fn((jd) => String(Math.floor((jd - base) / 2))),
    isEpochReady: vi.fn((jd) => ready.has(provider.getEpochKey(jd))),
    ensureEpoch: vi.fn((jd) => {
      const request = { jd, ...deferred() };
      requests.push(request);
      return request.promise;
    }),
  };
  const earth = { position: new THREE.Vector3(), visible: true };
  const solar = Object.assign(Object.create(SolarSystem.prototype), {
    realTimeClock: clock,
    timeSample: clock.sample(),
    simulationTime: base,
    _epochRequestId: 0,
    _pendingEpoch: null,
    disposed: false,
    ephemerides: provider,
    bodies: [],
    sun: { position: new THREE.Vector3() },
    sunLight: { position: new THREE.Vector3() },
    earth,
    container: new NativeElement('div'),
    ephemerisTargets: { earth },
    ephemerisStatus: {
      status: 'loading',
      error: null,
      lastAppliedJd: null,
      lastAppliedUtcMs: null,
      targets: { earth: {} },
    },
  });
  solar._buildTimeControls();
  solar._advanceBodies(0);
  return {
    solar,
    clock,
    base,
    provider,
    ready,
    requests,
    sample,
    elapse(milliseconds) {
      wall += milliseconds;
      monotonic += milliseconds;
    },
    get wall() {
      return wall;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const drain = async () => {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
};

describe('visible orbital playback presets and bounded epoch readiness', () => {
  it('renders four native rates with short physical labels and pressed state', () => {
    const { solar } = fixture();
    expect(solar.timeControls.buttons.map((button) => Number(button.dataset.rate))).toEqual([
      1, 86400, 604800, 2592000,
    ]);
    expect(solar.timeControls.buttons.map((button) => button.textContent)).toEqual([
      '1×',
      '1天/秒',
      '7天/秒',
      '30天/秒',
    ]);
    expect(solar.timeControls.buttons.every((button) => button.tagName === 'BUTTON')).toBe(true);
    expect(solar.timeControls.buttons[0].attributes['aria-pressed']).toBe('true');
  });

  it('native clicks apply real clock rates immediately and Now rebases to absolute UTC', () => {
    const context = fixture();
    context.provider.isEpochReady.mockReturnValue(true);
    context.solar.timeControls.buttons[3].click();
    expect(context.clock.rate).toBe(2592000);
    context.elapse(1000);
    context.solar._advanceBodies(0);
    expect(context.solar.timeSample.utcMs).toBe(context.wall - 1000 + 2592000000);
    context.solar.timeControls.buttons[2].click();
    expect(context.clock.rate).toBe(604800);
    expect(context.solar.timeSample.utcMs).toBe(context.wall - 1000 + 2592000000);
    context.solar.timeControls.element.children[2].children.at(-1).click();
    expect(context.clock.rate).toBe(1);
    expect(context.solar.timeSample.utcMs).toBe(context.wall);
    expect(context.solar.ephemerisStatus.lastAppliedJd).toBe(context.solar.timeSample.jdTdb);
  });

  it.each([60, 3600])('rejects retired rate %i at the real clock boundary', (rate) => {
    expect(() => fixture().clock.setRate(rate)).toThrow('unsupported time rate');
  });

  it('holds positions and their applied epoch while a current accelerated request is deferred', async () => {
    const context = fixture();
    const { solar, clock, provider, sample } = context;
    clock.setRate(86400);
    const applied = { ...solar.timeSample };
    const position = solar.earth.position.clone();
    provider.isEpochReady.mockReturnValue(false);
    context.elapse(2500);
    solar._advanceBodies(0);
    expect(provider.ensureEpoch).toHaveBeenCalled();
    expect(solar.timeSample.jdTdb).toBe(applied.jdTdb);
    expect(solar.simulationTime).toBe(applied.jdTdb);
    expect(solar.timeControls.time.dateTime).toBe(new Date(applied.utcMs).toISOString());
    expect(solar.earth.position.equals(position)).toBe(true);
    expect(sample).toHaveBeenCalledTimes(1);
    expect(solar.ephemerisStatus.status).toBe('loading');
    expect(solar.ephemerisStatus.lastAppliedJd).toBe(applied.jdTdb);
    expect(solar._requestedTimeSample.jdTdb).toBe(clock.sample().jdTdb);
    provider.isEpochReady.mockReturnValue(true);
    context.requests.forEach((request) => request.resolve());
    await drain();
    solar._advanceBodies(0);
    expect(solar.timeSample.jdTdb).toBe(clock.sample().jdTdb);
    expect(solar.ephemerisStatus.lastAppliedJd).toBe(solar.timeSample.jdTdb);
  });

  it('prefetches only a distinct bounded key, once even across repeated frames', async () => {
    const context = fixture();
    context.clock.setRate(86400);
    context.solar._advanceBodies(0);
    expect(context.provider.ensureEpoch).toHaveBeenCalledTimes(1);
    const future = context.requests[0];
    expect(future.jd - context.base).toBeGreaterThan(0);
    expect(future.jd - context.base).toBeLessThanOrEqual(60);
    expect(context.provider.getEpochKey(future.jd)).not.toBe(
      context.provider.getEpochKey(context.base),
    );
    for (let frame = 0; frame < 20; frame += 1) context.solar._advanceBodies(0);
    expect(context.provider.ensureEpoch).toHaveBeenCalledTimes(1);
    future.reject(new Error('speculative only'));
    await drain();
    for (let frame = 0; frame < 20; frame += 1) context.solar._advanceBodies(0);
    expect(context.provider.ensureEpoch).toHaveBeenCalledTimes(1);
    expect(context.clock.rate).toBe(86400);
    expect(context.solar.ephemerisStatus.error).toBeNull();
  });

  it('does not prefetch the same provider key', () => {
    const context = fixture();
    context.provider.getEpochKey.mockReturnValue('same');
    context.provider.isEpochReady.mockReturnValue(true);
    context.clock.setRate(86400);
    context.solar._advanceBodies(0);
    expect(context.provider.ensureEpoch).not.toHaveBeenCalled();
  });

  it('adopts an in-flight lookahead for the current target without a second ensure', async () => {
    const context = fixture();
    context.clock.setRate(86400);
    context.solar._advanceBodies(0);
    expect(context.requests).toHaveLength(1);
    context.elapse(2500);
    context.solar._advanceBodies(0);
    expect(context.requests).toHaveLength(1);
    expect(context.solar.ephemerisStatus.status).toBe('loading');
    context.requests[0].reject(new Error('now current'));
    await drain();
    expect(context.clock.rate).toBe(1);
    expect(context.solar.timeControls.element.dataset.playbackReason).toContain('now current');
    expect(context.solar.timeControls.status.textContent).toContain('当前历元加载失败');
  });

  it('keeps only one speculative request in flight at the highest new rate', () => {
    const context = fixture();
    context.clock.setRate(2592000);
    context.solar._advanceBodies(0);
    expect(context.requests).toHaveLength(1);
    expect(context.requests[0].jd - context.base).toBeLessThanOrEqual(60);
    context.elapse(100);
    context.provider.isEpochReady.mockReturnValue(true);
    context.solar._advanceBodies(0);
    expect(context.requests).toHaveLength(1);
  });

  it('rejects an out-of-range accelerated target before precision sampling and returns to real UTC', () => {
    const context = fixture();
    context.provider.range[1] = context.base + 0.5;
    context.provider.isEpochReady.mockReturnValue(true);
    context.clock.setRate(86400);
    context.elapse(1000);
    context.solar._advanceBodies(0);
    expect(context.sample.mock.calls.every(([jd]) => jd <= context.provider.range[1])).toBe(true);
    expect(context.clock.rate).toBe(1);
    expect(context.solar.timeSample.utcMs).toBe(context.wall);
    expect(context.solar.timeControls.status.textContent).toMatch(/range|范围/i);
  });

  it('bounds continuous waiting across changing keys using monotonic time, not wall time', () => {
    const context = fixture();
    context.clock.setRate(86400);
    context.provider.isEpochReady.mockReturnValue(false);
    context.elapse(100);
    context.solar._advanceBodies(0);
    context.elapse(3100);
    context.solar._advanceBodies(0);
    expect(context.clock.rate).toBe(1);
    expect(context.solar.timeSample.utcMs).toBe(context.wall);
    expect(context.solar.timeControls.status.textContent).toMatch(/timeout|超时/i);
  });

  it('current epoch failure returns to real UTC but a losing request cannot overwrite recovery', async () => {
    const context = fixture();
    context.clock.setRate(86400);
    context.provider.isEpochReady.mockReturnValue(false);
    context.elapse(2500);
    context.solar._advanceBodies(0);
    context.requests[0].reject(new Error('current epoch failed'));
    await drain();
    context.provider.isEpochReady.mockReturnValue(true);
    context.solar._advanceBodies(0);
    expect(context.clock.rate).toBe(1);
    expect(context.solar.timeSample.utcMs).toBe(context.wall);
    expect(context.solar.timeControls.element.dataset.playbackReason).toContain(
      'current epoch failed',
    );
    expect(context.solar.timeControls.status.textContent).toContain('当前历元加载失败');
  });

  it('ignores stale active rejection after a native return to realtime', async () => {
    const context = fixture();
    context.clock.setRate(86400);
    context.provider.isEpochReady.mockReturnValue(false);
    context.elapse(2500);
    context.solar._advanceBodies(0);
    const losing = context.requests[0];
    context.provider.isEpochReady.mockReturnValue(true);
    context.solar.timeControls.buttons[0].click();
    losing.reject(new Error('losing epoch'));
    await drain();
    expect(context.clock.rate).toBe(1);
    expect(context.solar.ephemerisStatus.error).toBeNull();
    expect(context.solar.ephemerisStatus.lastAppliedUtcMs).toBe(context.wall);
  });
});
