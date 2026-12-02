#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export function validateRuntimeReport(report) {
  const failures = [];
  const check = (condition, message) => {
    if (!condition) failures.push(message);
  };
  const matchesViewport = (rectangle) =>
    rectangle &&
    rectangle.display !== 'none' &&
    Math.abs(rectangle.x) <= 1 &&
    Math.abs(rectangle.y) <= 1 &&
    Math.abs(rectangle.width - report.viewport.width) <= 1 &&
    Math.abs(rectangle.height - report.viewport.height) <= 1;
  const mobile = report.viewport.width <= 720;
  check(matchesViewport(report.earth), 'Earth host must fill the viewport');
  check(matchesViewport(report.earthCanvas), 'Earth canvas must fill the viewport');
  if (mobile) {
    check(
      report.mobileSkipped && report.debug.starshipRenderer === 'skipped-mobile',
      'Mobile must explicitly skip the independent renderer',
    );
    check(
      !report.loaded && !report.canvas && !report.modelUrlFinal,
      'Mobile must not mount or load the ship',
    );
    check(!report.requests.length && !report.responses.length, 'Mobile must not request any GLB');
  } else {
    check(report.loaded && !report.mobileSkipped, 'Desktop model must load');
    check(matchesViewport(report.stage), 'Desktop stage must fill the viewport');
    check(matchesViewport(report.canvas), 'Desktop ship canvas must fill the viewport');
    check(
      report.stage?.pointerEvents === 'none' && report.stage?.zIndex === '7',
      'Stage must preserve pointer passthrough and stacking',
    );
    const asset = report.responses.find(
      (response) => response.url === new URL(report.modelUrlFinal || '', report.url).href,
    );
    check(
      asset?.status === 200 && asset.bytes > 0 && /^[a-f0-9]{64}$/.test(asset.sha256),
      'Final model must have a successful response with byte count and SHA-256',
    );
    if (report.mode === 'fallback') {
      check(
        report.fallbackAttempted === true &&
          !!report.fallback &&
          report.modelUrlFinal === report.fallback,
        'Forced fallback must load the fallback model',
      );
    } else {
      check(
        !report.fallbackAttempted && !report.fallback,
        'Normal mode must not silently use fallback',
      );
    }
  }
  return {
    passed: failures.length === 0,
    kind: mobile ? 'mobile-skipped' : 'desktop-fullpage',
    failures,
  };
}

