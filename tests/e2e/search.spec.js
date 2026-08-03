// Global search in Chromium against the seeded Groundline store on port 5174
// (sub-slice 3b, area B8; shell-and-navigation design, App Shell, Keyboard
// Shortcuts, Global Search and Command Palette, URL state; identity-access
// design, MRN rules).
//
// Scenarios:
//   - every role: the top-bar search trigger shows its shortcut and opens the
//     palette; Escape closes it and returns focus; Ctrl+K and / open it;
//     no console errors;
//   - the QA Lead types a whole evaluation ID in the palette and Enter jumps
//     to the evaluation;
//   - the QA Lead searches an exact MRN: the palette and the search page show
//     "MRN ending NNNN" with "Exact MRN match", the term travels only in the
//     POST body, and the address bar and browser storage never hold it; Back
//     and Forward restore the search text and a reload empties it;
//   - Recent: an opened evaluation appears in the palette's Recent group,
//     storage holds the reference only, and signing out removes the key.
//
// The evaluation and its MRN are read from the disposable e2e store
// (.e2e-store/data.json, written by the webServer command of
// playwright.config.js): a submitted HAVEN evaluation, visible to the QA Lead,
// whose MRN no other evaluation shares. Roles sign in through
// helpers/sessions.js, each in a context of its own.
//
// Staged under tests/_pending/e2e/; the 3b pre-flight moves it unchanged to
// tests/e2e/ (imports below are relative to that location). Test data only:
// the seeded store, its names and MRNs are synthetic.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { maskMrn, normalizeMrn } from '../../src/domain/masking.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { expectShell, ROLE_ACCOUNTS, ROLE_KEYS, signInAs } from './helpers/sessions.js';

const SEARCH_PATH = '/api/search/queries/records';

/** A submitted HAVEN evaluation with an MRN of 8 or more characters that no other evaluation shares. */
function pickEvaluation() {
  const store = JSON.parse(readFileSync(path.join(REPO_ROOT, '.e2e-store', 'data.json'), 'utf8'));
  const evaluations = store.evaluations;
  const sameMrn = (mrn) => evaluations.filter((e) => e.content?.mrn && normalizeMrn(e.content.mrn) === normalizeMrn(mrn)).length;
  const found = evaluations.find(
    (e) =>
      e.status === 'submitted' &&
      !e.deleted &&
      e.programCode === 'HAVEN' &&
      e.content?.mrn &&
      normalizeMrn(e.content.mrn).length >= 8 &&
      sameMrn(e.content.mrn) === 1,
  );
  expect(found, 'a submitted HAVEN evaluation with a unique MRN in the e2e store').toBeTruthy();
  return { id: found.id, mrn: found.content.mrn, last4: maskMrn(found.content.mrn).slice(-4) };
}

/**
 * Console errors other than the browser's own log line for an expected 401:
 * the session check of the signed-out page load before sign-in answers 401
 * (shell design, Boot and Session States: CheckingSession to SignedOut), as in
 * live-status.spec.js.
 */
function unexpectedErrors(errors) {
  return errors.filter((text) => !/status of 401/.test(text));
}

/** Every request to the search endpoint: method, URL and body text. */
function watchSearches(page) {
  const seen = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === SEARCH_PATH) seen.push({ method: request.method(), url: request.url(), body: request.postData() ?? '' });
  });
  return seen;
}

/** Every key and value in localStorage and sessionStorage, as one string. */
function storageDump(page) {
  return page.evaluate(() => {
    const parts = [];
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        parts.push(key, store.getItem(key));
      }
    }
    return parts.join('\n');
  });
}

function palette(page) {
  return page.getByRole('dialog').filter({ has: page.getByRole('combobox') });
}

async function openPalette(page) {
  await page.keyboard.press('Control+k');
  const dialog = palette(page);
  await expect(dialog.getByRole('combobox')).toBeVisible({ timeout: 10000 });
  return dialog;
}

function searchBox(page) {
  const main = page.getByRole('main');
  return main.getByRole('searchbox').or(main.getByRole('textbox')).first();
}

