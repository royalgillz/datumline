// The Datumline app root. While import.meta.env.DEV is true it matches the
// development-only routes first (the design-system gallery and the shell
// preview), which never create the boot and send no request. Every other
// hash, and every hash in a production build, renders the boot: one boot per
// page load (the client data layer's createBoot), started once, feeding the
// SessionProvider, with the screen of the snapshot's state (shell-and-
// navigation design, Boot and Session States).
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SearchX } from 'lucide-react';
import { createBoot, useBoot } from '../data/boot.js';
import { holdsCapability } from '../domain/capabilities.js';
import { displayTimeZone } from '../ui/format.js';
import { label, SIGNED_OUT_REASON_LABELS } from '../ui/labels.js';
import { watchSystemTheme } from '../ui/theme.js';
import { Banner } from '../ui/Banner.jsx';
import { ToastProvider, useToast } from '../ui/Toast.jsx';
import { AppShell } from '../shell/AppShell.jsx';
import {
  LoadFailedScreen,
  OpeningScreen,
  StoreUnavailableScreen,
  UserSwitchedBanner,
  WorkspaceLoading,
} from '../shell/BootScreens.jsx';
import { guardRoute, openRecordOf } from '../shell/guards.js';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { ReauthDialog } from '../shell/ReauthDialog.jsx';
import { InactivityDialog } from '../shell/InactivityDialog.jsx';
import { clearRecent } from '../shell/recent.js';
import { HashRouterProvider, Link, linkBackHash, useRouter } from '../shell/router.jsx';
import { RoutedPage } from '../shell/RoutedPage.jsx';
import { RouteRecordProvider, useCurrentPausedSuffix } from '../shell/routeRecord.jsx';
import { canOpenRoute, routeById } from '../shell/routes.js';
import { ShellBanners } from '../shell/ShellBanners.jsx';
import { SetPasswordScreen } from '../shell/SetPasswordScreen.jsx';
import { SignInScreen, useAuthConfig } from '../shell/SignInScreen.jsx';
import { UnsavedChangesProvider, useUnsavedChangesRegistry } from '../shell/unsavedChanges.jsx';
import { loadDevRoute, matchDevRoute } from './devRoutes.js';
import { reloadPage } from './reloadPage.js';
import { SessionProvider } from './session.jsx';

const MY_WORK = '#/work';
const SIGN_IN = '#/sign-in';
const NO_CAPABILITIES = Object.freeze([]);
// The record guard sentence: it guesses no past access (shell design, Record guard sentence).
// @spec UI-NAV-GUARD-005, UI-NAV-GUARD-006, UI-NAV-GUARD-007, UI-NAV-GUARD-008
const RECORD_GONE = 'This record is not available to you';
const PAGE_GONE = 'The page you were on is no longer available to your role';
const ACCESS_UPDATED = 'Your access was updated by an Administrator';
const SOMEONE_ELSE = 'You chose to sign in as someone else';
// The states that keep the shell and the routed page on screen.
const SHELL_STATES = new Set(['ready', 'refreshing', 'session_expired', 'revalidating']);
const REAUTH_STATES = new Set(['session_expired', 'revalidating']);
// The states after the shell in which a held page stays in memory, unrendered, for the same user.
const DETACHED_STATES = new Set(['store_unavailable', 'booting', 'load_failed']);

// One lazy page per development route id, created on first use.
const devPages = new Map();

function devPage(id) {
  if (!devPages.has(id)) devPages.set(id, lazy(() => loadDevRoute(id)));
  return devPages.get(id);
}

// The page's one boot, created on the first non-development render and
// started once (React's development double effects must not start it twice).
let pageBoot = null;
let pageBootStarted = false;
// The shell's toast, set while the shell's ToastProvider is mounted; a forced
// navigation's reason is shown through it.
let shellToast = null;
// True while a forced navigation goes to the sign-in screen, whose own
// statement carries the reason, so no toast repeats it.
let forcedToSignIn = false;

/** A forced navigation whose destination is the sign-in screen (Forced navigation: no toast there). */
function navigateToSignIn(navigate, to, reason) {
  forcedToSignIn = true;
  try {
    navigate(to, { forced: true, reason });
  } finally {
    forcedToSignIn = false;
  }
}

function bootForPage() {
  pageBoot ??= createBoot({
    fetch: globalThis.fetch,
    BroadcastChannel: globalThis.BroadcastChannel,
    EventSource: globalThis.EventSource,
    locks: globalThis.navigator?.locks,
    reload: reloadPage,
  });
  return pageBoot;
}

