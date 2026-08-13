// The copy and density rules on every routed page, for all six roles (showcase
// pass), in Chromium against the seeded store on port 5174, each role signed
// in through the real sign-in screen (helpers/sessions.js):
//
//   - UI-DS-LABEL-066 (design-system design, Copy rules across screens): the
//     visible labels of every page (field labels, column headers, definition
//     terms, legends, section headings, tabs and buttons) are sentence case,
//     except the names the design fixes in title case (stage, status,
//     classification, outcome, live-state, role, flag-kind and tier action
//     names from their label maps; product names such as "My Work" and
//     "Care Navigator"); one fact keeps one label ("Requested by", never
//     "Requester"; "Rationale"; "Decision reason"); a filter Select never
//     shows a bare "All";
//   - UI-WORK-TABLE-045 (work-queues design, DataTable): a page holds at most
//     one density control and no table is preceded by a row holding the
//     control alone.
//
// What counts as a label: text a reader takes as the name of a field, column,
// section or action. Master data names shown in a label position (a rubric
// "L2 Active Listening and Empathy", a flag "RF-04 Required confirmation
// incomplete") are records, not copy, and start with their code, so a label
// whose first word holds a digit is left out. Words after a colon start a new
// phrase. Acronyms, IDs, zone IDs, weekday and month names are not words of
// the copy. Sheets and dialogs are not opened, so their labels are the unit
// tests' (each page's own test file).
//
// The spec sends no write. Test data only: the accounts are the fictional
// ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { sampleHashFor } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE = { timeout: 30000 };
const WIDE = { width: 1280, height: 800 };

