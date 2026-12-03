import * as THREE from 'three';
import { physicalToDisplay } from './solar/CoordinateMapper.js';
import { loadPrecisionEphemerides } from './solar/PrecisionEphemeris.js';
import { RealTimeClock, TIME_PRESETS } from './solar/RealTimeClock.js';
import { TimeControls } from './solar/TimeControls.js';
import { advanceOrbitalBodies, hasGenericOrbitRing, updateEphemerisTargets } from './solar/SolarEphemerisRuntime.js';
import { DustTailRenderer } from './solar/DustTailRenderer.js';
import { DustTailManager } from './solar/DustTailManager.js';
import { createSunMaterial } from './solar/SunShader.js';
import { TEXTURE_MANIFEST_URL, fetchTextureManifest, remapRingToPolarUv, resolveTierAsset, threeColorSpace } from './solar/PlanetTextureLoader.js';

let startupMountId = 0;

// Solar system widget: real orbital revolution, keyboard-reachable bodies,
// a single rAF loop and direct Earth navigation.

const MOBILE_QUERY = '(max-width: 720px), (max-height: 500px) and (pointer: coarse) and (hover: none)';
const HOME_FOV = 52;
const TARGET_RADIUS = (19 + 2.6 + 1.25) * 1.1;
const MOON_DISPLAY_UNITS_PER_AU = 1089.68;

// name, radius, orbital radius, angular speed (rad/s), colour, mobile-only-drop flag.
// roughness/metalness follow the P3-B material table: rocky bodies are pure
// diffuse (0.95/0), Venus' sulphuric haze 0.90/0, Earth keeps a faint ocean
// sheen (0.65/0.05) and the gas giants stay soft-banded (0.75/0).
export const PLANET_TABLE = [
  { name: 'Mercury', radius: 0.7, orbit: 9, speed: 0.62, color: 0x9c8a7a, tilt: 0.001, mobile: false, roughness: 0.95, metalness: 0, legibilityEmissive: 0.22 },
  { name: 'Venus', radius: 1.1, orbit: 13.5, speed: 0.44, color: 0xd8a05a, tilt: 3.096, mobile: true, roughness: 0.90, metalness: 0, legibilityEmissive: 0 },
  { name: 'Earth', radius: 1.25, orbit: 19, speed: 0.31, color: 0x3f7fd8, tilt: 0.409, mobile: true, roughness: 0.65, metalness: 0.05, legibilityEmissive: 0 },
  { name: 'Mars', radius: 0.95, orbit: 25, speed: 0.24, color: 0xc1552f, tilt: 0.440, mobile: true, roughness: 0.95, metalness: 0, legibilityEmissive: 0.16 },
  { name: 'Jupiter', radius: 2.4, orbit: 33, speed: 0.14, color: 0xd2a679, tilt: 0.055, mobile: false, ring: [3.0, 4.13], roughness: 0.75, metalness: 0, legibilityEmissive: 0.82 },
  { name: 'Saturn', radius: 2.0, orbit: 41, speed: 0.10, color: 0xe0cba0, tilt: 0.466, mobile: false, ring: [2.6, 4.4], roughness: 0.75, metalness: 0, legibilityEmissive: 0.2 },
  { name: 'Uranus', radius: 1.55, orbit: 52, speed: 0.068, color: 0x55b8c8, tilt: 1.706, mobile: false, ring: [2.1, 2.95], roughness: 0.75, metalness: 0, legibilityEmissive: 0.22 },
  { name: 'Neptune', radius: 1.48, orbit: 62, speed: 0.048, color: 0x2e58c8, tilt: 0.494, mobile: false, ring: [2.05, 2.8], roughness: 0.75, metalness: 0, legibilityEmissive: 0.40 }
];

export class SolarSystem {
  constructor(container, options = {}) {
    this.container = typeof container === 'string'
      ? document.querySelector(container)
      : container;

    this.options = options;
    this.running = false;
    this.realTimeClock = new RealTimeClock();
    this.timeSample = this.realTimeClock.sample();
    this.simulationTime = this.timeSample.jdTdb;
    this._epochRequestId = 0;
    this._pendingEpoch = null;
    this.ephemerides = null;
    // Dust tail is created only after the P1 ephemeris resolves; never
    // dereferenced during construction.
    this.dustTailRenderer = null;
    this.dustTailManager = null;
    // Planets are registered before the Moon, so its offset uses this frame's Earth position.
    this.ephemerisTargets = {};
    this.ephemerisStatus = {
      status: 'initializing', error: null, lastAppliedJd: null, lastAppliedUtcMs: null,
      targets: Object.fromEntries(
        [...PLANET_TABLE.map((spec) => spec.name.toLowerCase()), 'moon', 'halley'].map((name) => [name, {
          ok: false, error: null, lastJd: null, lastPhysicalPosition: null, lastTailDirection: null
        }])
      )
    };
    this.debug = (window.__DBG__ = window.__DBG__ || {});
    this.debug.solarEphemeris = this.ephemerisStatus;
    this.disposed = false;
    this._startupCreate();

    this.bodies = [];        // { name, mesh, angle, speed, orbit, spin, parent }
    this.disposables = [];   // geometries + materials to release in destroy()
    this.hitButtons = [];    // { el, body }
    this._hitWorldScratch = new THREE.Vector3();

    this.clock = null;
    this.frameId = 0;
    this.cameraTween = null; // { t, dur, from, to, lookFrom, lookTo, done }
    this.cameraAtHome = true;
    this.orbitState = { spherical: new THREE.Spherical(), isDragging: false, pointerStart: new THREE.Vector2(), dragMoved: false, motionState: 'running', resumeTimerId: null, resumeDelayMs: 10000, pauseStartTime: 0 };
    this._touchState = null;

    this.debug.solarSystem = this;

    if (!this.container) {
      this.debug.solarSystemError = 'container not found';
      return;
    }

    this._viewportInit();

    try {
      this._buildRenderer();
    } catch (err) {
      this._viewportDispose();
      this._failSoft(err);
      return;
    }

    this._startupMount();
    this._buildScene();
    this._buildSun();
    this._buildPlanets();
    this._buildMoon();
    for (const target of Object.values(this.ephemerisTargets)) target.visible = false;
    this._buildHitButtons();
    this._startupGate();
    this._buildTimeControls();
    this._bindEvents();
    this._loadEphemerides();

    this._tick = this._tick.bind(this);
    this.clock = new THREE.Clock();
    this.resume();

    this.textureLoadPromise = this._loadPlanetaryTextures();
  }

  _startupCreate() {
    const start = performance.now();
    const names = [...PLANET_TABLE.map((spec) => spec.name.toLowerCase()), 'moon', 'earth_clouds', 'saturn_ring'];
    const startup = this._startup = {
      activeMountId: ++startupMountId, start, deadline: start + 4000, phase: 'LOADING', active: true,
      slots: Object.fromEntries(names.map((name) => [name, { state: 'PENDING', owner: null, reason: null, resource: null }])),
      background: { state: 'PENDING', kind: null, owner: null, resource: null, reason: null },
      manifestAbort: new AbortController(), scienceAbort: new AbortController(), released: new WeakSet(),
      firstFrame: null, containerPosition: this.container?.style?.position
    };
    startup.texturePromise = new Promise((resolve) => { startup.resolveTextures = resolve; });
  }

  _startupCurrent(startup = this._startup) {
    return Boolean(startup && startup === this._startup && startup.active && !this.disposed);
  }

  _startupMount() {
    const startup = this._startup;
    if (!this.canvas?.style || !this.renderer || !this.container?.appendChild) return;
    startup.canvasStyle = { visibility: this.canvas.style.visibility, pointerEvents: this.canvas.style.pointerEvents };
    startup.canvasAria = this.canvas.getAttribute('aria-hidden');
    this.canvas.style.visibility = 'hidden';
    this.canvas.style.pointerEvents = 'none';
    this.canvas.setAttribute('aria-hidden', 'true');
    const node = startup.node = document.createElement('div');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.style.cssText = 'position:absolute;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;gap:12px;color:#fff;background:#05060d;';
    startup.label = document.createElement('span');
    startup.retry = document.createElement('button');
    startup.retry.type = 'button';
    startup.retry.textContent = 'RETRY · 重试';
    startup.onRetry = () => this._startupRetry();
    startup.retry.addEventListener('click', startup.onRetry);
    node.append(startup.label, startup.retry);
    this.container.appendChild(node);
    startup.timer = setTimeout(() => this._startupExpire(startup), Math.max(0, startup.deadline - performance.now()));
    this._startupUi();
  }

  _startupUi() {
    const startup = this._startup;
    if (!this._startupCurrent(startup) || startup.phase === 'FIRST_VISIBLE') return;
    if (this.ephemerisStatus.status === 'error') startup.phase = 'DATA_ERROR';
    else if (startup.phase !== 'RETRY' || this.ephemerides) startup.phase = 'LOADING';
    if (startup.label) startup.label.textContent = startup.phase === 'DATA_ERROR'
      ? `DATA_ERROR · 科学数据加载失败：${this.ephemerisStatus.error}`
      : `${startup.phase} · 正在加载太阳系与实时科学数据`;
    if (startup.retry) startup.retry.hidden = startup.phase !== 'DATA_ERROR';
  }

  _startupGate(reveal = false) {
    const startup = this._startup;
    if (!startup?.canvasStyle) return;
    for (const { el } of this.hitButtons) {
      startup.buttons ||= new Map();
      if (!startup.buttons.has(el)) startup.buttons.set(el, {
        disabled: el.disabled, inert: el.inert, tabIndex: el.tabIndex, pointerEvents: el.style.pointerEvents,
        aria: el.getAttribute('aria-hidden')
      });
      const previous = startup.buttons.get(el);
      el.disabled = reveal ? previous.disabled : true;
      el.inert = reveal ? previous.inert : true;
      el.tabIndex = reveal ? previous.tabIndex : -1;
      el.style.pointerEvents = reveal ? previous.pointerEvents : 'none';
      if (reveal && previous.aria === null) el.removeAttribute('aria-hidden');
      else el.setAttribute('aria-hidden', reveal ? previous.aria : 'true');
    }
  }

  _startupRelease(resource, startup = this._startup) {
    if (!resource?.isTexture || startup.released.has(resource)) return;
    startup.released.add(resource);
    resource.dispose();
    const index = this.disposables.indexOf(resource);
    if (index !== -1) this.disposables.splice(index, 1);
  }

  _startupSettleSlot(startup, name, state, reason, resource) {
    const slot = startup.slots[name];
    if (!this._startupCurrent(startup) || slot?.state !== 'PENDING') return false;
    Object.assign(slot, { state, reason, resource, owner: startup.activeMountId });
    if (state === 'COMMITTED_FALLBACK') this._startupRelease(slot.pending, startup);
    delete slot.pending;
    slot.finish?.(state === 'SUCCESS');
    delete slot.finish;
    if (Object.values(startup.slots).every((entry) => entry.state !== 'PENDING')) startup.resolveTextures();
    return true;
  }