/**
 * The shell's banners with the routed Insights page's "Figures as of" suffix
 * on the paused banner; rendered inside the RouteRecordProvider.
 * @spec RPT-VIEW-007
 */
function RouteBanners(props) {
  return <ShellBanners {...props} pausedSuffix={useCurrentPausedSuffix()} />;
}

function DevRoute({ id, query }) {
  const Page = devPage(id);
  return (
    <Suspense fallback={null}>
      <Page query={query} />
    </Suspense>
  );
}

/**
 * Follows operating-system colour-scheme changes for the life of the page
 * (theme-init.js applied the theme before first paint): while the gate is
 * open, a "system" choice (or none) follows prefers-color-scheme. The
 * development routes set the theme from their `theme` parameter, so the
 * theme is pinned while one of them is shown. The hash comes from the router
 * context, the only reader of location.hash.
 * @spec UI-DS-THEME-015, UI-DS-THEME-020
 */
function SystemThemeWatch() {
  const { hash } = useRouter().location;
  const pinned = useRef(matchDevRoute(hash) !== null);
  useLayoutEffect(() => {
    pinned.current = matchDevRoute(hash) !== null;
  }, [hash]);
  useEffect(() => watchSystemTheme({ isThemePinned: () => pinned.current }), []);
  return null;
}

/** Hands the shell's toast to code outside its provider, and shows "Your access was updated by an Administrator" once per access change. */
function ShellToasts({ accessUpdatedAtIso, shownAccess }) {
  const { toast } = useToast();
  useEffect(() => {
    shellToast = toast;
    return () => {
      if (shellToast === toast) shellToast = null;
    };
  }, [toast]);
  useEffect(() => {
    if (!accessUpdatedAtIso || shownAccess.current === accessUpdatedAtIso) return;
    shownAccess.current = accessUpdatedAtIso;
    toast({ variant: 'info', title: ACCESS_UPDATED });
  }, [accessUpdatedAtIso, shownAccess, toast]);
  return null;
}

/**
 * The record guard's live half: a `revoked` change ref for the record open
 * on the current route, from the tab's live events channel (DATA's leader
 * rebroadcasts every event there, and a channel object hears the leader in
 * its own tab too).
 * shortcut: listens on DATA's events channel; a boot seam for revocations is the upgrade.
 */
function useRevokedRecords(userId, onRevoked) {
  const handler = useRef(onRevoked);
  handler.current = onRevoked;
  useEffect(() => {
    const Channel = globalThis.BroadcastChannel;
    if (!userId || !Channel) return undefined;
    const channel = new Channel(`datumline:events:${userId}`);
    channel.onmessage = (event) => {
      if (event.data?.type !== 'change') return;
      for (const ref of event.data.data?.changes ?? []) {
        if (ref?.op === 'revoked') handler.current(ref);
      }
    };
    return () => channel.close();
  }, [userId]);
}

/**
 * Keeps `children` mounted while it is detached from the document: the page
 * and its registered forms stay in memory, unrendered, and return with their
 * input when `attached` is true again (StoreUnavailable and the boot that
 * follows it).
 * @spec UI-NAV-BOOT-027, UI-NAV-BOOT-029
 */
function DetachedHost({ attached, children }) {
  const [host] = useState(() => {
    const el = document.createElement('div');
    el.style.display = 'contents';
    return el;
  });
  // A ref callback attaches the host before the children's layout effects run.
  const attach = useCallback((slot) => slot?.appendChild(host), [host]);
  return (
    <>
      {attached ? <div ref={attach} className="contents" /> : null}
      {createPortal(children, host)}
    </>
  );
}

