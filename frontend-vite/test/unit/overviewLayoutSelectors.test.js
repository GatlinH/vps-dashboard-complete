import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { expect, it } from 'vitest';

const main = postcss.parse(
  readFileSync(new URL('../../src/styles/main.css', import.meta.url), 'utf8'),
);
const theme = postcss.parse(
  readFileSync(new URL('../../src/styles/starfleet-theme.css', import.meta.url), 'utf8'),
);
const sharedConsole = postcss.parse(
  readFileSync(new URL('../../src/styles/detail-starfleet-console.css', import.meta.url), 'utf8'),
);

it('excludes v2 from the actual legacy left padding while preserving overview and detail', () => {
  const declarations = [];
  theme.walkDecls('padding-left', (declaration) => {
    if (declaration.value === 'max(28px, 3.2vw)' && declaration.important) {
      declarations.push(declaration);
    }
  });
  expect(declarations).toHaveLength(1);
  expect(declarations[0].parent.selector.split(',').map((selector) => selector.trim())).toEqual([
    '.public-overview-page:not(.overview-layout-v2)',
    '.detail-page-shell',
  ]);
});

it('excludes v2 from all actual legacy root padding overrides and retains normal mobile 12px', () => {
  const declarations = [];
  for (const stylesheet of [main, sharedConsole]) {
    stylesheet.walkRules((rule) => {
      const roots = rule.selector
        .split(',')
        .filter((selector) => /^\s*\.public-overview-page[^\s]*\s*$/.test(selector));
      if (!roots.length) return;
      rule.walkDecls((declaration) => {
        if (
          !declaration.important ||
          !/^padding(?:-left|-right|-top|-bottom)?$/.test(declaration.prop)
        )
          return;
        declarations.push(declaration);
        expect(roots.every((selector) => selector.includes(':not(.overview-layout-v2)'))).toBe(
          true,
        );
      });
    });
  }
  expect(declarations.length).toBeGreaterThan(0);
  expect(declarations.some((declaration) => declaration.value === '8px')).toBe(true);
  const padding = [];
  theme.walkAtRules('media', (media) => {
    if (media.params !== '(width < 768px)') return;
    media.walkRules((rule) => {
      if (rule.selector !== '.public-overview-page.overview-layout-v2') return;
      rule.walkDecls('padding', (declaration) => padding.push(declaration));
    });
  });
  expect(padding).toHaveLength(1);
  expect(padding[0].value).toBe('12px 12px 0');
  expect(padding[0].important).toBeFalsy();
});

it('excludes v2 from the real shared-console mobile 8px override without changing its value', () => {
  const declarations = [];
  sharedConsole.walkDecls('padding', (declaration) => {
    if (
      declaration.important &&
      declaration.value === '8px' &&
      declaration.parent.selector.includes('.public-overview-page.starship-console-page')
    )
      declarations.push(declaration);
  });
  expect(declarations).toHaveLength(1);
  expect(declarations[0].parent.selector).toBe(
    '.public-overview-page.starship-console-page:not(.overview-layout-v2)',
  );
  expect(declarations[0].parent.parent.params).toBe('(max-width: 768px)');
});

it('excludes v2 from every real important node grid override, including the bare mixed branch', () => {
  const declarations = [];
  main.walkDecls('grid-template-columns', (declaration) => {
    if (declaration.important && declaration.parent.selector.includes('.public-overview-list'))
      declarations.push(declaration);
  });
  expect(declarations).toHaveLength(5);
  expect(declarations.map((declaration) => declaration.value)).toEqual([
    'repeat(auto-fit, minmax(300px, 1fr))',
    'repeat(4, minmax(0, 1fr))',
    'repeat(2, minmax(0, 1fr))',
    '1fr',
    '1fr',
  ]);
  expect(declarations[0].parent.selector).toBe(
    '.public-overview-page .public-overview-list:not(.overview-v2-list)',
  );
  for (const declaration of declarations.slice(1, 4)) {
    expect(declaration.parent.selector).toBe(
      '.public-overview-page:not(.overview-layout-v2) .public-overview-list',
    );
  }
  expect(declarations.slice(1).map((declaration) => declaration.parent.parent.params)).toEqual([
    undefined,
    '(max-width: 900px)',
    '(max-width: 760px)',
    '(max-width: 900px)',
  ]);
  expect(declarations[4].parent.selector.split(',').map((selector) => selector.trim())).toEqual([
    '.public-overview-stats',
    '.public-overview-expiry',
    '.public-overview-costs',
    '.public-overview-metrics',
    '.public-overview-list:where(:not(.overview-layout-v2 .public-overview-list))',
    '.overview-card-grid',
  ]);
});

function gridColumns(selector, width) {
  let columns;
  theme.walkRules((rule) => {
    if (rule.selector !== selector) return;
    if (rule.parent.type === 'atrule') {
      const limit = rule.parent.params.match(/^\(width < (\d+)px\)$/);
      expect(limit).not.toBeNull();
      if (width >= Number(limit[1])) return;
    }
    rule.walkDecls('grid-template-columns', (declaration) => {
      columns = declaration.value;
    });
  });
  return columns;
}

