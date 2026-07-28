// @vitest-environment node
// web/index.html, the Groundline HTML entry, beside the V1.103 index.html.
import { describe, it, expect, beforeAll } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { readRepoFile, repoFileExists, repoPath } from '../helpers/tokens-theme-build.js';

const ENTRY = 'web/index.html';
let source;
let doc;

beforeAll(() => {
  source = readRepoFile(ENTRY);
  doc = new JSDOM(source).window.document;
});

const scripts = () => [...doc.querySelectorAll('script')];
const iconLinks = () => [...doc.querySelectorAll('link[href]')].filter((l) => /icon/i.test(l.getAttribute('rel') ?? ''));

describe('web/index.html', () => {
  // @spec UI-DS-A11Y-023
  it('declares <html lang="en">', () => {
    expect(doc.documentElement.getAttribute('lang')).toBe('en');
  });

  // @spec UI-DS-BUILD-004
  it('carries the Groundline title, the favicon links, the gate attribute and theme-init.js before the app bundle', () => {
    expect(doc.title).toBe('Groundline');
    expect(doc.documentElement.hasAttribute('data-dark-theme-gate')).toBe(true);
    expect(['open', 'closed']).toContain(doc.documentElement.getAttribute('data-dark-theme-gate'));
    const hrefs = iconLinks().map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/brand/g1-favicon.svg');
    expect(hrefs).toContain('/brand/g1-appicon.svg');
    const srcs = scripts().map((s) => s.getAttribute('src'));
    expect(srcs.indexOf('/theme-init.js')).toBeGreaterThanOrEqual(0);
    const bundle = srcs.findIndex((s) => /(^|\/)src\/app\/main\.jsx$/.test(s ?? ''));
    expect(bundle).toBeGreaterThan(srcs.indexOf('/theme-init.js'));
  });

  // @spec UI-DS-BRAND-013
  it('declares g1-favicon.svg as the SVG favicon, served from web/public/brand', () => {
    const favicon = iconLinks().find((l) => l.getAttribute('href') === '/brand/g1-favicon.svg');
    expect(favicon).toBeDefined();
    expect(favicon.getAttribute('rel').split(/\s+/)).toContain('icon');
    expect(favicon.getAttribute('type')).toBe('image/svg+xml');
    expect(repoFileExists('web/public/brand/g1-favicon.svg')).toBe(true);
    expect(readFileSync(repoPath('web/public/brand/g1-favicon.svg'))).toEqual(readFileSync(repoPath('docs/research/brand/groundline/g1-favicon.svg')));
  });

  // @spec UI-DS-BRAND-014
  it('declares g1-appicon.svg as the app icon, served from web/public/brand', () => {
    const appIcon = iconLinks().find((l) => l.getAttribute('href') === '/brand/g1-appicon.svg');
    expect(appIcon).toBeDefined();
    expect(appIcon.getAttribute('rel')).toMatch(/apple-touch-icon|icon/);
    expect(repoFileExists('web/public/brand/g1-appicon.svg')).toBe(true);
    expect(readFileSync(repoPath('web/public/brand/g1-appicon.svg'))).toEqual(readFileSync(repoPath('docs/research/brand/groundline/g1-appicon.svg')));
  });

  // @spec UI-DS-BUILD-017, UI-DS-THEME-005
  it('loads /theme-init.js as a blocking classic script in <head>, then src/app/main.jsx as the one module script', () => {
    const all = scripts();
    const init = all.find((s) => s.getAttribute('src') === '/theme-init.js');
    expect(init, '<script src="/theme-init.js">').toBeDefined();
    expect(init.parentElement.tagName).toBe('HEAD');
    expect(init.hasAttribute('type') ? init.getAttribute('type') : 'text/javascript').toMatch(/^(text\/javascript|)$/);
    expect(init.hasAttribute('async')).toBe(false);
    expect(init.hasAttribute('defer')).toBe(false);

    const modules = all.filter((s) => s.getAttribute('type') === 'module');
    expect(modules).toHaveLength(1);
    const src = modules[0].getAttribute('src');
    expect(['/src/app/main.jsx', '../src/app/main.jsx']).toContain(src);
    expect(all.indexOf(modules[0])).toBeGreaterThan(all.indexOf(init));
  });

  // @spec UI-DS-THEME-005
  it('has no inline script', () => {
    for (const s of scripts()) {
      expect(s.hasAttribute('src'), 'every script is external').toBe(true);
      expect(s.textContent.trim()).toBe('');
    }
  });

  // @spec UI-DS-BUILD-001, UI-DS-BUILD-011
  it('loads nothing from the internet: no Tailwind CDN script and no external script, stylesheet or font URL', () => {
    expect(source).not.toMatch(/cdn\.tailwindcss\.com/i);
    const urls = [...doc.querySelectorAll('[src], link[href]')].map((el) => el.getAttribute('src') ?? el.getAttribute('href'));
    for (const url of urls) expect(url, url).not.toMatch(/^(https?:)?\/\//i);
  });

  // @spec UI-DS-BUILD-003
  it('sits beside the V1.103 index.html, which still loads the V1.103 app', () => {
    expect(repoFileExists('index.html')).toBe(true);
    const v1 = readRepoFile('index.html');
    expect(v1).toContain("src='/src/main.jsx'");
    expect(v1).toContain('CARE NETWORK QA Local Test');
    expect(source).not.toContain('/src/main.jsx');
  });
});
