import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { expect, it } from 'vitest';

globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.document ??= { documentElement: { getAttribute: () => null } };
const { detailLoadingShell, renderDetailNotFound } = await import('../../src/pages/detailPage.js');

const overviewSource = readFileSync(
  new URL('../../src/pages/overviewPage.js', import.meta.url),
  'utf8',
);
const main = postcss.parse(
  readFileSync(new URL('../../src/styles/main.css', import.meta.url), 'utf8'),
);
const theme = postcss.parse(
  readFileSync(new URL('../../src/styles/starfleet-theme.css', import.meta.url), 'utf8'),
);

function expectFrameInShell(shell) {
  const frames = [
    ...shell.matchAll(/<div class="console-outer-frame" aria-hidden="true">([\s\S]*?)<\/div>/g),
  ];
  expect(frames).toHaveLength(1);
  expect(frames[0][1].match(/console-outer-frame__rail/g)).toHaveLength(2);
  expect(frames[0][1].match(/console-outer-frame__corner/g)).toHaveLength(4);
  expect(frames[0][1].match(/console-outer-frame__tick/g)).toHaveLength(3);
  expect(frames[0][1].match(/console-outer-frame__side-trace/g)).toHaveLength(2);
  expect(frames[0][1]).toContain('console-outer-frame__top-notch');
  expect(frames[0][1]).toContain('console-outer-frame__bottom-tie');
  expect(frames[0][1]).not.toMatch(/<(?:a|button|input|select|textarea)\b/i);
}

function ruleFor(selector, stylesheet = theme) {
  const rules = [];
  stylesheet.walkRules((rule) => {
    if (rule.selector === selector) rules.push(rule);
  });
  expect(rules.length).toBeGreaterThan(0);
  return rules;
}

it('mounts one decorative frame inside the real overview outer shell', () => {
  expect(overviewSource).toMatch(
    /<section class="public-overview-page starship-console-page overview-layout-v2 lcars-theme-applied">\s*\$\{renderConsoleOuterFrame\(\)\}/,
  );
  expect(overviewSource.match(/\$\{renderConsoleOuterFrame\(\)\}/g)).toHaveLength(1);
});

it.each([
  ['detail loading', detailLoadingShell({ name: 'Frame test' })],
  ['detail not-found', renderDetailNotFound('frame-test')],
])('mounts one decorative frame in the real %s outer shell', (_name, shell) => {
  expect(shell).toMatch(
    /<section class="detail-page-shell starship-console-page[^\"]*">\s*<div class="console-outer-frame" aria-hidden="true">/,
  );
  expectFrameInShell(shell);
});

it('styles visible nested rails, cut corners, accent details, and a daylight variant', () => {
  expect(
    ruleFor('.console-outer-frame').some((rule) =>
      rule.nodes.some((node) => node.prop === 'pointer-events' && node.value === 'none'),
    ),
  ).toBe(true);
  expect(
    ruleFor('.starship-console-page > .console-outer-frame').some((rule) =>
      rule.nodes.some((node) => node.prop === 'z-index' && node.value === '0'),
    ),
  ).toBe(true);
  for (const selector of [
    '.console-outer-frame__rail',
    '.console-outer-frame__corner',
    '.console-outer-frame__top-notch',
    '.console-outer-frame__tick',
    '.console-outer-frame__side-trace',
    '.console-outer-frame__bottom-tie',
  ]) {
    ruleFor(selector);
  }
  const declarations = [];
  theme.walkDecls((declaration) => {
    if (declaration.parent.selector?.startsWith('.console-outer-frame'))
      declarations.push(declaration);
  });
  expect(
    declarations.some(
      (declaration) => declaration.prop === 'border' && declaration.value.includes('1.5px'),
    ),
  ).toBe(true);
  expect(
    declarations.some(
      (declaration) => declaration.prop === 'clip-path' && declaration.value.includes('polygon'),
    ),
  ).toBe(true);
  expect(declarations.some((declaration) => declaration.value.includes('clamp('))).toBe(true);
  const daylight = [];
  theme.walkRules((rule) => {
    if (rule.selector === 'html[data-theme="light"] .starship-console-page .console-outer-frame')
      daylight.push(rule);
  });
  expect(daylight).toHaveLength(1);
  expect(daylight[0].nodes.some((node) => node.prop.startsWith('--frame-'))).toBe(true);
});

it('removes the overlapping legacy overview grid only from the framed v2 shell', () => {
  const excludedRules = [];
  const legacyRules = [];
  main.walkRules((rule) => {
    if (
      rule.selector ===
      '.public-overview-page.starship-console-page:not(.overview-layout-v2)::before'
    )
      excludedRules.push(rule);
    if (rule.selector === '.public-overview-page.starship-console-page::before')
      legacyRules.push(rule);
  });
  expect(excludedRules).toHaveLength(1);
  expect(legacyRules).toHaveLength(0);
  theme.walkDecls((declaration) => {
    if (declaration.parent.selector?.includes('.console-outer-frame')) {
      expect(Boolean(declaration.important)).toBe(false);
    }
  });
});
