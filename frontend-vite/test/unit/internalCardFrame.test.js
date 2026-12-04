import { describe, it, expect } from 'vitest';
import postcss from 'postcss';
import { readFileSync } from 'node:fs';

const css = postcss.parse(
  readFileSync(new URL('../../src/styles/starfleet-theme.css', import.meta.url), 'utf8'),
);
const hosts = [
  '.overview-summary-card[data-overview-summary]',
  '.public-overview-card.is-v2-card[data-id]',
  '.probe-card',
  '.fleet-chart-card',
  '.fleet-panel',
];
const rules = [];
css.walkRules((rule) => rules.push(rule));
const selectors = (rule) => rule.selectors.map((selector) => selector.trim());
const declarations = (rule) => (rule.nodes || []).filter((node) => node.type === 'decl');
const target = (selector, host, pseudo) => {
  const suffix = `${host}::${pseudo}`;
  if (!selector.endsWith(suffix)) return false;
  const prefix = selector.slice(0, -suffix.length);
  return (
    (!prefix || /\s$/.test(prefix)) &&
    !/\.(?:overview-summary-card|public-overview-card|probe-card|fleet-chart-card|fleet-panel)\b/.test(
      prefix,
    )
  );
};
const supported = (selector) =>
  hosts.some((host) => ['before', 'after'].some((pseudo) => target(selector, host, pseudo)));
const uses = (name) => new RegExp(`var\\(\\s*${name}(?:\\s*[,\\)])`);
const owned = rules.filter(
  (rule) =>
    selectors(rule).some(supported) ||
    (selectors(rule).some((selector) => /::(?:before|after)\b/.test(selector)) &&
      declarations(rule).some(
        (decl) =>
          !decl.prop.startsWith('--') &&
          /var\(\s*--inner-card-(?:outline|decoration-opacity)\b/.test(decl.value),
      )),
);

describe('shared internal card decoration CSS contract', () => {
  it('owns only existing card pseudo-elements without important declarations', () => {
    expect(owned.length).toBeGreaterThan(0);
    for (const rule of owned) {
      expect(selectors(rule).every(supported), rule.selector).toBe(true);
      expect(
        declarations(rule).every((decl) => !decl.important),
        rule.selector,
      ).toBe(true);
    }
  });
  it.each(hosts)('%s has a non-interactive, switchable frame and corner layer', (host) => {
    for (const pseudo of ['before', 'after']) {
      const decls = owned
        .filter((rule) => selectors(rule).some((selector) => target(selector, host, pseudo)))
        .flatMap(declarations);
      const values = (property) =>
        decls.filter((decl) => decl.prop === property).map((decl) => decl.value);
      expect(values('content').some((value) => !/^(?:none|normal)$/i.test(value))).toBe(true);
      expect(values('pointer-events')).not.toHaveLength(0);
      expect(values('pointer-events').every((value) => value === 'none')).toBe(true);
      expect(
        values('opacity').length > 0 &&
          values('opacity').every((value) => uses('--inner-card-decoration-opacity').test(value)),
      ).toBe(true);
      if (pseudo === 'before')
        expect(values('clip-path').some((value) => /^polygon\s*\(/i.test(value))).toBe(true);
      expect(
        decls.some(
          (decl) => !decl.prop.startsWith('--') && uses('--inner-card-outline').test(decl.value),
        ),
      ).toBe(true);
    }
  });
  it('defines the independent opacity switch and distinct light/dark outline tokens', () => {
    const tokens = [];
    css.walkDecls(/^--inner-card-(outline|decoration-opacity)$/, (decl) => tokens.push(decl));
    expect(tokens.some((decl) => decl.prop === '--inner-card-decoration-opacity')).toBe(true);
    expect(tokens.every((decl) => !decl.important)).toBe(true);
    const modes = { light: [], dark: [] };
    for (const decl of tokens.filter((item) => item.prop === '--inner-card-outline')) {
      let context = '';
      for (let node = decl.parent; node; node = node.parent)
        context += ` ${node.selector || node.params || ''}`;
      if (/light/i.test(context)) modes.light.push(decl.value);
      if (
        /dark/i.test(context) ||
        (!/light/i.test(context) && /:root|\bhtml\b|\bbody\b/.test(context))
      )
        modes.dark.push(decl.value);
    }
    expect(modes.light.some((light) => modes.dark.some((dark) => light !== dark))).toBe(true);
  });
});
