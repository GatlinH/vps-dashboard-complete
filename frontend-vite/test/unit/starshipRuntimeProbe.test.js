import { describe, expect, it } from 'vitest';
import { validateRuntimeReport } from '../../scripts/probe-starship-runtime.mjs';

function desktopReport() {
  const rectangle = { x: 0, y: 0, width: 1440, height: 900, display: 'block' };
  const url = 'http://127.0.0.1:5173/?globe=1';
  const modelUrlFinal = '/globe/xinjian1-opt.glb?v=20260909';
  return {
    url,
    viewport: { width: 1440, height: 900 },
    stage: { ...rectangle, pointerEvents: 'none', zIndex: '7' },
    canvas: { ...rectangle },
    earth: { ...rectangle },
    earthCanvas: { ...rectangle },
    loaded: true,
    mobileSkipped: false,
    modelUrlFinal,
    mode: 'normal',
    fallback: null,
    fallbackAttempted: false,
    requests: [new URL(modelUrlFinal, url).href],
    responses: [
      {
        url: new URL(modelUrlFinal, url).href,
        status: 200,
        bytes: 5386236,
        sha256: 'a'.repeat(64),
      },
    ],
    debug: { starshipRenderer: 'three-showcase' },
  };
}

function mobileReport() {
  const report = desktopReport();
  report.viewport = { width: 390, height: 844 };
  for (const key of ['earth', 'earthCanvas']) Object.assign(report[key], report.viewport);
  return {
    ...report,
    loaded: false,
    mobileSkipped: true,
    canvas: null,
    modelUrlFinal: null,
    requests: [],
    responses: [],
    debug: { starshipRenderer: 'skipped-mobile' },
  };
}

describe('starship runtime probe verdict', () => {
  it('accepts desktop full-page geometry with an identified loaded asset', () => {
    expect(validateRuntimeReport(desktopReport())).toEqual({
      passed: true,
      kind: 'desktop-fullpage',
      failures: [],
    });
  });

  it.each(['stage', 'canvas', 'earth', 'earthCanvas'])(
    'rejects compact %s even when the model loaded',
    (key) => {
      const report = desktopReport();
      report[key].width = 560;
      expect(validateRuntimeReport(report).passed).toBe(false);
    },
  );

  it('rejects unidentified assets and silent fallback in normal mode', () => {
    const report = desktopReport();
    delete report.responses[0].sha256;
    report.fallbackAttempted = true;
    expect(validateRuntimeReport(report).failures).toHaveLength(2);
  });

  it('distinguishes intentional mobile skip from desktop success', () => {
    expect(validateRuntimeReport(mobileReport())).toEqual({
      passed: true,
      kind: 'mobile-skipped',
      failures: [],
    });
  });

  it('does not treat a broken mobile renderer as an intentional skip', () => {
    const report = mobileReport();
    delete report.debug.starshipRenderer;
    expect(validateRuntimeReport(report).passed).toBe(false);
  });

  it('rejects any mobile GLB request, including an unsuccessful request', () => {
    const report = mobileReport();
    report.requests.push('http://127.0.0.1:5173/globe/xinjian1.glb');
    expect(validateRuntimeReport(report).passed).toBe(false);
  });

  it('requires forced fallback to load the reported fallback asset', () => {
    const report = desktopReport();
    report.mode = 'fallback';
    expect(validateRuntimeReport(report).passed).toBe(false);
    report.fallbackAttempted = true;
    report.fallback = '/globe/xinjian1.glb?v=20260728';
    report.modelUrlFinal = report.fallback;
    report.responses[0].url = new URL(report.fallback, report.url).href;
    expect(validateRuntimeReport(report).passed).toBe(true);
  });
});