/**
 * The booted app: the session from the boot snapshot (the signed-in user and
 * its capabilities, the held branding, IAM's environmentName, the boot and
 * its state) and the screen of the snapshot's state. After a sign-in from the
 * sign-in screen, the first Ready keeps the route captured before sign-in
 * (`next`) when the user may open it and otherwise lands on My Work. The
 * shell states keep the page mounted: Refreshing read-only under "Updating
 * your workspace", SessionExpired and Revalidating under the
 * re-authentication dialog. After Refreshing the guards run again; a route no
 * longer permitted moves to My Work by forced navigation. A revoked open
 * record moves to "This record is not available to you"; while a
 * registered form is dirty the user stays on the page instead, with the
 * message above it. With dirty forms, a forced move waits behind the
 * forced-navigation dialog: a page no longer permitted stays rendered under
 * it, and a `signed_out` event clears loaded data only after its Continue.
 * Sign out shows the sign-out warning, then DATA's pending-intent rule.
 * Through StoreUnavailable (and the boot after it) the page is kept in
 * memory, unrendered.
 * @spec UI-NAV-DIRTY-016, UI-NAV-DIRTY-019, UI-NAV-DIRTY-024, UI-NAV-SESSION-008, UI-NAV-BOOT-044, UI-NAV-GUARD-008, UI-NAV-FORCED-009, DATA-LIVE-027, IAM-CLIENT-031, IAM-CLIENT-032, UI-NAV-GUARD-012
 * @spec UI-NAV-BOOT-002, UI-NAV-BOOT-007, UI-NAV-BOOT-013, UI-NAV-BOOT-026, UI-NAV-BOOT-036, UI-NAV-BOOT-041
 * @spec UI-NAV-SIGNIN-016, UI-NAV-SIGNIN-017, IAM-SCREEN-015, IAM-SCREEN-016, IAM-CLIENT-006
 * @spec UI-NAV-BOOT-011, UI-NAV-BOOT-017, UI-NAV-BOOT-019, UI-NAV-BOOT-020, UI-NAV-BOOT-021, UI-NAV-BOOT-022, UI-NAV-BOOT-023, UI-NAV-BOOT-024
 * @spec UI-NAV-BOOT-027, UI-NAV-BOOT-029, UI-NAV-BOOT-030, UI-NAV-BOOT-031, UI-NAV-BOOT-032, UI-NAV-BOOT-033
 * @spec UI-NAV-SESSION-001, UI-NAV-SESSION-002, UI-NAV-SESSION-003, UI-NAV-SESSION-004, UI-NAV-SESSION-005, UI-NAV-SESSION-006, UI-NAV-SESSION-007, UI-NAV-SESSION-014, UI-NAV-SESSION-015
 * @spec UI-NAV-FORCED-001, UI-NAV-FORCED-002, UI-NAV-FORCED-003, UI-NAV-FORCED-004, UI-NAV-FORCED-010
 * @spec UI-NAV-GUARD-001, UI-NAV-GUARD-002, UI-NAV-GUARD-007, UI-NAV-SHELL-001, UI-NAV-SHELL-017, UI-PAGE-PRINT-003
 * @spec UI-NAV-SYSTEM-001, UI-NAV-SYSTEM-002, UI-NAV-SYSTEM-003, UI-NAV-SYSTEM-004, UI-NAV-SYSTEM-005, UI-NAV-LIVE-004, UI-NAV-LIVE-005
 * @spec IAM-CLIENT-008, IAM-CLIENT-015, IAM-CLIENT-023, IAM-CLIENT-024
 * The public routes come before the boot-state screens: #/set-password
 * renders the set-password page alone in every state (no boot start, no
 * shell, never `next`), and its success shows the sign-in screen at
 * #/sign-in with Work email filled; #/sign-in while signed in replaces
 * itself with My Work.
 * @spec UI-NAV-ROUTE-029, UI-NAV-ROUTE-040, UI-NAV-ROUTE-041, UI-NAV-ROUTE-042, UI-NAV-SIGNIN-008, IAM-TOKEN-025
 */
