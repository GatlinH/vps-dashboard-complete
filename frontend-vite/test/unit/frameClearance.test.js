import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const styles = {
  frame: postcss.parse(
    readFileSync(new URL('../../src/styles/starfleet-theme.css', import.meta.url), 'utf8'),
  ),
  overview: postcss.parse(
    readFileSync(new URL('../../src/styles/overview-lcars.css', import.meta.url), 'utf8'),
  ),
  main: postcss.parse(readFileSync(new URL('../../src/styles/main.css', import.meta.url), 'utf8')),
  mobile: postcss.parse(
    readFileSync(new URL('../../src/styles/detail-mobile-layout.css', import.meta.url), 'utf8'),
  ),
};

const compact = (value) => value.replace(/\s+/g, '');
const overviewOwner = "#pageRoot[data-theme-style='lcars'] .lcars-theme-applied";
const detailOwner = 'html body .detail-page-shell.starship-console-page:has(.fleet-detail-console)';
const mobileOwner = '.detail-page-shell:has(.fleet-detail-console)';
const badgeOwner = `${detailOwner} .probe-card.allocation-card .allocation-badge-slot`;
const mobileBadgeOwner = '.detail-page-shell .allocation-card .allocation-badge-slot';
const edgeOwner =
  '.public-overview-page:not(.overview-layout-v2), .starship-console-page:not(.overview-layout-v2), .display-page';

function rulesFor(root, selector) {
  const matches = [];
  root.walkRules((rule) => {
    if (compact(rule.selector) === compact(selector)) matches.push(rule);
  });
  return matches;
}

function mediaFor(rule) {
  const media = [];
  for (let ancestor = rule.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.type === 'atrule' && ancestor.name.toLowerCase() === 'media') {
      media.push(ancestor.params);
    }
  }
  return media;
}

function declaration(rule, property) {
  expect(rule, `Missing rule for ${property}`).toBeDefined();
  const matches = rule.nodes.filter((node) => node.type === 'decl' && node.prop === property);
  expect(matches.length, `Missing declaration ${property}`).toBeGreaterThan(0);
  return matches[matches.length - 1];
}

function expectValue(rule, property, value, important = false) {
  const actual = declaration(rule, property);
  expect(compact(actual.value)).toBe(compact(value));
  expect(Boolean(actual.important)).toBe(important);
}

function lastRule(root, selector, predicate = () => true) {
  const matches = rulesFor(root, selector).filter(predicate);
  expect(matches.length, `Missing owner ${selector}`).toBeGreaterThan(0);
  return matches[matches.length - 1];
}

function isMobile(rule) {
  return mediaFor(rule).some((params) => /max-width\s*:/i.test(params));
}

function atMaxWidth(rule, width) {
  return mediaFor(rule).some((params) =>
    new RegExp(`max-width\\s*:\\s*${width}px`, 'i').test(params),
  );
}

describe('HUD frame clearance source contracts', () => {
  it('fills only the original side perimeter, without the inner return path', () => {
    const rule = lastRule(styles.frame, '.console-outer-frame__side-trace');
    expectValue(
      rule,
      'clip-path',
      'polygon(0 0, 3px 0, 3px 28%, 12px calc(28% + 9px), 12px 100%, 0 100%)',
    );
    expectValue(rule, 'top', '31%');
    expectValue(rule, 'left', '8px');
    expectValue(rule, 'width', '12px');
    expectValue(rule, 'height', 'clamp(62px, 14vh, 124px)');
    expectValue(rule, 'background', 'var(--frame-trace)');
  });

  it('closes the bottom tie after its six original outer nodes', () => {
    const rule = lastRule(styles.frame, '.console-outer-frame__bottom-tie');
    expectValue(
      rule,
      'clip-path',
      'polygon(0 100%, 10px 2px, calc(100% - 24px) 2px, calc(100% - 14px) 10px, 100% 10px, 100% 100%)',
    );
    expectValue(rule, 'right', '18%');
    expectValue(rule, 'bottom', '8px');
    expectValue(rule, 'width', 'min(28%, 210px)');
    expectValue(rule, 'height', '13px');
    expectValue(rule, 'background', 'var(--frame-accent)');
  });

  it('reserves overview clearance on the existing desktop and mobile owners', () => {
    const wide = lastRule(styles.overview, overviewOwner, (rule) => mediaFor(rule).length === 0);
    const mobile = lastRule(styles.overview, overviewOwner, (candidate) =>
      mediaFor(candidate).includes('(width < 768px)'),
    );
    expectValue(wide, 'padding', '12px 24px 36px');
    expectValue(mobile, 'padding', '34px 24px 36px');
    expectValue(wide, 'background', 'var(--hud-bg)');
  });

  it('preserves packed desktop detail padding priority and reserves the bottom', () => {
    const rule = lastRule(
      styles.main,
      detailOwner,
      (candidate) =>
        mediaFor(candidate).includes('(min-width: 769px)') &&
        candidate.nodes.some(
          (node) =>
            node.type === 'decl' &&
            node.prop === 'width' &&
            node.value === '100vw' &&
            node.important,
        ) &&
        candidate.nodes.some((node) => node.type === 'decl' && node.prop === 'padding'),
    );
    expectValue(rule, 'padding', '10px 12px 36px', true);
  });

  it('defines the detail inline clearance only on its actual mobile shell', () => {
    const rule = lastRule(styles.mobile, mobileOwner, isMobile);
    expectValue(rule, '--detail-frame-inline', '24px');
    expectValue(rule, 'padding', '34px var(--detail-frame-inline) 36px');
    expectValue(rule, 'overflow-x', 'visible');
    const definitions = [];
    Object.values(styles).forEach((root) =>
      root.walkDecls('--detail-frame-inline', (node) => definitions.push(node)),
    );
    expect(definitions).toHaveLength(1);
    expect(definitions[0].parent).toBe(rule);
  });

  it.each([
    [900, '12px'],
    [560, '8px'],
  ])(
    'binds the competing max-%i detail edges without changing legacy priority',
    (width, fallback) => {
      const rule = lastRule(styles.main, edgeOwner, (candidate) => atMaxWidth(candidate, width));
      expectValue(rule, 'padding-left', `var(--detail-frame-inline, ${fallback})`, true);
      expectValue(rule, 'padding-right', `var(--detail-frame-inline, ${fallback})`, true);
    },
  );

  it('pairs mobile grid centering with the final badge transform and desktop fallback', () => {
    const winner = lastRule(styles.main, badgeOwner, (candidate) =>
      candidate.nodes.some((node) => node.type === 'decl' && node.prop === 'transform'),
    );
    const mobile = lastRule(styles.mobile, mobileBadgeOwner, isMobile);
    expectValue(winner, 'transform', 'var(--allocation-badge-shift, translateX(-50%))', true);
    expectValue(winner, 'opacity', '.78', true);
    expectValue(winner, 'pointer-events', 'none', true);
    expectValue(winner, 'z-index', '1', true);
    expectValue(mobile, '--allocation-badge-shift', 'none');
    expectValue(mobile, 'display', 'grid');
    expectValue(mobile, 'place-items', 'center');
    const definitions = [];
    Object.values(styles).forEach((root) =>
      root.walkDecls('--allocation-badge-shift', (node) => definitions.push(node)),
    );
    expect(definitions).toHaveLength(1);
    expect(definitions[0].parent).toBe(mobile);
  });
});
