// Session events, Refreshing and the opening screen in Chromium against the
// seeded Groundline store on port 5174 (sub-slice 3b, area B4).
//
// Staged under tests/_pending/e2e/; the 3b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States: the CheckingSession row, `session` events, Forced
// navigation), the identity-access design (Client behavior) and the
// notifications design (NOTIF-LIVE-010: the server closes a stream whose
// session ends or is replaced).
//
// How the session events reach the page: the user actions that change a
// role, programs or status on the server (IAM-ADMIN, IAM-ACCESS) would change
// the shared seeded accounts, which other tests sign in with; the browser
// flow with a real deactivation is user-lifecycle-flow.spec.js, on a user it
// creates. The page's own stream, GET /api/events, is therefore answered by
// the test with the event in the SSE format the server writes (data-platform
// design, Live update events); after a role change, GET /api/auth/me and
// GET /api/bootstrap pass through to the real server and the test edits
// only the user's role and capabilities in their answers, as the server
// would report them after an Administrator's change. Everything else is the
// real seeded server. The server half (the event is sent before the stream
// closes) is covered by the API tests of IAM-STREAM-005 to 007; here
// NOTIF-LIVE-010 is checked end to end through the Vite proxy for a session
// that ends (sign-out) or is replaced (a new sign-in with the same cookie).
//
// The accounts are the START-HERE.txt test accounts (test data only).
import { expect, test } from '@playwright/test';

import { capabilitiesFor } from '../../src/domain/capabilities.js';
import { postLogin, signIn as apiSignIn } from '../helpers/server/session-client.js';
import { openEventStream } from '../helpers/server/sse-client.js';

const BASE_URL = 'http://localhost:5174';
const QA_LEAD = { email: 'qalead@test.local', password: 'QaLeadTest2026!' };
const OPS_PERSONNEL = { email: 'operations@test.local', password: 'OpsTest2026!' };
const ACCESS_UPDATED = 'Your access was updated by an Administrator';
const VIEWPORT = { width: 1280, height: 800 };
const SLOW = { timeout: 30000 };

function emailField(page) {
  return page.getByLabel('Work email', { exact: true });
}

/** The sidebar navigation (the landmark holding "My Work"), outside any dialog. */
function sidebarNav(page) {
  return page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'My Work', exact: true }) }).first();
}

async function signInThroughPage(page, account) {
  await page.setViewportSize(VIEWPORT);
  await page.goto('/');
  await expect(emailField(page)).toBeVisible(SLOW);
  await emailField(page).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My Work' })).toBeVisible(SLOW);
}

/**
 * Hold every GET /api/events the page opens, so the test decides what the
 * stream delivers. `deliver(name, payload)` answers the newest held stream
 * with one event (and a long retry, so the browser does not reconnect at once).
 */
async function holdEventStreams(page) {
  const held = [];
  await page.route((url) => url.pathname === '/api/events', (route) => {
    held.push(route);
  });
  return {
    async deliver(name, payload) {
      await expect.poll(() => held.length, { ...SLOW, message: 'the page opened GET /api/events' }).toBeGreaterThan(0);
      const route = held.pop();
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' },
        body: `retry: 3600000\n\nevent: ${name}\ndata: ${JSON.stringify(payload)}\n\n`,
      });
    },
  };
}

/**
 * Pass GET /api/auth/me and GET /api/bootstrap through to the server and,
 * once `change.on` is set, edit the user in their answers with `edit(user)`.
 */
async function editUserAnswers(page, edit) {
  const change = { on: false };
  for (const path of ['/api/auth/me', '/api/bootstrap']) {
    await page.route((url) => url.pathname === path, async (route) => {
      const response = await route.fetch();
      if (!change.on || !response.ok()) {
        await route.fulfill({ response });
        return;
      }
      const body = await response.json();
      edit(body.data.user);
      await route.fulfill({ response, json: body });
    });
  }
  return change;
}