function BootedApp() {
  const boot = bootForPage();
  const router = useRouter();
  const { match, navigate, forceLeave, location: { hash: routeHash } } = router;
  // The set-password page stands alone in every session state: no session check or workspace load starts for it.
  const setPasswordShown = match.routeId === 'setPassword';
  useEffect(() => {
    if (pageBootStarted || setPasswordShown) return;
    pageBootStarted = true;
    boot.start();
  }, [boot, setPasswordShown]);
  const snapshot = useBoot(boot);
  const config = useAuthConfig(boot);
  const registry = useUnsavedChangesRegistry();
  const { state, user } = snapshot;
  // The email of a password setup in this tab, for the sign-in screen's Work email; memory only.
  const [setupEmail, setSetupEmail] = useState(null);
  const passwordSet = useCallback(
    ({ email }) => {
      setSetupEmail(email || null);
      navigate(SIGN_IN, { replace: true });
    },
    [navigate],
  );

  // A page no longer permitted after an access change stays rendered with the capabilities it was
  // shown with while a registered form on it is dirty, until the forced move's Continue.
  const liveCapabilities = user?.capabilities ?? NO_CAPABILITIES;
  const accessShown = useRef({ userId: null, capabilities: liveCapabilities, held: false });
  const heldAccess = accessShown.current;
  const openRoute = routeById(match.routeId);
  if (
    !heldAccess.held &&
    user &&
    heldAccess.userId === user.id &&
    heldAccess.capabilities !== liveCapabilities &&
    openRoute &&
    canOpenRoute(openRoute, heldAccess.capabilities) &&
    !canOpenRoute(openRoute, liveCapabilities) &&
    registry?.hasDirty()
  ) {
    heldAccess.held = true;
  }
  // Released once the forced move has left the page (the open route is permitted again).
  if (heldAccess.held && (!openRoute || canOpenRoute(openRoute, liveCapabilities))) heldAccess.held = false;
  if (!heldAccess.held) accessShown.current = { userId: user?.id ?? null, capabilities: liveCapabilities, held: false };
  const capabilities = accessShown.current.capabilities;

  const session = useMemo(
    () => ({
      user,
      capabilities,
      branding: snapshot.branding,
      environmentName: config?.environmentName ?? null,
      boot,
      state,
    }),
    [user, capabilities, snapshot.branding, config, boot, state],
  );

  // Sign out: the sign-out warning for dirty forms, then DATA's pending-intent rule, then logout.
  const signOutFlow = useCallback(async () => {
    if (registry && !(await registry.confirmSignOut())) return;
    await boot.signOut({ confirmDiscard: (failed) => (registry ? registry.confirmDiscardIntents(failed) : true) });
  }, [boot, registry]);
  const signOut = useMemo(() => ({ onSignOut: signOutFlow }), [signOutFlow]);

  // A signed_out session event: the forced-navigation dialog first, the boot clears only after Continue (G64).
  useEffect(() => {
    if (!registry) return undefined;
    boot.setSignedOutGate?.(() => registry.forcedMove(label(SIGNED_OUT_REASON_LABELS, 'signed_out')));
    return () => boot.setSignedOutGate?.(null);
  }, [boot, registry]);

  // The record guard: the hash whose open record was revoked, with its link back (linkBackHash, as every record guard).
  // @spec UI-NAV-GUARD-007, UI-NAV-ROUTE-038, UI-NAV-FORCED-002
  const [recordGone, setRecordGone] = useState(null);
  const current = useRef({ match, hash: routeHash, back: linkBackHash(router) });
  current.current = { match, hash: routeHash, back: linkBackHash(router) };
  useEffect(() => {
    if (recordGone && recordGone.hash !== routeHash) setRecordGone(null);
  }, [routeHash, recordGone]);
  // Kept in place for a dirty form, the gone record's route is left only by forced navigation (Go back, Back, any link).
  const leaveGone = recordGone?.inPlace && recordGone.hash === routeHash ? recordGone.hash : null;
  useEffect(() => {
    if (!leaveGone || !forceLeave) return undefined;
    forceLeave(leaveGone, RECORD_GONE);
    return () => forceLeave(null);
  }, [leaveGone, forceLeave]);
  useRevokedRecords(state === 'ready' ? user?.id : null, (ref) => {
    const open = openRecordOf(current.current.match);
    if (!open || open.collection !== ref.collection || open.id !== ref.id) return;
    const { hash, back } = current.current;
    // A dirty form keeps the user on the page with its input (no forced move while a form is dirty).
    const inPlace = Boolean(registry?.hasDirty());
    setRecordGone({ hash, back, inPlace });
    if (!inPlace) navigate(hash, { forced: true, reason: RECORD_GONE });
  });

  // Set while the sign-in screen is shown; the next Ready applies the landing rule.
  const landing = useRef(false);
  const previousState = useRef(state);
  const lastUserId = useRef(null);
  const shownAccess = useRef(null);
  const [dismissedAccess, setDismissedAccess] = useState(null);
  useLayoutEffect(() => {
    const before = previousState.current;
    previousState.current = state;
    if (user) lastUserId.current = user.id;
    if (state === 'signed_out') {
      // A signed_out session event moves to the sign-in screen by forced navigation; the hash stays as next.
      if (SHELL_STATES.has(before) && snapshot.signedOutReason === 'signed_out') {
        navigateToSignIn(navigate, routeHash, label(SIGNED_OUT_REASON_LABELS, 'signed_out'));
      }
      landing.current = true;
      // Leaving a signed-in user: that user's Recent list goes with the session.
      if (lastUserId.current) clearRecent(lastUserId.current);
      lastUserId.current = null;
    } else if (state === 'ready' && landing.current) {
      landing.current = false;
      if (!canOpenRoute(routeById(match.routeId), session.capabilities)) navigate(MY_WORK, { replace: true });
    } else if (state === 'ready' && before === 'refreshing') {
      // The guards run again after Refreshing: a page no longer permitted moves to My Work.
      const route = routeById(match.routeId);
      if (route && !canOpenRoute(route, liveCapabilities)) navigate(MY_WORK, { forced: true, reason: PAGE_GONE });
    }
    // Only a state change decides the landing; the route at that moment is `next`.
  }, [state, user]);

  // #/sign-in while signed in replaces itself with My Work; a signed-in session drops the setup email.
  useLayoutEffect(() => {
    if (state === 'ready' && setupEmail) setSetupEmail(null);
    if (SHELL_STATES.has(state) && match.routeId === 'signIn') navigate(MY_WORK, { replace: true });
  }, [state, match.routeId, navigate, setupEmail]);

  const orgZone = useRef(null);
  if (snapshot.bootstrap) orgZone.current = displayTimeZone({}, snapshot.bootstrap);

  const reloadData = useCallback(() => boot.reloadData(), [boot]);

  // "Sign in as someone else": the page is discarded unshown and the sign-in screen opens (IAM-CLIENT-015).
  const signInAsSomeoneElse = useCallback(() => {
    registry?.discardAll();
    navigateToSignIn(navigate, MY_WORK, SOMEONE_ELSE);
    boot.signOut();
  }, [boot, navigate, registry]);

  // The UserSwitched Reload discards every registered form's input unshown, without the beforeunload prompt.
  const reloadAfterSwitch = useCallback(() => {
    registry?.discardAll();
    boot.reload();
  }, [boot, registry]);

  // The new-version Reload goes through the unsaved-changes guard; a confirmed reload skips the browser prompt.
  const reloadNewVersion = useCallback(async () => {
    if (registry && !(await registry.confirm())) return;
    registry?.discardAll();
    reloadPage();
  }, [registry]);

  // The user the shell was last shown for: its page is kept, unrendered, through StoreUnavailable.
  const shellUser = useRef(null);

  const switchedInShell = snapshot.userSwitched && SHELL_STATES.has(state);
  const shellShown = SHELL_STATES.has(state) && !setPasswordShown;
  if (shellShown) shellUser.current = user?.id ?? null;
  const shellKept =
    shellShown || (DETACHED_STATES.has(state) && !snapshot.userSwitched && Boolean(user) && shellUser.current === user.id);
  if (!shellKept) shellUser.current = null;

  let shell = null;
  if (shellKept) {
    const accessUpdated = snapshot.accessUpdatedAtIso !== null && snapshot.accessUpdatedAtIso !== dismissedAccess;
    const banners = (
      <RouteBanners
        userSwitched={snapshot.userSwitched}
        systemState={snapshot.systemState}
        refreshing={state === 'refreshing'}
        liveStatus={snapshot.liveStatus}
        versionMismatch={Boolean(snapshot.clientHealth?.versionMismatch)}
        accessUpdated={accessUpdated}
        isAdministrator={holdsCapability(session.capabilities, 'system.health')}
        timeZone={orgZone.current}
        onReloadAfterSwitch={reloadAfterSwitch}
        onReload={reloadNewVersion}
        onReloadData={reloadData}
        onDismissAccessUpdated={() => setDismissedAccess(snapshot.accessUpdatedAtIso)}
      />
    );
    const guard = guardRoute({
      signedIn: true,
      match,
      capabilities: session.capabilities,
      recordUnavailable: recordGone?.hash === routeHash,
    });
    // The routed page keeps one place in the tree, so a notice above it never remounts it.
    let routed = <RoutedPage />;
    let notice = null;
    // UserSwitched: no page and no typed input is shown (IAM-CLIENT-006); #/sign-in is about to be replaced.
    if (switchedInShell || match.routeId === 'signIn') routed = null;
    else if (guard === 'record_unavailable' && recordGone.inPlace) {
      notice = (
        <Banner
          variant="warning"
          title={RECORD_GONE}
          className="mb-6"
          actions={
            <Link to={recordGone.back} className="font-medium text-brand underline underline-offset-4 hover:decoration-2">
              Go back
            </Link>
          }
        >
          What you typed stays here until you leave.
        </Banner>
      );
    } else if (guard === 'record_unavailable') {
      routed = (
        <ShellMessage icon={SearchX} title={RECORD_GONE} to={recordGone.back} linkLabel="Go back" />
      );
    }
    shell = (
      <ToastProvider>
        <ShellToasts accessUpdatedAtIso={snapshot.accessUpdatedAtIso} shownAccess={shownAccess} />
        <RouteRecordProvider>
          <AppShell signOut={signOut} banners={banners} readOnly={state !== 'ready' || Boolean(switchedInShell)}>
            <>
              {notice}
              {routed}
            </>
          </AppShell>
        </RouteRecordProvider>
        {REAUTH_STATES.has(state) && !switchedInShell ? (
          <ReauthDialog
            state={state}
            email={user?.email ?? ''}
            failure={snapshot.failure}
            onReauthenticate={(password) => boot.reauthenticate(password)}
            onSomeoneElse={signInAsSomeoneElse}
          />
        ) : null}
        {snapshot.idle && !REAUTH_STATES.has(state) && !switchedInShell ? (
          <InactivityDialog
            boot={boot}
            idle={snapshot.idle}
            serverOffsetMs={snapshot.liveStatus?.serverOffsetMs ?? 0}
            registry={registry}
            onSignOut={signOutFlow}
          />
        ) : null}
      </ToastProvider>
    );
  }

  let screen = null;
  if (setPasswordShown) {
    screen = <SetPasswordScreen token={match.query?.token ?? ''} onDone={passwordSet} />;
  } else if (snapshot.userSwitched && !switchedInShell) {
    screen = <UserSwitchedBanner user={snapshot.userSwitched} onReload={reloadAfterSwitch} />;
  } else if (!shellShown) {
    switch (state) {
      case 'signed_out':
        // The session guard: no session shows sign-in and keeps the hash as `next`.
        screen = (
          <SignInScreen boot={boot} reason={snapshot.signedOutReason} message={snapshot.signedOutMessage} initialEmail={setupEmail} />
        );
        break;
      case 'booting':
        screen = <WorkspaceLoading stillLoading={snapshot.stillLoading} onRetry={() => boot.retry()} onSignOut={signOutFlow} />;
        break;
      case 'load_failed':
        screen = (
          <LoadFailedScreen failure={snapshot.failure} branding={snapshot.branding} onRetry={() => boot.retry()} onSignOut={signOutFlow} />
        );
        break;
      case 'store_unavailable':
        screen = (
          <StoreUnavailableScreen
            failure={snapshot.failure}
            nextHealthCheckAtIso={snapshot.nextHealthCheckAtIso}
            branding={snapshot.branding}
            onRetry={() => boot.retry()}
          />
        );
        break;
      default:
        screen = <OpeningScreen />;
    }
  }
  return (
    <SessionProvider value={session}>
      {shell ? (
        <DetachedHost key={user?.id ?? ''} attached={shellShown}>
          {shell}
        </DetachedHost>
      ) : null}
      {screen}
    </SessionProvider>
  );
}

