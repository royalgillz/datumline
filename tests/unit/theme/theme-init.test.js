// @vitest-environment node
// web/public/theme-init.js, the classic script that applies the theme before
// first paint. Each case loads it into a fresh jsdom document and runs it
// against the same decision table as resolveTheme (UI-DS-THEME-019).
import { describe, it, expect, beforeAll } from 'vitest';
import { JSDOM } from 'jsdom';
import { readRepoFile, repoFileExists, stripComments, THEME_CASES, fakeMatchMedia } from '../helpers/tokens-theme-build.js';

const SCRIPT = 'web/public/theme-init.js';
let source;

beforeAll(() => {
  source = readRepoFile(SCRIPT);
});

// storage: 'available' | 'throws' (the localStorage accessor throws) |
// 'getItem-throws' (the object exists but every call throws).
function runThemeInit({ gate, stored, storage, prefersDark, matchMedia = true }) {
  const gateAttr = gate == null ? '' : ` data-dark-theme-gate="${gate}"`;
  const dom = new JSDOM(`<!doctype html><html lang="en"${gateAttr}><head></head><body></body></html>`, {
    url: 'http://localhost:5174/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  if (stored != null) window.localStorage.setItem('groundline:theme', stored);
  if (matchMedia) window.matchMedia = fakeMatchMedia(prefersDark);
  else window.matchMedia = undefined;
  if (storage === 'throws') {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new window.DOMException('The operation is insecure.', 'SecurityError');
      },
    });
  } else if (storage === 'getItem-throws') {
    const thrower = () => {
      throw new window.DOMException('The operation is insecure.', 'SecurityError');
    };
    window.Storage.prototype.getItem = thrower;
    window.Storage.prototype.setItem = thrower;
    window.Storage.prototype.removeItem = thrower;
  }
  let error = null;
  try {
    window.eval(source);
  } catch (e) {
    error = e;
  }
  const theme = window.document.documentElement.getAttribute('data-theme');
  return { dom, window, theme, error };
}

describe('theme-init.js file', () => {
  // @spec UI-DS-THEME-005
  it('is an external classic script with no module syntax', () => {
    expect(repoFileExists(SCRIPT)).toBe(true);
    const code = stripComments(source);
    expect(code).not.toMatch(/^\s*import[\s{*'"]/m);
    expect(code).not.toMatch(/^\s*export\s/m);
    expect(code).not.toMatch(/import\s*\(/);
    expect(code).not.toMatch(/import\.meta/);
  });
});

describe('theme-init.js decision table', () => {
  // @spec UI-DS-THEME-019, UI-DS-THEME-006, UI-DS-THEME-008, UI-DS-THEME-011, UI-DS-THEME-012
  it.each(THEME_CASES)('$name gives $expected', (row) => {
    const { theme, error } = runThemeInit(row);
    expect(error).toBeNull();
    expect(theme).toBe(row.expected);
  });

  // @spec UI-DS-THEME-019
  it('chooses the same theme as resolveTheme for every combination', async () => {
    const { resolveTheme } = await import('@/ui/theme.js');
    const mismatches = [];
    for (const row of THEME_CASES) {
      const fromScript = runThemeInit(row).theme;
      const fromModule = resolveTheme({ gate: row.gate, stored: row.storage === 'available' ? row.stored : null, prefersDark: row.prefersDark });
      if (fromScript !== fromModule) mismatches.push(`${row.name}: theme-init ${fromScript}, resolveTheme ${fromModule}`);
    }
    expect(mismatches).toEqual([]);
  });
});

describe('theme-init.js storage handling', () => {
  // @spec UI-DS-THEME-007
  it('keeps a stored groundline:theme value while the gate is closed', () => {
    for (const stored of ['dark', 'light', 'system']) {
      const { theme, window } = runThemeInit({ gate: 'closed', stored, storage: 'available', prefersDark: true });
      expect(theme).toBe('light');
      expect(window.localStorage.getItem('groundline:theme')).toBe(stored);
    }
  });

  // @spec UI-DS-THEME-016, UI-DS-THEME-012
  it('falls back to prefers-color-scheme without throwing when getItem throws', () => {
    for (const prefersDark of [true, false]) {
      const { theme, error } = runThemeInit({ gate: 'open', stored: 'light', storage: 'getItem-throws', prefersDark });
      expect(error).toBeNull();
      expect(theme).toBe(prefersDark ? 'dark' : 'light');
    }
  });

  // @spec UI-DS-THEME-016
  it('still sets a theme when the gate is closed and storage throws', () => {
    for (const storage of ['throws', 'getItem-throws']) {
      const { theme, error } = runThemeInit({ gate: 'closed', stored: 'dark', storage, prefersDark: true });
      expect(error).toBeNull();
      expect(theme).toBe('light');
    }
  });
});
