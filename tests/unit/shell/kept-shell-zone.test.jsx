// The kept shell's data while DATA's snapshot holds no bootstrap (shell-and-navigation design, State
// screens `StoreUnavailable` row and Save Status and Live Status; Decisions row "Bootstrap the kept shell
// reads while the snapshot holds none"). DATA carries a bootstrap only in `Ready` and `Refreshing`
// (DATA-LOAD-035), so `StoreUnavailable`, the `Booting` that recovers from it and `LoadFailed` hold none
// while the same user's shell stays mounted, detached, and still renders. `useShellBoot()` then carries the last bootstrap the shell read for that user, so
// the save indicator, the bell's "as of" time and its rows, and the routed page keep the organization
// zone and log no "no display timezone" report. In the demo time-lapse the QAS's 1:30 PM EDT submit left
// the save time 2026-10-08T17:30:00.141Z, and a kept-shell render logged it as having no zone.
//
// The same hold covers SessionExpired and Revalidating, where App shows the same user's shell under the
// re-authentication dialog with no bootstrap in the snapshot: a deliberate sign-out that met a 401 on the
// stream check showed the top bar's save time and a recurrence case page's times in UTC there.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { NotificationBell, useShellBoot } from '../../../src/shell/NotificationBell.jsx';
import { PreviewRouterProvider } from '../../../src/shell/router.jsx';
import { SaveStatus } from '../../../src/shell/SaveStatus.jsx';
import { UnsavedChangesProvider } from '../../../src/shell/unsavedChanges.jsx';
import { formatDateTime } from '../../../src/ui/format.js';
import { ToastProvider } from '../../../src/ui/Toast.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { BOOTSTRAP, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';

// A zone no test machine is likely to run in: 17:30 UTC is 7:30 AM HST.
const ORG_ZONE = 'Pacific/Honolulu';
const NOW_ISO = '2026-10-08T17:31:00.000Z';
const SAVED_AT_ISO = '2026-10-08T17:30:00.141Z';
const CONFIRMED_AT_ISO = '2026-10-08T17:29:00.141Z';
const QA_LEAD = Object.freeze({ id: 'USR-0002', name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] });
const MISSING_ZONE = /no display timezone/;

const bootstrap = {
  ...BOOTSTRAP.data,
  settings: { ...BOOTSTRAP.data.settings, organization: { ...BOOTSTRAP.data.settings.organization, timezone: ORG_ZONE } },
};

function store(value) {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}

/** A boot double with the snapshot surface useShellBoot() reads and the summary store the bell reads. */
function createFakeBoot(liveStatus, latest = []) {
  let snapshot = Object.freeze({
    state: 'ready',
    user: QA_LEAD,
    bootstrap,
    failure: null,
    userSwitched: null,
    saveStatus: Object.freeze({ state: 'idle', lastSavedAtIso: SAVED_AT_ISO, intents: Object.freeze({}) }),
    liveStatus: Object.freeze({ state: 'live', lastConfirmedAtIso: null, storeEpoch: STORE_EPOCH, storeRev: 1, isLeader: true, stale: false, serverOffsetMs: 0, ...liveStatus }),
  });
  const listeners = new Set();
  return {
    intents: { markShown: vi.fn(), retry: vi.fn(), discard: vi.fn(), review: vi.fn() },
    notifications: store(Object.freeze({ state: 'ready', unreadCount: latest.length, unreadActionCount: 0, latest })),
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLiveEvent: () => () => {},
    publish(patch) {
      snapshot = Object.freeze({ ...snapshot, ...patch });
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

function renderTopBarPart(boot, part) {
  return render(
    <SessionProvider user={QA_LEAD} capabilities={capabilitiesFor('qa_lead')} boot={boot} state="ready">
      <PreviewRouterProvider initialPath="#/work">
        <UnsavedChangesProvider>
          <ToastProvider>
            <TooltipProvider>
              <div data-testid="part">{part}</div>
            </TooltipProvider>
          </ToastProvider>
        </UnsavedChangesProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
}

/** The kept shell's way through a store outage: DATA holds no bootstrap in StoreUnavailable or the recovering Booting. */
function keepShellWithoutBootstrap(boot) {
  boot.publish({ state: 'store_unavailable', bootstrap: null });
  boot.publish({ state: 'booting', bootstrap: null });
}

/** A recurrence notice: it carries no params.timezone, so its row takes the organization zone (UI-DS-TZ-009). */
function recurrenceNotice() {
  return {
    id: 'NOTIF-01JA4M3Z8K0000000000000001',
    version: 1,
    createdAtIso: CONFIRMED_AT_ISO,
    updatedAtIso: CONFIRMED_AT_ISO,
    recipientUserId: QA_LEAD.id,
    type: 'recurrence_case_opened',
    category: 'recurrence',
    priority: 'info',
    params: { recurrenceCaseId: 'RC-0001', careNavigatorNameSnapshot: 'Test Navigator Nine', flagCode: 'RF-04' },
    link: { entityType: 'recurrence_case', entityId: 'RC-0001', focus: null },
    programCode: 'HAVEN',
    groupKey: 'recurrence_case:RC-0001',
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
  };
}

let errors;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW_ISO));
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  vi.useRealTimers();
});

