// The top-bar live-status indicator (sub-slice 3b, area B2): the quiet "Live"
// dot, "Reconnecting", "Checking every minute", its polite announcements, and
// the top bar that holds it with the notification bell and the user menu.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (App Shell: the top bar; Save Status and Live Status: the live indicator
// renders DATA's liveStatus, "a quiet Live dot when live; Reconnecting while
// connecting or reconnecting; Checking every minute while polling",
// "Indicators announce through a polite live region") and decision G39 in
// docs/research/slice3/decisions-3.md (the save-status indicator is slice 4).
//
// Module contract under test (shell Module Map rows of the 3b pre-flight,
// decision G3):
//   src/shell/LiveStatus.jsx exports LiveStatus({ liveStatus }), where
//   liveStatus is DATA's object { state, lastConfirmedAtIso, storeEpoch,
//   storeRev, isLeader, stale, serverOffsetMs }; TopBar renders it from the
//   boot snapshot.
//
// Vitest project 'ui' (jsdom). The App scenario renders the real App through
// signin-app-harness.js on real timers. Test data only.

import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { LiveStatus } from '../../../src/shell/LiveStatus.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { AUTH_ME_QA_LEAD, createFakeApi, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createLockRegistry, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

function liveStatus(state, extra = {}) {
  return Object.freeze({
    state,
    lastConfirmedAtIso: '2026-10-08T16:00:00.000Z',
    storeEpoch: STORE_EPOCH,
    storeRev: 42,
    isLeader: true,
    stale: false,
    serverOffsetMs: 0,
    ...extra,
  });
}

const INDICATOR_TEXT = /^(Live|Reconnecting|Checking every minute)$/;

/** The element whose own text is the indicator's label. */
function indicatorLabel() {
  return screen.getByText(INDICATOR_TEXT);
}

/** Every class name in an element and its descendants. */
function classesIn(element) {
  return [element, ...element.querySelectorAll('*')].flatMap((node) => [...(node.classList ?? [])]);
}

/** The indicator: the smallest ancestor of the label that also holds the dot (an aria-hidden element). */
function indicatorRoot(label) {
  for (let node = label; node && node !== document.body; node = node.parentElement) {
    if (node.querySelector('[aria-hidden="true"]')) return node;
  }
  return label.parentElement;
}

describe('LiveStatus', () => {
  // @spec UI-NAV-LIVE-001
  it('shows a "Live" dot in the muted token with no animation while liveStatus.state is live', () => {
    render(<LiveStatus liveStatus={liveStatus('live')} />);
    const label = indicatorLabel();
    expect(label).toHaveTextContent(/^Live$/);

    const root = indicatorRoot(label);
    const dot = root.querySelector('[aria-hidden="true"]');
    expect(dot, 'the dot is decorative beside its text').not.toBeNull();
    const classes = classesIn(root);
    expect(classes.some((name) => /(^|:)(bg|text|fill|border)-muted$/.test(name)), 'muted token').toBe(true);
    expect(classes.filter((name) => /(^|:)(bg|text|fill|border)-status-/.test(name)), 'no status colour').toEqual([]);
    expect(classes.filter((name) => /(^|:)animate-(?!none$)/.test(name)), 'no animation').toEqual([]);
  });

  // @spec UI-NAV-LIVE-002
  it.each(['connecting', 'reconnecting'])('shows "Reconnecting" while liveStatus.state is %s', (state) => {
    render(<LiveStatus liveStatus={liveStatus(state)} />);
    expect(indicatorLabel()).toHaveTextContent(/^Reconnecting$/);
    expect(screen.queryByText(/^Live$/)).toBeNull();
  });

  // @spec UI-NAV-LIVE-003
  it('shows "Checking every minute" while liveStatus.state is polling', () => {
    render(<LiveStatus liveStatus={liveStatus('polling')} />);
    expect(indicatorLabel()).toHaveTextContent(/^Checking every minute$/);
    expect(screen.queryByText(/^Live$/)).toBeNull();
  });

  // @spec UI-NAV-LIVE-007
  it('announces each change of the live status through one polite live region', () => {
    const { rerender } = render(<LiveStatus liveStatus={liveStatus('live')} />);
    const region = indicatorLabel().closest('[aria-live]');
    expect(region, 'the label sits in a live region').not.toBeNull();
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(document.querySelectorAll('[aria-live="assertive"], [role="alert"]')).toHaveLength(0);

    for (const [state, text] of [
      ['reconnecting', 'Reconnecting'],
      ['polling', 'Checking every minute'],
      ['live', 'Live'],
    ]) {
      rerender(<LiveStatus liveStatus={liveStatus(state)} />);
      // The same region stays mounted, so assistive technology hears the new text.
      expect(region.isConnected).toBe(true);
      expect(within(region).getByText(text, { exact: true })).toBeInTheDocument();
      expect(region).toHaveAttribute('aria-live', 'polite');
    }
    expect(document.querySelectorAll('[aria-live="assertive"], [role="alert"]')).toHaveLength(0);
  });

  // @spec UI-NAV-SHELL-032
  it.each(['live', 'connecting', 'reconnecting', 'polling'])('draws the dot filled while live and hollow otherwise, with the label visually hidden below 640 px (%s)', (state) => {
    const { container } = render(<LiveStatus liveStatus={liveStatus(state)} />);
    const dot = container.querySelector('[aria-hidden="true"]');
    const classes = dot.className.split(/\s+/);
    if (state === 'live') {
      expect(classes).toContain('bg-muted');
      expect(classes.filter((c) => c.startsWith('border'))).toEqual([]);
    } else {
      expect(classes).toEqual(expect.arrayContaining(['border', 'border-muted']));
      expect(classes.filter((c) => c.startsWith('bg-'))).toEqual([]);
    }
    const labelSpan = [...container.querySelectorAll('span')].find((el) => el !== dot && el.getAttribute('aria-live') === null);
    expect(labelSpan.className.split(/\s+/)).toEqual(expect.arrayContaining(['sr-only', 'sm:not-sr-only']));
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
    vi.useRealTimers();
  });

  // @spec UI-NAV-SHELL-006, UI-NAV-LIVE-001
  // A fresh App import (renderApp resets the module graph) can take several seconds under load.
  it('shows the live-status indicator, the notification bell and the user menu', { timeout: 20000 }, async () => {
    globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
    const fake = createFakeApi();
    const bootstrap = bootstrapFor(AUTH_ME_QA_LEAD);
    bootstrap.data.appVersion = APP_VERSION;
    scriptSignedInFlow(fake, { authMe: AUTH_ME_QA_LEAD, bootstrap: reply(200, bootstrap) });
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
    scriptLiveRoutes(fake);
    await renderApp({ fake, hash: '#/work' });

    const bar = await screen.findByRole('banner');
    expect(within(bar).getByText(/^Reconnecting$/), 'connecting before the stream opens').toBeInTheDocument();
    await waitFor(() => expect(globals.sources.instances).toHaveLength(1));
    globals.sources.latest().open();

    await waitFor(() => expect(within(bar).getByText(/^Live$/)).toBeInTheDocument());
    expect(within(bar).getByRole('button', { name: /^Notifications/ })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /Test QA Lead/ })).toBeInTheDocument();
  });
});