test.describe('global search', () => {
  test.describe.configure({ timeout: 180000 });

  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-SHELL-003, UI-NAV-PALETTE-015, UI-NAV-PALETTE-001, UI-NAV-PALETTE-002, UI-NAV-PALETTE-004, UI-NAV-PALETTE-006
    test(`the top-bar search trigger and the palette shortcuts for ${ROLE_ACCOUNTS[role].label}`, async ({ browser }) => {
      const { context, page, watch } = await signInAs(browser, role);
      try {
        const trigger = page.getByRole('banner').getByRole('button', { name: /search/i });
        await expect(trigger).toBeVisible();
        await expect(trigger).toContainText(/(Ctrl\s*\+?\s*K|⌘\s*K)/i);

        await trigger.click();
        const dialog = palette(page);
        await expect(dialog.getByRole('combobox')).toBeVisible();
        await expect(dialog.getByRole('listbox')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();

        await openPalette(page);
        await page.keyboard.press('Escape');
        await expect(palette(page)).toHaveCount(0);

        await page.getByRole('main').getByRole('heading', { level: 1 }).click();
        await page.keyboard.press('/');
        await expect(palette(page).getByRole('combobox')).toBeVisible();
        await page.keyboard.press('Escape');

        expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  // @spec UI-NAV-PALETTE-014
  test('the QA Lead jumps to a whole evaluation ID on Enter', async ({ browser }) => {
    const target = pickEvaluation();
    const { context, page, watch } = await signInAs(browser, 'qa_lead');
    try {
      const dialog = await openPalette(page);
      await dialog.getByRole('combobox').fill(target.id);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`#/evaluations/${target.id}$`), { timeout: 30000 });
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toContainText(target.id, { timeout: 30000 });
      await expect(palette(page)).toHaveCount(0);
      expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec IAM-MRN-025, UI-NAV-URL-006, UI-NAV-URL-008, UI-NAV-URL-009, UI-NAV-PALETTE-012, UI-NAV-SPAGE-003, UI-NAV-SPAGE-004, UI-NAV-SPAGE-005, UI-NAV-SEARCH-009, UI-NAV-SEARCH-016
  test('an exact MRN search shows the masked MRN and never reaches the address bar or storage', async ({ browser }) => {
    const target = pickEvaluation();
    const digits = normalizeMrn(target.mrn).slice(-6);
    const { context, page, watch } = await signInAs(browser, 'qa_lead');
    const searches = watchSearches(page);
    const expectNowhere = async () => {
      expect(page.url()).not.toContain(target.mrn);
      expect(page.url()).not.toContain(digits);
      expect(await storageDump(page)).not.toContain(digits);
      for (const url of watch.apiRequests) expect(url).not.toContain(digits);
    };
    try {
      const dialog = await openPalette(page);
      await dialog.getByRole('combobox').fill(target.mrn);
      const option = dialog.getByRole('option', { name: new RegExp(target.id) });
      await expect(option).toContainText(`MRN ending ${target.last4}`, { timeout: 30000 });
      await expect(option).toContainText('Exact MRN match');
      await expectNowhere();
      expect(searches.length).toBeGreaterThan(0);
      for (const request of searches) {
        expect(request.method).toBe('POST');
        expect(request.url).not.toContain(digits);
      }
      expect(searches.some((request) => JSON.parse(request.body).q === target.mrn)).toBe(true);

      // "Search all" carries the text to #/search in history state only.
      const options = dialog.getByRole('option');
      await expect(options.last()).toContainText(/^\s*Search all/);
      await options.last().click();
      await expect(page).toHaveURL(/#\/search$/);
      await expect(searchBox(page)).toHaveValue(target.mrn);
      const main = page.getByRole('main');
      await expect(main.getByText(`MRN ending ${target.last4}`).first()).toBeVisible({ timeout: 30000 });
      await expect(main.getByText('Exact MRN match').first()).toBeVisible();
      await expectNowhere();

      // Back and Forward within the tab restore the text.
      await main.getByRole('link', { name: new RegExp(`^${target.id}\\b`) }).first().click();
      await expect(page).toHaveURL(new RegExp(`#/evaluations/${target.id}$`));
      await page.goBack();
      await expect(page).toHaveURL(/#\/search$/);
      await expect(searchBox(page)).toHaveValue(target.mrn);
      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`#/evaluations/${target.id}$`));
      await page.goBack();
      await expect(searchBox(page)).toHaveValue(target.mrn);
      await expectNowhere();

      // A reload shows an empty search box.
      await page.reload();
      await expectShell(page);
      await expect(page).toHaveURL(/#\/search$/);
      await expect(searchBox(page)).toHaveValue('');
      await expectNowhere();

      expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec UI-NAV-PALETTE-011, UI-NAV-RECENT-001, UI-NAV-RECENT-002, UI-NAV-RECENT-003, UI-NAV-RECENT-005
  test('Recent lists an opened evaluation, stores its reference only and is cleared on sign-out', async ({ browser }) => {
    const target = pickEvaluation();
    const { context, page, user, watch } = await signInAs(browser, 'qa_lead', { path: `#/evaluations/${target.id}` });
    const key = `groundline:recent:${user.id}`;
    try {
      await expect.poll(() => page.evaluate((k) => window.localStorage.getItem(k), key)).not.toBeNull();
      const stored = JSON.parse(await page.evaluate((k) => window.localStorage.getItem(k), key));
      expect(stored).toContainEqual({ type: 'evaluation', id: target.id });
      for (const ref of stored) expect(Object.keys(ref).sort()).toEqual(['id', 'type']);
      expect(JSON.stringify(stored)).not.toContain(normalizeMrn(target.mrn).slice(-6));

      await page.evaluate(() => {
        window.location.hash = '#/work';
      });
      await expectShell(page);
      const labelReads = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (request.method() === 'GET' && url.pathname.startsWith('/api/') && url.searchParams.has('ids')) labelReads.push(url);
      });
      const dialog = await openPalette(page);
      await expect(dialog.getByRole('group', { name: 'Recent' }).getByRole('option', { name: new RegExp(target.id) })).toBeVisible({ timeout: 30000 });
      expect(labelReads.some((url) => url.pathname === '/api/evaluations' && url.searchParams.get('ids').split(',').includes(target.id))).toBe(true);
      await page.keyboard.press('Escape');

      await page.getByRole('banner').getByRole('button', { name: new RegExp(user.name) }).click();
      await page.getByRole('menuitem', { name: /sign out/i }).click();
      await expect(page.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: 30000 });
      expect(await page.evaluate((k) => window.localStorage.getItem(k), key)).toBeNull();

      expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
