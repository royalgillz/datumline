/*
 * Groundline theme before first paint. An external classic script, loaded
 * in <head> before the app bundle (never inline, so a Content Security
 * Policy needs no unsafe-inline). It cannot import modules, so it repeats
 * the decision of resolveTheme in src/ui/theme.js; one shared unit-test
 * table runs both against every combination of gate, stored choice,
 * storage availability and colour-scheme preference.
 *
 * Gate closed (or missing): light, ignoring any stored choice (which is
 * kept, never deleted) and prefers-color-scheme.
 * Gate open: the stored "light" or "dark", otherwise prefers-color-scheme.
 *
 * @spec UI-DS-THEME-005, UI-DS-THEME-006, UI-DS-THEME-007, UI-DS-THEME-008, UI-DS-THEME-011, UI-DS-THEME-012, UI-DS-THEME-016, UI-DS-THEME-019
 */
(function () {
  var root = document.documentElement;
  var theme = 'light';

  if (root.getAttribute('data-dark-theme-gate') === 'open') {
    var stored = null;
    try {
      stored = window.localStorage.getItem('groundline:theme');
    } catch (e) {
      stored = null;
    }
    if (stored === 'light' || stored === 'dark') {
      theme = stored;
    } else {
      try {
        theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      } catch (e) {
        theme = 'light';
      }
    }
  }

  root.setAttribute('data-theme', theme);
})();
