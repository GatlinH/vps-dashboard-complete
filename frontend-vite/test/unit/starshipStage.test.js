import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it, vi } from 'vitest';

const theme = readFileSync(
  new URL('../../src/styles/starfleet-theme.css', import.meta.url),
  'utf8',
);
const table = readFileSync(new URL('../../src/modules/serverTable.js', import.meta.url), 'utf8');

function declarationsAt(css, selector, width, loaded = false) {
  const values = {};
  postcss.parse(css).walkRules((rule) => {
    const selectors = rule.selectors.filter(
      (candidate) => candidate === selector || (loaded && candidate === `${selector}.is-loaded`),
    );
    if (!selectors.length) return;
    for (let parent = rule.parent; parent?.type !== 'root'; parent = parent.parent) {
      if (parent.type !== 'atrule' || parent.name !== 'media') continue;
      const queries = [...parent.params.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)];
      if (!queries.length) throw new Error(`Unsupported stage media query: ${parent.params}`);
      if (
        queries.some(([, bound, limit]) =>
          bound === 'max' ? width > Number(limit) : width < Number(limit),
        )
      )
        return;
    }
    const specificity = Math.max(...selectors.map((candidate) => candidate.split('.').length - 1));
    rule.walkDecls((declaration) => {
      const properties =
        declaration.prop === 'inset' ? ['top', 'right', 'bottom', 'left'] : [declaration.prop];
      const priority = (declaration.important ? 100 : 0) + specificity;
      for (const property of properties) {
        if (!values[property] || priority >= values[property].priority) {
          values[property] = { value: declaration.value, priority };
        }
      }
    });
  });
  return Object.fromEntries(Object.entries(values).map(([key, entry]) => [key, entry.value]));
}

function expectFullPage(css, width, loaded = false) {
  const stage = declarationsAt(css, '.starship-gltf-stage', width, loaded);
  expect(stage).toMatchObject({
    position: 'absolute',
    top: '0',
    right: '0',
    bottom: '0',
    left: '0',
    width: '100%',
    height: '100%',
    'pointer-events': 'none',
    'z-index': '7',
  });
  expect(stage['max-width'] ?? 'none').toBe('none');
  expect(stage['max-height'] ?? 'none').toBe('none');
}

describe('desktop independent starship stage', () => {
  it.each([721, 900, 901, 1440, 2560])(
    'fills the viewport at %ipx before and after load',
    (width) => {
      expectFullPage(theme, width);
      expectFullPage(theme, width, true);
    },
  );

  it('fills the fixed viewport wrapper without intercepting Earth interaction', () => {
    expect(declarationsAt(theme, '.photo-space-showcase', 1440)).toMatchObject({
      position: 'fixed',
      top: '0',
      right: '0',
      bottom: '0',
      left: '0',
      'pointer-events': 'none',
      'z-index': '5',
    });
    expect(declarationsAt(theme, '.starship-gltf-canvas', 1440)).toMatchObject({
      width: '100%',
      height: '100%',
      display: 'block',
    });
  });

  it.each([
    '.starship-gltf-stage { top: 4vh; right: 3vw; width: 36vw; height: 30vw; }',
    '.starship-gltf-stage { max-width: 560px; max-height: 460px; }',
    '@media (max-width: 900px) { .starship-gltf-stage { width: 48vw !important; } }',
  ])('rejects a compact-stage cascade mutation: %s', (mutation) => {
    expect(() => expectFullPage(`${theme}\n${mutation}`, 800)).toThrow();
  });
});

describe('mobile independent renderer exclusion', () => {
  it.each([360, 720])(
    'returns before importing or mounting the renderer at %ipx',
    async (width) => {
      const mount = table.match(/async function ensureStarshipMounted\(\) \{[\s\S]*?\n\}/)?.[0];
      expect(mount).toBeTruthy();
      const matchMedia = vi.fn((query) => ({ matches: width <= Number(query.match(/\d+/)[0]) }));
      const run = new Function(
        'window',
        'document',
        `const starshipShowcase = null, starshipMountPromise = null, starshipMountToken = 0;
       ${mount}
       return ensureStarshipMounted();`,
      );
      await expect(
        run({ matchMedia }, { getElementById: () => ({ isConnected: true, offsetParent: {} }) }),
      ).resolves.toBeNull();
      expect(matchMedia).toHaveBeenCalledWith('(max-width: 720px)');
    },
  );
});
