// Theme selection and the dark-theme gate.
//
// The active theme is data-theme="light" | "dark" on <html>. The dark theme
// is built but gated by the build-time constant DARK_THEME_ENABLED, which
// vite.web.config.js writes into web/index.html as data-dark-theme-gate.
// web/public/theme-init.js repeats the decision of resolveTheme before first
// paint; one shared unit-test table holds the two equal.
import { readStored, writeStored } from './storage.js';

// Stays false until the Playwright crawl and the axe run report zero
// failures in both themes and every gating token pair passes (UI-DS-THEME-003).
// @spec UI-DS-THEME-002, UI-DS-THEME-003
export const DARK_THEME_ENABLED = false;

export const THEME_STORAGE_KEY = 'groundline:theme';

export const THEME_CHOICES = Object.freeze(['system', 'light', 'dark']);

// The theme for a gate ('open' | 'closed'), a stored choice ('system',
// 'light', 'dark' or null when nothing is stored or storage is unavailable)
// and the colour-scheme preference. A closed gate always gives light.
// @spec UI-DS-THEME-019, UI-DS-THEME-006, UI-DS-THEME-007, UI-DS-THEME-008, UI-DS-THEME-011, UI-DS-THEME-012, UI-DS-THEME-015
export function resolveTheme({ gate, stored, prefersDark }) {
  if (gate !== 'open') return 'light';
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

// The gate as written into <html> by the build. A missing or unexpected
// value reads as closed, the same as theme-init.js.
// @spec UI-DS-THEME-002, UI-DS-THEME-004
export function getThemeGate() {
  try {
    return document.documentElement.getAttribute('data-dark-theme-gate') === 'open' ? 'open' : 'closed';
  } catch {
    return 'closed';
  }
}

// The stored choice, or null when nothing valid is stored or storage is
// unavailable. Never throws.
// @spec UI-DS-THEME-011, UI-DS-THEME-012, UI-DS-THEME-016
export function readThemeChoice() {
  const value = readStored(THEME_STORAGE_KEY);
  return THEME_CHOICES.includes(value) ? value : null;
}

function prefersDarkScheme() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

// Expresses a theme as data-theme on <html>. Anything other than 'dark'
// applies the light theme.
// @spec UI-DS-THEME-001
export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
}

// Applies and stores the user's choice (the user menu offers it only while
// the gate is open). 'system' follows prefers-color-scheme.
// The theme is applied even when storage is unavailable.
// @spec UI-DS-THEME-014, UI-DS-THEME-015, UI-DS-THEME-016
export function setThemeChoice(choice) {
  const value = THEME_CHOICES.includes(choice) ? choice : 'system';
  writeStored(THEME_STORAGE_KEY, value);
  applyTheme(resolveTheme({ gate: 'open', stored: value, prefersDark: prefersDarkScheme() }));
}

// Follows the operating system's colour scheme for the rest of the session:
// on every prefers-color-scheme change, while the gate is open and the
// stored choice is "system" (or nothing is stored), the theme is resolved
// again and applied. A stored "light" or "dark", or a closed gate, is left
// alone, and so is a theme the current page pins (`isThemePinned()` true:
// the development routes set the theme from their `theme` parameter).
// Returns a function that stops following; never throws.
// @spec UI-DS-THEME-015, UI-DS-THEME-020
export function watchSystemTheme({ isThemePinned } = {}) {
  let query;
  try {
    query = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  } catch {
    query = null;
  }
  if (!query) return () => {};
  const onChange = (event) => {
    try {
      if (getThemeGate() !== 'open') return;
      if (typeof isThemePinned === 'function' && isThemePinned()) return;
      const stored = readThemeChoice();
      if (stored !== null && stored !== 'system') return;
      applyTheme(resolveTheme({ gate: 'open', stored, prefersDark: Boolean(event?.matches) }));
    } catch {
      // A failed re-resolve keeps the theme already applied.
    }
  };
  try {
    if (query.addEventListener) query.addEventListener('change', onChange);
    else if (query.addListener) query.addListener(onChange);
  } catch {
    return () => {};
  }
  return () => {
    try {
      if (query.removeEventListener) query.removeEventListener('change', onChange);
      else if (query.removeListener) query.removeListener(onChange);
    } catch {
      // Nothing to undo.
    }
  };
}