function AppRoutes() {
  const { hash } = useRouter().location;
  const dev = matchDevRoute(hash);
  if (dev) return <DevRoute id={dev.id} query={dev.query} />;
  return <BootedApp />;
}

/** A forced navigation's reason, shown as a toast by the shell. */
function showForcedReason(reason) {
  if (forcedToSignIn) return;
  shellToast?.({ variant: 'info', title: reason });
}

/**
 * The app: the unsaved-changes registry around the hash router (so the
 * router asks it before a move), the live colour-scheme watch, the
 * development routes while import.meta.env.DEV is true, otherwise the booted
 * app.
 * Every Datumline route renders below it, so it is the entry point of the WCAG 2.2 AA conformance the crawls check with axe.
 * @spec UI-NAV-DIRTY-017, UI-NAV-DIRTY-018, UI-NAV-ROUTE-033, UI-DS-DEV-001, UI-DS-DEV-002, UI-NAV-DEV-001, UI-NAV-DEV-002, UI-DS-THEME-015
 * @spec UI-DS-A11Y-001
 */
export function App() {
  return (
    <UnsavedChangesProvider>
      <HashRouterProvider onForcedNavigation={showForcedReason}>
        <SystemThemeWatch />
        <AppRoutes />
      </HashRouterProvider>
    </UnsavedChangesProvider>
  );
}