async function probe() {
  const [url, output, width = '1440', height = '900', mode = 'normal'] = process.argv.slice(2);
  if (!url || !output || !['normal', 'fallback'].includes(mode)) {
    throw new Error(
      'Usage: node scripts/probe-starship-runtime.mjs URL OUTPUT [WIDTH HEIGHT [normal|fallback]]',
    );
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('Probe only local servers; do not contact deployment hosts.');
  }
  const directory = resolve(output);
  await mkdir(directory, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'starship-probe-'));
  const browser = spawn(process.env.CHROMIUM_BIN || 'chromium', [
    '--headless',
    '--no-sandbox',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ]);
  const browserClosed = once(browser, 'close');
  let socket;
  let browserLog = '';
  try {
    const endpoint = await new Promise((fulfill, reject) => {
      const timeout = setTimeout(() => reject(new Error('Chromium startup timed out')), 15000);
      browser.once('error', reject);
      browser.stderr.on('data', (chunk) => {
        browserLog += chunk.toString();
        const match = browserLog.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timeout);
          fulfill(match[1]);
        }
      });
    });
    socket = new WebSocket(endpoint);
    await once(socket, 'open');
    let sequence = 0;
    const pending = new Map();
    const responses = [];
    const requests = [];
    const errors = [];
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const request = pending.get(message.id);
        if (!request) return;
        clearTimeout(request.timeout);
        pending.delete(message.id);
        if (message.error) request.reject(new Error(JSON.stringify(message.error)));
        else request.fulfill(message.result);
      }
      if (
        message.method === 'Network.responseReceived' &&
        /\.glb(?:\?|$)/.test(message.params.response.url)
      ) {
        responses.push(message.params);
      }
      if (
        message.method === 'Network.requestWillBeSent' &&
        /\.glb(?:\?|$)/.test(message.params.request.url)
      ) {
        requests.push(message.params.request.url);
      }
      if (
        message.method === 'Runtime.exceptionThrown' ||
        message.method === 'Network.loadingFailed'
      ) {
        errors.push({ method: message.method, params: message.params });
      }
    });
    function send(method, params = {}, sessionId) {
      const id = ++sequence;
      return new Promise((fulfill, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }, 90000);
        pending.set(id, { fulfill, reject, timeout });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Network.enable', {
      maxTotalBufferSize: 150000000,
      maxResourceBufferSize: 70000000,
    });
    await page('Network.setCacheDisabled', { cacheDisabled: true });
    await page('Network.setBypassServiceWorker', { bypass: true });
    if (mode === 'fallback') await page('Network.setBlockedURLs', { urls: ['*xinjian1-opt.glb*'] });
    await page('Emulation.setDeviceMetricsOverride', {
      width: Number(width),
      height: Number(height),
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page('Page.navigate', { url });
    const snapshot = await page('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
      const start = performance.now();
      while (performance.now() - start < 60000) {
        if (window.__DBG__?.starshipLoaded || window.__DBG__?.starshipError) break;
        if (innerWidth <= 720 && document.querySelector('#globe-container canvas')) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      const ship = window.__starshipShowcase || window.__DBG__?.starshipShowcase;
      const debug = Object.fromEntries(Object.entries(window.__DBG__ || {}).filter(([key]) => key.startsWith('starship')));
      delete debug.starshipShowcase;
      const rectangle = selector => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const style = getComputedStyle(element);
        return { ...element.getBoundingClientRect().toJSON(), display: style.display,
          pointerEvents: style.pointerEvents, zIndex: style.zIndex,
          bufferWidth: element.width ?? null, bufferHeight: element.height ?? null };
      };
      const materials = new Map();
      const fx = [];
      ship?.ship?.traverse(object => {
        for (const material of object.material ? [object.material].flat() : []) {
          if (materials.has(material.uuid)) continue;
          const textures = Object.entries(material).filter(([, value]) => value?.isTexture).map(([slot, texture]) => ({
            slot, uuid: texture.uuid, name: texture.name, colorSpace: texture.colorSpace,
            width: texture.image?.width ?? texture.source?.data?.width ?? null,
            height: texture.image?.height ?? texture.source?.data?.height ?? null,
            userData: texture.userData,
          }));
          materials.set(material.uuid, { name: material.name, type: material.type,
            color: material.color?.getHexString(), metalness: material.metalness,
            roughness: material.roughness, emissiveIntensity: material.emissiveIntensity, textures });
        }
      });
      for (const key of ['exhaustGroup', 'bussardCollectorEffects', 'bussardCollectorLeft', 'bussardCollectorRight', 'registryDecal', 'glowRig', 'windowGlowRig']) {
        const object = ship?.[key];
        fx.push({ key, exists: !!object, visible: object?.visible ?? null, children: object?.children?.length ?? 0 });
      }
      return { url: location.href, userAgent: navigator.userAgent,
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        mobileSkipped: innerWidth <= 720 && !ship && debug.starshipRenderer === 'skipped-mobile', loaded: !!debug.starshipLoaded,
        modelUrlFinal: debug.starshipModelUrlFinal ?? null,
        fallback: debug.starshipFallback ?? null, fallbackAttempted: ship?._fallbackAttempted ?? null,
        stage: rectangle('#starship-gltf-stage'), canvas: rectangle('.starship-gltf-canvas'),
        earth: rectangle('#globe-container'), earthCanvas: rectangle('#globe-container canvas'),
        pose: ship ? { camera: ship.camera?.position.toArray(), basePosition: ship.basePosition?.toArray(),
          baseRotation: ship.baseRotation?.toArray(), modelRotation: ship.ship?.rotation.toArray(), scale: ship.userScale } : null,
        materials: [...materials.values()], fx, debug };
    })()`,
    });
    if (snapshot.exceptionDetails) throw new Error(JSON.stringify(snapshot.exceptionDetails));
    const report = snapshot.result.value;
    report.revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    report.workingTree = execFileSync('git', ['status', '--short'], { encoding: 'utf8' });
    report.mode = mode;
    report.requests = requests;
    report.responses = [];
    for (const response of responses) {
      const asset = {
        url: response.response.url,
        status: response.response.status,
        fromDiskCache: response.response.fromDiskCache ?? false,
      };
      try {
        const body = await page('Network.getResponseBody', { requestId: response.requestId });
        const bytes = Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8');
        asset.bytes = bytes.length;
        asset.sha256 = createHash('sha256').update(bytes).digest('hex');
      } catch (error) {
        asset.identityError = String(error);
      }
      report.responses.push(asset);
    }
    report.errors = errors;
    report.validation = validateRuntimeReport(report);
    const screenshot = await page('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    await writeFile(join(directory, 'viewport.png'), Buffer.from(screenshot.data, 'base64'));
    await writeFile(join(directory, 'runtime.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify(
        {
          output: directory,
          loaded: report.loaded,
          mobileSkipped: report.mobileSkipped,
          modelUrlFinal: report.modelUrlFinal,
          fallback: report.fallback,
          responses: report.responses,
          stage: report.stage,
          canvas: report.canvas,
          earth: report.earth,
          validation: report.validation,
        },
        null,
        2,
      ),
    );
    if (!report.validation.passed) process.exitCode = 1;
  } finally {
    socket?.close();
    browser.kill('SIGTERM');
    await browserClosed;
    await writeFile(join(directory, 'chromium.txt'), browserLog);
    await rm(profile, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await probe();