function countRequests(page, pathname) {
  const counter = { count: 0 };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === pathname) counter.count += 1;
  });
  return counter;
}

test.describe('the opening screen', () => {
  // @spec UI-NAV-BOOT-002
  test('shows only the 48 px colour mark and "Opening Groundline" on a --surface card centred on the --bg page while the session check runs', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    // The session check never answers, so the client stays in CheckingSession.
    await page.route((url) => url.pathname === '/api/auth/me', () => {});
    await page.goto('/');

    await expect(page.getByRole('status').filter({ hasText: 'Opening Groundline' })).toBeVisible(SLOW);
    const layout = await page.locator('[data-brand-tone="color"]').first().evaluate((mark) => {
      const probe = (token) => {
        const el = document.createElement('div');
        el.style.backgroundColor = `var(${token})`;
        document.body.appendChild(el);
        const value = getComputedStyle(el).backgroundColor;
        el.remove();
        return value;
      };
      let card = mark.parentElement;
      while (card && getComputedStyle(card).backgroundColor === 'rgba(0, 0, 0, 0)') card = card.parentElement;
      const markBox = mark.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return {
        markWidth: Math.round(markBox.width),
        markHeight: Math.round(markBox.height),
        cardBg: getComputedStyle(card).backgroundColor,
        pageBg: getComputedStyle(document.body).backgroundColor,
        surface: probe('--surface'),
        bg: probe('--bg'),
        left: box.left,
        right: window.innerWidth - box.right,
        top: box.top,
        bottom: window.innerHeight - box.bottom,
      };
    });
    expect(layout.markWidth).toBe(48);
    expect(layout.markHeight).toBe(48);
    expect(layout.cardBg).toBe(layout.surface);
    expect(layout.pageBg).toBe(layout.bg);
    expect(Math.abs(layout.left - layout.right)).toBeLessThanOrEqual(2);
    expect(Math.abs(layout.top - layout.bottom)).toBeLessThanOrEqual(2);
    // No navigation and no data.
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByRole('main')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
  });
});

