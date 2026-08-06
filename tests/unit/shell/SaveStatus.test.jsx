// The top-bar save-status indicator (sub-slice 4a, area A9): DATA's saveStatus
// as "All changes saved", "Saving", "Saved {time}", "Needs review" and "Not
// saved", the conflict and failure popover with Retry, Discard, the record
// link and the request ID, its polite announcements and the one assertive
// announcement of a failure, the organization timezone for its times, and
// the top bar that holds it.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (App Shell: the top bar; Save Status and Live Status: the table of
// saveStatus.state presentations, "Indicators announce through a polite live
// region; failed announces assertively once"), the data-platform design
// (Status data: the saveStatus shape) and decisions G58, G60, G61 and G91 in
// docs/research/slice4/decisions-4.md.
//
// Module contract under test (G58, G60, G61):
//   src/shell/SaveStatus.jsx exports SaveStatus(), rendered by TopBar. It
//   reads { boot, snapshot } through useShellBoot() (src/shell/NotificationBell.jsx):
//   snapshot.saveStatus is DATA's { state, lastSavedAtIso, intents }, each
//   intent keyed by its Idempotency-Key and holding { action, entityRef,
//   state, code, httpStatus, message, requestId, atIso, retryable };
//   snapshot.bootstrap.settings.organization.timezone is the display zone
//   of its times (UI-DS-TZ-005). Retry and Discard call
//   boot.intents.retry(key) and boot.intents.discard(key), which run the
//   owning surface's registered handlers (G60); the record link and the
//   conflicted entry navigate through the router to routeFor(entityRef)
//   (G61). Action labels are UI-DS ACTION_LABELS.
// The resend with the same Idempotency-Key inside boot.intents.retry is
// DATA-STATUS-011 (area A5); this file checks the indicator hands the
// original key, unchanged, to that one retry path.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { SaveStatus } from '../../../src/shell/SaveStatus.jsx';
import { UnsavedChangesProvider, useUnsavedChanges } from '../../../src/shell/unsavedChanges.jsx';
import { PreviewRouterProvider, useRouter } from '../../../src/shell/router.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { ToastProvider } from '../../../src/ui/Toast.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { resetBrowserState } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  BOOTSTRAP,
  STORE_EPOCH,
  createFakeApi,
  reply,
  replyError,
} from '../../helpers/server/boot-fake-api.js';
import {
  bodyText,
  bootstrapFor,
  renderApp,
  resetAppGlobals,
  scriptSignedInFlow,
} from '../../helpers/server/signin-app-harness.js';
import { createLockRegistry, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

// A zone no test machine is likely to run in, so a time in it cannot come
// from the browser zone or from UTC: 17:03 UTC is 7:03 AM HST.
const ORG_ZONE = 'Pacific/Honolulu';
const NOW_ISO = '2026-12-04T17:03:00.000Z';
const THREE_MIN_AGO_ISO = '2026-12-04T17:00:00.000Z';

const KEY_A = '7b0e4c1a-4f6e-4d2b-9a51-0c3d2e1f0a01';
const KEY_B = '7b0e4c1a-4f6e-4d2b-9a51-0c3d2e1f0a02';
const KEY_C = '7b0e4c1a-4f6e-4d2b-9a51-0c3d2e1f0a03';

const EV_A = Object.freeze({ type: 'evaluation', id: 'EV-2001' });
const EV_B = Object.freeze({ type: 'evaluation', id: 'EV-2002' });
const EV_C = Object.freeze({ type: 'evaluation', id: 'EV-2003' });

const SAVE_LABEL = ACTION_LABELS.update; // "Save draft"
const SUBMIT_LABEL = ACTION_LABELS.submit;
const DELETE_LABEL = ACTION_LABELS.deleteDraft;

const NETWORK_TEXT = 'Not saved: Groundline could not be reached';

const QAS_USER = Object.freeze({ id: 'USR-0001', name: 'Test QAS', role: 'qas', programCodes: ['HAVEN'] });

// ---------------------------------------------------------------------------
// Fixtures: DATA's saveStatus and a fake boot carrying it

function intent(overrides = {}) {
  return Object.freeze({
    action: 'update',
    entityRef: EV_A,
    state: 'saving',
    code: null,
    httpStatus: null,
    message: null,
    requestId: null,
    atIso: NOW_ISO,
    retryable: false,
    ...overrides,
  });
}

function failedIntent(overrides = {}) {
  return intent({
    state: 'failed',
    code: 'INTERNAL_ERROR',
    httpStatus: 500,
    message: 'Groundline hit an unexpected error. Try again.',
    requestId: 'req-save-0101',
    retryable: false,
    ...overrides,
  });
}

function conflictIntent(overrides = {}) {
  return intent({
    state: 'conflict',
    code: 'STALE_VERSION',
    httpStatus: 409,
    message: 'Someone else changed this evaluation. Review the latest version.',
    requestId: 'req-save-0201',
    ...overrides,
  });
}

function saveStatus(state, intents = {}, lastSavedAtIso = THREE_MIN_AGO_ISO) {
  return Object.freeze({ state, lastSavedAtIso, intents: Object.freeze({ ...intents }) });
}

const IDLE = saveStatus('idle');

function bootstrapIn(timezone) {
  return {
    ...BOOTSTRAP.data,
    settings: {
      ...BOOTSTRAP.data.settings,
      organization: { ...BOOTSTRAP.data.settings.organization, timezone },
    },
  };
}

/**
 * A boot double with the surface useShellBoot() reads (getSnapshot,
 * subscribe) and the slice-4 intents module the popover calls.
 */
function createFakeBoot({ save = IDLE, timezone = ORG_ZONE, loadStatus } = {}) {
  let snapshot = Object.freeze({
    state: 'ready',
    user: QAS_USER,
    branding: null,
    bootstrap: bootstrapIn(timezone),
    failure: null,
    stillLoading: false,
    nextHealthCheckAtIso: null,
    userSwitched: null,
    loadStatus: loadStatus ?? Object.freeze({ state: 'loaded', lastLoadedAtIso: THREE_MIN_AGO_ISO, lastFailure: null }),
    saveStatus: save,
    liveStatus: Object.freeze({
      state: 'live',
      lastConfirmedAtIso: NOW_ISO,
      storeEpoch: STORE_EPOCH,
      storeRev: 42,
      isLeader: true,
      stale: false,
      serverOffsetMs: 0,
    }),
  });
  const listeners = new Set();
  const intents = {
    send: vi.fn(),
    submit: vi.fn(),
    retry: vi.fn((key) => ({ key, promise: Promise.resolve({}) })),
    discard: vi.fn(),
    markShown: vi.fn(),
    registerHandlers: vi.fn(() => () => {}),
    pendingForSignOut: vi.fn(() => []),
  };
  return {
    intents,
    notifications: null,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLiveEvent: () => () => {},
    /** Publish a new snapshot, as DATA does on every status change. */
    publish(patch) {
      snapshot = Object.freeze({ ...snapshot, ...patch });
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
    setSaveStatus(next) {
      this.publish({ saveStatus: next });
    },
  };
}

function LocationProbe() {
  const { location } = useRouter();
  return <output data-testid="route">{location.hash}</output>;
}

function renderSaveStatus(boot, { path = '#/work' } = {}) {
  const view = render(
    <SessionProvider user={QAS_USER} capabilities={capabilitiesFor('qas')} boot={boot} state="ready">
      <PreviewRouterProvider initialPath={path}>
        <ToastProvider>
          <TooltipProvider>
            <div data-testid="save-status-host">
              <SaveStatus />
            </div>
            <LocationProbe />
          </TooltipProvider>
        </ToastProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
  return { ...view, host: screen.getByTestId('save-status-host') };
}

// ---------------------------------------------------------------------------
// Queries

const textOf = (element) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * The indicator's text without screen-reader-only announcer copy (an
 * `sr-only` element that no breakpoint shows), so a held announcement never
 * stands in for, or contradicts, what the indicator shows.
 */
function visibleText(host) {
  const copy = host.cloneNode(true);
  for (const node of copy.querySelectorAll('.sr-only')) {
    const shownSomewhere = [...node.classList].some((name) => /(^|:)not-sr-only$/.test(name));
    if (!shownSomewhere) node.remove();
  }
  return textOf(copy);
}

function classesIn(element) {
  return [element, ...element.querySelectorAll('*')].flatMap((node) => [...(node.classList ?? [])]);
}

const POLITE = '[aria-live="polite"], [role="status"]';
const ASSERTIVE = '[aria-live="assertive"], [role="alert"]';

function politeRegions(root = document.body) {
  return [...root.querySelectorAll(POLITE)].filter((el) => el.getAttribute('aria-live') !== 'off');
}

function assertiveText() {
  return [...document.querySelectorAll(ASSERTIVE)]
    .map(textOf)
    .filter(Boolean)
    .join(' | ');
}

/**
 * Count assertive announcements: each time the text of the assertive regions
 * changes to a new non-empty value (a region added with text, or its text
 * replaced) is one announcement.
 */
function trackAssertive() {
  const announcements = [];
  let last = assertiveText();
  if (last) announcements.push(last);
  const observer = new MutationObserver(() => {
    const now = assertiveText();
    if (now && now !== last) announcements.push(now);
    last = now;
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-live', 'role'],
  });
  return { announcements, stop: () => observer.disconnect() };
}

/** The absolute time the indicator offers in a tooltip: a title attribute, or a tooltip on hover. */
async function tooltipTextOf(host, user) {
  const titled = [host, ...host.querySelectorAll('[title]')].map((el) => el.getAttribute('title')).filter(Boolean);
  if (titled.length > 0) return titled.join(' | ');
  const target = host.querySelector('button, a, [tabindex], time') ?? host.firstElementChild;
  await user.hover(target);
  const tooltip = await screen.findByRole('tooltip', {}, { timeout: 3000 });
  return textOf(tooltip);
}

async function openPopover(user, name) {
  await user.click(screen.getByRole('button', { name }));
  return screen.findByRole('dialog');
}

/**
 * One entry of the popover: the smallest ancestor of the record link (href
 * `hash`) inside the popover that also holds the entry's action label.
 */
function entryFor(dialog, hash, label) {
  const link = [...dialog.querySelectorAll('a[href]')].find((a) => a.getAttribute('href').endsWith(hash));
  expect(link, `a record link to ${hash}`).toBeTruthy();
  for (let node = link; node && node !== dialog.parentElement; node = node.parentElement) {
    if (textOf(node).includes(label)) return { entry: node, link };
  }
  throw new Error(`No popover entry for ${hash} holding "${label}"`);
}

beforeEach(() => {
  resetBrowserState();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW_ISO));
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------

describe('SaveStatus: the states of DATA saveStatus', () => {
  // @spec UI-NAV-SAVE-001
  it('renders the saveStatus of the boot snapshot and follows each change DATA publishes', () => {
    const boot = createFakeBoot();
    const { host } = renderSaveStatus(boot);
    expect(visibleText(host)).toContain('All changes saved');

    boot.setSaveStatus(saveStatus('saving', { [KEY_A]: intent() }));
    expect(visibleText(host)).toMatch(/\bSaving\b/);
    expect(visibleText(host)).not.toContain('All changes saved');

    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent() }));
    expect(visibleText(host)).toContain('Not saved');
    expect(visibleText(host)).not.toMatch(/\bSaving\b/);
  });

  // @spec UI-NAV-SAVE-002, UI-DS-TZ-005
  it('shows "All changes saved" with the last confirmed save time in relative form while idle', () => {
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('idle', {}, THREE_MIN_AGO_ISO) }));
    const text = visibleText(host);
    expect(text).toContain('All changes saved');
    expect(text).toContain(formatDateTime(THREE_MIN_AGO_ISO, { variant: 'relative', now: NOW_ISO }));
    expect(text).toContain('3 min ago');
    // The relative form replaces the clock time in the visible text.
    expect(text).not.toMatch(/7:00 AM/);
  });

  // @spec UI-NAV-SAVE-017
  it('below 1536 px shows the idle check and relative time with the label for screen readers only, while other states keep their label from 640 px', () => {
    const labelNode = (host, text) => [...host.querySelectorAll('span')].find((node) => node.textContent === text);
    const boot = createFakeBoot({ save: saveStatus('idle', {}, THREE_MIN_AGO_ISO) });
    const { host } = renderSaveStatus(boot);
    const idle = labelNode(host, 'All changes saved');
    expect(idle, 'the idle label').toBeDefined();
    expect([...idle.classList]).toEqual(expect.arrayContaining(['sr-only', '2xl:not-sr-only']));
    expect([...idle.classList]).not.toContain('sm:not-sr-only');
    // The relative time stays visible from 640 px.
    const time = [...host.querySelectorAll('time')].find((node) => node.textContent.includes('3 min ago'));
    expect(time, 'the relative save time').toBeDefined();
    expect([...time.classList]).not.toContain('sr-only');

    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent() }));
    const failed = [...host.querySelectorAll('span')].find((node) => /^Not saved/.test(node.textContent) && node.classList.contains('sr-only'));
    expect(failed, 'the failed label').toBeDefined();
    expect([...failed.classList]).toContain('sm:not-sr-only');
    expect([...failed.classList]).not.toContain('2xl:not-sr-only');
  });

  // @spec UI-NAV-SAVE-003, UI-DS-TZ-005
  it('shows the last confirmed save time in absolute form, in the organization timezone, in the idle tooltip', async () => {
    const user = userEvent.setup();
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('idle', {}, THREE_MIN_AGO_ISO) }));
    const tooltip = await tooltipTextOf(host, user);
    const absolute = formatDateTime(THREE_MIN_AGO_ISO, { timeZone: ORG_ZONE, variant: 'datetime' });
    expect(absolute).toMatch(/Dec 4, 2026, 7:00 AM HST/);
    expect(tooltip).toContain(absolute);
  });

  // @spec UI-DS-TZ-005
  it('takes the zone of its times from bootstrap settings.organization.timezone', async () => {
    const user = userEvent.setup();
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('idle', {}, THREE_MIN_AGO_ISO), timezone: 'Asia/Tokyo' }));
    const tooltip = await tooltipTextOf(host, user);
    expect(tooltip).toContain(formatDateTime(THREE_MIN_AGO_ISO, { timeZone: 'Asia/Tokyo', variant: 'datetime' }));
    expect(tooltip).toMatch(/Dec 5, 2026, 2:00 AM/);
    expect(tooltip).not.toMatch(/7:00 AM/);
  });

  // @spec UI-NAV-SAVE-004
  it('shows a spinner and "Saving" while saving', () => {
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) }));
    expect(visibleText(host)).toMatch(/\bSaving\b/);
    expect(host.querySelector('[data-slot="spinner"], .animate-spin'), 'a spinner').not.toBeNull();
    expect(visibleText(host)).not.toContain('All changes saved');
    expect(visibleText(host)).not.toMatch(/\bSaved\b/);
  });

  // @spec UI-NAV-SAVE-009
  it('shows a persistent danger "Not saved" while failed', () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('failed', { [KEY_A]: failedIntent() }) }));
    expect(screen.getByRole('button', { name: /Not saved/ })).toBeInTheDocument();
    expect(classesIn(host).some((name) => /status-danger/.test(name)), 'danger token').toBe(true);

    // It persists: no timeout returns it to idle while the intent stays failed.
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(visibleText(host)).toContain('Not saved');
    expect(visibleText(host)).not.toContain('All changes saved');
  });

  // @spec UI-NAV-SAVE-014
  it('reads "Not saved: Groundline could not be reached" when the intent failed at the network', () => {
    const network = failedIntent({
      code: 'NETWORK_ERROR',
      httpStatus: 0,
      message: 'Groundline could not be reached. Check your connection and try again.',
      requestId: null,
      retryable: true,
    });
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('failed', { [KEY_A]: network }) }));
    expect(visibleText(host)).toContain(NETWORK_TEXT);
  });

  // @spec UI-NAV-SAVE-014
  it('keeps the plain "Not saved" for a failure the server answered', () => {
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('failed', { [KEY_A]: failedIntent() }) }));
    expect(visibleText(host)).toContain('Not saved');
    expect(visibleText(host)).not.toContain('could not be reached');
  });

  // Read where the design names no more: any failure the server answered reads plain "Not saved" (shell design, Decisions row "Mixed save failures").
  // @spec UI-NAV-SAVE-014
  it('keeps the plain "Not saved" when a network failure and a failure the server answered are both listed', () => {
    const network = failedIntent({ code: 'NETWORK_ERROR', httpStatus: 0, message: 'Groundline could not be reached.', requestId: null, retryable: true });
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('failed', { [KEY_A]: network, [KEY_B]: failedIntent({ entityRef: EV_B }) }) }));
    expect(visibleText(host)).toContain('Not saved');
    expect(visibleText(host)).not.toContain('could not be reached');
  });

  // @spec UI-NAV-SAVE-014
  it('reads "Not saved: Groundline could not be reached" for a lone request timeout', () => {
    const timedOut = failedIntent({ code: 'REQUEST_TIMEOUT', httpStatus: 0, message: 'Groundline did not answer in time.', requestId: null, retryable: true });
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('failed', { [KEY_A]: timedOut }) }));
    expect(visibleText(host)).toContain(NETWORK_TEXT);
  });

  // @spec UI-NAV-SAVE-015
  it('shows no failure for a failed workspace load: the loadStatus failure is the LoadFailed screen, not a save', () => {
    const loadStatus = Object.freeze({
      state: 'failed',
      lastLoadedAtIso: null,
      lastFailure: Object.freeze({ code: 'NETWORK_ERROR', status: 0, message: 'Groundline could not be reached.', requestId: null }),
    });
    const { host } = renderSaveStatus(createFakeBoot({ save: saveStatus('idle', {}, null), loadStatus }));
    expect(visibleText(host)).not.toContain('Not saved');
    expect(visibleText(host)).not.toContain('could not be reached');
    expect(screen.queryByRole('button', { name: /Not saved/ })).toBeNull();
    expect(assertiveText()).toBe('');
  });
});

