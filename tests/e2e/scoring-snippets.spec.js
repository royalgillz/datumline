// Browser scenario for the snippet slash insert of the scoring form against
// the seeded store on port 5174 (sub-slice 4b, area B5): the QAS opens a New
// evaluation, rates the program's first rubric 1, types / in its comment,
// sees the seeded snippets ranked for that rubric and rating, picks the first,
// sees the unedited-snippet hint, edits the text, saves the draft, and the
// stored draft holds the edited comment with its commentSnippet record. The
// page is checked for console errors.
//
// Staged under tests/_pending/e2e/; the 4b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174. The seeded HAVEN snippet library
// (scripts/seed/phrases.js, SNIPPETS) is untagged by rubric or flag, carries
// rating bands, and holds no placeholders. The scenario reads the snippets
// from the QAS's GET /api/bootstrap and the rubric from MDATA's draftConfig
// query at run time, never by a hard-coded ID or title. The Save draft creates
// one new draft, which no other scenario picks; the store is reseeded by the
// next Playwright webServer start.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Snippets in
// Comment Fields; Rubric Rows; Validation and Errors: `fieldIdForPath`), the
// design-system design (Slash insert: the listbox named "Snippets"; Enter
// chooses the active option, the first) and the master-data design (Snippet:
// rankSnippets, renderSnippet).
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { rankSnippets, renderSnippet } from '../../src/domain/snippets.js';
import { fieldIdForPath } from '../../src/scoring/fieldPaths.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const UNEDITED = 'Edit the inserted text to describe this call.';
const EDIT = ' The caller was not asked to confirm the pharmacy.';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  // POSTs need the app's Origin (the server's origin check), as the other e2e specs send it.
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id };
}

async function getData(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function postQuery(session, path, data) {
  const res = await session.page.request.post(`${BASE_URL}${path}`, { headers: apiHeaders(session.user), data });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

function expectNoConsoleErrors(watch) {
  expect(watch.consoleErrors).toEqual([]);
}

// ---------------------------------------------------------------------------

// @spec UI-SCORE-SNIP-001, UI-SCORE-SNIP-003, UI-SCORE-SNIP-005, UI-SCORE-SNIP-008, UI-SCORE-SNIP-010, UI-SCORE-SNIP-011
test('the QAS inserts a seeded snippet into a low-rating comment, sees the unedited hint, edits it and saves the draft', async ({ browser }) => {
  const qas = await signInAs(browser, 'qas');
  const { page, watch } = qas;
  watch.reset();
  try {
    const programCode = qas.user.programCodes[0];
    const bootstrap = await getData(qas, '/api/bootstrap');
    const config = await postQuery(qas, '/api/programs/queries/draftConfig', { programCode });
    const rubric = config.rubrics[0];
    const ranked = rankSnippets(bootstrap.snippets ?? [], { programCode, fieldKind: 'rubric_comment', rubricCode: rubric.code, rating: 1, query: '' });
    expect(ranked.length, 'the seeded library holds low-band rubric comment snippets').toBeGreaterThan(0);
    const chosen = ranked[0];

    await page.evaluate(() => {
      window.location.hash = '#/evaluations/new';
    });
    const main = page.getByRole('main');
    const group = main.getByRole('radiogroup', { name: `Rating for ${rubric.code} ${rubric.name}` });
    await expect(group).toBeVisible({ timeout: LIVE_TIMEOUT });
    await group.getByRole('radio', { name: /^1(\b|:)/ }).click();

    const comment = page.locator(`[id="${fieldIdForPath(`content.results.${rubric.code}.comment`)}"]`);
    await expect(comment).toBeVisible();
    await expect(comment).toHaveAttribute('aria-autocomplete', 'list');

    // Typing / opens the picker with the ranked snippets, in order.
    await comment.click();
    await page.keyboard.type('/');
    const list = page.getByRole('listbox', { name: 'Snippets' });
    await expect(list).toBeVisible();
    const options = list.getByRole('option');
    await expect(options).toHaveCount(ranked.length);
    for (const [i, snippet] of ranked.entries()) await expect(options.nth(i)).toContainText(snippet.title);

    // Enter chooses the first; the text is the snippet rendered with the rubric name.
    await page.keyboard.press('Enter');
    await expect(list).toBeHidden();
    const inserted = renderSnippet(chosen.body, { rubricName: rubric.name }).text;
    await expect(comment).toHaveValue(inserted);
    await expect(comment).toHaveAccessibleDescription(new RegExp(UNEDITED.replace(/\./g, '\\.')));

    // Edited, the hint goes.
    await page.keyboard.type(EDIT);
    await expect(comment).toHaveValue(`${inserted}${EDIT}`);
    await expect(comment).not.toHaveAccessibleDescription(new RegExp(UNEDITED.replace(/\./g, '\\.')));

    // Save draft creates the draft with the edited comment and its snippet record.
    await page.getByRole('complementary', { name: 'Score summary' }).getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/#\/evaluations\/EV-\d+/, { timeout: LIVE_TIMEOUT });
    const id = /#\/evaluations\/(EV-\d+)/.exec(page.url())[1];
    await expect
      .poll(async () => (await getData(qas, `/api/evaluations/${id}`)).content.results?.[rubric.code]?.comment ?? null, { timeout: LIVE_TIMEOUT })
      .toBe(`${inserted}${EDIT}`);
    const record = await getData(qas, `/api/evaluations/${id}`);
    expect(record.status).toBe('draft');
    expect(record.content.results[rubric.code].rating).toBe(1);
    expect(record.content.results[rubric.code].commentSnippet).toEqual({ snippetId: chosen.id, context: { rubricName: rubric.name } });

    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});