it.each([768, 1023, 1024, 1200, 1279, 1280, 1440])(
  'aligns tablet summary and node columns at %i',
  (width) => {
    const expected = `repeat(${width < 1280 ? 2 : 4}, minmax(0, 1fr))`;
    expect(
      gridColumns('.public-overview-page.overview-layout-v2 .overview-summary-grid', width),
    ).toBe(expected);
    expect(
      gridColumns(
        '.public-overview-page.overview-layout-v2 .public-overview-list.overview-v2-list',
        width,
      ),
    ).toBe(expected);
  },
);

it('preserves mobile summary columns, final full-width cards and single-column nodes', () => {
  expect(gridColumns('.public-overview-page.overview-layout-v2 .overview-summary-grid', 390)).toBe(
    'repeat(2, minmax(0, 1fr))',
  );
  expect(
    gridColumns(
      '.public-overview-page.overview-layout-v2 .public-overview-list.overview-v2-list',
      390,
    ),
  ).toBe('minmax(0, 1fr)');
  const spans = [];
  theme.walkDecls('grid-column', (declaration) => {
    if (declaration.parent.selector.includes('.overview-summary-card[data-overview-summary='))
      spans.push(declaration);
  });
  expect(spans).toHaveLength(1);
  expect(spans[0].parent.selector).toContain('[data-overview-summary="cost"]');
  expect(spans[0].parent.selector).toContain('[data-overview-summary="expiry"]');
  expect(spans[0].value).toBe('span 2');
});

it('preserves the owned v2 title group normal-priority reserved title inset', () => {
  const rules = [];
  main.walkRules((rule) => {
    if (
      rule.selector === '.public-overview-page .is-v2-card .public-overview-head > div:first-child'
    )
      rules.push(rule);
  });
  expect(rules).toHaveLength(1);
  const padding = [];
  rules[0].walkDecls('padding-inline-start', (declaration) =>
    padding.push({ value: declaration.value, important: Boolean(declaration.important) }),
  );
  expect(padding).toEqual([{ value: '20.5px', important: false }]);
});

it('makes only the scoped LCARS asset header static so the card anchors the flag', () => {
  const selector =
    "#pageRoot[data-theme-style='lcars'] .public-overview-page.overview-layout-v2 .public-overview-card.is-v2-card[data-id] > .public-overview-head";
  const rules = [];
  main.walkRules((rule) => {
    if (rule.selectors.includes(selector)) rules.push(rule);
  });
  expect(rules).toHaveLength(1);
  expect(rules[0].selector).toBe(selector);
  expect(rules[0].parent.type).toBe('root');
  expect(
    rules[0].nodes.map((declaration) => {
      expect(declaration.type).toBe('decl');
      expect(declaration.important).toBeFalsy();
      return [declaration.prop, declaration.value];
    }),
  ).toEqual([['position', 'static']]);
});

it('embeds the LCARS asset flag inside its pinned top-left fold using inherited sizing', () => {
  const scope =
    "#pageRoot[data-theme-style='lcars'] .public-overview-page.overview-layout-v2 .public-overview-card.is-v2-card[data-id]";
  const declarationsFor = (selector) => {
    const rules = [];
    main.walkRules((rule) => {
      if (rule.selectors.includes(selector)) rules.push(rule);
    });
    expect(rules).toHaveLength(1);
    expect(rules[0].selector).toBe(selector);
    expect(rules[0].parent.type).toBe('root');
    return rules[0].nodes.map((declaration) => {
      expect(declaration.type).toBe('decl');
      expect(declaration.important).toBeFalsy();
      expect(declaration.prop).not.toMatch(/^--|overflow|clip/);
      expect(declaration.value).not.toContain('clamp(');
      return [declaration.prop, declaration.value];
    });
  };
  expect(declarationsFor(`${scope}::after`)).toEqual([
    ['inset', 'var(--inner-card-crease-inset) auto auto var(--inner-card-crease-inset)'],
    ['transform', 'none'],
  ]);
  expect(declarationsFor(`${scope} .public-overview-flag`)).toEqual([
    ['position', 'absolute'],
    ['top', 'calc(var(--inner-card-crease-inset) + var(--inner-card-crease-size) * .34)'],
    ['left', 'calc(var(--inner-card-crease-inset) + var(--inner-card-crease-size) * .34)'],
    ['right', 'auto'],
    ['bottom', 'auto'],
    ['width', 'calc(var(--inner-card-crease-size) * .60)'],
    ['height', 'calc(var(--inner-card-crease-size) * .60)'],
    ['display', 'grid'],
    ['place-items', 'center'],
    ['padding', '0'],
    ['margin', '0'],
    ['font-size', 'calc(var(--inner-card-crease-size) * .50)'],
    ['line-height', '1'],
    ['z-index', '2'],
    ['pointer-events', 'none'],
  ]);
  const inherited = [];
  theme.walkDecls(/^--inner-card-crease-(size|inset)$/, (declaration) => {
    expect(declaration.important).toBeFalsy();
    inherited.push([
      declaration.prop,
      declaration.value,
      declaration.parent.parent.type === 'atrule' ? declaration.parent.parent.params : null,
    ]);
  });
  expect(inherited).toEqual([
    ['--inner-card-crease-size', '26px', null],
    ['--inner-card-crease-inset', '10px', null],
    ['--inner-card-crease-size', '20px', '(max-width: 640px)'],
  ]);
});