describe('SaveStatus: the saved presentation', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
  });

  // @spec UI-NAV-SAVE-005, UI-DS-TZ-005
  it('shows "Saved {time}" in the organization timezone for 4 seconds, then the idle presentation', () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    const { host } = renderSaveStatus(boot);
    boot.setSaveStatus(saveStatus('saved', { [KEY_A]: intent({ state: 'saved', atIso: NOW_ISO }) }, NOW_ISO));

    // 17:03 UTC is 7:03 AM in the organization zone.
    expect(visibleText(host)).toMatch(/\bSaved\b.*7:03/);
    expect(visibleText(host)).not.toMatch(/5:03 PM|17:03/);
    act(() => vi.advanceTimersByTime(3900));
    expect(visibleText(host)).toMatch(/\bSaved\b.*7:03/);

    act(() => vi.advanceTimersByTime(200));
    expect(visibleText(host)).toContain('All changes saved');
    expect(visibleText(host)).not.toMatch(/\bSaved\b/);
  });

  // @spec UI-NAV-SAVE-005
  it('keeps "Saved {time}" for the full 4 seconds when DATA drops the shown intent sooner', () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    const { host } = renderSaveStatus(boot);
    boot.setSaveStatus(saveStatus('saved', { [KEY_A]: intent({ state: 'saved', atIso: NOW_ISO }) }, NOW_ISO));
    act(() => vi.advanceTimersByTime(1000));
    // DATA removes a saved intent once UI has shown it, so the aggregate is idle again.
    boot.setSaveStatus(saveStatus('idle', {}, NOW_ISO));
    expect(visibleText(host)).toMatch(/\bSaved\b.*7:03/);

    act(() => vi.advanceTimersByTime(3100));
    expect(visibleText(host)).toContain('All changes saved');
    expect(visibleText(host)).not.toMatch(/\bSaved\b/);
  });

  // @spec UI-NAV-SAVE-006
  it('never shows "Saved" while an intent waits for its response, however long', () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    const { host } = renderSaveStatus(boot);
    for (let step = 0; step < 6; step += 1) {
      act(() => vi.advanceTimersByTime(5000));
      expect(visibleText(host)).not.toMatch(/\bSaved\b/);
      expect(visibleText(host)).toMatch(/\bSaving\b/);
    }
  });

  // @spec UI-NAV-SAVE-006
  it('shows "Saving", not "Saved", while one intent has its 2xx and another is still out', () => {
    const save = saveStatus(
      'saving',
      { [KEY_A]: intent({ state: 'saved' }), [KEY_B]: intent({ entityRef: EV_B, state: 'saving' }) },
      NOW_ISO,
    );
    const { host } = renderSaveStatus(createFakeBoot({ save }));
    expect(visibleText(host)).toMatch(/\bSaving\b/);
    expect(visibleText(host)).not.toMatch(/\bSaved\b/);
  });

  // @spec UI-NAV-SAVE-006
  it('never passes through "Saved" when the response is not a 2xx', async () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    const { host } = renderSaveStatus(boot);
    // Every DOM change of the indicator records its text, so a passing "Saved" frame is caught.
    const seen = [];
    const observer = new MutationObserver(() => seen.push(visibleText(host)));
    observer.observe(host, { subtree: true, childList: true, characterData: true });
    const deliver = () => act(async () => {
      await Promise.resolve();
    });

    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent() }));
    await deliver();
    act(() => vi.advanceTimersByTime(5000));
    await deliver();
    observer.disconnect();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((text) => /\bSaved\b/.test(text))).toEqual([]);
    expect(visibleText(host)).toContain('Not saved');
  });
});