  _startupFallback(startup, name, reason) {
    const target = this._resolveTextureTarget(name);
    const resource = target?.material?.[target.slot] ?? target?.material?.color ?? { kind: 'ABSENT_TARGET', name };
    this._startupSettleSlot(startup, name, 'COMMITTED_FALLBACK', reason, resource);
  }

  _startupBackground(startup, resource, reason = null) {
    if (!this._startupCurrent(startup) || startup.scene !== this.scene || startup.background.state !== 'PENDING') return false;
    const selected = resource || startup.backgroundFallback;
    this.scene.background = selected;
    Object.assign(startup.background, {
      state: 'READY', kind: resource ? 'TEXTURE' : 'FALLBACK', owner: startup.activeMountId, activeMountId: startup.activeMountId, resource: selected, reason
    });
    if (!resource) this._startupRelease(startup.backgroundPending, startup);
    return true;
  }

  _startupExpire(startup = this._startup) {
    if (!this._startupCurrent(startup) || performance.now() < startup.deadline) return false;
    for (const name of Object.keys(startup.slots)) this._startupFallback(startup, name, 'visual deadline');
    this._startupBackground(startup, null, 'visual deadline');
    startup.manifestAbort.abort();
    clearTimeout(startup.timer);
    return true;
  }

  async _startupLoadTextures(startup) {
    try {
      if (!this._startupCurrent(startup) || this._startupExpire(startup)) return;
      const manifest = await fetchTextureManifest(TEXTURE_MANIFEST_URL, this._startupFetch(startup.manifestAbort));
      if (!this._startupCurrent(startup) || this._startupExpire(startup)) return;
      const loader = typeof this.options.textureLoaderFactory === 'function'
        ? this.options.textureLoaderFactory() : new THREE.TextureLoader();
      for (const name of Object.keys(startup.slots)) {
        if (!this._startupCurrent(startup) || this._startupExpire(startup)) break;
        const target = this._resolveTextureTarget(name);
        const meta = manifest.textures[name];
        const asset = resolveTierAsset(meta, this.isMobile ? 'mobile' : 'desktop');
        if (!meta || !asset || !target?.material) {
          this._startupFallback(startup, name, !meta ? 'missing manifest slot' : !asset ? 'malformed tier' : 'missing target');
          continue;
        }
        this._swapPlanetTexture(loader, name, asset, target);
      }
    } catch (error) {
      if (!this._startupCurrent(startup)) return;
      for (const name of Object.keys(startup.slots)) this._startupFallback(startup, name, `manifest failure: ${error.message || error}`);
    }
  }

  _startupFetch(controller) {
    const request = typeof this.options.fetchImpl === 'function' ? this.options.fetchImpl : globalThis.fetch;
    return (url, options = {}) => request(url, {
      ...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    });
  }

  _startupLoadBackground() {
    const startup = this._startup;
    const scene = startup.scene = this.scene;
    startup.backgroundFallback = scene.background;
    if (this._startupExpire(startup)) return;
    try {
      const loader = typeof this.options.textureLoaderFactory === 'function'
        ? this.options.textureLoaderFactory() : new THREE.TextureLoader();
      const pending = loader.load('/globe/backgrounds/heic1509a-bg.jpg', (texture) => {
        if (!this._startupCurrent(startup) || this._startupExpire(startup) || startup.background.state !== 'PENDING' || this.scene !== scene) {
          if (startup.background.resource !== texture) this._startupRelease(texture, startup);
          return;
        }
        texture.colorSpace = THREE.SRGBColorSpace;
        if (this._startupBackground(startup, texture)) {
          if (!this.disposables.includes(texture)) this._track(texture);
        } else this._startupRelease(texture, startup);
      }, undefined, (error) => {
        if (!this._startupCurrent(startup)) return;
        this._startupExpire(startup);
        this._startupBackground(startup, null, `background failure: ${error?.message || error}`);
      });
      startup.backgroundPending = pending;
      if (pending?.isTexture && !startup.released.has(pending) && !this.disposables.includes(pending)) {
        if (startup.background.state === 'PENDING' || startup.background.resource === pending) this._track(pending);
        else this._startupRelease(pending, startup);
      }
    } catch (error) {
      this._startupBackground(startup, null, `background failure: ${error.message || error}`);
    }
  }

  _startupCaptureFrame(entryUtcMs) {
    const startup = this._startup;
    if (!this._startupCurrent(startup) || !startup.canvasStyle || startup.phase === 'FIRST_VISIBLE') return null;
    this._startupExpire(startup);
    this._startupUi();
    if (Object.values(startup.slots).some((slot) => slot.state === 'PENDING' || slot.owner !== startup.activeMountId)
      || startup.background.state !== 'READY' || startup.background.owner !== startup.activeMountId
      || startup.scene !== this.scene || startup.background.resource !== this.scene.background) return null;
    const sample = this.timeSample;
    const status = this.ephemerisStatus;
    const names = [...PLANET_TABLE.map((spec) => spec.name.toLowerCase()), 'moon', 'halley'];
    if (!sample || !Number.isFinite(sample.utcMs) || !Number.isFinite(sample.jdTdb)
      || !TIME_PRESETS.some((preset) => preset.rate === sample.rate) || (sample.rate === 1 && Math.abs(sample.utcMs - entryUtcMs) > 16.7)
      || status.status !== 'ready' || status.error || status.lastAppliedJd !== sample.jdTdb
      || status.lastAppliedUtcMs !== sample.utcMs || !this.ephemerides?.isEpochReady(sample.jdTdb)
      || Object.keys(this.ephemerisTargets).length !== 10) return null;
    const targets = {};
    for (const name of names) {
      const target = this.ephemerisTargets[name];
      const applied = status.targets[name];
      const physical = applied?.lastPhysicalPosition;
      if (!target?.visible || !applied?.ok || applied.error || applied.lastJd !== sample.jdTdb
        || !Array.isArray(physical) || physical.length !== 3 || !physical.every(Number.isFinite) || Math.hypot(...physical) === 0) return null;
      const expected = name === 'moon'
        ? this.earth.position.clone().add(new THREE.Vector3(physical[0], physical[2], -physical[1]).multiplyScalar(MOON_DISPLAY_UNITS_PER_AU))
        : physicalToDisplay(physical);
      if (!target.position.toArray().every(Number.isFinite) || target.position.distanceTo(expected) > 1e-8) return null;
      targets[name] = { ...applied, lastPhysicalPosition: [...physical], position: target.position.toArray(), lastAppliedUtcMs: status.lastAppliedUtcMs };
    }
    return { startup, sampleReference: sample, entryUtcMs, sample: { ...sample }, targets, renderBefore: this.renderer.info?.render?.frame };
  }

  _startupPublish(frame) {
    if (!frame || !this._startupCurrent(frame.startup) || frame.sampleReference !== this.timeSample) return;
    if (!this._startupCaptureFrame(frame.entryUtcMs) || Object.entries(frame.targets).some(([name, target]) =>
      this.ephemerisTargets[name].position.toArray().some((value, index) => value !== target.position[index]))) return;
    const material = this.sun?.material;
    const program = this.renderer.properties?.get(material)?.currentProgram;
    const uniforms = material?.uniforms;
    const gl = this.renderer.getContext?.();
    if (material?.name !== 'SunIllustrativeSurface' || !material.isShaderMaterial || !program?.program
      || program.diagnostics?.runnable === false || !uniforms
      || ['uCoreColor', 'uEdgeColor', 'uGrade', 'uNoiseAmplitude', 'uLimb', 'uSpotStrength'].some((name) => !uniforms[name])
      || Object.values(uniforms).some(({ value }) =>
        typeof value === 'number' ? !Number.isFinite(value) : !value?.isColor || ![value.r, value.g, value.b].every(Number.isFinite))
      || !gl || gl.isContextLost() || gl.getError() !== gl.NO_ERROR || !gl.getProgramParameter(program.program, gl.LINK_STATUS)
      || !(this.renderer.info.render.frame > frame.renderBefore)) return;
    const startup = frame.startup;
    startup.firstFrame = { activeMountId: startup.activeMountId, entryUtcMs: frame.entryUtcMs, sample: frame.sample, targets: frame.targets, renderFrame: this.renderer.info.render.frame };
    startup.phase = 'FIRST_VISIBLE';
    Object.assign(this.canvas.style, startup.canvasStyle);
    if (startup.canvasAria === null) this.canvas.removeAttribute('aria-hidden');
    else this.canvas.setAttribute('aria-hidden', startup.canvasAria);
    this._startupGate(true);
    startup.node?.remove();
    clearTimeout(startup.timer);
    void this._recoverEarthSurface(startup).catch(() => {});
  }

  _startupRetry() {
    const startup = this._startup;
    if (!this._startupCurrent(startup) || startup.phase !== 'DATA_ERROR') return;
    startup.scienceAbort.abort();
    startup.scienceAbort = new AbortController();
    ++this._epochRequestId;
    this._pendingEpoch = null;
    this.ephemerides?.dispose();
    this.ephemerides = null;
    this.dustTailManager?.dispose();
    this.dustTailRenderer?.dispose();
    this.dustTailManager = this.dustTailRenderer = null;
    Object.assign(this.ephemerisStatus, { status: 'loading', error: null, lastAppliedJd: null, lastAppliedUtcMs: null });
    for (const [name, target] of Object.entries(this.ephemerisTargets)) {
      target.visible = false;
      Object.assign(this.ephemerisStatus.targets[name], { ok: false, error: null, lastJd: null, lastPhysicalPosition: null, lastTailDirection: null });
    }
    startup.phase = 'RETRY';
    this._startupUi();
    this._loadEphemerides();
  }

  _startupSnapshot() {
    const startup = this._startup;
    const describe = ({ state, kind, owner, activeMountId, reason, resource }) => ({
      state, ...(kind !== undefined ? { kind, activeMountId } : {}), owner, reason,
      resource: resource?.uuid ?? resource?.getHex?.() ?? resource?.kind ?? null
    });
    return {
      activeMountId: startup.activeMountId, active: this._startupCurrent(startup), start: startup.start, deadline: startup.deadline,
      phase: startup.phase, slots: Object.fromEntries(Object.entries(startup.slots).map(([name, slot]) => [name, describe(slot)])),
      background: describe(startup.background), firstFrame: startup.firstFrame ? structuredClone(startup.firstFrame) : null
    };
  }

