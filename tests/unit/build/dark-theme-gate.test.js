// @vitest-environment node
// The dark-theme gate transform maps the DARK_THEME_ENABLED declaration in
// src/ui/theme.js to <html data-dark-theme-gate>: `true` gives "open",
// `false` gives "closed", and a missing file or a malformed declaration
// fails closed. node:fs is replaced for src/ui/theme.js only, so each case
// feeds the real vite.web.config.js transform a different theme source.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { flattenPlugins, resolveConfig, repoPath } from '../helpers/tokens-theme-build.js';

const themeFile = vi.hoisted(() => ({ source: null }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  const isTheme = (p) => String(p).replace(/\\/g, '/').endsWith('src/ui/theme.js');
  const readFileSync = (p, ...rest) => (isTheme(p) && themeFile.source !== null ? themeFile.source : actual.readFileSync(p, ...rest));
  const existsSync = (p) => (isTheme(p) ? themeFile.source !== null : actual.existsSync(p));
  return { ...actual, readFileSync, existsSync, default: { ...actual, readFileSync, existsSync } };
});

let plugins;

beforeAll(async () => {
  const config = await resolveConfig(await import('../../../vite.web.config.js'));
  plugins = flattenPlugins(config.plugins);
});

beforeEach(() => {
  themeFile.source = null;
});

async function gateFor(html) {
  const ctx = { path: '/index.html', filename: repoPath('web/index.html') };
  const values = [];
  let output = null;
  for (const plugin of plugins.filter((p) => p && p.transformIndexHtml)) {
    const hook = plugin.transformIndexHtml;
    const handler = typeof hook === 'function' ? hook : hook.handler;
    const out = await handler.call({}, html, ctx);
    const text = typeof out === 'string' ? out : typeof out?.html === 'string' ? out.html : null;
    if (text != null && /<html\b[^>]*data-dark-theme-gate/i.test(text)) {
      output = text;
      values.push(...[...text.match(/<html\b[^>]*>/i)[0].matchAll(/data-dark-theme-gate\s*=\s*"([^"]*)"/gi)].map((m) => m[1]));
    }
  }
  return { values, output };
}

const ENTRY = '<!doctype html><html lang="en"><head></head><body></body></html>';

describe('DARK_THEME_ENABLED to data-dark-theme-gate', () => {
  // @spec UI-DS-THEME-004
  it('writes "open" exactly once when theme.js declares DARK_THEME_ENABLED = true', async () => {
    themeFile.source = "export const DARK_THEME_ENABLED = true;\nexport const THEME_STORAGE_KEY = 'groundline:theme';\n";
    const { values, output } = await gateFor(ENTRY);
    expect(values).toEqual(['open']);
    expect(output.match(/data-dark-theme-gate=/g)).toHaveLength(1);
    expect(output).toMatch(/<html lang="en" data-dark-theme-gate="open">/);
  });

  // @spec UI-DS-THEME-004
  it('writes "closed" when theme.js declares DARK_THEME_ENABLED = false, replacing an "open" already in the entry', async () => {
    themeFile.source = 'export const DARK_THEME_ENABLED = false;\n';
    const { values } = await gateFor('<!doctype html><html lang="en" data-dark-theme-gate="open"><head></head></html>');
    expect(values).toEqual(['closed']);
  });

  // @spec UI-DS-THEME-004
  it('fails closed for a missing theme.js or a malformed declaration', async () => {
    for (const source of [
      null,
      'export const DARK_THEME_ENABLED = "true";\n',
      'export let DARK_THEME_ENABLED = 1;\n',
      'const DARK_THEME_ENABLED = true;\n',
      '// nothing declared\n',
    ]) {
      themeFile.source = source;
      const { values } = await gateFor('<!doctype html><html lang="en" data-dark-theme-gate="open"><head></head></html>');
      expect(values, String(source)).toEqual(['closed']);
    }
  });
});