describe('SaveStatus: the conflict popover', () => {
  // @spec UI-NAV-SAVE-007
  it('shows a warning "Needs review" whose popover lists each conflicted intent by action label and record link', async () => {
    const user = userEvent.setup();
    const save = saveStatus('conflict', {
      [KEY_A]: conflictIntent({ action: 'update', entityRef: EV_A }),
      [KEY_B]: conflictIntent({ action: 'submit', entityRef: EV_B }),
    });
    const { host } = renderSaveStatus(createFakeBoot({ save }));
    expect(visibleText(host)).toContain('Needs review');
    expect(classesIn(host).some((name) => /status-warning/.test(name)), 'warning token').toBe(true);
    expect(classesIn(host).some((name) => /status-danger/.test(name)), 'not the danger token').toBe(false);

    const dialog = await openPopover(user, /Needs review/);
    const first = entryFor(dialog, '#/evaluations/EV-2001', SAVE_LABEL);
    const second = entryFor(dialog, '#/evaluations/EV-2002', SUBMIT_LABEL);
    expect(first.entry).not.toBe(second.entry);
    expect(textOf(first.link)).toContain('EV-2001');
    expect(textOf(second.link)).toContain('EV-2002');
  });

  // @spec UI-NAV-SAVE-008
  it('opens the record of the conflicted intent the user selects, through the router', async () => {
    const user = userEvent.setup();
    const save = saveStatus('conflict', {
      [KEY_A]: conflictIntent({ action: 'update', entityRef: EV_A }),
      [KEY_B]: conflictIntent({ action: 'submit', entityRef: EV_B }),
    });
    const boot = createFakeBoot({ save });
    renderSaveStatus(boot, { path: '#/work' });
    expect(screen.getByTestId('route')).toHaveTextContent('#/work');

    const dialog = await openPopover(user, /Needs review/);
    const { link } = entryFor(dialog, '#/evaluations/EV-2002', SUBMIT_LABEL);
    await user.click(link);

    await waitFor(() => expect(screen.getByTestId('route')).toHaveTextContent(/^#\/evaluations\/EV-2002$/));
    // Opening the record never resends or drops the intent; the record's conflict view takes over.
    expect(boot.intents.retry).not.toHaveBeenCalled();
    expect(boot.intents.discard).not.toHaveBeenCalled();
  });
});

describe('SaveStatus: the failure popover', () => {
  function failedSave() {
    return saveStatus('failed', {
      [KEY_A]: failedIntent({
        action: 'update',
        entityRef: EV_A,
        code: 'STORE_UNAVAILABLE',
        httpStatus: 503,
        message: 'The data store is busy. Try again in a moment.',
        requestId: 'req-save-0301',
        retryable: true,
      }),
      [KEY_B]: failedIntent({
        action: 'deleteDraft',
        entityRef: EV_B,
        code: 'INVALID_TRANSITION',
        httpStatus: 409,
        message: 'This draft was already submitted.',
        requestId: 'req-save-0302',
        retryable: false,
      }),
    });
  }

  // @spec UI-NAV-SAVE-010
  it('lists each failed intent with its action label, record link, the server message and the request ID', async () => {
    const user = userEvent.setup();
    renderSaveStatus(createFakeBoot({ save: failedSave() }));
    const dialog = await openPopover(user, /Not saved/);

    const first = entryFor(dialog, '#/evaluations/EV-2001', SAVE_LABEL);
    expect(textOf(first.entry)).toContain('The data store is busy. Try again in a moment.');
    expect(textOf(first.entry)).toContain('req-save-0301');

    const second = entryFor(dialog, '#/evaluations/EV-2002', DELETE_LABEL);
    expect(textOf(second.entry)).toContain('This draft was already submitted.');
    expect(textOf(second.entry)).toContain('req-save-0302');
    expect(first.entry).not.toBe(second.entry);
  });

  // @spec UI-PAGE-ERR-047, UI-NAV-SAVE-010
  it('offers the request ID of a failed intent for copy', async () => {
    const user = userEvent.setup();
    renderSaveStatus(createFakeBoot({ save: failedSave() }));
    const dialog = await openPopover(user, /Not saved/);
    const { entry } = entryFor(dialog, '#/evaluations/EV-2002', DELETE_LABEL);
    await user.click(within(entry).getByRole('button', { name: /copy/i }));
    await expect(navigator.clipboard.readText()).resolves.toBe('req-save-0302');
  });

  // @spec UI-NAV-SAVE-011, UI-NAV-SAVE-016
  it('offers Retry for a retryable failed intent and hands its original Idempotency-Key to the one retry path', async () => {
    const user = userEvent.setup();
    const boot = createFakeBoot({ save: failedSave() });
    renderSaveStatus(boot);
    const dialog = await openPopover(user, /Not saved/);
    const { entry } = entryFor(dialog, '#/evaluations/EV-2001', SAVE_LABEL);

    await user.click(within(entry).getByRole('button', { name: /^Retry\b/ }));
    expect(boot.intents.retry).toHaveBeenCalledTimes(1);
    expect(boot.intents.retry).toHaveBeenCalledWith(KEY_A);
    // A retry is never a new intent with a new key.
    expect(boot.intents.send).not.toHaveBeenCalled();
    expect(boot.intents.submit).not.toHaveBeenCalled();
    expect(boot.intents.discard).not.toHaveBeenCalled();
  });

  // @spec UI-NAV-SAVE-012
  it('offers no Retry for a failed intent that is not retryable', async () => {
    const user = userEvent.setup();
    renderSaveStatus(createFakeBoot({ save: failedSave() }));
    const dialog = await openPopover(user, /Not saved/);
    const { entry } = entryFor(dialog, '#/evaluations/EV-2002', DELETE_LABEL);
    expect(within(entry).queryByRole('button', { name: /retry/i })).toBeNull();
    expect(within(dialog).getAllByRole('button', { name: /^Retry\b/ })).toHaveLength(1);
  });

  // @spec UI-NAV-SAVE-013, UI-NAV-SAVE-016
  it('offers Discard for each failed intent, retryable or not, and discards that intent by its key', async () => {
    const user = userEvent.setup();
    const boot = createFakeBoot({ save: failedSave() });
    renderSaveStatus(boot);
    const dialog = await openPopover(user, /Not saved/);

    const retryable = entryFor(dialog, '#/evaluations/EV-2001', SAVE_LABEL);
    const final = entryFor(dialog, '#/evaluations/EV-2002', DELETE_LABEL);
    expect(within(retryable.entry).getByRole('button', { name: /^Discard\b/ })).toBeInTheDocument();
    await user.click(within(final.entry).getByRole('button', { name: /^Discard\b/ }));
    expect(boot.intents.discard).toHaveBeenCalledTimes(1);
    expect(boot.intents.discard).toHaveBeenCalledWith(KEY_B);
    expect(boot.intents.retry).not.toHaveBeenCalled();
  });
});

describe('SaveStatus: announcements', () => {
  // @spec UI-NAV-LIVE-007, UI-DS-A11Y-021
  it('announces saving, saved and needs review through a polite live region that stays mounted', () => {
    const boot = createFakeBoot();
    const { host } = renderSaveStatus(boot);
    const regions = politeRegions(host);
    expect(regions.length, 'a polite live region is mounted before the first change').toBeGreaterThan(0);

    const steps = [
      [saveStatus('saving', { [KEY_A]: intent() }), /\bSaving\b/],
      [saveStatus('saved', { [KEY_A]: intent({ state: 'saved' }) }, NOW_ISO), /\bSaved\b/],
      [saveStatus('conflict', { [KEY_C]: conflictIntent({ entityRef: EV_C }) }, NOW_ISO), /Needs review/],
    ];
    for (const [next, text] of steps) {
      boot.setSaveStatus(next);
      const speaking = regions.filter((region) => region.isConnected && text.test(textOf(region)));
      expect(speaking.length, `a mounted polite region carries ${text}`).toBeGreaterThan(0);
    }
    expect(assertiveText(), 'none of these is assertive').toBe('');
  });

  // @spec UI-NAV-LIVE-007, UI-NAV-LIVE-008
  it('announces the change to failed assertively and not through the polite region', async () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    renderSaveStatus(boot);
    const tracker = trackAssertive();
    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent() }));

    await waitFor(() => expect(tracker.announcements.some((text) => /Not saved/.test(text))).toBe(true));
    tracker.stop();
    for (const region of politeRegions()) {
      expect(textOf(region), 'the polite region does not repeat the failure').not.toContain('Not saved');
    }
  });

  // @spec UI-NAV-LIVE-007
  it('announces "All changes saved" politely when the state leaves failed or needs review for idle', () => {
    for (const from of [saveStatus('failed', { [KEY_A]: failedIntent() }), saveStatus('conflict', { [KEY_C]: conflictIntent({ entityRef: EV_C }) })]) {
      const boot = createFakeBoot({ save: from });
      const { host, unmount } = renderSaveStatus(boot);
      const regions = politeRegions(host);
      expect(regions.some((region) => /All changes saved/.test(textOf(region))), `${from.state}: nothing yet`).toBe(false);

      // Discard (failed) or the moot removal (conflict) leaves nothing listed.
      boot.setSaveStatus(saveStatus('idle', {}));

      expect(
        regions.some((region) => region.isConnected && /All changes saved/.test(textOf(region))),
        `${from.state} to idle is spoken`,
      ).toBe(true);
      unmount();
    }
  });

  // @spec UI-NAV-LIVE-007
  it('keeps the timed return from saved to idle silent', () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    const { host } = renderSaveStatus(boot);
    act(() => boot.setSaveStatus(saveStatus('saved', { [KEY_A]: intent({ state: 'saved' }) }, NOW_ISO)));
    const regions = politeRegions(host);
    expect(regions.some((region) => /\bSaved\b/.test(textOf(region)))).toBe(true);

    act(() => boot.setSaveStatus(saveStatus('idle', {}, NOW_ISO)));
    act(() => vi.advanceTimersByTime(5000));

    expect(visibleText(host)).toContain('All changes saved');
    expect(regions.some((region) => /All changes saved/.test(textOf(region)))).toBe(false);
  });

  // @spec UI-NAV-LIVE-008, UI-DS-A11Y-021
  it('announces a failure assertively once, however often the failed state is published again', async () => {
    const boot = createFakeBoot({ save: saveStatus('saving', { [KEY_A]: intent() }) });
    renderSaveStatus(boot);
    const tracker = trackAssertive();

    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent() }));
    await waitFor(() => expect(tracker.announcements).toHaveLength(1));
    expect(tracker.announcements[0]).toMatch(/Not saved/);

    // Still failed: a second failed intent, then an unrelated snapshot change.
    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent(), [KEY_B]: failedIntent({ entityRef: EV_B }) }));
    boot.publish({ liveStatus: { ...boot.getSnapshot().liveStatus, storeRev: 43 } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(tracker.announcements, 'no second announcement while the state stays failed').toHaveLength(1);

    // A retry that fails again is a new change to failed.
    boot.setSaveStatus(saveStatus('saving', { [KEY_A]: intent(), [KEY_B]: failedIntent({ entityRef: EV_B }) }));
    boot.setSaveStatus(saveStatus('failed', { [KEY_A]: failedIntent(), [KEY_B]: failedIntent({ entityRef: EV_B }) }));
    await waitFor(() => expect(tracker.announcements).toHaveLength(2));
    tracker.stop();
  });
});