/** Label maps whose values are names the design fixes in title case (design-system design, Labels). */
const NAME_MAPS = ['STATUS_LABELS', 'STAGE_LABELS', 'CLASSIFICATION_LABELS', 'OUTCOME_LABELS', 'LIVE_STATE_LABELS', 'ROLE_LABELS', 'FLAG_KIND_LABELS', 'REQUIRED_ACTION_LABELS', 'EXPORT_KIND_LABELS'];
/** Product and record-kind names the designs write in title case. */
const NAMES = ['Care Navigators', 'Care Navigator', 'My Work', 'Program Management', 'Groundline', 'Red Flags', 'Red Flag', 'Critical Failures', 'Critical Failure', 'Operations', 'QA Leads', 'Program Directors', 'Administrators', 'Compliant', 'Noncompliant', 'Active', 'Inactive'];
const CALENDAR_WORD = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December|Eastern|Central|Mountain|Pacific|Time)\b/;
/** One fact, one label: the labels the design names, and the variants it rules out. */
const OTHER_LABELS = Object.freeze({ requester: 'Requested by', 'request reason': 'Rationale', 'reason for request': 'Rationale', 'decision rationale': 'Decision reason', 'reason for decision': 'Decision reason' });

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The capitalised words of a label that are not names the design fixes; empty for a sentence-case label. */
function titleCaseWords(text, names) {
  let rest = squash(text);
  for (const name of names) rest = rest.split(name).join('x');
  // A word after a colon or a full stop starts a new phrase ("Edit: Business calendar").
  const tokens = rest.split(' ');
  const words = tokens.map((word, i) => ({ word, starts: i === 0 || /[:.]$/.test(tokens[i - 1]) })).filter(({ word }) => /[A-Za-z]/.test(word));
  if (words.length === 0 || /\d/.test(words[0].word)) return [];
  return words
    .filter(({ word, starts }, i) => i > 0 && !starts && !/[\d/_@]/.test(word) && !CALENDAR_WORD.test(word) && /^[("]?[A-Z][a-z]/.test(word))
    .map(({ word }) => word);
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id };
}

/** The first record ID of a GET list read with the session's own cookies, or null. */
async function firstId(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  if (res.status() !== 200) return null;
  return (await res.json()).data?.[0]?.id ?? null;
}

/** Move to `hash` in the signed-in app and wait for its h1 and the end of its first reads. */
async function goTo(page, hash) {
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else await page.evaluate((h) => (window.location.hash = h), hash);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible(LIVE);
  await page.waitForFunction(() => !document.querySelector('#main-content [data-slot="skeleton"], #main-content [aria-busy="true"]'), null, LIVE).catch(() => {});
  await page.waitForTimeout(300);
}

/** The page's visible labels, the text of its filter Selects, its density controls and the fixed names. */
function readPage(page) {
  return page.evaluate(async (maps) => {
    const labels = await import('/src/ui/labels.js');
    const shown = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
    const text = (el) => (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const sites = ['label', 'th', 'dt', 'legend', 'h2', 'h3', '[role="tab"]', 'button:not([role="combobox"])'].map((s) => `#main-content ${s}`).join(', ');
    const items = [...document.querySelectorAll(sites)]
      .filter((el) => shown(el) && !el.closest('tbody'))
      .map(text)
      .filter((t) => t && t.length < 80);
    const selects = [...document.querySelectorAll('#main-content [role="combobox"]')].filter(shown).map(text);
    const density = [...document.querySelectorAll('#main-content [role="radiogroup"]')]
      .filter((g) => shown(g) && document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() === 'Density')
      .map((group) => {
        const field = group.closest('[data-slot="radio-group-field"]') ?? group;
        const row = field.closest('[data-slot="data-table"] > div');
        return { alone: row ? text(row) === text(field) : false };
      });
    const values = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(values) : []);
    return { items, selects, density, names: maps.flatMap((m) => values(labels[m])) };
  }, NAME_MAPS);
}

for (const role of ROLE_KEYS) {
  // @spec UI-DS-LABEL-066, UI-WORK-TABLE-045
  test(`${role}: every routed page writes its labels in sentence case with one label per fact and holds at most one density control, never on a row of its own`, async ({ browser, browserName }) => {
    test.setTimeout(900_000);
    expect(browserName).toBe('chromium');
    const session = await signInAs(browser, role, { viewport: WIDE });
    const { page } = session;
    try {
      const ids = {
        '/evaluations/:id': await firstId(session, '/api/evaluations?limit=1'),
        '/reports/:id': await firstId(session, '/api/report-definitions'),
        '/care-navigators/:id': await firstId(session, '/api/care-navigators?limit=1'),
        '/users/:id': role === 'administrator' ? await firstId(session, '/api/users?limit=1') : null,
      };
      const routes = await page.evaluate(async () => {
        const mod = await import('/src/shell/routes.js');
        const list = Array.isArray(mod.ROUTES) ? mod.ROUTES : Object.values(mod.ROUTES);
        return list.filter((r) => !r.public && r.chrome !== false).map((r) => String(r.pattern).replace(/^#/, ''));
      });
      expect(routes.length, 'routed pages to visit').toBeGreaterThanOrEqual(25);

      for (const pattern of routes) {
        const hash = ids[pattern] ? `#${pattern.replace(':id', ids[pattern])}` : sampleHashFor(pattern);
        const where = `${role} ${hash}`;
        await goTo(page, hash);
        const { items, selects, density, names } = await readPage(page);
        const fixed = [...new Set([...names, ...NAMES])].sort((a, b) => b.length - a.length);

        for (const label of new Set(items)) {
          expect.soft(titleCaseWords(label, fixed), `${where}: "${label}" is sentence case`).toEqual([]);
          const other = OTHER_LABELS[label.toLowerCase()];
          expect.soft(other ? label : null, `${where}: "${label}" is the label "${other}" of the same fact`).toBeNull();
        }
        for (const shownValue of selects) expect.soft(shownValue, `${where}: a filter Select names what "All" covers`).not.toBe('All');
        expect.soft(density.length, `${where}: at most one density control`).toBeLessThanOrEqual(1);
        expect.soft(density.filter((d) => d.alone).length, `${where}: no density control alone on a row above a table`).toBe(0);
      }
    } finally {
      await session.context.close();
    }
  });
}
