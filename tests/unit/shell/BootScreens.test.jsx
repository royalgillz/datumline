// The slice-2 boot screens (shell-and-navigation design, Boot and Session
// States; data-platform design, Boot and load lifecycle): the opening screen,
// the workspace loading frame and its "Still loading" state, the LoadFailed
// and StoreUnavailable full-page errors with the support line, and IAM's
// browser-switched banner.
//
// Every state the slice-2 App reaches from a page load is driven through the
// real App (src/app/App.jsx, fed by the client data layer's boot, forLater
// F3) with the scripted fetch double of boot-fake-api.js. StoreUnavailable is
// reached through the App when GET /api/auth/me answers 503 at load
// (DATA-LOAD-029); the screen's other cases are rendered directly from
// src/shell/BootScreens.jsx (forLater F3: OpeningScreen, WorkspaceLoading,
// LoadFailedScreen, StoreUnavailableScreen, UserSwitchedBanner, SupportLine)
// with the props these tests fix, named after the boot snapshot's fields:
//   <StoreUnavailableScreen failure nextHealthCheckAtIso branding onRetry />
// where `failure` is the ApiError of the 503 ({ code, status, message,
// requestId, details }) and `branding` the held branding. It is also wrapped
// in the SessionProvider with the same branding.
//
// DOM contract: instants render through the UI-DS DateTime (a <time> whose
// dateTime attribute is the ISO instant); skeletons are the UI-DS Skeleton
// (data-slot="skeleton"); the request ID's copy control is a button whose
// name contains "Copy" and writes through navigator.clipboard.
//
// Final location: tests/unit/shell/BootScreens.test.jsx (Vitest project "ui").
// Test data only: every name, email and ID is fictional.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QAS,
  BOOTSTRAP,
  QA_LEAD_ID,
  advance,
  createFakeApi,
  deferred,
  hang,
  reply,
  replyError,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import {
  bodyText,
  brandingBody,
  enabledButtons,
  renderApp,
  resetAppGlobals,
  scriptSignedInFlow,
  settle,
} from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const BRANDING = Object.freeze({
  organizationName: 'CARE NETWORK',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: 'help@example.test',
});

const LOAD_FAILURE_MESSAGE = 'Groundline hit an unexpected error. Try again.';
const LOAD_FAILURE_REQUEST_ID = 'req-boot-0042';
const UNAVAILABLE_REASON = 'No data store was found. Stop the server, then run `npm run seed` to create the pilot store.';

function bootstrapFails() {
  return replyError(500, 'INTERNAL_ERROR', LOAD_FAILURE_MESSAGE, { requestId: LOAD_FAILURE_REQUEST_ID });
}

function signedInFake(options = {}) {
  return scriptSignedInFlow(createFakeApi(), { branding: reply(200, brandingBody(BRANDING)), ...options });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  vi.useRealTimers();
  resetAppGlobals();
});

describe('CheckingSession', () => {
  // @spec UI-NAV-BOOT-002
  it('shows only the opening screen, "Opening Groundline" with the 48 px colour mark, while GET /api/auth/me is unanswered', async () => {
    const pending = deferred();
    const fake = createFakeApi()
      .on('GET', '/api/auth/me', pending)
      .on('GET', '/api/public/branding', reply(200, brandingBody(BRANDING)));
    const { container } = await renderApp({ fake });

    const status = await screen.findByText('Opening Groundline', {}, FIND);
    expect(status).toBeInTheDocument();
    const mark = container.querySelector('[data-brand-tone="color"]');
    expect(mark, 'the colour mark').not.toBeNull();
    const images = mark.querySelectorAll('img');
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) expect(img).toHaveAttribute('width', '48');

    expect(screen.queryAllByRole('navigation')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(bodyText()).not.toContain('Test QAS');
  });
});

