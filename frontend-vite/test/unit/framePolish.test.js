import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('../../src/styles/starfleet-theme.css', import.meta.url),
  'utf8',
);
const root = postcss.parse(source);
const scope = "#pageRoot[data-theme-style='lcars'] .public-overview-page.overview-layout-v2";
const card = `${scope} .overview-summary-card[data-overview-summary]`;

function rulesFor(selector, media = null) {
  const matches = [];
  root.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    const parent = rule.parent;
    if (media === null && parent.type === 'root') matches.push(rule);
    if (
      media !== null &&
      parent.type === 'atrule' &&
      parent.name === 'media' &&
      parent.params === media
    )
      matches.push(rule);
  });
  return matches;
}

function declarations(selector, media = null) {
  const rules = rulesFor(selector, media);
  expect(rules.length, `Missing CSS rule: ${selector}`).toBeGreaterThan(0);
  const values = {};
  for (const rule of rules) {
    rule.walkDecls((declaration) => {
      values[declaration.prop] = declaration.value;
    });
  }
  return values;
}

describe('overview frame polish source contracts', () => {
  it('fills the original seven-node notch without the inner return path', () => {
    const notch = declarations('.console-outer-frame__top-notch');
    expect(notch.top).toBe('8px');
    expect(notch.left).toBe('23%');
    expect(notch.width).toBe('min(36%, 280px)');
    expect(notch.height).toBe('17px');
    expect(notch['clip-path'].replace(/\s+/g, ' ')).toBe(
      'polygon(0 0, 100% 0, calc(100% - 12px) 12px, 39% 12px, calc(39% - 5px) 17px, 13px 17px, 0 4px)',
    );
    expect(notch['clip-path']).not.toContain('calc(39% - 7px)');
    expect(notch.display).not.toBe('none');
    expect(notch.background).toContain('linear-gradient(');
    for (const token of ['--frame-rail', '--frame-trace', '--frame-accent']) {
      expect(notch.background).toContain(`var(${token})`);
    }
    expect(notch.background).toContain('0 1px');
    expect(notch.background).not.toContain('transparent');
  });

  it('styles actual overview titles without targeting data fonts', () => {
    const selectors = [`${scope} .overview-compact-heading h1`, `${scope} .overview-summary-title`];
    for (const selector of selectors) {
      const title = declarations(selector);
      expect(title['font-family']).toContain('Bahnschrift');
      expect(title['font-family']).toContain('system-ui');
      expect(title['font-family']).toContain('PingFang SC');
      expect(title['font-weight']).toBe('500');
      expect(title['line-height']).toBe('1.45');
      expect(title['letter-spacing']).toBe('0.035em');
      const typography = rulesFor(selector).filter((rule) =>
        rule.nodes.some(
          (node) =>
            node.type === 'decl' &&
            node.prop === 'font-family' &&
            node.value.includes('Bahnschrift'),
        ),
      );
      expect(typography.length).toBeGreaterThan(0);
      for (const rule of typography) {
        expect(rule.selectors.every((entry) => selectors.includes(entry))).toBe(true);
        expect(rule.nodes.some((node) => node.type === 'decl' && node.important)).toBe(false);
      }
    }
  });

  it('reserves corner space and layers content while keeping mobile disclosure in flow', () => {
    const panel = declarations(card);
    expect(panel.isolation).toBe('isolate');
    expect(panel.position).toBe('relative');
    expect(panel['--overview-card-content-safe']).toBe(
      'calc(var(--inner-card-crease-size) + var(--inner-card-crease-inset) + 6px)',
    );
    for (const property of ['padding-top', 'padding-left', 'padding-right']) {
      expect(panel[property]).toBe('var(--overview-card-content-safe)');
    }
    for (const pseudo of ['::before', '::after']) {
      expect(declarations(`${card}${pseudo}`)).toMatchObject({
        'z-index': '0',
        'pointer-events': 'none',
      });
    }
    for (const selector of [
      `${card} > :not(details)`,
      `${card} details > :not(summary)`,
      `${card} .overview-summary-title`,
    ]) {
      expect(declarations(selector)).toMatchObject({ position: 'relative', 'z-index': '1' });
    }
    expect(declarations(`${card} details`).position).toBe('static');
    const disclosure = `${card} details > summary`;
    expect(declarations(disclosure)).toMatchObject({
      position: 'absolute',
      top: 'calc(var(--overview-card-content-safe) + 8px)',
      right: 'calc(var(--overview-card-content-safe) + 12px)',
      'z-index': '2',
    });
    const mobile = declarations(disclosure, '(max-width: 768px)');
    expect(mobile).toMatchObject({
      position: 'relative',
      inset: 'auto',
      top: 'auto',
      right: 'auto',
      bottom: 'auto',
      left: 'auto',
      'white-space': 'normal',
      overflow: 'visible',
      'text-overflow': 'clip',
      height: 'auto',
      'max-height': 'none',
    });
    expect(declarations(`${card} h2`, '(max-width: 768px)')['padding-right']).toBe('0');
  });
});
