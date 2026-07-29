// The app shell skip link (UI-NAV App Shell, Skip link; UI-DS elevation and
// tokens): its href is the current route's own address, activating it only
// moves focus to the main region, and the shell draws it with the elevation
// token, never a Tailwind default shadow.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { SkipLink } from '@/shell/SkipLink.jsx';
import { matchRoute } from '@/shell/routes.js';
import { renderInApp, setInitialHash } from '../helpers/routing.jsx';
import { renderShell, resetBrowserState, routeTargetOf } from '../helpers/shell.jsx';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SKIP_NAME = /skip to main content/i;

// Tailwind's default shadow scale and arbitrary shadows; only the elevation
// tokens shadow-e0..e3 and shadow-none are allowed.
const DEFAULT_SHADOW = /(?<![\w-])(?:[\w-]+:)*shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner|\[[^\]]*\])(?![\w-])/g;

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

function shellFiles(dir = path.join(repoRoot, 'src/shell')) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...shellFiles(abs));
    else if (/\.(js|jsx)$/.test(name)) out.push(abs);
  }
  return out;
}

function renderSkipLinkInApp(hash) {
  renderInApp(
    <>
      <SkipLink />
      <main id="main-content" tabIndex={-1}>
        <h1>Page</h1>
      </main>
    </>,
    { role: 'qa_lead', hash },
  );
  return screen.getByRole('link', { name: SKIP_NAME });
}

beforeEach(() => {
  resetBrowserState();
});

describe('skip link target', () => {
  // @spec UI-NAV-SHELL-026
  it('links to the current route in the app, never to "#main-content"', () => {
    const skip = renderSkipLinkInApp('#/evaluations/EV-1034?focus=sla');
    expect(skip).toHaveAttribute('aria-controls', 'main-content');
    expect(skip).toHaveAttribute('href', '#/evaluations/EV-1034?focus=sla');
    expect(skip.getAttribute('href')).not.toContain('main-content');
  });

  // @spec UI-NAV-SHELL-026
  it('links to the preview route itself inside the shell preview', async () => {
    await renderShell({ role: 'qas', path: '#/pipeline' });
    const skip = screen.getByRole('link', { name: SKIP_NAME });
    const href = skip.getAttribute('href') ?? '';
    expect(href.startsWith('#/dev/shell?')).toBe(true);
    expect(routeTargetOf(href)).toBe('#/pipeline');
    expect(new URLSearchParams(href.split('?')[1]).get('role')).toBe('qas');
    expect(matchRoute(routeTargetOf(href)).routeId).toBe('pipeline');
  });
});

describe('activating the skip link', () => {
  // @spec UI-NAV-SHELL-025
  it('moves focus to main on a plain click and on a modified click, with no route change or history entry', () => {
    setInitialHash('#/work');
    const skip = renderSkipLinkInApp('#/work');
    const main = document.getElementById('main-content');
    const length = window.history.length;
    for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
      document.body.focus();
      fireEvent.click(skip, modifiers);
      expect(main, JSON.stringify(modifiers)).toHaveFocus();
      expect(window.location.hash, JSON.stringify(modifiers)).toBe('#/work');
    }
    expect(window.history.length).toBe(length);
  });

  // @spec UI-NAV-SHELL-019, UI-NAV-SHELL-025
  it('moves focus to main with Enter in the shell preview and keeps the preview route', async () => {
    const { user } = await renderShell({ role: 'ops_personnel', path: '#/work' });
    const before = window.location.hash;
    const length = window.history.length;
    document.body.focus();
    await user.tab();
    const skip = screen.getByRole('link', { name: SKIP_NAME });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe(before);
    expect(window.history.length).toBe(length);
  });
});

describe('skip link elevation', () => {
  // @spec UI-DS-STYLE-012, UI-DS-TOKEN-003
  it('draws the focused skip link with the e2 elevation token, not a Tailwind default shadow', () => {
    const skip = renderSkipLinkInApp('#/work');
    const classes = skip.className.split(/\s+/);
    expect(classes).toContain('shadow-e2');
    expect(skip.className.match(DEFAULT_SHADOW)).toBeNull();
  });

  // @spec UI-DS-STYLE-012, UI-DS-TOKEN-003
  it('uses only the elevation tokens shadow-e0..e3 (or shadow-none) anywhere in src/shell', () => {
    expect('shadow-md focus:shadow-lg shadow-[0_1px_2px_black]'.match(DEFAULT_SHADOW)).toHaveLength(3);
    expect('shadow-e1 shadow-e2 shadow-none'.match(DEFAULT_SHADOW)).toBeNull();
    const files = shellFiles();
    expect(files.length).toBeGreaterThanOrEqual(10);
    const offenders = [];
    for (const abs of files) {
      const hits = stripComments(readFileSync(abs, 'utf8')).match(DEFAULT_SHADOW) ?? [];
      for (const hit of hits) offenders.push(`${path.relative(repoRoot, abs)}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('skip link surface', () => {
  // @spec UI-DS-TOKEN-033
  it('paints the focused skip link on the raised surface, which the dark theme makes lighter than --surface', () => {
    const skip = renderSkipLinkInApp('#/work');
    const classes = skip.className.split(/\s+/);
    expect(classes).toContain('bg-surface-raised');
    expect(classes).not.toContain('bg-surface');
    // The dark theme gives --surface-raised its own, lighter value.
    const tokens = readFileSync(path.join(repoRoot, 'src/ui/tokens.css'), 'utf8');
    const dark = tokens.slice(tokens.indexOf('[data-theme="dark"]'));
    expect(dark).toMatch(/--surface-raised:\s*#[0-9A-Fa-f]{6}/);
  });
});