it('restores only scoped coin face gold rims while retaining gradients and keyboard focus', () => {
  const declarationsFor = (selector) => {
    const rules = [];
    main.walkRules((rule) => {
      if (rule.selector === selector) rules.push(rule);
    });
    expect(rules).toHaveLength(1);
    const declarations = {};
    rules[0].walkDecls((declaration) => {
      expect(declaration.important).toBeFalsy();
      declarations[declaration.prop] = declaration.value;
    });
    return declarations;
  };
  const face = declarationsFor('.public-overview-actions > .overview-calculator-coin > span');
  expect.soft(face.border).toBe('1px solid #b58a43');
  expect.soft(face.outline).toBe('1px solid #d6aa55');
  expect.soft(face['outline-offset']).toBe('2px');
  expect.soft(face['box-shadow']).toBe('none');
  expect(face.background).toBe('linear-gradient(145deg,#47371f,#211b13)');
  expect(face.width).toBe('30px');
  expect(face.height).toBe('30px');
  expect(face['border-radius']).toBe('50%');
  const hover = declarationsFor(
    '.public-overview-actions > .overview-calculator-coin:hover > span',
  );
  expect
    .soft(Object.keys(hover).filter((property) => /^border(?:-|$)/.test(property)))
    .toEqual(['border-color']);
  expect.soft(hover['border-color']).toBe('#f9dc96');
  expect.soft(hover['outline-color']).toBe('#ffe3a3');
  expect(hover.background).toBe('linear-gradient(145deg,#594427,#302418)');
  const focus = declarationsFor(
    '.public-overview-actions > .overview-calculator-coin:focus-visible',
  );
  expect(focus.outline).toBe('2px solid #b58a43');
  expect(focus['outline-offset']).toBe('2px');
  const button = declarationsFor(
    '.public-overview-page .is-v2-card .public-overview-actions > .public-money-btn.overview-calculator-coin',
  );
  expect(button.width).toBe('44px');
  expect(button.height).toBe('44px');
  expect(button['min-width']).toBe('44px');
});

it('excludes only the private coin from ordinary LCARS rest and hover rules, retaining focus', () => {
  const lcars = postcss.parse(
    readFileSync(new URL('../../src/styles/overview-lcars.css', import.meta.url), 'utf8'),
  );
  const scope = "#pageRoot[data-theme-style='lcars']";
  const actualRule = (branch) => {
    const rules = [];
    lcars.walkRules((rule) => {
      if (rule.selectors.includes(`${scope} ${branch}`)) rules.push(rule);
    });
    expect(rules).toHaveLength(1);
    return rules[0];
  };
  const declarations = (rule) =>
    rule.nodes.map((declaration) => {
      expect(declaration.type).toBe('decl');
      expect(declaration.important).toBeFalsy();
      return [declaration.prop, declaration.value];
    });
  const rest = actualRule('select');
  const hover = actualRule("button[aria-pressed='true']");
  expect
    .soft(rest.selectors)
    .toEqual([
      `${scope} button:where(:not(.overview-calculator-coin))`,
      `${scope} select`,
      `${scope} .public-overview-back`,
    ]);
  expect
    .soft(hover.selectors)
    .toEqual([
      `${scope} button:where(:not(.overview-calculator-coin)):hover`,
      `${scope} button[aria-pressed='true']`,
      `${scope} .overview-group-tab.is-active`,
      `${scope} .currency-btn.active`,
    ]);
  expect(declarations(rest)).toEqual([
    ['box-sizing', 'border-box'],
    ['min-width', '36px'],
    ['min-height', '36px'],
    ['background', 'var(--hud-panel)'],
    ['color', 'var(--hud-text-primary)'],
    ['border', '1px solid var(--hud-border)'],
    ['border-radius', '4px'],
    ['box-shadow', 'none'],
    ['-webkit-backdrop-filter', 'none'],
    ['backdrop-filter', 'none'],
    ['text-shadow', 'none'],
  ]);
  expect(declarations(hover)).toEqual([
    ['background', 'var(--hud-active)'],
    ['border-color', 'var(--hud-decor)'],
    ['color', 'var(--hud-cyan-primary)'],
    ['box-shadow', 'none'],
    ['transform', 'none'],
  ]);
  const focus = actualRule(':focus-visible');
  expect(focus.selectors).toEqual([`${scope} :focus-visible`]);
  expect(declarations(focus)).toEqual([
    ['outline', '2px solid var(--hud-focus)'],
    ['outline-offset', '2px'],
  ]);
});
