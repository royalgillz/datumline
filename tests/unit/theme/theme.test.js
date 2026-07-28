// src/ui/theme.js: the dark-theme gate constant, resolveTheme and the
// helpers that read the gate, read and store the choice and apply a theme.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DARK_THEME_ENABLED,
  THEME_STORAGE_KEY,
  THEME_CHOICES,
  resolveTheme,
  getThemeGate,
  readThemeChoice,
  applyTheme,
  setThemeChoice,
  watchSystemTheme,
} from '@/ui/theme.js';
import { TOKEN_PAIRS } from '@/ui/tokenPairs.js';
import { parseTokens, checkTokenPairs } from '@/ui/contrast.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { THEME_CASES, fakeMatchMedia, REPO_ROOT } from '../helpers/tokens-theme-build.js';

const html = () => document.documentElement;

function storageThrows() {
  const err = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(err);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(err);
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(err);
}

beforeEach(() => {
  localStorage.clear();
  html().removeAttribute('data-theme');
  html().removeAttribute('data-dark-theme-gate');
  window.matchMedia = vi.fn(fakeMatchMedia(false));
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('gate constant', () => {
  // @spec UI-DS-THEME-002
  it('exports DARK_THEME_ENABLED as a boolean build-time constant', () => {
    expect(typeof DARK_THEME_ENABLED).toBe('boolean');
    const source = readFileSync(path.join(REPO_ROOT, 'src/ui/theme.js'), 'utf8');
    expect(source).toMatch(/export\s+const\s+DARK_THEME_ENABLED\s*=\s*(true|false)\s*;/);
  });

  // @spec UI-DS-THEME-003
  it('keeps the gate closed: no dark crawl or axe evidence exists yet, and opening it requires every dark pair to pass', () => {
    // Flip this expectation only together with the dark-theme crawl and axe
    // evidence (UI-DS-THEME-017), never on its own.
    expect(DARK_THEME_ENABLED).toBe(false);
    const tokens = parseTokens(readFileSync(path.join(REPO_ROOT, 'src/ui/tokens.css'), 'utf8'));
    const darkFailures = checkTokenPairs(tokens, TOKEN_PAIRS).filter((r) => r.theme === 'dark' && r.result === 'fail');
    if (DARK_THEME_ENABLED) expect(darkFailures).toEqual([]);
  });

  // @spec UI-DS-THEME-016
  it('stores the choice under groundline:theme with the choices system, light and dark', () => {
    expect(THEME_STORAGE_KEY).toBe('groundline:theme');
    expect(THEME_CHOICES).toEqual(['system', 'light', 'dark']);
  });
});

describe('resolveTheme decision table', () => {
  // @spec UI-DS-THEME-019, UI-DS-THEME-006, UI-DS-THEME-007, UI-DS-THEME-008, UI-DS-THEME-011, UI-DS-THEME-012, UI-DS-THEME-015
  it.each(THEME_CASES)('$name gives $expected', ({ gate, stored, storage, prefersDark, expected }) => {
    // Unavailable storage reaches resolveTheme as "nothing stored".
    const input = { gate, stored: storage === 'available' ? stored : null, prefersDark };
    expect(resolveTheme(input)).toBe(expected);
  });
});

describe('applying and reading the theme', () => {
  // @spec UI-DS-THEME-001
  it('applyTheme expresses the theme as data-theme on <html>', () => {
    applyTheme('dark');
    expect(html().getAttribute('data-theme')).toBe('dark');
    applyTheme('light');
    expect(html().getAttribute('data-theme')).toBe('light');
  });

  // @spec UI-DS-THEME-002
  it('getThemeGate reads data-dark-theme-gate from <html>', () => {
    html().setAttribute('data-dark-theme-gate', 'open');
    expect(getThemeGate()).toBe('open');
    html().setAttribute('data-dark-theme-gate', 'closed');
    expect(getThemeGate()).toBe('closed');
  });

  // @spec UI-DS-THEME-011
  it('readThemeChoice returns the stored groundline:theme choice', () => {
    localStorage.setItem('groundline:theme', 'dark');
    expect(readThemeChoice()).toBe('dark');
    localStorage.setItem('groundline:theme', 'system');
    expect(readThemeChoice()).toBe('system');
  });

  // @spec UI-DS-THEME-012
  it('readThemeChoice returns null when nothing is stored', () => {
    expect(readThemeChoice()).toBeNull();
  });

  // @spec UI-DS-THEME-016, UI-DS-THEME-012
  it('readThemeChoice returns null instead of throwing when storage throws', () => {
    storageThrows();
    expect(() => readThemeChoice()).not.toThrow();
    expect(readThemeChoice()).toBeNull();
  });

  // @spec UI-DS-THEME-016
  it('readThemeChoice returns null when the localStorage accessor itself throws', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    try {
      expect(() => readThemeChoice()).not.toThrow();
      expect(readThemeChoice()).toBeNull();
    } finally {
      if (descriptor) Object.defineProperty(window, 'localStorage', descriptor);
      else delete window.localStorage;
    }
  });

  // @spec UI-DS-THEME-015, UI-DS-THEME-016
  it('setThemeChoice applies and stores the choice; system follows prefers-color-scheme', () => {
    setThemeChoice('dark');
    expect(html().getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('groundline:theme')).toBe('dark');

    window.matchMedia = vi.fn(fakeMatchMedia(true));
    setThemeChoice('system');
    expect(localStorage.getItem('groundline:theme')).toBe('system');
    expect(html().getAttribute('data-theme')).toBe('dark');

    window.matchMedia = vi.fn(fakeMatchMedia(false));
    setThemeChoice('system');
    expect(html().getAttribute('data-theme')).toBe('light');

    setThemeChoice('light');
    expect(html().getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('groundline:theme')).toBe('light');
  });

  // @spec UI-DS-THEME-016
  it('setThemeChoice still applies the theme when storage throws', () => {
    storageThrows();
    expect(() => setThemeChoice('dark')).not.toThrow();
    expect(html().getAttribute('data-theme')).toBe('dark');
  });
});

describe('following the system colour scheme', () => {
  // A matchMedia whose prefers-color-scheme query keeps its change listeners,
  // so a test can fire an operating-system theme change.
  function liveMatchMedia(initialDark) {
    const listeners = new Set();
    const state = { dark: initialDark };
    const mql = {
      get matches() {
        return state.dark;
      },
      media: '(prefers-color-scheme: dark)',
      addEventListener: (type, fn) => type === 'change' && listeners.add(fn),
      removeEventListener: (type, fn) => type === 'change' && listeners.delete(fn),
    };
    window.matchMedia = vi.fn(() => mql);
    return {
      listeners,
      change(dark) {
        state.dark = dark;
        for (const fn of [...listeners]) fn({ matches: dark, media: mql.media });
      },
    };
  }

  // @spec UI-DS-THEME-015
  it('re-applies the theme on a prefers-color-scheme change while the gate is open and the choice is system', () => {
    html().setAttribute('data-dark-theme-gate', 'open');
    localStorage.setItem('groundline:theme', 'system');
    applyTheme('light');
    const media = liveMatchMedia(false);
    const stop = watchSystemTheme();
    media.change(true);
    expect(html().getAttribute('data-theme')).toBe('dark');
    media.change(false);
    expect(html().getAttribute('data-theme')).toBe('light');
    stop();
    expect(media.listeners.size).toBe(0);
    media.change(true);
    expect(html().getAttribute('data-theme')).toBe('light');
  });

  // @spec UI-DS-THEME-015
  it('follows the system when nothing is stored, the same as system', () => {
    html().setAttribute('data-dark-theme-gate', 'open');
    applyTheme('light');
    const media = liveMatchMedia(false);
    const stop = watchSystemTheme();
    media.change(true);
    expect(html().getAttribute('data-theme')).toBe('dark');
    stop();
  });

  // @spec UI-DS-THEME-015
  it('ignores a system change when light or dark is stored, or when the gate is closed', () => {
    for (const [gate, stored] of [
      ['open', 'light'],
      ['open', 'dark'],
      ['closed', 'system'],
      ['closed', null],
    ]) {
      html().setAttribute('data-dark-theme-gate', gate);
      localStorage.clear();
      if (stored) localStorage.setItem('groundline:theme', stored);
      const before = stored === 'dark' && gate === 'open' ? 'dark' : 'light';
      applyTheme(before);
      const media = liveMatchMedia(before === 'dark');
      const stop = watchSystemTheme();
      media.change(before !== 'dark');
      expect(html().getAttribute('data-theme'), `${gate} ${stored}`).toBe(before);
      stop();
    }
  });

  // @spec UI-DS-THEME-020
  it('leaves a theme the page pins alone on a system change, and follows again once the page stops pinning it', () => {
    html().setAttribute('data-dark-theme-gate', 'open');
    localStorage.setItem('groundline:theme', 'system');
    applyTheme('light');
    let pinned = true;
    const media = liveMatchMedia(false);
    const stop = watchSystemTheme({ isThemePinned: () => pinned });
    media.change(true);
    expect(html().getAttribute('data-theme')).toBe('light');
    pinned = false;
    media.change(false);
    media.change(true);
    expect(html().getAttribute('data-theme')).toBe('dark');
    stop();
  });

  // @spec UI-DS-THEME-015
  it('never throws when matchMedia is missing or storage throws', () => {
    html().setAttribute('data-dark-theme-gate', 'open');
    const saved = window.matchMedia;
    try {
      delete window.matchMedia;
      expect(() => watchSystemTheme()()).not.toThrow();
    } finally {
      window.matchMedia = saved;
    }
    const media = liveMatchMedia(false);
    storageThrows();
    const stop = watchSystemTheme();
    expect(() => media.change(true)).not.toThrow();
    // Storage unavailable reads as nothing stored: the system is followed.
    expect(html().getAttribute('data-theme')).toBe('dark');
    stop();
  });
});
