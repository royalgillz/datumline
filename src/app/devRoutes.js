// The development-only routes: the design-system gallery (#/dev/gallery,
// UI-DS) and the shell preview (#/dev/shell, UI-NAV). They are not entries of
// the route table; the app matches them here, before the route table, and only
// while import.meta.env.DEV is true. Each page module is loaded with a dynamic
// import inside an import.meta.env.DEV branch, so a production build (where
// Vite replaces the flag with false) drops the branch and ships neither the
// pages nor their fixtures.
import { parseLocation } from '../shell/routes.js';

const DEV_PATHS = Object.freeze({
  '#/dev/gallery': 'gallery',
  '#/dev/shell': 'shell',
});

/**
 * The development route a hash names, as `{ id, query }` (`id` "gallery" or
 * "shell", `query` the decoded query parameters), or null for any other hash
 * and whenever import.meta.env.DEV is false.
 * @spec UI-NAV-ROUTE-033, UI-DS-DEV-001, UI-DS-DEV-002, UI-NAV-DEV-001, UI-NAV-DEV-002
 */
export function matchDevRoute(hash) {
  if (!import.meta.env.DEV) return null;
  const { path, query } = parseLocation(hash);
  const id = Object.hasOwn(DEV_PATHS, path) ? DEV_PATHS[path] : null;
  return id ? { id, query } : null;
}

/**
 * Loads a development route's page: a promise of `{ default: PageComponent }`
 * (the shape React.lazy takes), or null for an unknown id and whenever
 * import.meta.env.DEV is false.
 * @spec UI-NAV-ROUTE-033, UI-DS-DEV-002, UI-NAV-DEV-002
 */
export function loadDevRoute(id) {
  if (import.meta.env.DEV) {
    if (id === 'gallery') return import('../ui/dev/DesignGallery.jsx').then((mod) => ({ default: mod.DesignGallery }));
    if (id === 'shell') return import('../shell/dev/ShellPreview.jsx').then((mod) => ({ default: mod.ShellPreview }));
  }
  return null;
}