describe('the top bar in the App', () => {
  let globals;

  // Transform the App's module graph once, outside the test's own time limit; renderApp then re-evaluates it.
  beforeAll(async () => {
    await import('@/app/App.jsx');
  }, 120000);

  afterEach(() => {
    globals?.restore();
    globals = undefined;
    resetAppGlobals();
  });

  // @spec UI-NAV-SHELL-006, UI-NAV-SAVE-001
  // A fresh App import (renderApp resets the module graph) can take several seconds under load.
  it('shows the save-status indicator, the live-status indicator, the notification bell and the user menu', { timeout: 20000 }, async () => {
    vi.useRealTimers();
    globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
    const fake = createFakeApi();
    const bootstrap = bootstrapFor(AUTH_ME_QA_LEAD);
    bootstrap.data.appVersion = APP_VERSION;
    scriptSignedInFlow(fake, { authMe: AUTH_ME_QA_LEAD, bootstrap: reply(200, bootstrap) });
    fake.on(
      'POST',
      '/api/work-items/queries/myWork',
      reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }),
    );
    scriptLiveRoutes(fake);
    await renderApp({ fake, hash: '#/work' });

    const bar = await screen.findByRole('banner', {}, { timeout: 15000 });
    // No intent has been sent since the page loaded: DATA's saveStatus is idle.
    await waitFor(() => expect(within(bar).getByText(/All changes saved/)).toBeInTheDocument());
    expect(within(bar).getByText(/^(Live|Reconnecting|Checking every minute)$/)).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /^Notifications/ })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /Test QA Lead/ })).toBeInTheDocument();
  });

  // @spec UI-NAV-SAVE-015
  it('never shows a failed initial workspace load in the save status: the LoadFailed screen shows it', { timeout: 20000 }, async () => {
    vi.useRealTimers();
    const fake = scriptSignedInFlow(createFakeApi(), {
      authMe: AUTH_ME_QAS,
      bootstrap: replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-boot-0042' }),
    });
    await renderApp({ fake, hash: '#/work' });

    await screen.findByText('Groundline could not load your workspace', {}, { timeout: 15000 });
    expect(bodyText()).not.toContain('Not saved');
    expect(screen.queryByRole('button', { name: /Not saved/ })).toBeNull();
  });
});

