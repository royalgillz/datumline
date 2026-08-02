// The live-status indicator and the one live stream per browser, in Chromium
// (and, for the one-stream test, in Firefox and WebKit: the firefox and
// webkit projects of playwright.config.js, DATA-SEAM-020) against the seeded
// store on port 5174 (sub-slice 3b, area B2; UI-NAV Save
// Status and Live Status, App Shell; DATA Live Updates, One stream per
// browser; IAM Client behavior).
//
// Roles: QA Lead and QAS, each signed in in a context of its own
// (helpers/sessions.js). "Reconnecting" after the server drops the stream is
// covered by the unit tests only (tests/unit/shell/LiveStatus.test.jsx and
// tests/unit/data/live-client.test.js): the shared dev server cannot drop one
// session's stream without touching the other workers' sessions.
//
// Screenshots of the top bar with the live indicator are written for each
// role under docs/research/slice3/screens/3b/after/, the "after" half of the
// sub-slice 3b captures AGENTS.md asks for; they are evidence for human
// review, never compared.
//
// Final location: tests/e2e/live-status.spec.js (imports below are relative
// to that location). Test data only.
import { expect, test } from '@playwright/test';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expectShell, signInAs } from './helpers/sessions.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice3', 'screens', '3b', 'after');

/** The live indicator's label in the top bar. */
function liveLabel(page) {
  return page.getByRole('banner').getByText('Live', { exact: true });
}

/** Every /api/events request a page made, as URLs. */
function eventRequests(watch) {
  return watch.apiRequests.map((url) => new URL(url)).filter((url) => url.pathname === '/api/events');
}

/**
 * Console errors other than the browser's own log line for an expected 401:
 * the session check of a signed-out page load answers 401 (shell design,
 * Boot and Session States: CheckingSession to SignedOut), as in
 * session-expiry.spec.js.
 */
function unexpectedErrors(errors) {
  return errors.filter((text) => !/status of 401/.test(text));
}

async function captureTopBar(page, name) {
  await page.evaluate(() => document.fonts.ready);
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  await page.getByRole('banner').screenshot({ path: file, animations: 'disabled' });
  expect(statSync(file).size).toBeGreaterThan(500);
}

test.describe('live-status indicator', () => {
  for (const roleKey of ['qa_lead', 'qas']) {
    // @spec UI-NAV-LIVE-001, UI-NAV-SHELL-006, IAM-CLIENT-005
    test(`shows the quiet Live dot beside the bell and user menu for the ${roleKey} role, with the stream opened for that user`, async ({ browser }) => {
      const session = await signInAs(browser, roleKey);
      const { page, user, watch } = session;
      try {
        await expect(liveLabel(page)).toBeVisible({ timeout: 30000 });

        const bar = page.getByRole('banner');
        await expect(bar.getByRole('button', { name: /^Notifications/ })).toBeVisible();
        await expect(bar.getByRole('button', { name: new RegExp(user.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toBeVisible();

        // The indicator and its dot: the muted text token, no animation, no status colour.
        const style = await liveLabel(page).evaluate((label) => {
          let root = label;
          while (root.parentElement && !root.querySelector('[aria-hidden="true"]')) root = root.parentElement;
          const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim();
          const nodes = [root, ...root.querySelectorAll('*')];
          const dot = root.querySelector('[aria-hidden="true"]');
          const dotStyle = getComputedStyle(dot);
          return {
            animations: nodes.map((node) => getComputedStyle(node).animationName).filter((name) => name !== 'none'),
            muted,
            dotColours: [dotStyle.backgroundColor, dotStyle.color, dotStyle.fill, dotStyle.borderColor],
          };
        });
        expect(style.animations).toEqual([]);
        const probe = await page.evaluate((hex) => {
          const el = document.createElement('span');
          el.style.color = hex;
          document.body.appendChild(el);
          const rgb = getComputedStyle(el).color;
          el.remove();
          return rgb;
        }, style.muted);
        expect(style.dotColours, 'the dot is drawn in --text-muted').toContain(probe);

        const streams = eventRequests(watch);
        expect(streams.length).toBeGreaterThanOrEqual(1);
        for (const url of streams) expect(url.searchParams.get('expectedUserId')).toBe(user.id);

        await captureTopBar(page, `live-status-${roleKey}`);
        expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
      } finally {
        await session.context.close();
      }
    });
  }
});

test.describe('one stream per browser profile', () => {
  // @spec IAM-CLIENT-030, DATA-LIVE-029, DATA-LIVE-030
  test('elects one leader tab with Web Locks: a second tab of the same profile opens no stream and takes over when the leader closes', async ({ browser }) => {
    const session = await signInAs(browser, 'qa_lead');
    const { context, page: first, user, watch: firstWatch } = session;
    try {
      const lockName = `groundline:sse:${user.id}`;
      await expect(liveLabel(first)).toBeVisible({ timeout: 30000 });

      // Feature detection: the client relies on BroadcastChannel and the Web Locks API in each supported engine.
      const features = await first.evaluate(() => ({
        broadcastChannel: typeof BroadcastChannel === 'function',
        locks: typeof navigator.locks?.request === 'function' && typeof navigator.locks?.query === 'function',
      }));
      expect(features).toEqual({ broadcastChannel: true, locks: true });

      const locksOf = (page) =>
        page.evaluate(async (name) => {
          const state = await navigator.locks.query();
          return {
            held: state.held.filter((lock) => lock.name === name).length,
            pending: state.pending.filter((lock) => lock.name === name).length,
          };
        }, lockName);
      await expect.poll(() => locksOf(first)).toEqual({ held: 1, pending: 0 });

      // A second tab of the same user waits for the lock and opens no EventSource.
      const second = await context.newPage();
      const secondRequests = [];
      second.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/api/events') secondRequests.push(url);
      });
      const secondErrors = [];
      second.on('console', (msg) => {
        if (msg.type() === 'error') secondErrors.push(msg.text());
      });
      second.on('pageerror', (error) => secondErrors.push(`pageerror: ${error.message}`));
      await second.goto('/#/work');
      await expectShell(second);
      await expect.poll(() => locksOf(second)).toEqual({ held: 1, pending: 1 });
      await second.waitForTimeout(2000);
      expect(secondRequests).toEqual([]);
      expect(eventRequests(firstWatch).length).toBeGreaterThanOrEqual(1);

      // Closing the leader passes the lock: the second tab opens the stream for the same user.
      await first.close();
      await expect.poll(() => secondRequests.length, { timeout: 30000 }).toBeGreaterThanOrEqual(1);
      expect(secondRequests[0].searchParams.get('expectedUserId')).toBe(user.id);
      await expect.poll(() => locksOf(second)).toEqual({ held: 1, pending: 0 });
      await expect(liveLabel(second)).toBeVisible({ timeout: 30000 });

      expect(unexpectedErrors(firstWatch.consoleErrors)).toEqual([]);
      expect(unexpectedErrors(secondErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