describe('Booting', () => {
  // @spec UI-NAV-BOOT-007, UI-NAV-BOOT-008
  it('shows "Loading your workspace" with skeletons, no routed page and no action while the bootstrap is unanswered', async () => {
    const pending = deferred();
    const fake = signedInFake({ bootstrap: pending });
    const { container } = await renderApp({ fake, hash: '#/work' });

    await screen.findByText('Loading your workspace', {}, FIND);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
    expect(bodyText()).not.toContain('Arrives in slice 3');
    expect(screen.queryByText('Still loading')).toBeNull();
    expect(enabledButtons()).toHaveLength(0);

    pending.release(reply(200, BOOTSTRAP));
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(screen.queryByText('Loading your workspace')).toBeNull();
  });

  // @spec UI-NAV-SHELL-001
  it('renders a sticky top bar 64 px high while Booting', async () => {
    const pending = deferred();
    const fake = signedInFake({ bootstrap: pending });
    await renderApp({ fake, hash: '#/work' });

    await screen.findByText('Loading your workspace', {}, FIND);
    const bars = screen.getAllByRole('banner');
    expect(bars).toHaveLength(1);
    expect(bars[0].className).toMatch(/(^|\s)sticky(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)top-0(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)h-16(\s|$)/);
    pending.release(hang());
  });

  // @spec UI-NAV-BOOT-009, UI-NAV-BOOT-008
  it('shows "Still loading" with only Retry and Sign out once Booting has lasted more than 10000 ms', async () => {
    useBootClock();
    const fake = signedInFake({ bootstrap: hang() });
    await renderApp({ fake, hash: '#/work' });
    await settle();
    expect(screen.getByText('Loading your workspace')).toBeInTheDocument();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);

    await act(async () => {
      await advance(9000);
    });
    expect(screen.queryByText('Still loading')).toBeNull();
    expect(enabledButtons()).toHaveLength(0);

    await act(async () => {
      await advance(1001);
    });
    expect(screen.getByText('Still loading')).toBeInTheDocument();
    const names = enabledButtons()
      .map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim())
      .sort();
    expect(names).toEqual(['Retry', 'Sign out']);
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
  });

  // @spec UI-NAV-BOOT-041
  it('runs the sign-out sequence from the "Still loading" state: POST /api/auth/logout, then the sign-in screen', async () => {
    useBootClock();
    const fake = signedInFake({ bootstrap: hang() });
    await renderApp({ fake, hash: '#/work' });
    await settle();
    await act(async () => {
      await advance(10001);
    });
    expect(screen.getByText('Still loading')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    });
    await settle();
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(screen.getByLabelText('Work email', { selector: 'input' })).toBeInTheDocument();
    expect(screen.queryByText('Still loading')).toBeNull();
  });
});