test.describe('session events on the QA Lead page', () => {
  // @spec IAM-CLIENT-022, IAM-CLIENT-023, IAM-CLIENT-024, UI-NAV-SESSION-001, UI-NAV-SESSION-002, UI-NAV-SESSION-003, UI-NAV-SESSION-004, UI-NAV-BOOT-033, UI-NAV-FORCED-001, UI-NAV-FORCED-004
  test('a role change refetches the user, rebuilds the navigation, shows the toast and moves off a page the new role cannot open', async ({ page }) => {
    const stream = await holdEventStreams(page);
    const change = await editUserAnswers(page, (user) => {
      user.role = 'qas';
      user.capabilities = [...capabilitiesFor('qas')];
    });
    await signInThroughPage(page, QA_LEAD);
    await page.goto('/#/pipeline');
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible(SLOW);
    await expect(sidebarNav(page).getByRole('link', { name: 'Pipeline', exact: true })).toBeVisible();
    const me = countRequests(page, '/api/auth/me');

    change.on = true;
    await stream.deliver('session', { reason: 'role_changed' });

    await expect(page.getByText(ACCESS_UPDATED)).toBeVisible(SLOW);
    await expect(page).toHaveURL(/#\/work$/, SLOW);
    await expect(page.getByRole('heading', { level: 1, name: 'My Work' })).toBeVisible();
    await expect(sidebarNav(page).getByRole('link', { name: 'Pipeline', exact: true })).toHaveCount(0);
    await expect(page.getByText('This page is not available for your role')).toHaveCount(0);
    expect(me.count).toBeGreaterThanOrEqual(1);
  });

  // @spec IAM-CLIENT-022, IAM-CLIENT-023, UI-NAV-SESSION-001, UI-NAV-SESSION-002, UI-NAV-SESSION-004, UI-NAV-BOOT-033
  test('a programs change refetches the user and shows the toast, and keeps a page that is still permitted', async ({ page }) => {
    const stream = await holdEventStreams(page);
    await signInThroughPage(page, QA_LEAD);
    await page.goto('/#/pipeline');
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible(SLOW);
    const me = countRequests(page, '/api/auth/me');
    const bootstrap = countRequests(page, '/api/bootstrap');

    await stream.deliver('session', { reason: 'programs_changed' });

    await expect(page.getByText(ACCESS_UPDATED)).toBeVisible(SLOW);
    await expect.poll(() => me.count, SLOW).toBeGreaterThanOrEqual(1);
    await expect.poll(() => bootstrap.count, SLOW).toBeGreaterThanOrEqual(1);
    await expect(page.getByText('Updating your workspace')).toHaveCount(0, SLOW);
    await expect(page).toHaveURL(/#\/pipeline$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
  });

  // @spec IAM-CLIENT-025, UI-NAV-SESSION-005, UI-NAV-SESSION-006
  test('a deactivation lands the open page on the sign-in screen with "Your account was deactivated"', async ({ page }) => {
    const stream = await holdEventStreams(page);
    await signInThroughPage(page, QA_LEAD);

    await stream.deliver('session', { reason: 'deactivated' });

    await expect(page.getByText('Your account was deactivated')).toBeVisible(SLOW);
    await expect(emailField(page)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'My Work', exact: true })).toHaveCount(0);
  });

  // @spec UI-NAV-SESSION-007, UI-NAV-SESSION-014, UI-NAV-FORCED-010, IAM-CLIENT-031
  test('a sign-out elsewhere lands the open page on the sign-in screen with "You were signed out"', async ({ page }) => {
    const stream = await holdEventStreams(page);
    await signInThroughPage(page, QA_LEAD);

    await stream.deliver('session', { reason: 'signed_out' });

    await expect(page.getByText('You were signed out')).toBeVisible(SLOW);
    await expect(emailField(page)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'My Work', exact: true })).toHaveCount(0);
  });
});

test.describe('the server closes a stream whose session ends', () => {
  const server = { url: BASE_URL };

  async function openStreamFor(signedIn) {
    const stream = await openEventStream(`${BASE_URL}/api/events?expectedUserId=${encodeURIComponent(signedIn.user.id)}`, {
      headers: { Cookie: signedIn.cookie },
    });
    expect(stream.response.status).toBe(200);
    return stream;
  }

  async function expectClosed(stream) {
    let message = null;
    try {
      await stream.waitFor(() => false, 10000);
    } catch (error) {
      message = error.message;
    }
    expect(message).toMatch(/closed before/);
  }

  // @spec NOTIF-LIVE-010
  test('closes the stream when its session signs out, with no session event for an own sign-out', async () => {
    const signedIn = await apiSignIn(server, { ...OPS_PERSONNEL, origin: BASE_URL });
    const stream = await openStreamFor(signedIn);
    try {
      const out = await signedIn.client.raw('POST', '/api/auth/logout', { body: {} });
      expect(out.status).toBe(204);
      await expectClosed(stream);
      expect(stream.events.filter((event) => event.event === 'session')).toEqual([]);
    } finally {
      stream.close();
    }
  });

  // @spec NOTIF-LIVE-010
  test('closes the stream when a new sign-in with the same cookie replaces its session', async () => {
    const first = await apiSignIn(server, { ...OPS_PERSONNEL, origin: BASE_URL });
    const stream = await openStreamFor(first);
    try {
      const replacement = await postLogin(server, { ...OPS_PERSONNEL, origin: BASE_URL, headers: { Cookie: first.cookie } });
      expect(replacement.status).toBe(200);
      await expectClosed(stream);
      expect(stream.events.filter((event) => event.event === 'session')).toEqual([]);
    } finally {
      stream.close();
    }
  });
});