const zoneReports = () => errors.mock.calls.map((call) => String(call[0])).filter((text) => MISSING_ZONE.test(text));

describe('the top bar kept without a bootstrap', () => {
  // @spec UI-NAV-SAVE-020, UI-DS-TZ-005
  it('keeps the save time in the organization zone of the last bootstrap and logs no missing zone', () => {
    const boot = createFakeBoot();
    renderTopBarPart(boot, <SaveStatus />);
    const absolute = formatDateTime(SAVED_AT_ISO, { timeZone: ORG_ZONE, variant: 'datetime' });
    expect(absolute).toBe('Oct 8, 2026, 7:30 AM HST');
    expect(screen.getByTestId('part').querySelector('time')).toHaveAttribute('title', absolute);

    keepShellWithoutBootstrap(boot);

    expect(zoneReports()).toEqual([]);
    const time = screen.getByTestId('part').querySelector('time');
    expect(time).toHaveAttribute('title', absolute);
    expect(screen.getByTestId('part').textContent).not.toContain('(timezone missing)');
  });

  // @spec UI-NAV-BELL-018, UI-NAV-BELL-008, UI-DS-TZ-005
  it('keeps the bell as-of time in the organization zone of the last bootstrap and logs no missing zone', () => {
    const boot = createFakeBoot({ state: 'polling', lastConfirmedAtIso: CONFIRMED_AT_ISO });
    renderTopBarPart(boot, <NotificationBell />);

    keepShellWithoutBootstrap(boot);

    expect(zoneReports()).toEqual([]);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    });
    const asOf = formatDateTime(CONFIRMED_AT_ISO, { timeZone: ORG_ZONE, variant: 'time' });
    expect(asOf).toBe('7:29 AM HST');
    expect(within(screen.getByRole('dialog')).getByText(`Live updates paused. Showing notifications as of ${asOf}.`)).toBeInTheDocument();
  });

  // A recurrence notice carries no params.timezone, so its row takes the organization zone (UI-DS-TZ-009).
  // @spec UI-NAV-BELL-018, UI-NAV-BOOT-047, UI-DS-TZ-009
  it('keeps the open popover rows in the organization zone of the last bootstrap and logs no missing zone', () => {
    const boot = createFakeBoot({}, [recurrenceNotice()]);
    renderTopBarPart(boot, <NotificationBell />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    });
    const absolute = formatDateTime(CONFIRMED_AT_ISO, { timeZone: ORG_ZONE, variant: 'datetime' });
    expect(within(screen.getByRole('dialog')).getByText((_, el) => el?.tagName === 'TIME')).toHaveAttribute('title', absolute);

    keepShellWithoutBootstrap(boot);
    boot.publish({ state: 'load_failed' });

    expect(zoneReports()).toEqual([]);
    expect(within(screen.getByRole('dialog')).getByText((_, el) => el?.tagName === 'TIME')).toHaveAttribute('title', absolute);
  });
});

