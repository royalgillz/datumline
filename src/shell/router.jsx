// The router context: the only code that reads or writes the browser hash.
// Components read the location and build links through useRouter(), so the
// shell preview can reuse the real shell with its own provider, and the
// unsaved-changes guard attaches to navigate and the hash listener in one
// place.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildQuery, matchRoute, parseLocation } from './routes.js';
import { useUnsavedChangesRegistry } from './unsavedChanges.jsx';

const HOME = '#/work';

const RouterContext = createContext(null);

/**
 * A route hash in canonical form: "#/..." with "#/" and an empty hash
 * redirected to My Work.
 * @spec UI-NAV-ROUTE-005
 */
function normalizeRouteHash(hash) {
  let text = hash == null ? '' : String(hash);
  if (text.startsWith('/')) text = `#${text}`;
  if (text !== '' && !text.startsWith('#')) text = `#/${text}`;
  const pathPart = text.split('?')[0];
  if (pathPart === '' || pathPart === '#' || pathPart === '#/') return HOME;
  return text;
}

function makeRouterValue(hash, navigate, hrefFor, previousHash = null) {
  const { path, query } = parseLocation(hash);
  return { location: { path, query, hash }, match: matchRoute(hash), navigate, hrefFor, previousHash };
}

function readBrowserHash() {
  return window.location.hash;
}

function browserUrl(hash) {
  return `${window.location.pathname}${window.location.search}${hash}`;
}

/** Whether two route hashes stay inside one form: the same route path, only the query differs (step, focus, filters). */
function sameRoutePath(a, b) {
  return parseLocation(a).path === parseLocation(b).path;
}

/**
 * The app's router: maps `to` to the browser hash one to one, pushes a
 * history entry per route change (replaces with `{ replace: true }`), follows
 * hash changes made outside the router (Back, Forward, a typed URL), and
 * redirects "#/" and an empty hash to "#/work".
 * - A navigation to the hash already shown is a no-op: nothing is pushed and
 *   no guard runs.
 * - A non-forced move to another route path asks the unsaved-changes
 *   registry first; the same move by Back or Forward restores the shown hash
 *   with replaceState, asks, and replays the move if the user leaves.
 * - A same-form move skips the guard and keeps `formKey`: a change of the
 *   query alone, or `{ sameForm: true }` (the first-save replace of
 *   #/evaluations/new by the created evaluation). Every other move to another
 *   route path changes `formKey`, which keys the routed page.
 * - A forced navigation (`{ forced: true, reason }`) replaces the route; with
 *   a dirty form it waits behind the forced-navigation dialog (no toast: the
 *   dialog carries the reason), otherwise it hands its reason to
 *   `onForcedNavigation`, which shows it as a toast.
 * - After `forceLeave(hash, reason)`, every move from `hash` to another route
 *   path (a link, Back or Forward) is such a forced navigation: the route of
 *   a record no longer visible, kept in place for a dirty form.
 * @spec UI-NAV-ROUTE-005, UI-NAV-ROUTE-032, UI-NAV-URL-003, UI-NAV-FORCED-001, UI-NAV-FORCED-002, UI-NAV-FORCED-004, UI-NAV-FORCED-005, UI-NAV-FORCED-008
 * @spec UI-NAV-DIRTY-004, UI-NAV-DIRTY-005, UI-NAV-DIRTY-009, UI-NAV-DIRTY-010, UI-NAV-DIRTY-011, UI-NAV-DIRTY-012, UI-NAV-GUARD-009, UI-NAV-GUARD-010, UI-NAV-GUARD-011, UI-NAV-SHELL-022
 */
