// The app shell banner slot (sub-slice 3b, area B2): the shell-level banners
// in their priority order, the live-updates-paused banner with Reload data,
// the system event banners and the new-version banner, and the top bar that
// stays over the page in Ready, Refreshing and UserSwitched.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (App Shell: "Banner slot: persistent shell-level banners in priority order
// (user switched, store restarting, refreshing, live updates paused, new
// version available, access updated, system degraded for Administrators).
// Page-level banners belong to pages."; Save Status and Live Status: the
// live-updates-paused banner, Reload data, the figures-as-of suffix; Boot and
// Session States: system events, Refreshing "Updating your workspace", the
// browser-switched banner) and decision G6 in docs/research/slice3/decisions-3.md
// (the unsaved-changes guard before the new-version Reload closes in slice 4,
// so slice 3 checks the Reload half).
//
// Module contract under test (shell Module Map rows of the 3b pre-flight,
// decision G3):
//   src/shell/ShellBanners.jsx exports ShellBanners({ userSwitched,
//   systemState, refreshing, liveStatus, pausedSuffix, versionMismatch,
//   accessUpdated, isAdministrator, timeZone, onReloadAfterSwitch, onReload,
//   onReloadData }):
//     userSwitched         null or { id, name, role } (the boot's userSwitched)
//     systemState          the last system event state: 'ok', 'degraded',
//                          'shutting_down', or null before any
//     refreshing           true while Refreshing
//     liveStatus           DATA's liveStatus
//     pausedSuffix         the routed page's figures-as-of suffix, or null
//     versionMismatch      DATA client health's versionMismatch
//     accessUpdated        true after a role_changed or programs_changed event
//     isAdministrator      true for the administrator role key
//     timeZone             the display zone for {time}
//     onReloadAfterSwitch  Reload in the user-switched banner (boot.reload)
//     onReload             Reload in the new-version banner (guard, then reload)
//     onReloadData         Reload data in the live-updates-paused banner
//   It renders one UI-DS Banner per active condition, in priority order, and
//   nothing else. AppShell renders it between the top bar and main.
//
// Vitest project 'ui' (jsdom). The App scenarios render the real App through
// signin-app-harness.js under fake timers at START_ISO. Test data only.

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { ShellBanners } from '../../../src/shell/ShellBanners.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  flush,
  reply,
  SESSION_INFO,
  START_ISO,
  STORE_EPOCH,
  useBootClock,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { bodyText, bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import {
  createLockRegistry,
  heartbeatEvent,
  installLiveGlobals,
  resyncEvent,
  scriptLiveRoutes,
  systemEvent,
} from '../../helpers/ui/fake-event-source.js';

const RESTARTING = 'Groundline is restarting. Changes cannot be saved until it is back.';
const NEW_VERSION = 'A new version of Groundline is available. Save your work, then reload.';
const REFRESHING = /Updating your workspace/;
const PAUSED = /Live updates paused\. Data on screen may be out of date since /;
const SWITCHED = /This browser is now signed in as Test QA Lead \(QA Lead\)\. Reload to continue as Test QA Lead\./;
const ACCESS_UPDATED = /\baccess\b/i;
const HEALTH_HREF = '#/admin/health';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({
  data: { items: [] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});

const AUTH_ME_ADMIN = Object.freeze({
  data: {
    user: {
      id: userId(3),
      name: 'Test Administrator',
      email: 'admin@test.local',
      role: 'administrator',
      programCodes: [],
      capabilities: [...capabilitiesFor('administrator')],
    },
    session: { ...SESSION_INFO },
  },
});

function liveStatus(extra = {}) {
  return Object.freeze({
    state: 'live',
    lastConfirmedAtIso: START_ISO,
    storeEpoch: STORE_EPOCH,
    storeRev: 42,
    isLeader: true,
    stale: false,
    serverOffsetMs: 0,
    ...extra,
  });
}

function quiet(overrides = {}) {
  return {
    userSwitched: null,
    systemState: null,
    refreshing: false,
    liveStatus: liveStatus(),
    pausedSuffix: null,
    versionMismatch: false,
    accessUpdated: false,
    isAdministrator: false,
    timeZone: 'America/New_York',
    onReloadAfterSwitch: vi.fn(),
    onReload: vi.fn(),
    onReloadData: vi.fn(),
    ...overrides,
  };
}

/** The UI-DS Banner (role status or alert) holding `element`. */
function bannerOf(element) {
  const banner = element.closest('[role="status"], [role="alert"]');
  expect(banner, 'inside a Banner').not.toBeNull();
  return banner;
}

function bannerWithText(matcher, root = document.body) {
  return bannerOf(within(root).getByText(matcher));
}

/**
 * Links to the system health page inside a shell banner: in a Banner, outside
 * the routed page (main) and the sidebar navigation, which has its own link.
 */
function healthLinksInBanners(root = document.body) {
  const main = root.querySelector('main');
  return [...root.querySelectorAll('a')].filter(
    (a) =>
      (a.getAttribute('href') ?? '').endsWith(HEALTH_HREF) &&
      a.closest('[role="status"], [role="alert"]') !== null &&
      a.closest('nav') === null &&
      !(main && main.contains(a)),
  );
}

function bannerWithHealthLink(root = document.body) {
  const links = healthLinksInBanners(root);
  expect(links, `one banner link to ${HEALTH_HREF}`).toHaveLength(1);
  return bannerOf(links[0]);
}

function precedes(a, b) {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('ShellBanners', () => {
  // @spec UI-NAV-SHELL-017
  it('shows every active shell-level banner in the priority order', () => {
    render(
      <ShellBanners
        {...quiet({
          userSwitched: { id: AUTH_ME_QA_LEAD.data.user.id, name: 'Test QA Lead', role: 'qa_lead' },
          systemState: 'degraded',
          refreshing: true,
          liveStatus: liveStatus({ stale: true }),
          versionMismatch: true,
          accessUpdated: true,
          isAdministrator: true,
        })}
      />,
    );
    // The store-restarting banner replaces degraded in the real stream (one system state at a time);
    // it is checked against the others below.
    const ordered = [
      bannerWithText(SWITCHED),
      bannerWithText(REFRESHING),
      bannerWithText(PAUSED),
      bannerWithText(NEW_VERSION),
      bannerWithText(ACCESS_UPDATED),
      bannerWithHealthLink(),
    ];
    expect(new Set(ordered).size).toBe(ordered.length);
    for (let i = 1; i < ordered.length; i += 1) {
      expect(precedes(ordered[i - 1], ordered[i]), `banner ${i} after banner ${i - 1}`).toBe(true);
    }
  });

  // @spec UI-NAV-SHELL-017
  it('puts the store-restarting banner after user switched and before refreshing and the rest', () => {
    render(
      <ShellBanners
        {...quiet({
          userSwitched: { id: AUTH_ME_QA_LEAD.data.user.id, name: 'Test QA Lead', role: 'qa_lead' },
          systemState: 'shutting_down',
          refreshing: true,
          liveStatus: liveStatus({ stale: true }),
          versionMismatch: true,
          accessUpdated: true,
        })}
      />,
    );
    const ordered = [
      bannerWithText(SWITCHED),
      bannerWithText(RESTARTING),
      bannerWithText(REFRESHING),
      bannerWithText(PAUSED),
      bannerWithText(NEW_VERSION),
      bannerWithText(ACCESS_UPDATED),
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      expect(precedes(ordered[i - 1], ordered[i]), `banner ${i} after banner ${i - 1}`).toBe(true);
    }
  });

  // @spec UI-NAV-SHELL-018
  it('holds only shell-level banners: nothing at all while no shell condition holds', () => {
    const { container } = render(<ShellBanners {...quiet({ systemState: 'ok' })} />);
    expect(container.querySelectorAll('[role="status"], [role="alert"]')).toHaveLength(0);
    expect((container.textContent ?? '').trim()).toBe('');
  });

  // @spec UI-NAV-LIVE-004
  it('shows "Live updates paused. Data on screen may be out of date since {time}." with Reload data while liveStatus.stale is true', () => {
    render(<ShellBanners {...quiet({ liveStatus: liveStatus({ stale: true }) })} />);
    const banner = bannerWithText(PAUSED);
    expect(banner.textContent).toMatch(/out of date since [^.]*\d{1,2}:\d{2}[^.]*\./);
    expect(within(banner).getByRole('button', { name: 'Reload data' })).toBeInTheDocument();
  });

  // @spec UI-NAV-LIVE-004
  it('follows the sentence with the routed page figures-as-of suffix when the page supplies one', () => {
    render(<ShellBanners {...quiet({ liveStatus: liveStatus({ stale: true }), pausedSuffix: 'Figures as of 12:00 PM EDT' })} />);
    const banner = bannerWithText(PAUSED);
    expect(banner.textContent.replace(/\s+/g, ' ')).toMatch(/out of date since [^.]*\d{1,2}:\d{2}[^.]*\. ?Figures as of 12:00 PM EDT/);
    expect(screen.getAllByText(/Live updates paused/)).toHaveLength(1);
  });

  // @spec UI-NAV-LIVE-005
  it('asks DATA to refetch when the user selects Reload data', () => {
    const props = quiet({ liveStatus: liveStatus({ stale: true }) });
    render(<ShellBanners {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reload data' }));
    expect(props.onReloadData).toHaveBeenCalledTimes(1);
    expect(props.onReload).not.toHaveBeenCalled();
  });

  // @spec UI-NAV-LIVE-006
  it('removes the paused banner when liveStatus.stale becomes false', () => {
    const props = quiet({ liveStatus: liveStatus({ stale: true }) });
    const { rerender } = render(<ShellBanners {...props} />);
    expect(screen.getByText(PAUSED)).toBeInTheDocument();
    rerender(<ShellBanners {...props} liveStatus={liveStatus({ stale: false })} />);
    expect(screen.queryByText(/Live updates paused/)).toBeNull();
  });

  // @spec UI-NAV-SYSTEM-001
  it('shows the store-restarting banner for systemState shutting_down', () => {
    render(<ShellBanners {...quiet({ systemState: 'shutting_down' })} />);
    expect(screen.getByText(RESTARTING)).toBeInTheDocument();
  });

  // @spec UI-NAV-SYSTEM-002
  it('shows nothing for systemState degraded to a user who is not an Administrator', () => {
    const { container } = render(<ShellBanners {...quiet({ systemState: 'degraded', isAdministrator: false })} />);
    expect((container.textContent ?? '').trim()).toBe('');
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });

  // @spec UI-NAV-SYSTEM-003
  it('shows an Administrator a warning banner linking to the system health page for systemState degraded', () => {
    render(<ShellBanners {...quiet({ systemState: 'degraded', isAdministrator: true })} />);
    const banner = bannerWithHealthLink();
    expect(banner.className).toMatch(/status-warning/);
  });

  // @spec UI-NAV-SYSTEM-004, UI-NAV-SYSTEM-005
  it('shows the new-version banner with a Reload action that reloads', () => {
    const props = quiet({ versionMismatch: true });
    render(<ShellBanners {...props} />);
    const banner = bannerWithText(NEW_VERSION);
    fireEvent.click(within(banner).getByRole('button', { name: 'Reload' }));
    expect(props.onReload).toHaveBeenCalledTimes(1);
    expect(props.onReloadAfterSwitch).not.toHaveBeenCalled();
    expect(props.onReloadData).not.toHaveBeenCalled();
  });
});

describe('the banner slot in the App', { timeout: 20000 }, () => {
  let globals;
  let fake;

  async function readyApp({ authMe = AUTH_ME_QAS, appVersion = APP_VERSION, hash = '#/work' } = {}) {
    globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
    fake = createFakeApi();
    const bootstrap = bootstrapFor(authMe);
    bootstrap.data.appVersion = appVersion;
    scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });
    fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
    scriptLiveRoutes(fake);
    await renderApp({ fake, hash });
    await settle();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(globals.sources.instances).toHaveLength(1);
    const stream = globals.sources.latest();
    await act(async () => {
      stream.open();
      await flush();
    });
    return stream;
  }

  async function emit(stream, type, payload) {
    await act(async () => {
      stream.emit(type, payload);
      await flush();
    });
    await settle();
  }

  async function advanceApp(ms) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    await settle();
  }

  /** The top bar: one 64 px sticky banner landmark. */
  function expectTopBar() {
    const bars = screen.getAllByRole('banner');
    expect(bars).toHaveLength(1);
    expect(bars[0].className).toMatch(/(^|\s)sticky(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)top-0(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)h-16(\s|$)/);
    return bars[0];
  }

  /** A shell banner sits between the top bar and main, outside both. */
  function expectInBannerSlot(banner) {
    const bar = screen.getByRole('banner');
    const main = screen.getByRole('main');
    expect(main.contains(banner)).toBe(false);
    expect(bar.contains(banner)).toBe(false);
    expect(precedes(bar, banner)).toBe(true);
    expect(precedes(banner, main)).toBe(true);
  }

  beforeEach(() => {
    useBootClock();
  });

  afterEach(() => {
    globals?.restore();
    globals = undefined;
    resetAppGlobals();
    vi.useRealTimers();
  });

  // @spec UI-NAV-SYSTEM-001, UI-NAV-SHELL-018, UI-NAV-SHELL-001
  it('shows the store-restarting banner in the slot between the top bar and the page when shutting_down arrives', async () => {
    const stream = await readyApp();
    expectTopBar();
    expect(screen.queryByText(RESTARTING)).toBeNull();

    await emit(stream, 'system', systemEvent('shutting_down', APP_VERSION));

    const banner = bannerWithText(RESTARTING);
    expectInBannerSlot(banner);
  });

  // @spec UI-NAV-SYSTEM-002
  it('shows no banner or other indication to a non-Administrator when degraded arrives', async () => {
    const stream = await readyApp({ authMe: AUTH_ME_QA_LEAD });
    const before = bodyText();

    await emit(stream, 'system', systemEvent('degraded', APP_VERSION));

    expect(bodyText()).toBe(before);
    expect(healthLinksInBanners()).toEqual([]);
  });

  // @spec UI-NAV-SYSTEM-003
  it('shows an Administrator a warning banner linking to #/admin/health when degraded arrives', async () => {
    const stream = await readyApp({ authMe: AUTH_ME_ADMIN });

    await emit(stream, 'system', systemEvent('degraded', APP_VERSION));

    const banner = bannerWithHealthLink();
    expect(banner.className).toMatch(/status-warning/);
    expectInBannerSlot(banner);

    // The banner leaves when the system state is ok again.
    await emit(stream, 'system', systemEvent('ok', APP_VERSION));
    expect(healthLinksInBanners()).toEqual([]);
  });

  // @spec UI-NAV-SYSTEM-004, DATA-STATUS-023
  it('shows the new-version banner with Reload when the bootstrap appVersion differs from the client', async () => {
    await readyApp({ appVersion: `${APP_VERSION}-next` });
    const banner = bannerWithText(NEW_VERSION);
    expect(within(banner).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expectInBannerSlot(banner);
  });

  // @spec UI-NAV-SYSTEM-004, DATA-STATUS-023
  it('shows the new-version banner when a system event carries a different appVersion', async () => {
    const stream = await readyApp();
    expect(screen.queryByText(NEW_VERSION)).toBeNull();

    await emit(stream, 'system', systemEvent('ok', `${APP_VERSION}-next`));

    expect(within(bannerWithText(NEW_VERSION)).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  // @spec UI-NAV-LIVE-004, UI-NAV-LIVE-005, UI-NAV-LIVE-006, UI-NAV-SHELL-018
  it('shows the paused banner after 120 s without confirmation, refetches the lists on screen on Reload data, and removes it when the stream confirms again', async () => {
    const stream = await readyApp();
    await emit(stream, 'heartbeat', heartbeatEvent(START_ISO));
    await advanceApp(119_000);
    expect(screen.queryByText(/Live updates paused/)).toBeNull();

    await advanceApp(3_000);
    const banner = bannerWithText(PAUSED);
    expectInBannerSlot(banner);
    expect(screen.getAllByText(/Live updates paused/)).toHaveLength(1);

    const myWorkReads = fake.requestsTo('POST', MY_WORK_PATH).length;
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Reload data' }));
      await flush();
    });
    expect(fake.requestsTo('POST', MY_WORK_PATH).length, 'My Work, the list on screen, is fetched again').toBe(myWorkReads + 1);

    await emit(stream, 'heartbeat', heartbeatEvent(new Date().toISOString()));
    expect(screen.queryByText(/Live updates paused/)).toBeNull();
  });

  // @spec UI-NAV-SHELL-001
  it('keeps the top bar over the page while Refreshing after a resync', async () => {
    const stream = await readyApp();
    const gate = deferred();
    const bootstrap = bootstrapFor(AUTH_ME_QAS);
    bootstrap.data.appVersion = APP_VERSION;
    fake.on('GET', '/api/bootstrap', gate);

    await emit(stream, 'resync', resyncEvent('buffer_exceeded'));

    expectTopBar();
    expectInBannerSlot(bannerWithText(REFRESHING));
    expect(screen.getByRole('main')).toBeInTheDocument();

    await act(async () => {
      gate.release(reply(200, bootstrap));
      await flush();
    });
    await settle();
    expect(screen.queryByText(REFRESHING)).toBeNull();
    expectTopBar();
  });

  // @spec UI-NAV-SHELL-001, IAM-CLIENT-008
  it('keeps the top bar and shows the browser-switched banner in the slot when the stream fails and GET /api/auth/me answers another user', async () => {
    const stream = await readyApp();
    fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QA_LEAD));

    await act(async () => {
      stream.drop();
      await flush();
    });
    await settle();

    expectTopBar();
    const banner = bannerWithText(SWITCHED);
    expectInBannerSlot(banner);
    expect(within(banner).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