describe('the top bar shown under re-authentication without a bootstrap', () => {
  // A 401 while Ready (a real expiry, or the stream check during a deliberate sign-out) enters
  // SessionExpired with the shell still on screen; DATA carries no bootstrap there (DATA-LOAD-035).
  // @spec UI-NAV-SAVE-020, UI-NAV-BOOT-047, UI-DS-TZ-005
  it('keeps the save time in the organization zone through SessionExpired and Revalidating and logs no missing zone', () => {
    const boot = createFakeBoot();
    renderTopBarPart(boot, <SaveStatus />);
    const absolute = formatDateTime(SAVED_AT_ISO, { timeZone: ORG_ZONE, variant: 'datetime' });

    boot.publish({ state: 'session_expired', bootstrap: null });
    expect(zoneReports()).toEqual([]);
    expect(screen.getByTestId('part').querySelector('time')).toHaveAttribute('title', absolute);

    boot.publish({ state: 'revalidating' });
    expect(zoneReports()).toEqual([]);
    expect(screen.getByTestId('part').querySelector('time')).toHaveAttribute('title', absolute);
    expect(screen.getByTestId('part').textContent).not.toContain('(timezone missing)');
  });

  // NotificationItem reads keptShellSnapshot on its own path, beside useShellBoot().
  // @spec UI-NAV-BELL-018, UI-DS-TZ-005, UI-DS-TZ-009
  it('keeps the bell as-of time and open popover rows in the organization zone through SessionExpired and Revalidating and logs no missing zone', () => {
    const boot = createFakeBoot({ state: 'polling', lastConfirmedAtIso: CONFIRMED_AT_ISO }, [recurrenceNotice()]);
    renderTopBarPart(boot, <NotificationBell />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    });
    const asOf = formatDateTime(CONFIRMED_AT_ISO, { timeZone: ORG_ZONE, variant: 'time' });
    const absolute = formatDateTime(CONFIRMED_AT_ISO, { timeZone: ORG_ZONE, variant: 'datetime' });
    const expectOrgZone = () => {
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText(`Live updates paused. Showing notifications as of ${asOf}.`)).toBeInTheDocument();
      expect(dialog.getByText((_, el) => el?.tagName === 'TIME')).toHaveAttribute('title', absolute);
    };
    expectOrgZone();

    boot.publish({ state: 'session_expired', bootstrap: null });
    expect(zoneReports()).toEqual([]);
    expectOrgZone();

    boot.publish({ state: 'revalidating' });
    expect(zoneReports()).toEqual([]);
    expectOrgZone();
  });
});

describe('useShellBoot in the kept shell', () => {
  function Probe() {
    const { snapshot } = useShellBoot();
    return <span data-testid="zone">{snapshot?.bootstrap?.settings?.organization?.timezone ?? 'none'}</span>;
  }
  const zoneShown = () => screen.getByTestId('zone').textContent;

  // @spec UI-NAV-BOOT-047
  it('carries the last bootstrap through Booting, LoadFailed and a bootstrap-less StoreUnavailable for the same user, and never for another user or after UserSwitched', () => {
    const boot = createFakeBoot();
    renderTopBarPart(boot, <Probe />);
    expect(zoneShown()).toBe(ORG_ZONE);

    keepShellWithoutBootstrap(boot);
    expect(zoneShown()).toBe(ORG_ZONE);
    boot.publish({ state: 'load_failed' });
    expect(zoneShown()).toBe(ORG_ZONE);
    // A recovering Booting that meets the outage again: StoreUnavailable with no bootstrap.
    boot.publish({ state: 'store_unavailable', bootstrap: null });
    expect(zoneShown()).toBe(ORG_ZONE);

    boot.publish({ userSwitched: { id: 'USR-0009', name: 'Test Other', role: 'qas' } });
    expect(zoneShown()).toBe('none');
    boot.publish({ userSwitched: null, user: { ...QA_LEAD, id: 'USR-0009' } });
    expect(zoneShown()).toBe('none');
    boot.publish({ user: QA_LEAD, state: 'signed_out' });
    expect(zoneShown()).toBe('none');
  });

  // @spec UI-NAV-BOOT-047
  it('carries the last bootstrap through SessionExpired and Revalidating for the same user, and never for another user or after UserSwitched', () => {
    const boot = createFakeBoot();
    renderTopBarPart(boot, <Probe />);
    expect(zoneShown()).toBe(ORG_ZONE);

    boot.publish({ state: 'session_expired', bootstrap: null });
    expect(zoneShown()).toBe(ORG_ZONE);
    boot.publish({ state: 'revalidating' });
    expect(zoneShown()).toBe(ORG_ZONE);
    boot.publish({ state: 'session_expired' });
    expect(zoneShown()).toBe(ORG_ZONE);

    boot.publish({ userSwitched: { id: 'USR-0009', name: 'Test Other', role: 'qas' } });
    expect(zoneShown()).toBe('none');
    boot.publish({ userSwitched: null, state: 'revalidating', user: { ...QA_LEAD, id: 'USR-0009' } });
    expect(zoneShown()).toBe('none');
  });

  // @spec UI-NAV-BOOT-047
  it('drops the held bootstrap at sign-out, so the same user signing in again boots with none until a new one is read', () => {
    const boot = createFakeBoot();
    const first = renderTopBarPart(boot, <Probe />);
    expect(zoneShown()).toBe(ORG_ZONE);
    // Signed out: the shell is gone, so nothing renders useShellBoot.
    first.unmount();
    boot.publish({ state: 'signed_out', user: null, bootstrap: null });

    boot.publish({ state: 'booting', user: QA_LEAD });
    renderTopBarPart(boot, <Probe />);
    expect(zoneShown()).toBe('none');
  });
});