export function HashRouterProvider({ children, onForcedNavigation }) {
  const registry = useUnsavedChangesRegistry();
  const [shown, setShown] = useState(() => ({ hash: normalizeRouteHash(readBrowserHash()), formKey: 0 }));
  const hash = shown.hash;
  const current = useRef(hash);
  current.current = hash;
  const guardRef = useRef(registry);
  guardRef.current = registry;
  const restoring = useRef(false);
  // A route whose record is no longer visible: leaving it is a forced navigation with this reason.
  const forcedLeave = useRef(null); // { hash, reason } | null
  const leavingReason = (from, next) =>
    forcedLeave.current?.hash === from && !sameRoutePath(from, next) ? forcedLeave.current.reason : null;

  const show = useCallback((next, sameForm = false) => {
    current.current = next;
    setShown((prev) =>
      prev.hash === next ? prev : { hash: next, formKey: sameForm || sameRoutePath(prev.hash, next) ? prev.formKey : prev.formKey + 1 },
    );
  }, []);

  const syncFromBrowser = useCallback(() => {
    const raw = readBrowserHash();
    const next = normalizeRouteHash(raw);
    if (next !== raw) window.history.replaceState(window.history.state, '', browserUrl(next));
    const from = current.current;
    if (next === from) return;
    const guard = guardRef.current;
    if (guard && !sameRoutePath(from, next) && guard.hasDirty()) {
      // Back and Forward cannot be cancelled: restore the shown hash, ask, and replay on leave.
      window.history.replaceState(window.history.state, '', browserUrl(from));
      if (restoring.current) return;
      restoring.current = true;
      const reason = leavingReason(from, next);
      (reason ? guard.forcedMove(reason) : guard.confirm()).then((leave) => {
        restoring.current = false;
        if (!leave) return;
        window.history.replaceState(window.history.state, '', browserUrl(next));
        show(next);
      });
      return;
    }
    show(next);
  }, [show]);

  useLayoutEffect(() => {
    syncFromBrowser();
  }, [syncFromBrowser]);

  useEffect(() => {
    window.addEventListener('hashchange', syncFromBrowser);
    window.addEventListener('popstate', syncFromBrowser);
    return () => {
      window.removeEventListener('hashchange', syncFromBrowser);
      window.removeEventListener('popstate', syncFromBrowser);
    };
  }, [syncFromBrowser]);

  const forcedHandler = useRef(onForcedNavigation);
  forcedHandler.current = onForcedNavigation;

  const navigate = useCallback(
    (to, givenOptions = {}) => {
      const next = normalizeRouteHash(to);
      const guard = guardRef.current;
      const reason = givenOptions.forced ? null : leavingReason(current.current, next);
      const options = reason ? { forced: true, reason } : givenOptions;
      if (options.forced) {
        const move = (withToast) => {
          window.history.replaceState(window.history.state, '', browserUrl(next));
          show(next);
          if (withToast && options.reason) forcedHandler.current?.(options.reason);
        };
        if (guard?.hasDirty()) guard.forcedMove(options.reason).then(() => move(false));
        else move(true);
        return;
      }
      const from = current.current;
      if (next === from && next === readBrowserHash()) return;
      const apply = () => {
        if (options.replace) window.history.replaceState(window.history.state, '', browserUrl(next));
        else window.history.pushState(null, '', browserUrl(next));
        show(next, Boolean(options.sameForm));
      };
      if (!guard || options.sameForm || sameRoutePath(from, next) || !guard.hasDirty()) apply();
      else
        guard.confirm().then((leave) => {
          if (leave) apply();
        });
    },
    [show],
  );

  const hrefFor = useCallback((to) => normalizeRouteHash(to), []);

  /** Make every move away from `hash` (in-app, Back or Forward) a forced navigation with `reason`; null clears it. */
  // @spec UI-NAV-FORCED-002, UI-NAV-FORCED-005
  const forceLeave = useCallback((hashToLeave, reason) => {
    forcedLeave.current = hashToLeave ? { hash: hashToLeave, reason } : null;
  }, []);

  // The route this tab showed before the current one, for a record guard's link back.
  // @spec UI-NAV-ROUTE-038
  const routes = useRef({ current: hash, previous: null });
  if (routes.current.current !== hash) routes.current = { current: hash, previous: routes.current.current };
  const previousHash = routes.current.previous;

  const formKey = shown.formKey;
  const value = useMemo(
    () => ({ ...makeRouterValue(hash, navigate, hrefFor, previousHash), formKey, forceLeave }),
    [hash, navigate, hrefFor, previousHash, formKey, forceLeave],
  );
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

/**
 * The shell preview's router: the route lives in the `path` parameter of the
 * enclosing router's location (for example "#/dev/shell?path=%23%2Fwork&role=qas"),
 * so every link and navigation inside the preview rewrites only `path` and
 * keeps the other parameters. Without an enclosing router it keeps the route
 * in memory, starting from `initialPath` (#/work when absent), and never
 * touches the browser hash.
 * @spec UI-NAV-DEV-008, UI-NAV-DEV-009, UI-NAV-DEV-013
 */
export function PreviewRouterProvider({ children, param = 'path', initialPath }) {
  const outer = useContext(RouterContext);
  const [memoryPath, setMemoryPath] = useState(() => normalizeRouteHash(initialPath));

  const outerPath = outer?.location.path;
  const outerQuery = outer?.location.query;
  const outerNavigate = outer?.navigate;
  const outerHrefFor = outer?.hrefFor;
  const hash = normalizeRouteHash(outer ? outerQuery?.[param] : memoryPath);

  const outerTarget = useCallback(
    (to) => `${outerPath}${buildQuery({ ...outerQuery, [param]: normalizeRouteHash(to) })}`,
    [outerPath, outerQuery, param],
  );

  const navigate = useCallback(
    (to, options = {}) => {
      if (outerNavigate) outerNavigate(outerTarget(to), options);
      else setMemoryPath(normalizeRouteHash(to));
    },
    [outerNavigate, outerTarget],
  );

  const hrefFor = useCallback(
    (to) => (outerHrefFor ? outerHrefFor(outerTarget(to)) : normalizeRouteHash(to)),
    [outerHrefFor, outerTarget],
  );

  const value = useMemo(() => makeRouterValue(hash, navigate, hrefFor), [hash, navigate, hrefFor]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

/**
 * The router context: `{ location: { path, query, hash }, match, navigate(to,
 * { replace, forced, reason, sameForm }), hrefFor(to), previousHash, formKey,
 * forceLeave(hash, reason) }`; `previousHash` is the route the tab showed
 * before the current one (null at first, and in the shell preview);
 * `formKey` keys the routed page and `forceLeave` makes leaving a route a
 * forced navigation (both absent in the shell preview).
 * @spec UI-NAV-ROUTE-032
 */
export function useRouter() {
  const router = useContext(RouterContext);
  if (!router) throw new Error('useRouter must be used inside HashRouterProvider or PreviewRouterProvider');
  return router;
}

/**
 * A record page guard's link back: the route the tab showed before, or My
 * Work when there is none or it is the current route.
 * @spec UI-NAV-ROUTE-038
 */
export function linkBackHash({ location, previousHash }) {
  return previousHash && previousHash !== location.hash ? previousHash : '#/work';
}

function isPlainLeftClick(event) {
  return event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

/**
 * An anchor to a route hash: its href comes from hrefFor, and a plain click
 * navigates through the router (one history entry per route change).
 * @spec UI-NAV-ROUTE-032, UI-NAV-URL-003
 */
export function Link({ to, replace = false, onClick, target, ref, children, ...rest }) {
  const { navigate, hrefFor } = useRouter();
  const handleClick = (event) => {
    onClick?.(event);
    if (event.defaultPrevented || !isPlainLeftClick(event) || (target && target !== '_self')) return;
    event.preventDefault();
    navigate(to, { replace });
  };
  return (
    <a ref={ref} href={hrefFor(to)} target={target} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