// DATA's entityRef names the collection ({ collection: 'evaluations', id });
// a create reads as "Save draft" and, before it has an ID, links nowhere.
describe('SaveStatus: DATA entity references', () => {
  // @spec UI-NAV-SAVE-010
  it('links a collection reference to its record route and names a create by the Save draft label', async () => {
    const user = userEvent.setup();
    const save = saveStatus('failed', {
      [KEY_A]: failedIntent({ action: 'update', entityRef: { collection: 'evaluations', id: 'EV-2001' } }),
      [KEY_B]: failedIntent({ action: 'create', entityRef: { collection: 'evaluations', id: null }, requestId: 'req-save-0401' }),
    });
    renderSaveStatus(createFakeBoot({ save }));
    const dialog = await openPopover(user, /Not saved/);

    entryFor(dialog, '#/evaluations/EV-2001', SAVE_LABEL);
    expect(textOf(dialog)).not.toContain('Unknown');
    const createEntry = within(dialog).getByText('req-save-0401').closest('li');
    expect(textOf(createEntry)).toContain(SAVE_LABEL);
    expect(createEntry.querySelector('a[href]')).toBeNull();
  });
});

describe('a dirty form', () => {
  /** A registered form whose dirty flag the test sets. */
  function DirtyForm({ dirty }) {
    useUnsavedChanges({ id: 'form-a', label: 'EV-2001 draft', isDirty: dirty, text: () => 'typed' });
    return null;
  }

  function renderWithForm(boot, dirty) {
    const tree = (isDirty) => (
      <SessionProvider user={QAS_USER} capabilities={capabilitiesFor('qas')} boot={boot} state="ready">
        <PreviewRouterProvider initialPath="#/work">
          <UnsavedChangesProvider>
            <TooltipProvider>
              <div data-testid="save-status-host">
                <SaveStatus />
              </div>
              <DirtyForm dirty={isDirty} />
            </TooltipProvider>
          </UnsavedChangesProvider>
        </PreviewRouterProvider>
      </SessionProvider>
    );
    const view = render(tree(dirty));
    return { host: screen.getByTestId('save-status-host'), setDirty: (next) => view.rerender(tree(next)) };
  }

  // @spec UI-NAV-SAVE-018
  it('reads "Unsaved changes" with no save time in place of "All changes saved" while a registered form is dirty', () => {
    const boot = createFakeBoot({ save: IDLE });
    const { host, setDirty } = renderWithForm(boot, false);
    expect(visibleText(host)).toContain('All changes saved');

    setDirty(true);
    expect(visibleText(host)).toContain('Unsaved changes');
    expect(visibleText(host)).not.toContain('All changes saved');
    expect(host.querySelector('time'), 'no save time').toBeNull();
    // Shown from 640 px like the other states, not only from 1536 px.
    expect(classesIn(host)).toContain('sm:not-sr-only');

    // A send still reads as its own state.
    boot.setSaveStatus(saveStatus('saving', { [KEY_A]: intent() }));
    expect(visibleText(host)).toContain('Saving');
    expect(visibleText(host)).not.toContain('Unsaved changes');

    boot.setSaveStatus(IDLE);
    setDirty(false);
    expect(visibleText(host)).toContain('All changes saved');
  });
});