describe('LoadFailed', () => {
  // @spec UI-NAV-BOOT-013, DATA-LOAD-023, UI-NAV-BOOT-045
  it('shows the full-page error with the server message, HTTP status, request ID, attempt time, Retry, Sign out and the support line', async () => {
    const startedMs = Date.now();
    const fake = signedInFake({ bootstrap: bootstrapFails() });
    const { container } = await renderApp({ fake, hash: '#/work' });

    await screen.findByText('Groundline could not load your workspace', {}, FIND);
    expect(screen.getByText(LOAD_FAILURE_MESSAGE, { exact: false })).toBeInTheDocument();
    const text = bodyText();
    expect(text).toMatch(/\b500\b/);
    expect(text).toContain(LOAD_FAILURE_REQUEST_ID);
    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();

    const time = container.querySelector('time[datetime]');
    expect(time, 'the attempt time').not.toBeNull();
    const attemptMs = Date.parse(time.getAttribute('datetime'));
    expect(Number.isNaN(attemptMs)).toBe(false);
    expect(attemptMs).toBeGreaterThanOrEqual(startedMs - 1000);
    expect(attemptMs).toBeLessThanOrEqual(Date.now() + 1000);

    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();

    const support = screen.getByText('Support: help@example.test', { exact: true });
    expect(support.closest('a')).toBeNull();
    expect(support.querySelector('a')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
  });

  // @spec UI-NAV-BOOT-013
  it('copies the request ID with the copy control', async () => {
    const fake = signedInFake({ bootstrap: bootstrapFails() });
    await renderApp({ fake, hash: '#/work' });
    const user = userEvent.setup();
    await screen.findByText('Groundline could not load your workspace', {}, FIND);
    await user.click(screen.getByRole('button', { name: /copy/i }));
    await expect(navigator.clipboard.readText()).resolves.toBe(LOAD_FAILURE_REQUEST_ID);
  });

  // @spec UI-NAV-BOOT-041
  it('runs the sign-out sequence from the LoadFailed screen: POST /api/auth/logout, then the sign-in screen', async () => {
    const fake = signedInFake({ bootstrap: bootstrapFails() });
    await renderApp({ fake, hash: '#/work' });
    const user = userEvent.setup();
    await screen.findByText('Groundline could not load your workspace', {}, FIND);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
    expect(fake.requestsTo('POST', '/api/auth/logout')).toHaveLength(1);
    expect(screen.queryByText('Groundline could not load your workspace')).toBeNull();
  });

  // @spec UI-NAV-BOOT-045
  it('shows no support line on the LoadFailed screen when the held branding has an empty support contact', async () => {
    const fake = signedInFake({
      bootstrap: bootstrapFails(),
      branding: reply(200, brandingBody({ ...BRANDING, supportContact: '' })),
    });
    await renderApp({ fake, hash: '#/work' });
    await screen.findByText('Groundline could not load your workspace', {}, FIND);
    expect(bodyText()).not.toMatch(/Support:/);
  });
});

describe('StoreUnavailable', () => {
  async function renderUnavailable({ branding = BRANDING, onRetry = vi.fn() } = {}) {
    const { StoreUnavailableScreen } = await import('@/shell/BootScreens.jsx');
    const { SessionProvider } = await import('@/app/session.jsx');
    const failure = {
      code: 'STORE_UNAVAILABLE',
      status: 503,
      message: UNAVAILABLE_REASON,
      requestId: 'req-store-0007',
      fields: {},
      details: { requestId: 'req-store-0007', reason: UNAVAILABLE_REASON },
    };
    const nextHealthCheckAtIso = '2026-10-08T16:00:05.000Z';
    const view = render(
      <SessionProvider branding={branding}>
        <StoreUnavailableScreen failure={failure} nextHealthCheckAtIso={nextHealthCheckAtIso} branding={branding} onRetry={onRetry} />
      </SessionProvider>,
    );
    return { ...view, onRetry, nextHealthCheckAtIso };
  }

  // @spec UI-NAV-BOOT-026, DATA-LOAD-023, UI-NAV-BOOT-045
  it('shows "Groundline\'s data store is unavailable", the reason, the status, the request ID, "Retrying automatically" with the next check time, Retry and the support line', async () => {
    const { container, onRetry, nextHealthCheckAtIso } = await renderUnavailable();
    expect(screen.getByText("Groundline's data store is unavailable", { exact: false })).toBeInTheDocument();
    const text = bodyText();
    expect(text).toContain(UNAVAILABLE_REASON);
    expect(text).toMatch(/\b503\b/);
    expect(text).toContain('req-store-0007');
    expect(text).toContain('Retrying automatically');
    expect(container.querySelector(`time[datetime="${nextHealthCheckAtIso}"]`), 'the next health check time').not.toBeNull();

    const support = screen.getByText('Support: help@example.test', { exact: true });
    expect(support.closest('a')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // @spec UI-NAV-BOOT-026, DATA-LOAD-029, DATA-LOAD-015
  it('is shown by the App when GET /api/auth/me answers 503, with the reason and the next check 5 s after entry', async () => {
    const fake = createFakeApi()
      .on('GET', '/api/auth/me', replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_REASON, { requestId: 'req-me-0503', reason: UNAVAILABLE_REASON }))
      .on('GET', '/api/public/branding', reply(200, brandingBody(BRANDING)))
      .on('GET', '/api/health', hang());
    const before = Date.now();
    const { container } = await renderApp({ fake });
    await screen.findByText("Groundline's data store is unavailable", { exact: false }, FIND);
    const after = Date.now();

    const text = bodyText();
    expect(text).toContain(UNAVAILABLE_REASON);
    expect(text).toContain('req-me-0503');
    expect(text).toContain('Retrying automatically');
    const times = [...container.querySelectorAll('time[datetime]')].map((t) => Date.parse(t.getAttribute('datetime')));
    const next = times.filter((ms) => ms >= before + 5000 && ms <= after + 5000);
    expect(next, `the next health check time among ${times.map((ms) => new Date(ms).toISOString()).join(', ')}`).toHaveLength(1);
    expect(screen.queryByLabelText('Work email', { selector: 'input' })).toBeNull();
  });

  // @spec UI-NAV-BOOT-045
  it('shows no support line on the StoreUnavailable screen when the held branding has an empty support contact', async () => {
    await renderUnavailable({ branding: { ...BRANDING, supportContact: '' } });
    expect(screen.getByText("Groundline's data store is unavailable", { exact: false })).toBeInTheDocument();
    expect(bodyText()).not.toMatch(/Support:/);
  });
});

describe('UserSwitched', () => {
  // @spec UI-NAV-BOOT-036, IAM-CLIENT-006
  it('shows the browser-switched banner from details.sessionUser of a 409 SESSION_USER_CHANGED, with a Reload action', async () => {
    const fake = signedInFake({
      authMe: AUTH_ME_QAS,
      bootstrap: replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as another user.', {
        sessionUser: { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead' },
      }),
    });
    await renderApp({ fake, hash: '#/work' });

    const expected = 'This browser is now signed in as Test QA Lead (QA Lead). Reload to continue as Test QA Lead.';
    const matches = await screen.findAllByText(
      (_content, element) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim() === expected,
      {},
      FIND,
    );
    expect(matches.length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
  });
});