  _startupDispose() {
    const startup = this._startup;
    if (!startup || !startup.active) return;
    this._earthSurfaceController?.abort();
    for (const name of Object.keys(startup.slots)) this._startupFallback(startup, name, 'destroyed before load');
    this._startupBackground(startup, null, 'destroyed before load');
    startup.active = false;
    startup.phase = 'DISPOSED';
    startup.manifestAbort.abort();
    startup.scienceAbort.abort();
    clearTimeout(startup.timer);
    startup.resolveTextures();
    startup.retry?.removeEventListener('click', startup.onRetry);
    startup.node?.remove();
    if (startup.canvasStyle) {
      Object.assign(this.canvas.style, startup.canvasStyle);
      if (startup.canvasAria === null) this.canvas.removeAttribute('aria-hidden');
      else this.canvas.setAttribute('aria-hidden', startup.canvasAria);
    }
    if (this.container?.style && startup.containerPosition !== undefined) this.container.style.position = startup.containerPosition;
    for (const resource of this.disposables) if (resource?.isTexture) startup.released.add(resource);
  }

  // Async, best-effort upgrade path. Any failure (manifest, single file,
  // disposal mid-flight) leaves the procedural textures untouched: the scene
  // must never regress to an unlit or blank body because the network blinked.
  async _recoverEarthSurface(startup) {
    if (!this._startupCurrent(startup) || startup.phase !== 'FIRST_VISIBLE' ||
        this._earthSurfaceRecoveryOwner === startup) return;
    const override = this.options?.earthSurfaceTextureLoader;
    if (typeof override !== 'function' && typeof Image === 'undefined') return;

    const scene = this.scene;
    const slots = startup.slots;
    const getSlot = name => slots instanceof Map ? slots.get(name) : slots?.[name];
    const jobs = ['earth', 'earth_clouds'].flatMap(name => {
      const slot = getSlot(name);
      const target = this._resolveTextureTarget(name);
      const fallback = slot?.resource;
      if (slot?.state !== 'COMMITTED_FALLBACK' || slot.reason !== 'visual deadline' ||
          !(fallback instanceof THREE.Texture) || !target?.material ||
          target.slot !== (name === 'earth' ? 'map' : 'alphaMap') ||
          target.material[target.slot] !== fallback) return [];
      return [{ name, slot, material: target.material, key: target.slot, fallback }];
    });
    if (!jobs.length) return;

    this._earthSurfaceRecoveryOwner = startup;
    const controller = new AbortController();
    const { signal } = controller;
    this._earthSurfaceController = controller;
    const release = texture => this._startupRelease(texture, startup);
    const timer = setTimeout(() => controller.abort(), 12000);
    let onAbort;
    const aborted = new Promise(resolve => {
      onAbort = () => resolve();
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const current = job => {
      if (signal.aborted || !this._startupCurrent(startup) ||
          startup.phase !== 'FIRST_VISIBLE' || this.scene !== scene ||
          startup.slots !== slots || getSlot(job.name) !== job.slot ||
          job.slot.owner !== startup.activeMountId ||
          job.slot.state !== 'COMMITTED_FALLBACK' ||
          job.slot.reason !== 'visual deadline' ||
          job.slot.resource !== job.fallback) return false;
      const target = this._resolveTextureTarget(job.name);
      return target?.material === job.material && target.slot === job.key &&
        job.material[job.key] === job.fallback;
    };
    const load = url => {
      if (signal.aborted) return Promise.reject(new Error('Aborted'));
      if (typeof override === 'function') {
        return Promise.resolve().then(() => {
          if (signal.aborted) throw new Error('Aborted');
          return override.call(this.options, url, signal);
        });
      }
      return new Promise((resolve, reject) => {
        const image = new Image();
        let settled = false;
        const finish = error => {
          if (settled) return;
          settled = true;
          image.onload = null;
          image.onerror = null;
          signal.removeEventListener('abort', abort);
          if (error) {
            image.removeAttribute('src');
            reject(error);
          } else {
            try {
              resolve(new THREE.Texture(image));
            } catch (failure) {
              reject(failure);
            }
          }
        };
        const abort = () => finish(new Error('Aborted'));
        image.onload = () => finish();
        image.onerror = () => finish(new Error('Earth image failed'));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        else {
          try {
            image.src = url;
          } catch (error) {
            finish(error);
          }
        }
      });
    };

    try {
      const work = async () => {
        const manifest = await fetchTextureManifest(
          TEXTURE_MANIFEST_URL, this._startupFetch(controller)
        );
        if (signal.aborted || !this._startupCurrent(startup)) return;
        if (!manifest || typeof manifest !== 'object') return;
        await Promise.allSettled(jobs.map(async job => {
          let texture;
          try {
            if (!current(job)) return;
            const meta = manifest.textures[job.name];
            const asset = resolveTierAsset(meta, this.isMobile ? 'mobile' : 'desktop');
            const allowedFiles = {
                earth: ['2k_earth_daymap.jpg', '2k_earth_daymap-1k.jpg'],
                earth_clouds: ['2k_earth_clouds.jpg', '2k_earth_clouds-1k.jpg']
            }[job.name];
            if (!asset || !allowedFiles?.includes(asset.file)) return;
            const url = '/assets/solar/textures-v1/' + asset.file;
            if (asset.url !== url || !current(job)) return;
            texture = await load(asset.url);
            if (!(texture instanceof THREE.Texture)) {
                texture = null;
                return;
            }
            if (this.disposables.includes(texture) || jobs.some(captured => captured.fallback === texture)) {
                texture = null;
                return;
            }
            if (!current(job)) return;
            texture.colorSpace = job.key === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            texture.generateMipmaps = true;
            texture.minFilter = THREE.LinearMipmapLinearFilter;
            texture.needsUpdate = true;
            const aliased = job.key === 'map' && job.material.emissiveMap === job.fallback;
            this._track(texture);
            job.material[job.key] = texture;
            if (aliased) job.material.emissiveMap = texture;
            if (job.key === 'map') job.material.color?.set(0xffffff);
            job.material.needsUpdate = true;
            texture = null;
            release(job.fallback);
          } finally {
            if (texture instanceof THREE.Texture && texture !== job.fallback) release(texture);
          }
        }));
      };
      await Promise.race([work(), aborted]);
    } catch {
      // Keep the committed first-frame fallback.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (this._earthSurfaceController === controller) this._earthSurfaceController = null;
    }
  }

  async _loadPlanetaryTextures() {
    if (this._startup) {
      this._startupLoadTextures(this._startup);
      return this._startup.texturePromise;
    }
    const tier = this.isMobile ? 'mobile' : 'desktop';

    let manifest;
    try {
      manifest = await fetchTextureManifest(TEXTURE_MANIFEST_URL);
    } catch (error) {
      console.warn('[SolarTexture] manifest load failed, keeping procedural textures', error);
      return;
    }
    if (this.disposed) return;

    const loader = typeof this.options.textureLoaderFactory === 'function'
      ? this.options.textureLoaderFactory()
      : new THREE.TextureLoader();

    const jobs = [];
    for (const [name, meta] of Object.entries(manifest.textures)) {
      const target = this._resolveTextureTarget(name);
      if (!target) continue;
      const asset = resolveTierAsset(meta, tier);
      if (!asset) continue;
      jobs.push(this._swapPlanetTexture(loader, name, asset, target));
    }

    await Promise.all(jobs);
  }

  // Maps a manifest key onto the live material slot it feeds. Unknown keys and
  // bodies that were not built (mobile drops, missing ring) resolve to null.
  _resolveTextureTarget(name) {
    if (name === 'earth_clouds') {
      return this.earthCloudMesh ? { material: this.earthCloudMesh.material, slot: 'alphaMap' } : null;
    }
    if (name === 'saturn_ring') {
      return this.saturnRing ? { material: this.saturnRing.material, slot: 'map' } : null;
    }
    const mesh = name === 'moon' ? this.moon : this.ephemerisTargets?.[name];
    return mesh?.material ? { material: mesh.material, slot: 'map' } : null;
  }

  // Resolves (never rejects) so one broken file cannot cancel the others.
  _swapPlanetTexture(loader, name, asset, target) {
    const startup = this._startup;
    return new Promise((resolve) => {
      if (startup) startup.slots[name].finish = resolve;
      const success = (texture) => {
        if (startup && (!this._startupCurrent(startup) || this._startupExpire(startup)
          || startup.scene !== this.scene || startup.slots[name].state !== 'PENDING' || this._resolveTextureTarget(name)?.material !== target.material)) {
          if (startup.slots[name].resource !== texture) this._startupRelease(texture, startup);
          this._startupFallback(startup, name, 'stale texture target');
          resolve(false);
          return;
        }
        if (this.disposed) {
          texture.dispose();
          resolve(false);
          return;
        }

        // Albedo maps follow the manifest's declared colour space; anything
        // bound to a data slot (cloud alpha) must stay unconverted or gamma
        // decoding would distort its linear opacity ramp.
        texture.colorSpace = target.slot === 'alphaMap' ? THREE.NoColorSpace : threeColorSpace(asset.colorSpace);
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;

        const material = target.material;
        const previous = material[target.slot];
        material[target.slot] = texture;
        if (target.slot === 'map' && previous && material.emissiveMap === previous) material.emissiveMap = texture;
        // The procedural stand-in was tinted by the planet's base colour; a
        // real albedo map must not be multiplied by it a second time.
        if (target.slot === 'map' && material.color) material.color.setRGB(1, 1, 1);
        material.needsUpdate = true;

        // Release the procedural texture so the two never co-reside in VRAM.
        if (previous && previous.isTexture) {
          if (startup) this._startupRelease(previous, startup);
          else {
            previous.dispose();
            const index = this.disposables.indexOf(previous);
            if (index !== -1) this.disposables.splice(index, 1);
          }
        }
        if (!startup || !this.disposables.includes(texture)) this._track(texture);
        if (startup) this._startupSettleSlot(startup, name, 'SUCCESS', null, texture);
        resolve(true);
      };
      const failure = (error) => {
        if (startup) {
          this._startupExpire(startup);
          this._startupFallback(startup, name, `texture failure: ${error?.message || error}`);
        }
        console.warn(`[SolarTexture] ${name} texture failed, keeping procedural fallback`, error);
        resolve(false);
      };
      try {
        const pending = loader.load(asset.url, success, undefined, failure);
        if (startup && pending?.isTexture) {
          const slot = startup.slots[name];
          if (slot.state === 'PENDING' && this._startupCurrent(startup)) {
            slot.pending = pending;
            if (!this.disposables.includes(pending)) this._track(pending);
          } else if (slot.resource !== pending) this._startupRelease(pending, startup);
        }
      }
      catch (error) { failure(error); }
    });
  }

  async _loadEphemerides() {
    const startup = this._startup;
    const controller = startup?.scienceAbort;
    this.ephemerisStatus.status = 'loading';
    try {
      const loaded = await loadPrecisionEphemerides(controller ? this._startupFetch(controller) : undefined);
      if (this.disposed || (startup && (!this._startupCurrent(startup) || controller !== startup.scienceAbort))) { loaded.dispose(); return; }
      this.ephemerides = loaded;
      this.ephemerisStatus.error = null;
      if (this.disposed) return;
      this._initializeDustTail(this.ephemerides);
    } catch (error) {
      if (this.disposed || (startup && (!this._startupCurrent(startup) || controller !== startup.scienceAbort))) return;
      this.ephemerides = null;
      this.ephemerisStatus.status = 'error';
      this.ephemerisStatus.error = error instanceof Error ? error.message : String(error);
      for (const [name, target] of Object.entries(this.ephemerisTargets)) {
        target.visible = false;
        Object.assign(this.ephemerisStatus.targets[name], { ok: false, error: this.ephemerisStatus.error, lastJd: null, lastPhysicalPosition: null, lastTailDirection: null });
      }
      this._startupUi();
    }
  }

  _buildTimeControls() {
    this.timeControls = new TimeControls(this.container, (rate) => {
      this.ephemerisStatus.playbackReason = null;
      this._acceleratedWaitSince = null;
      this.realTimeClock.setRate(rate);
      if (rate === 1) this.dustTailManager?.notifyTimeDiscontinuity();
      this._advanceBodies(0);
    });
    this.timeControls.update(this.timeSample, this.ephemerisStatus);
  }

  _requestEphemerisEpoch(jd) {
    const provider = this.ephemerides;
    const key = provider.getEpochKey(jd);
    if (this._pendingEpoch?.key === key) return;
    const requestId = ++this._epochRequestId;
    const rate = this.realTimeClock.rate;
    this._pendingEpoch = { key, requestId };
    const lookahead = this._lookahead;
    const promise = lookahead?.provider === provider && lookahead.key === key && lookahead.pending
      ? lookahead.promise : provider.ensureEpoch(jd);
    promise.then(() => {
      if (this.disposed || provider !== this.ephemerides || requestId !== this._epochRequestId) return;
      const current = this.realTimeClock.sample();
      if (rate > 1 && (current.rate !== rate || provider.getEpochKey(current.jdTdb) !== key)) return;
      this._pendingEpoch = null;
      this.ephemerisStatus.error = null;
    }).catch((error) => {
      if (this.disposed || provider !== this.ephemerides || requestId !== this._epochRequestId) return;
      if (rate > 1) {
        const current = this.realTimeClock.sample();
        if (current.rate !== rate || provider.getEpochKey(current.jdTdb) !== key) return;
        this._returnToRealtime(`加速已停止 / current epoch failed: ${error.message || error}`);
        this._advanceBodies(0);
        return;
      }
      this.ephemerisStatus.status = 'error';
      this.ephemerisStatus.error = error instanceof Error ? error.message : String(error);
    });
  }

  _returnToRealtime(reason) {
    this.realTimeClock.setRate(1);
    ++this._epochRequestId;
    this._pendingEpoch = null;
    this._acceleratedWaitSince = null;
    this.ephemerisStatus.error = null;
    this.ephemerisStatus.playbackReason = `${reason} · 已回到现实 1×`;
    this.dustTailManager?.notifyTimeDiscontinuity();
  }

  _prefetchEphemerisEpoch(sample) {
    const provider = this.ephemerides;
    if (sample.rate === 1 || !provider?.range || !provider.getEpochKey || !provider.ensureEpoch || this._lookahead?.pending) return;
    const jd = Math.min(provider.range[1], sample.jdTdb + Math.min(60, sample.rate * 2 / 86400));
    const key = provider.getEpochKey(jd);
    if (key === provider.getEpochKey(sample.jdTdb) || key === this._pendingEpoch?.key || (this._lookahead?.provider === provider && this._lookahead.key === key) || provider.isEpochReady(jd)) return;
    const lookahead = { provider, key, pending: true, promise: null };
    this._lookahead = lookahead;
    try { lookahead.promise = Promise.resolve(provider.ensureEpoch(jd)); }
    catch (error) { lookahead.promise = Promise.reject(error); }
    const settled = () => {
      if (!this.disposed && this._lookahead === lookahead) lookahead.pending = false;
    };
    lookahead.promise.then(settled, settled);
  }

  // Single wiring point for the Finson–Probstein dust tail. Only runs after a
  // successful async ephemeris load, guarded against disposal and double init.
  _initializeDustTail(loaded) {
    if (this.disposed || this.dustTailManager || !loaded?.providers?.halley || !loaded?.range) return;
    try {
      this.dustTailRenderer = new DustTailRenderer({ scene: this.scene, physicalToDisplay });
      this.dustTailManager = new DustTailManager({
        halleyProvider: loaded.providers.halley,
        renderer: this.dustTailRenderer,
        workerFactory: this.options.workerFactory || null,
        range: loaded.providers.halley.range
      });
    } catch (err) {
      this.dustTailRenderer?.dispose?.();
      this.dustTailManager?.dispose?.();
      this.dustTailRenderer = null;
      this.dustTailManager = null;
    }
  }

  // ---------------------------------------------------------------- setup

  _detectMobile() {
    if (typeof window.matchMedia === 'function') {
      return (this._mobileMedia || window.matchMedia(MOBILE_QUERY)).matches;
    }
    return window.innerWidth <= 720;
  }

  _viewportInit() {
    if (typeof this.container.getAttribute !== 'function'
      || typeof this.container.style?.getPropertyValue !== 'function') {
      this.isMobile = this._detectMobile();
      return;
    }
    const style = this.container.style;
    this._viewportOwned = {
      attribute: this.container.getAttribute('data-solar-mobile-landscape'),
      properties: new Map([
        '--solar-viewport-width', '--solar-viewport-height',
        '--solar-viewport-left', '--solar-viewport-top'
      ].map((name) => [name, {
        value: style.getPropertyValue(name), priority: style.getPropertyPriority(name)
      }]))
    };
    if (typeof window.matchMedia === 'function') {
      this._mobileMedia = window.matchMedia(MOBILE_QUERY);
      this._mobileLandscapeMedia = window.matchMedia('(orientation: landscape) and (max-height: 500px) and (pointer: coarse) and (hover: none)');
    }
    this._viewportVisual = window.visualViewport;
    this._viewportOnChange = () => this.resize();
    [this._mobileMedia, this._mobileLandscapeMedia].filter(Boolean).forEach((media) => {
      if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', this._viewportOnChange);
      } else {
        media.addListener?.(this._viewportOnChange);
      }
    });
    this._viewportVisual?.addEventListener('resize', this._viewportOnChange);
    this._viewportVisual?.addEventListener('scroll', this._viewportOnChange);
    this._viewportSync();
  }

  _viewportSync() {
    this.isMobile = this._detectMobile();
    const landscape = Boolean(this.isMobile && this._mobileLandscapeMedia?.matches);
    this.container.setAttribute('data-solar-mobile-landscape', String(landscape));
    if (!landscape) {
      this._viewportRestore();
      return;
    }
    const available = this._viewportVisual;
    const viewport = Number.isFinite(available?.width) && available.width > 0
      && Number.isFinite(available?.height) && available.height > 0 ? available : null;
    const values = {
      '--solar-viewport-width': viewport?.width ?? window.innerWidth,
      '--solar-viewport-height': viewport?.height ?? window.innerHeight,
      '--solar-viewport-left': Number.isFinite(viewport?.offsetLeft) ? viewport.offsetLeft : 0,
      '--solar-viewport-top': Number.isFinite(viewport?.offsetTop) ? viewport.offsetTop : 0
    };
    for (const [name, value] of Object.entries(values)) {
      this.container.style.setProperty(name, `${value}px`);
    }
  }

  _viewportRestore() {
    for (const [name, previous] of this._viewportOwned.properties) {
      if (previous.value) {
        this.container.style.setProperty(name, previous.value, previous.priority);
      } else {
        this.container.style.removeProperty(name);
      }
    }
  }

  _viewportDispose() {
    if (!this._viewportOwned) return;
    [this._mobileMedia, this._mobileLandscapeMedia].filter(Boolean).forEach((media) => {
      if (typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', this._viewportOnChange);
      } else {
        media.removeListener?.(this._viewportOnChange);
      }
    });
    this._viewportVisual?.removeEventListener('resize', this._viewportOnChange);
    this._viewportVisual?.removeEventListener('scroll', this._viewportOnChange);
    this._viewportRestore();
    if (this._viewportOwned.attribute === null) {
      this.container.removeAttribute('data-solar-mobile-landscape');
    } else {
      this.container.setAttribute('data-solar-mobile-landscape', this._viewportOwned.attribute);
    }
    this._viewportOwned = null;
    this._mobileMedia = null;
    this._mobileLandscapeMedia = null;
    this._viewportVisual = null;
    this._viewportOnChange = null;
  }

  _buildRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile,
      alpha: false
    });

    const cap = this.isMobile ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));

    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.container.appendChild(this.canvas);
  }

  // If WebGL is missing we still leave a readable placeholder instead of a blank panel.
  _failSoft(err) {
    this.debug.solarSystemError = (err && err.message) ? err.message : String(err);

    const note = document.createElement('div');
    note.className = 'solar-system-fallback';
    note.style.padding = '16px';
    note.style.font = '13px/1.5 system-ui, sans-serif';
    note.style.opacity = '0.75';
    note.textContent = 'Solar system view unavailable (WebGL not supported).';

    this.fallbackNode = note;
    this.container.appendChild(note);
  }

  _buildScene() {
    const { width, height } = this._measure();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x05060d);
    this._startupLoadBackground();

    this.camera = new THREE.PerspectiveCamera(HOME_FOV, width / height, 0.1, 500);
    this.camera.position.set(0, 26, 48);
    this.cameraTarget = new THREE.Vector3(0, 0, 0);
    this.camera.lookAt(this.cameraTarget);

    // Home pose: immutable clones so tween math can never mutate them.
    this.baseCameraPosition = this.camera.position.clone();
    this.homeCameraPosition = this._fitHomeCamera(width, height);
    this.homeCameraTarget = this.cameraTarget.clone();
    this._snapToHome();

    // Point light lives inside the sun so planets get real directional shading.
    this.sunLight = new THREE.PointLight(0xffffff, 2.2, 0, 0);
    this.scene.add(this.sunLight);

    // Weak ambient so the dark side is not pure black.
    this.ambientLight = new THREE.AmbientLight(0x708090, 0.42);
    this.fillLight = new THREE.DirectionalLight(0x4a5878, 0.28);
    this.fillLight.position.set(10, 30, 20);
    this.scene.add(this.ambientLight, this.fillLight);
    this._track(this.ambientLight, this.fillLight);

    this.renderer.setSize(width, height, false);
  }

  _measure() {
    const rect = this.container.getBoundingClientRect();
    // CSS owns the content box, including fractional mobile 16:9 heights.
    // WebGLRenderer rounds only the backing store after applying pixel ratio.
    const width = Math.max(1, rect.width || this.container.clientWidth || 640);
    const height = Math.max(1, rect.height || this.container.clientHeight || 360);
    return { width, height };
  }

  _fitHomeCamera(width, height) {
    const aspect = width / height;
    this.camera.fov = HOME_FOV;
    if (aspect < 1) { /* virtual landscape letterbox */ }
    const hfovHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * aspect);
    const baseDistance = this.baseCameraPosition.length();
    const maxOrbit = Math.max(TARGET_RADIUS, (62 + 2.8) * 1.08);
    const fitTargetRadius = maxOrbit;
    const requiredDist = Math.max(fitTargetRadius / Math.tan(hfovHalf), (fitTargetRadius * 0.88) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    const k = Math.max(1, requiredDist / baseDistance);
    return this.baseCameraPosition.clone().multiplyScalar(k);
  }

  _track(...items) {
    items.forEach((item) => this.disposables.push(item));
  }

  _buildSun() {
    const illustrativeRotationPeriodSeconds = 25.4 * 86400;
    const illustrativeSpin = (2 * Math.PI) / illustrativeRotationPeriodSeconds;
    const illustrativeSpinAtClockRate = () =>
      illustrativeSpin * (this.timeSample?.rate ?? this.realTimeClock?.sample().rate ?? 1);
    const geometry = new THREE.SphereGeometry(3.4, this.isMobile ? 20 : 40, this.isMobile ? 14 : 28);
    const material = createSunMaterial(this.isMobile);

    this.sun = new THREE.Mesh(geometry, material);
    this.sun.name = 'Sun';
    this.scene.add(this.sun);
    this._track(geometry, material);
    const glowCanvas = document.createElement('canvas'); glowCanvas.width = glowCanvas.height = 64;
    const gc = glowCanvas.getContext('2d'); const grad = gc.createRadialGradient(32, 32, 0, 32, 32, 32); grad.addColorStop(0, 'rgba(255,255,220,1)'); grad.addColorStop(1, 'rgba(255,150,20,0)'); gc.fillStyle = grad; gc.fillRect(0,0,64,64);
    const glowTex = new THREE.CanvasTexture(glowCanvas); const glowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffb020, opacity: 0.18, blending: THREE.AdditiveBlending, transparent: true, depthTest: true, depthWrite: false }); const glow = new THREE.Sprite(glowMat); glow.scale.set(9,9,1); this.sun.add(glow); this._track(glowTex, glowMat);

    this.bodies.push({
      name: 'Sun',
      mesh: this.sun,
      angle: 0,
      speed: 0,
      orbit: 0,
      get spin() {
        return illustrativeSpinAtClockRate();
      },
      parent: null
    });
  }

  _buildOrbitRing(radius) {
    const segments = this.isMobile ? 72 : 160;
    const points = [];

    for (let i = 0; i <= segments; i += 1) {
      const a = (i / segments) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(a) * radius, 0, -Math.sin(a) * radius));
    }

    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({
      color: radius > 45 ? 0x2a384e : radius > 30 ? 0x465674 : 0x5a6a8c,
      transparent: true,
      opacity: 0.28
    });

    const ring = new THREE.LineLoop(geometry, material);
    this.scene.add(ring);
    this._track(geometry, material);
  }

  _buildPlanets() {
    const list = PLANET_TABLE;

    list.forEach((spec, index) => {
      const segW = this.isMobile ? 16 : 48;
      const segH = this.isMobile ? 12 : 32;

      const geometry = new THREE.SphereGeometry(spec.radius, segW, segH);
      const texture = this._buildProceduralTexture(spec.name);
      const material = new THREE.MeshStandardMaterial({
        color: spec.color,
        map: texture,
        emissive: new THREE.Color(spec.legibilityEmissive, spec.legibilityEmissive, spec.legibilityEmissive),
        emissiveMap: spec.legibilityEmissive > 0 ? texture : null,
        roughness: spec.roughness,
        metalness: spec.metalness
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = spec.name;
      mesh.visible = false;
      this.ephemerisTargets[spec.name.toLowerCase()] = mesh;
      mesh.rotation.z = spec.tilt;
      this.scene.add(mesh);
      this._track(geometry, material);
      if (spec.name === 'Earth' || spec.name === 'Venus') this._buildAtmosphere(mesh, spec.name);

      if (spec.ring && (!this.isMobile || spec.name === 'Saturn')) {
        const ringGeometry = new THREE.RingGeometry(spec.ring[0], spec.ring[1], this.isMobile ? 48 : 96);
        // Radial strip textures need polar UVs, otherwise the ring renders as
        // straight cartesian bands instead of concentric gaps.
        remapRingToPolarUv(ringGeometry, spec.ring[0], spec.ring[1]);
        const ringMaterial = new THREE.MeshStandardMaterial({ map: this._generateRingTexture(spec.name), side: THREE.DoubleSide, roughness: 0.9, metalness: 0, transparent: true, opacity: spec.name === 'Jupiter' ? 0.12 : 0.8, depthWrite: false });
        const ring = new THREE.Mesh(ringGeometry, ringMaterial);
        ring.rotation.x = Math.PI / 2;
        mesh.add(ring);
        // Saturn's ring is the only one with a published CC-BY strip texture.
        if (spec.name === 'Saturn') this.saturnRing = ring;
        this._track(ringGeometry, ringMaterial);
      }

      if (hasGenericOrbitRing(spec.name)) this._buildOrbitRing(spec.orbit);

      const body = {
        name: spec.name,
        mesh,
        angle: (index / list.length) * Math.PI * 2,
        speed: spec.speed,
        orbit: spec.orbit,
        spin: 0.4,
        parent: null
      };

      this.bodies.push(body);

      if (spec.name === 'Mars') {
        this.marsBody = body;
      }

      if (spec.name === 'Earth') {
        this.earth = mesh;
        this.earthBody = body;
        const cg = new THREE.SphereGeometry(spec.radius * 1.018, segW, segH);
        const ct = this._buildProceduralTexture('EarthClouds');
        // Cloud shell is pure white lit geometry masked by an alpha map: the
        // grey-scale cloud texture drives opacity only, never albedo.
        const cm = new THREE.MeshStandardMaterial({ color: 0xffffff, alphaMap: ct, transparent: true, opacity: 0.85, roughness: 0.95, metalness: 0, depthWrite: false });
        this.earthCloudMesh = new THREE.Mesh(cg, cm);
        mesh.add(this.earthCloudMesh);
        this._track(cg, cm);
      }
    });
    this._buildHalleyComet();
    this.ephemerisTargets.halley = this.halley.group;
    this._buildAsteroidBelt();
  }

  _generateRingTexture(type = 'Saturn', options = {}) { const canvas = document.createElement('canvas'); canvas.width = options.width || (type === 'Saturn' ? 512 : 128); canvas.height = 1; const ctx = canvas.getContext('2d'); const colors = options.colors || (type === 'Uranus' ? ['rgba(190,230,245,.02)','rgba(190,230,245,.75)'] : type === 'Jupiter' ? ['rgba(110,95,80,0)','rgba(110,95,80,.12)','rgba(110,95,80,0)'] : ['rgba(90,70,45,.45)','rgba(210,195,160,.8)','rgba(40,35,30,.2)']); const g = ctx.createLinearGradient(0,0,canvas.width,0); colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c)); ctx.fillStyle=g; ctx.fillRect(0,0,canvas.width,1); const tex = new THREE.CanvasTexture(canvas); this._track(tex); return tex; }
  _generateSaturnRingTexture() { return this._generateRingTexture('Saturn'); }
  _buildProceduralTexture(type) {
    const c=document.createElement('canvas'); c.width=this.isMobile?256:512; c.height=this.isMobile?128:256; const x=c.getContext('2d'); const w=c.width,h=c.height;
    const colors={Mercury:'#746e66',Venus:'#e2c286',Earth:'#0f2d5c',Mars:'#b54625',Jupiter:'#cca172',Saturn:'#dfcb9c',Uranus:'#52b5c5',Neptune:'#2452c2'};
    if(type==='EarthClouds'){ x.clearRect(0,0,w,h); for(let i=0;i<30;i++){x.fillStyle=`rgba(255,255,255,${0.15+(i%5)*0.12})`; x.beginPath(); x.ellipse((i*83)%w,(i*47)%h,18+(i%4)*9,4+(i%3)*3,0,0,Math.PI*2); x.fill();} }
    else { x.fillStyle=colors[type]||'#888'; x.fillRect(0,0,w,h); if(type==='Mercury'){for(let i=0;i<40;i++){const a=Math.random()*w,b=Math.random()*h,r=3+Math.random()*10;x.strokeStyle='#a29d95';x.beginPath();x.arc(a,b,r,0,7);x.stroke();x.fillStyle='#3c3832';x.beginPath();x.arc(a,b,r*.45,0,7);x.fill();}} if(type==='Earth'){x.fillStyle='#195e92';for(let i=0;i<20;i++){x.beginPath();x.ellipse((i*97)%w,(i*53)%h,25,12,0,0,7);x.fillStyle=i%2?'#2d6232':'#7a6e45';x.fill();}x.fillStyle='#f2f7fc';x.fillRect(0,0,w,9);x.fillRect(0,h-9,w,9);} if(type==='Jupiter'){for(let y=0;y<h;y+=18){x.fillStyle=y%36?'#e3c39a':'#765846';x.fillRect(0,y,w,12);}x.fillStyle='#a83618';x.beginPath();x.ellipse(w*.68,h*.64,35,18,0,0,7);x.fill();} if(type==='Mars'){x.fillStyle='#592314';x.fillRect(w*.2,h*.35,w*.2,h*.2);x.fillStyle='#fff';x.fillRect(0,0,w,8);x.fillRect(0,h-8,w,8);} if(type==='Neptune'){x.fillStyle='#0d2358';x.beginPath();x.ellipse(w*.62,h*.65,28,14,0,0,7);x.fill();}}
    const t=new THREE.CanvasTexture(c); this._track(t); return t;
  }
  _buildAtmosphere(planetMesh, type) {
    const isEarth = String(type).toLowerCase() === 'earth';
    if (this.isMobile && !isEarth) return null;
    const g = new THREE.SphereGeometry(
      planetMesh.geometry.parameters.radius * 1.045, 16, 12
    );
    const m = new THREE.ShaderMaterial({
      name: `PlanetAtmosphere${type}`,
      uniforms: {
        uTint: { value: new THREE.Color(isEarth ? 0x579bff : 0xffd6a3) },
        uSunWorld: { value: this.sunLight.position }
      },
      vertexShader: `
        uniform vec3 uSunWorld;
        varying vec3 vViewPos, vNormal, vSunRay;
        void main() {
          vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = viewPos.xyz;
          vNormal = normalMatrix * normal;
          vSunRay = (viewMatrix * vec4(uSunWorld, 1.0)).xyz - viewPos.xyz;
          gl_Position = projectionMatrix * viewPos;
        }`,
      fragmentShader: `
        uniform vec3 uTint;
        varying vec3 vViewPos, vNormal, vSunRay;
        void main() {
          vec3 N = normalize(vNormal), V = normalize(-vViewPos);
          vec3 L = normalize(vSunRay);
          float rim = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 3.0);
          float daylight = smoothstep(-0.2, 0.35, dot(N, L));
          float alpha = 0.22 * rim * mix(0.04, 1.0, daylight);
          gl_FragColor = vec4(uTint * 0.65, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide, blending: THREE.AdditiveBlending,
      transparent: true, depthTest: true, depthWrite: false
    });
    const shell = new THREE.Mesh(g, m);
    shell.name = `PlanetAtmosphere${type}`;
    planetMesh.add(shell);
    this._track(g, m);
    return shell;
  }

  _buildHalleyComet() {
    const nucleusGeometry = new THREE.SphereGeometry(1, 16, 12);
    const nucleusPositions = nucleusGeometry.attributes.position;
    const vertex = new THREE.Vector3();
    for (let index = 0; index < nucleusPositions.count; index += 1) {
      vertex.fromBufferAttribute(nucleusPositions, index);
      const irregularity = .96 + .02 * Math.sin(7 * vertex.x + 3 * vertex.y) * Math.cos(5 * vertex.z - 2 * vertex.x) + .015 * Math.sin(11 * vertex.y + 4 * vertex.z);
      vertex.multiplyScalar(irregularity);
      nucleusPositions.setXYZ(index, vertex.x, vertex.y, vertex.z);
    }
    nucleusGeometry.computeBoundingBox();
    const nucleusCenter = nucleusGeometry.boundingBox.getCenter(new THREE.Vector3());
    const nucleusExtent = nucleusGeometry.boundingBox.getSize(new THREE.Vector3());
    nucleusGeometry.translate(-nucleusCenter.x, -nucleusCenter.y, -nucleusCenter.z);
    const longestSemiAxis = .34999998;
    nucleusGeometry.scale(2 * longestSemiAxis / nucleusExtent.x, 2 * longestSemiAxis / (1.9 * nucleusExtent.y), 2 * longestSemiAxis / (1.9 * nucleusExtent.z));
    nucleusGeometry.computeVertexNormals();
    const nucleus = new THREE.Mesh(nucleusGeometry, new THREE.MeshStandardMaterial({ color: 0x303238, roughness: 1, metalness: 0 }));
    this._track(nucleus.geometry, nucleus.material);

    // Compatibility reference for getP1RuntimeSnapshot's anti-solar axis.
    // It has no geometry/material; DustTailRenderer owns the only visible tail.
    const tail = new THREE.Object3D();
    tail.name = 'halley-anti-solar-reference';
    tail.visible = false;

    // A centered, circular coma: no directional elongation or offset.
    const flameCanvas = document.createElement('canvas');
    flameCanvas.width = flameCanvas.height = 64;
    const fc = flameCanvas.getContext('2d');
    const fg = fc.createRadialGradient(32, 32, 2, 32, 32, 32);
    fg.addColorStop(0, 'rgba(255,255,240,.95)');
    fg.addColorStop(.35, 'rgba(120,220,255,.65)');
    fg.addColorStop(1, 'rgba(80,160,255,0)');
    fc.fillStyle = fg;
    fc.fillRect(0, 0, 64, 64);
    const flameTex = new THREE.CanvasTexture(flameCanvas);
    const flameMat = new THREE.SpriteMaterial({ map: flameTex, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    const flame = new THREE.Sprite(flameMat);
    this._track(flameTex, flameMat);

    const group = new THREE.Group();
    group.add(nucleus, tail, flame);
    group.visible = false;
    flame.renderOrder = 1;
    group.renderOrder = 1;
    this.scene.add(group);
    this.halley = { group, nucleus, tail, flame };
  }

  _buildAsteroidBelt() { const count=this.isMobile?500:1200; const geo=new THREE.DodecahedronGeometry(.15,0); const mat=new THREE.MeshStandardMaterial({color:0x887766,roughness:1}); const mesh=new THREE.InstancedMesh(geo,mat,count); const m=new THREE.Matrix4(); this.asteroidData=Array.from({length:count},()=>({r:27.5+Math.random()*4.3,angle:Math.random()*Math.PI*2,y:(Math.random()*2-1)*.35,spin:Math.random(),scale:0.7+Math.random()*0.8})); this.asteroidData.forEach((a,i)=>{m.makeRotationFromEuler(new THREE.Euler(Math.random(),Math.random(),Math.random())); m.scale(new THREE.Vector3(a.scale,a.scale,a.scale)); m.setPosition(a.r*Math.cos(a.angle),a.y,-a.r*Math.sin(a.angle)); mesh.setMatrixAt(i,m);}); this.scene.add(mesh); this.asteroidBelt=mesh; this._track(geo,mat); }

  _buildMoon() {
    if (!this.earthBody) {
      return;
    }

    const geometry = new THREE.SphereGeometry(0.36, this.isMobile ? 14 : 24, this.isMobile ? 10 : 18);
    const material = new THREE.MeshStandardMaterial({
      color: 0xcfcfcf,
      roughness: 0.95,
      metalness: 0.0
    });

    this.moon = new THREE.Mesh(geometry, material);
    this.moon.name = 'Moon';
    this.moon.visible = false;
    this.ephemerisTargets.moon = this.moon;
    this.scene.add(this.moon);
    this._track(geometry, material);

    // parent set to the Earth body: its orbit is measured from Earth's position.
    this.moonBody = {
      name: 'Moon',
      mesh: this.moon,
      angle: 1.2,
      speed: 3.2,
      orbit: 9.0,
      spin: 0.3,
      parent: this.earthBody,
      xFactor: 0.25,
      yFactor: 1.1
    };

    this.bodies.push(this.moonBody);
  }

  // Transparent buttons overlay the canvas and are repositioned each frame,
  // giving Sun / Earth / Moon native Tab focus and Enter/Space activation.
  _buildHitButtons() {
    if (getComputedStyle(this.container).position === 'static') {
      this.container.style.position = 'relative';
    }

    const targets = [
      { mesh: this.sun, name: 'Sun', ariaLabel: '太阳（前往登录）' },
      { mesh: this.earth, name: 'Earth', ariaLabel: '地球（进入三维地球）' },
      { mesh: this.moon, name: 'Moon', ariaLabel: '月球（进入总览）' }
    ];

    targets.forEach((target) => {
      if (!target.mesh) {
        return;
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'solar-system-hit';
      button.setAttribute('aria-label', target.ariaLabel);
      button.style.position = 'absolute';
      button.style.padding = '0';
      button.style.margin = '0';
      button.style.border = '0';
      button.style.background = 'transparent';
      button.style.cursor = 'pointer';
      button.style.transform = 'translate(-50%, -50%)';

      const onActivate = () => this._activate(target.name);
      button.addEventListener('click', onActivate);

      this.container.appendChild(button);
      this.hitButtons.push({ el: button, mesh: target.mesh, onActivate });
    });
  }

  _bindEvents() {
    this._onResize = () => this.resize();
    this._onPointerDown = (event) => {
      if (event.button !== 0) return;
      this._resetResumeTimer(); this.orbitState.isDragging = true; this.orbitState.motionState = 'dragging'; this.orbitState.dragMoved = false;
      this.orbitState.pointerStart.set(event.clientX, event.clientY);
    };
    this._onPointerMove = (event) => {
      if (this.orbitState.isDragging) {
        const dx = event.clientX - this.orbitState.pointerStart.x; const dy = event.clientY - this.orbitState.pointerStart.y;
        if (Math.hypot(dx, dy) > 4) { this.orbitState.dragMoved = true; event.preventDefault(); this.orbitState.spherical.theta -= dx * 0.008; this.orbitState.spherical.phi = THREE.MathUtils.clamp(this.orbitState.spherical.phi + dy * 0.008, 0.15, Math.PI / 2 - 0.08); this.orbitState.pointerStart.set(event.clientX, event.clientY); }
        return;
      }
      this._updateHover(event);
    };
    this._onPointerUp = (event) => { if (this.orbitState.isDragging && !this.orbitState.dragMoved) this._pickAt(event); this.orbitState.isDragging = false; if (this.orbitState.dragMoved) this._startResumeTimer(); else this.orbitState.motionState='running'; };
    this._onPointerLeave = () => { this.orbitState.isDragging = false; };
    this._onWheel = (event) => { event.preventDefault(); this._resetResumeTimer(); this._interruptTween(); this.orbitState.spherical.radius = THREE.MathUtils.clamp(this.orbitState.spherical.radius + event.deltaY * 0.08, 25, 140); };

    window.addEventListener('resize', this._onResize);
    // Returning to a visible tab restarts rAF; make sure a moon button detached
    // before the pause is back in the hit-test tree.
    this._onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const moonEntry = this.hitButtons.find((entry) => entry.mesh === this.moon);
        this._ensureMoonAttached(moonEntry);
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointerleave', this._onPointerLeave);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    this._boundTouchStart = (e) => this._onTouchStart(e);
    this._boundTouchMove = (e) => this._onTouchMove(e);
    this._boundTouchEnd = (e) => this._onTouchEnd(e);
    this.canvas.addEventListener('touchstart', this._boundTouchStart, { passive: false });
    this.canvas.addEventListener('touchmove', this._boundTouchMove, { passive: false });
    this.canvas.addEventListener('touchend', this._boundTouchEnd, { passive: false });

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
  }

  _interruptTween() { if (this.cameraTween) { this.cameraTween = null; this.cameraAtHome = false; } if (this.camera) this.orbitState.spherical.setFromVector3(this.camera.position.clone().sub(this.cameraTarget)); }
  _updateHover(event) { const rect = this.canvas.getBoundingClientRect(); this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1); this.raycaster.setFromCamera(this.pointer, this.camera); const hit = this.raycaster.intersectObjects([this.sun, this.earth, this.moon].filter(Boolean), false)[0]; this.hitButtons.forEach((e) => { const active = hit && hit.object === e.mesh; if (e.mesh.material.emissive) e.mesh.material.emissive.setScalar(active ? 0.35 : 0); else e.mesh.scale.setScalar(active ? 1.06 : 1); }); }
  _onTouchStart(event) { if (event.touches.length === 2) { this._interruptTween(); this._touchState = { start: Date.now(), count: 2, dist: this._touchDistance(event.touches), x: 0, y: 0, moved: false }; } else if (event.touches.length === 1) { const t = event.touches[0]; this._touchState = { start: Date.now(), count: 1, x: t.clientX, y: t.clientY, moved: false }; } }
  _onTouchMove(event) { if (!this._touchState || !event.touches.length) return; if (event.touches.length !== this._touchState.count) { const t = event.touches[0]; this._touchState.count = event.touches.length; this._touchState.x = t.clientX; this._touchState.y = t.clientY; this._touchState.moved = true; if (event.touches.length === 2) this._touchState.dist = this._touchDistance(event.touches); return; } if (event.touches.length === 2) { event.preventDefault(); const d = this._touchDistance(event.touches); this.orbitState.spherical.radius = THREE.MathUtils.clamp(this.orbitState.spherical.radius - (d - this._touchState.dist) * 0.08, 25, 140); this._touchState.dist = d; return; } const t = event.touches[0]; const dx = t.clientX - this._touchState.x; const dy = t.clientY - this._touchState.y; if (Math.hypot(dx, dy) > 6) { event.preventDefault(); this._interruptTween(); this.orbitState.spherical.theta -= dx * 0.008; this.orbitState.spherical.phi = THREE.MathUtils.clamp(this.orbitState.spherical.phi + dy * 0.008, 0.15, Math.PI / 2 - 0.08); this._touchState.x = t.clientX; this._touchState.y = t.clientY; this._touchState.moved = true; } }
  _onTouchEnd(event) { if (this._touchState && !this._touchState.moved && Date.now() - this._touchState.start < 250 && event.changedTouches[0]) this._pickAt(event.changedTouches[0]); this._touchState = null; }
  _startResumeTimer() { clearTimeout(this.orbitState.resumeTimerId); this.orbitState.motionState='paused'; this.orbitState.pauseStartTime=Date.now(); this.orbitState.resumeTimerId=setTimeout(()=>{this.orbitState.motionState='running';this.orbitState.resumeTimerId=null;},this.orbitState.resumeDelayMs); }
  _resetResumeTimer() { if (this.orbitState.motionState==='paused') this._startResumeTimer(); }
  _touchDistance(t) { return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY); }

  // -------------------------------------------------------------- picking

  _pickAt(event) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);

    const pickable = [this.sun, this.earth, this.moon].filter(Boolean);
    const hits = this.raycaster.intersectObjects(pickable, false);

    if (hits.length > 0) {
      this._activate(hits[0].object.name);
    }
  }

  _activate(name) {
    if (name === 'Sun' && typeof this.options.onSunClick === 'function') {
      this.options.onSunClick();
      return;
    }

    if (name === 'Moon' && typeof this.options.onMoonClick === 'function') {
      this.options.onMoonClick();
      return;
    }

    if (name === 'Earth') {
      if (typeof this.options.onEarthClick === 'function') {
        this.options.onEarthClick();
      }
    }
  }

  // ----------------------------------------------------------- animation

  _tick() {
    if (!this.running || this.disposed) {
      return;
    }

    const dt = Math.min(0.05, this.clock.getDelta());

    const shouldAdvance = !this.orbitState.isDragging && this.orbitState.motionState !== 'paused';
    const entryUtcMs = Date.now();
    this._advanceBodies(shouldAdvance ? dt : 0);
    const startupFrame = this._startupCaptureFrame(entryUtcMs);
    this.dustTailManager?.tick(this.simulationTime, {
      paused: false,
      epochReady: Boolean(this.ephemerides?.isEpochReady(this.simulationTime)),
      bodyValid: this.ephemerisStatus.status === 'ready' && this.ephemerisStatus.targets.halley.ok
    });
    this.debug.solarOrbitMotionState = this.orbitState.motionState;
    this.debug.solarOrbitResumeRemainingMs = this.orbitState.motionState === 'paused' ? Math.max(0, this.orbitState.resumeDelayMs - (Date.now() - this.orbitState.pauseStartTime)) : 0;
    if (!this.cameraTween) { this.camera.position.setFromSpherical(this.orbitState.spherical).add(this.cameraTarget); this.camera.lookAt(this.cameraTarget); }
    this._syncHitButtons();
    if (this._startup?.phase !== 'FIRST_VISIBLE') this._startupGate();

    this.dustTailRenderer?.prepareFrame(this.camera, this.renderer);
    try {
      this.renderer.render(this.scene, this.camera);
      this._startupPublish(startupFrame);
    } catch (error) {
      if (!this._startup?.canvasStyle || this._startup.phase === 'FIRST_VISIBLE') throw error;
      if (this._startup.label && this._startup.phase !== 'FIRST_VISIBLE') this._startup.label.textContent = `LOADING · 渲染失败：${error.message || error}`;
    }

    if (this.running && !this.disposed) this.frameId = requestAnimationFrame(this._tick);
  }

  // All ephemeris targets share one clock; body spins advance independently.
  _advanceBodies(dt) {
    this.timeSample = this.realTimeClock.sample();
    if (this.timeSample.rate > 1 && this.ephemerides) {
      const jd = this.timeSample.jdTdb;
      const range = this.ephemerides.range;
      let reason = range && (jd < range[0] || jd > range[1]) ? '加速已停止 / out of range 星历范围' : null;
      if (!reason && !this.ephemerides.isEpochReady(jd)) {
        const now = this.realTimeClock.monotonicNow();
        this._acceleratedWaitSince ??= now;
        if (now - this._acceleratedWaitSince >= 3000) reason = '加速已停止 / loading timeout 加载超时';
      } else this._acceleratedWaitSince = null;
      if (reason) {
        this._returnToRealtime(reason);
        this.timeSample = this.realTimeClock.sample();
      }
    } else this._acceleratedWaitSince = null;
    this._requestedTimeSample = this.timeSample;
    this.simulationTime = this.timeSample.jdTdb;
    advanceOrbitalBodies(this.bodies, dt, this.earthCloudMesh);

    this.sunLight.position.copy(this.sun.position);
    if (this.asteroidBelt && this.asteroidData) { const m = new THREE.Matrix4(); this.asteroidData.forEach((a,i) => { a.angle += 0.18 * Math.pow(29.6 / a.r, 1.5) * dt; m.makeRotationY(a.spin * dt); m.setPosition(a.r * Math.cos(a.angle), a.y, -a.r * Math.sin(a.angle)); m.scale(new THREE.Vector3(a.scale, a.scale, a.scale)); this.asteroidBelt.setMatrixAt(i,m); }); this.asteroidBelt.instanceMatrix.needsUpdate = true; }
    const ready = this.ephemerides?.isEpochReady(this.simulationTime);
    if (this.ephemerides && !ready) {
      this.ephemerisStatus.status = this.ephemerisStatus.error ? 'error' : 'loading';
      this._requestEphemerisEpoch(this.simulationTime);
      if (this.timeSample.rate > 1 && this.ephemerisStatus.lastAppliedJd !== null) {
        this.timeSample = { ...this.timeSample, jdTdb: this.ephemerisStatus.lastAppliedJd, utcMs: this.ephemerisStatus.lastAppliedUtcMs };
        this.simulationTime = this.timeSample.jdTdb;
      }
    }
    if (ready) {
      ++this._epochRequestId;
      this._pendingEpoch = null;
      const previousJd = this.ephemerisStatus.lastAppliedJd;
      updateEphemerisTargets({
      simulationTime: this.simulationTime,
      providers: this.ephemerides.providers,
      targets: this.ephemerisTargets,
      statuses: this.ephemerisStatus.targets,
      applyPosition: (target, position, name) => {
        if (name === 'moon') {
          const [x, y, z] = position;
          target.position.copy(this.earth.position).add(new THREE.Vector3(x, z, -y).multiplyScalar(MOON_DISPLAY_UNITS_PER_AU));
          return;
        }
        const display = physicalToDisplay(position);
        target.position.copy(new THREE.Vector3(display.x, display.y, display.z));
      },
      applyTail: (_target, tail) => {
        const direction = new THREE.Vector3(tail.direction.x, tail.direction.y, tail.direction.z);
        this.halley.tail.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), direction);
        this.halley.flame.scale.setScalar(THREE.MathUtils.clamp(2.4 * (1.2 / tail.distanceAu), 1, 4.8));
      }
      });
      const valid = Object.keys(this.ephemerisTargets).every((name) => this.ephemerisStatus.targets[name].ok);
      this.ephemerisStatus.status = valid ? 'ready' : 'error';
      this.ephemerisStatus.error = valid ? null : 'invalid precision sample';
      if (valid) {
        this.ephemerisStatus.lastAppliedJd = this.simulationTime;
        this.ephemerisStatus.lastAppliedUtcMs = this.timeSample.utcMs;
        if (previousJd !== null && Math.abs(previousJd - this.simulationTime) > 1 / 24) this.dustTailManager?.notifyTimeDiscontinuity(this.simulationTime);
        this._prefetchEphemerisEpoch(this.timeSample);
      }
    }
    this.timeControls?.update(this.timeSample, this.ephemerisStatus);
  }

  getP1RuntimeSnapshot() {
    const world = (object) => object.getWorldPosition(new THREE.Vector3()).toArray();
    const origin = this.halley.tail.localToWorld(new THREE.Vector3(0, 0, 0));
    const positiveX = this.halley.tail.localToWorld(new THREE.Vector3(1, 0, 0));
    return {
      frameId: this.frameId,
      simulationTime: this.simulationTime,
      marsWorld: world(this.marsBody.mesh),
      halleyWorld: world(this.halley.group),
      marsPhysical: this.ephemerisStatus.targets.mars.lastPhysicalPosition?.slice() || null,
      halleyPhysical: this.ephemerisStatus.targets.halley.lastPhysicalPosition?.slice() || null,
      expectedTailWorldDirection: this.ephemerisStatus.targets.halley.lastTailDirection ? Object.values(this.ephemerisStatus.targets.halley.lastTailDirection) : null,
      tailWorldDirection: positiveX.sub(origin).normalize().toArray(),
    };
  }

  // Project each tracked mesh to screen space and park its hit button there.
  // The joint solver may detach the moon button on degenerate frames. Re-attach
  // must be idempotent and run from every resume path (render loop, resume(),
  // visibilitychange) — a rAF halt while detached must not leave it stranded.
  _ensureMoonAttached(entry) {
    if (entry && entry.mesh === this.moon && !entry.el.isConnected && !entry.__unsolvable) {
      (this.canvas.parentElement || document.body).appendChild(entry.el);
    }
  }

  _syncHitButtons() {
    if (this.disposed || !this.canvas || !this.hitButtons.length) {
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    const entries = this.hitButtons.map((entry) => {
      const world = entry.mesh.getWorldPosition(this._hitWorldScratch).clone();
      const ndc = world.clone().project(this.camera);
      return {
        entry,
        world,
        ndc,
        x: (ndc.x * 0.5 + 0.5) * rect.width,
        y: (-ndc.y * 0.5 + 0.5) * rect.height,
        offsetX: 0,
        offsetY: 0,
      };
    });

    // Clamp base projection points into the canvas so buttons stay clickable;
    // separation offsets then operate on already-valid bases.
    const half0 = 12;
    entries.forEach((row) => {
      row.x = Math.max(half0, Math.min(rect.width - half0, row.x));
      row.y = Math.max(half0, Math.min(rect.height - half0, row.y));
    });

    const sizes = new Map(entries.map(({ entry }) => [entry, 24]));
    const priorityRows = [this.sun, this.earth, this.moon]
      .map((mesh) => entries.find((item) => item.entry.mesh === mesh))
      .filter(Boolean);
    const earthSize = sizes.get(this.hitButtons.find((item) => item.mesh === this.earth)) || 24;
    const moonSize = sizes.get(this.hitButtons.find((item) => item.mesh === this.moon)) || 24;
    const earthMoonThreshold = Math.max((earthSize + moonSize) * 0.5 * 1.1, earthSize + moonSize * 0.5 + 2);

    // Joint hit-target solver: place the Earth/Moon button offsets so that all
    // box-center distances stay above PAIR_MIN (24px boxes + 0.6px float margin;
    // sun pairs use SUN_PAIR_MIN = MAX_OFF + PROBE_CLEAR so an offset box can
    // never land within PROBE_CLEAR of the sun's raw probe — no z-order appeal,
    // PAIR_MIN alone would only guarantee a 13.1px probe margin there) while
    // each button keeps covering its own mesh projection (|offset| <= MAX_OFF,
    // 0.5px inside the box edge). Box-vs-probe clearance (PROBE_CLEAR 13.5 =
    // half-box 12 + 1.5px inter-frame sampling jitter) keeps elementFromPoint
    // at another body's probe from hitting this button.
    const MAX_OFF = 11.5;
    const PROBE_CLEAR = 13.5;         // half-box 12 + 1.5px sampling jitter
    const PAIR_MIN = 24.6;            // earth/moon box-center separation
    const SUN_PAIR_MIN = MAX_OFF + PROBE_CLEAR; // 25.0: sun-pair probe margin
    const sunRow2 = priorityRows.find((row) => row.entry.mesh === this.sun);
    const earthRow = priorityRows.find((row) => row.entry.mesh === this.earth);
    const moonRow2 = priorityRows.find((row) => row.entry.mesh === this.moon);
    // SUN_PAIR_MIN derives from the sun button never being offset (z-order
    // stacking keeps it at offsetX/Y = 0). If a future pass offsets the sun
    // row, recompute SUN_PAIR_MIN with the sun's offset included.
    if (sunRow2 && earthRow && moonRow2 && sunRow2.offsetX === 0 && sunRow2.offsetY === 0) {
      const placementValid = (eoX, eoY, moX, moY) => {
        const eX = earthRow.x + eoX, eY = earthRow.y + eoY;
        const mX = moonRow2.x + moX, mY = moonRow2.y + moY;
        if (Math.hypot(eX - sunRow2.x, eY - sunRow2.y) < SUN_PAIR_MIN) return false;
        if (Math.hypot(mX - sunRow2.x, mY - sunRow2.y) < SUN_PAIR_MIN) return false;
        if (Math.hypot(mX - eX, mY - eY) < PAIR_MIN) return false;
        // Each box must also stay clear of the OTHER body's raw probe point,
        // otherwise elementFromPoint at that probe hits the wrong button.
        if (Math.hypot(eX - moonRow2.x, eY - moonRow2.y) < PROBE_CLEAR) return false;
        if (Math.hypot(mX - earthRow.x, mY - earthRow.y) < PROBE_CLEAR) return false;
        return true;
      };
      moonRow2.entry.__unsolvable = false;
      // Hysteresis: a still-valid placement persists unchanged (no frame-to-
      // frame snapping); the search only runs when the placement went invalid.
      if (!placementValid(earthRow.offsetX, earthRow.offsetY, moonRow2.offsetX, moonRow2.offsetY)) {
        // NOTE: no backoff here — the moon's angular motion changes the probe
        // geometry every frame, so a failed grid can succeed next frame. The
        // first-hit early exit keeps the common-frame cost near zero; only
        // truly unsolvable stretches pay the full ~4k-candidate sweep.
          // Frame-invariant grid: build+sort once, cache on the instance.
          if (!this.__placementGrid) {
            const dirs = [];
            for (let k = 0; k < 16; k += 1) {
              const a = (k / 16) * Math.PI * 2;
              dirs.push([Math.cos(a), Math.sin(a)]);
            }
            const radii = [0, 4, 8, MAX_OFF];
            const grid = [];
            for (const re of radii) {
              for (const de of dirs) {
                for (const rm of radii) {
                  for (const dm of dirs) {
                    grid.push({ eoX: de[0] * re, eoY: de[1] * re, moX: dm[0] * rm, moY: dm[1] * rm, cost: re * re + rm * rm });
                  }
                }
              }
            }
            grid.sort((a, b) => a.cost - b.cost);
            this.__placementGrid = grid;
          }
          let best = null;
          for (const c of this.__placementGrid) {
            if (placementValid(c.eoX, c.eoY, c.moX, c.moY)) {
              best = c;
              break;
            }
          }
        if (best) {
          earthRow.offsetX = best.eoX; earthRow.offsetY = best.eoY;
          moonRow2.offsetX = best.moX; moonRow2.offsetY = best.moY;
        } else {
          moonRow2.entry.__unsolvable = true;
          if (moonRow2.entry.el.isConnected) moonRow2.entry.el.remove();
        }
      }
    }


    entries.forEach(({ entry, ndc: projected, world, x, y, offsetX, offsetY }) => {

      const visible = projected.z < 1 && projected.x >= -1 && projected.x <= 1 && projected.y >= -1 && projected.y <= 1;

      const size = sizes.get(entry) || 24;
      entry.el.style.left = `${x + offsetX}px`;
      entry.el.style.top = `${y + offsetY}px`;
      entry.el.style.width = `${size}px`;
      entry.el.style.height = `${size}px`;
      // Priority stacking: the Sun (primary CTA) wins elementFromPoint when the
      // moon's tween-time overlap is unavoidable at degenerate viewports.
      entry.el.style.zIndex = entry.mesh === this.sun ? '30' : (entry.mesh === this.earth ? '20' : '10');
      // Moon crossing the Sun's button during camera tween: park the moon button
      // out of the hit-test tree for those frames so it cannot steal the Sun's
      // center/target probes. Re-appended as soon as the overlap clears.
      if (entry.mesh === this.moon && this.sun) {
        const sunEntry = entries.find((item) => item.entry.mesh === this.sun);
        if (sunEntry) {
          const gapToSun = Math.hypot((x + offsetX) - (sunEntry.x + sunEntry.offsetX), (y + offsetY) - (sunEntry.y + sunEntry.offsetY));
          if (gapToSun < size * 0.75) {
            if (entry.el.isConnected) entry.el.remove();
            return;
          }
        }
      }
      this._ensureMoonAttached(entry);
      entry.el.style.visibility = visible ? 'visible' : 'hidden';
    });
  }

  // -------------------------------------------------------------- public

  resetCamera() {
    if (this.disposed || !this.camera) {
      return this;
    }

    this._snapToHome();

    return this;
  }

  _snapToHome() {
    this.cameraTween = null;
    this.cameraAtHome = true;
    this.camera.position.copy(this.homeCameraPosition);
    this.cameraTarget.copy(this.homeCameraTarget);
    this.camera.lookAt(this.cameraTarget);
    this.orbitState.spherical.setFromVector3(this.camera.position.clone().sub(this.cameraTarget));
  }

  resume() {
    if (this.disposed || this.running || !this.renderer) {
      return this;
    }

    // Escape is the only path back into the scene, so the wide shot has to be
    // restored here. Otherwise the camera stays parked at the previous approach
    // Preserve the saved camera pose when resuming the widget.
    // endpoint: near-coincident from/to, a tween that finishes in a couple of
    // frames, and an onEarthClick that fires at an unpredictable moment.
    this.resetCamera();

    // If the joint solver detached the moon button while paused (or the tab was
    // hidden and rAF throttled), re-attach before the loop restarts — otherwise
    // the button stays stranded and permanently unclickable.
    const moonEntry = this.hitButtons && this.hitButtons.find((entry) => entry.mesh === this.moon);
    this._ensureMoonAttached(moonEntry);

    this.running = true;
    this.clock.getDelta();

    this._tick();

    return this;
  }

  pause() {
    this.running = false;

    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
    }

    return this;
  }

  resize() {
    if (this.disposed || !this.renderer) {
      return this;
    }

    if (this._viewportOwned) {
      this._viewportSync();
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    }
    const { width, height } = this._measure();

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const nextHome = this._fitHomeCamera(width, height);
    this.homeCameraPosition = nextHome;
    if (this.cameraAtHome) {
      this.camera.position.lerp(this.homeCameraPosition, 0.25);
      this.camera.lookAt(this.cameraTarget);
    }
    this.renderer.setSize(width, height, false);
    // Redundant on today's paths: lookAt() already refreshes matrixWorldInverse via
    // Camera#updateWorldMatrix, and when cameraAtHome is false the camera has not moved
    // since the last render. Kept as a cheap guard for any future path that moves the
    // camera outside a rendered frame.
    this.camera.updateMatrixWorld();
    this._syncHitButtons();

    return this;
  }

  // External browser tests read this to prove the orbits actually move.
  getBodySnapshot() {
    return this.bodies.map((body) => ({
      name: body.name,
      x: body.mesh.position.x,
      y: body.mesh.position.y,
      z: body.mesh.position.z
    }));
  }

  destroy() {
    this.pause();
    this._startupDispose();
    this._viewportDispose();
    this.disposed = true;
    ++this._epochRequestId;
    this.ephemerides?.dispose();
    this.timeControls?.dispose();

    if (this.dustTailManager) {
      this.dustTailManager.dispose();
      this.dustTailManager = null;
    }
    if (this.dustTailRenderer) {
      this.dustTailRenderer.dispose();
      this.dustTailRenderer = null;
    }

    window.removeEventListener('resize', this._onResize);
    if (this._onVisibility) {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }

    if (this.canvas && this._onPointerDown) {
      this.canvas.removeEventListener('pointerdown', this._onPointerDown);
      this.canvas.removeEventListener('pointermove', this._onPointerMove);
      this.canvas.removeEventListener('pointerup', this._onPointerUp);
      this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
      this.canvas.removeEventListener('wheel', this._onWheel);
      this.canvas.removeEventListener('touchstart', this._boundTouchStart);
      this.canvas.removeEventListener('touchmove', this._boundTouchMove);
      this.canvas.removeEventListener('touchend', this._boundTouchEnd);
    }

    this.hitButtons.forEach((entry) => {
      entry.el.removeEventListener('click', entry.onActivate);
      if (entry.el.parentNode) {
        entry.el.parentNode.removeChild(entry.el);
      }
    });
    this.hitButtons.length = 0;

    this.disposables.forEach((item) => {
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    });
    this.disposables.length = 0;

    if (this.scene) {
      this.scene.clear();
    }

    if (this.renderer) {
      this.renderer.dispose();
    }

    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }

    if (this.fallbackNode && this.fallbackNode.parentNode) {
      this.fallbackNode.parentNode.removeChild(this.fallbackNode);
    }

    this.bodies.length = 0;

    if (this.debug.solarSystem === this) {
      this.debug.solarSystem = null;
    }

    return this;
  }
}

export default SolarSystem;
