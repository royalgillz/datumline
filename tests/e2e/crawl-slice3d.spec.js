// The sub-slice 3d crawl in Chromium against the seeded store on port 5174:
// My Work (#/work), the pipeline board and its table view (#/pipeline and
// #/pipeline?view=table, for the roles holding reports.read), the evaluation
// lists (#/evaluations: All Evaluations, My evaluations for the QAS, My
// coaching for Operational Personnel) and one seeded evaluation page
// (#/evaluations/{id}, the first record the role's list returns) for each of
// the six seeded role accounts in both themes, signed in through the real
// sign-in screen (helpers/sessions.js).
//
// The pattern of tests/e2e/crawl-slice3b.spec.js: each page is checked for
// console errors and page errors, exactly one h1, the browser title
// "{route title} · Groundline", the skip link, @axe-core/playwright with the
// WCAG 2.2 AA tags, controls rendered only through the src/ui primitives
// (UI-DS-PRIM-017) and record IDs in the ID font stack (UI-DS-STYLE-003). On
// the evaluation page it also checks the `summary`, `sla` and `timeline`
// regions (NOTIF-LINK-010) and that the timeline shows no patient identifier
// (UI-PAGE-TIME-013).
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the 3b crawl
// does.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

import { SKIP_LINK_NAME, THEMES, WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';

/** The visits of `user`: My Work, the pipeline views when the role may read them, the list, and one record. */
function visitsFor(user, evaluationId) {
  const visits = [{ hash: '#/work', title: 'My Work' }];
  if ((user.capabilities ?? []).includes('reports.read')) {
    visits.push({ hash: '#/pipeline', title: 'Pipeline' }, { hash: '#/pipeline?view=table', title: 'Pipeline' });
  }
  // The tab reads the sidebar label (UI-NAV-URL-013).
  const caps = user.capabilities ?? [];
  const listTitle = caps.includes('evaluation.author') ? 'My evaluations' : caps.includes('evaluation.coach') ? 'My coaching' : 'Evaluations';
  visits.push({ hash: '#/evaluations', title: listTitle });
  if (evaluationId) visits.push({ hash: `#/evaluations/${evaluationId}`, title: evaluationId, record: true });
  return visits;
}

/** The first evaluation the signed-in user's list returns, with its full read. */
async function firstRecord(page, user) {
  const headers = { 'X-Groundline-Expected-User': user.id };
  const list = await page.request.get(`${BASE_URL}/api/evaluations?limit=1`, { headers });
  expect(list.status(), await list.text()).toBe(200);
  const [summary] = (await list.json()).data;
  if (!summary) return null;
  const read = await page.request.get(`${BASE_URL}/api/evaluations/${summary.id}`, { headers });
  expect(read.status(), await read.text()).toBe(200);
  return (await read.json()).data;
}

async function applyTheme(page, theme) {
  if (theme === 'dark') {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Open a hash in the signed-in app and wait for its title and h1. */
async function openRoute(page, { hash, title }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(`${title} · Groundline`, { timeout: 30000 });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30000 });
  // Let lazy chunks, fonts and the first reads settle before measuring.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

/**
 * Controls not rendered by a src/ui primitive (the 3b crawl's rule): a visible
 * button, input, select or textarea with no data-slot and none of the
 * attributes Radix or cmdk put on their elements; and links with the
 * primary-button look not rendered by Button.
 */
function primitiveOffenders(page) {
  return page.evaluate(() => {
    const describe = (el) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 40)}"`;
    const hidden = (el) => el.type === 'hidden' || Boolean(el.closest('[aria-hidden="true"]')) || el.getClientRects().length === 0;
    const marked = (el) => el.hasAttribute('data-slot') || [...el.attributes].some((a) => a.name.startsWith('data-radix') || a.name.startsWith('cmdk'));
    const rawControls = [...document.querySelectorAll('button, input, select, textarea')].filter((el) => !hidden(el) && !marked(el)).map(describe);

    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--brand)';
    probe.style.color = 'var(--on-brand)';
    document.body.appendChild(probe);
    const brandFill = getComputedStyle(probe).backgroundColor;
    const onBrand = getComputedStyle(probe).color;
    probe.remove();
    const primaryLookLinks = [...document.querySelectorAll('a')]
      .filter((a) => {
        const cs = getComputedStyle(a);
        return cs.backgroundColor === brandFill && cs.color === onBrand && a.getAttribute('data-slot') !== 'button';
      })
      .map(describe);
    return { rawControls, primaryLookLinks };
  });
}

/** Text nodes whose whole text is a record ID, with the font family that renders them. */
function idFonts(page) {
  return page.evaluate(() => {
    const ID = /^(?:EV-[1-9]\d*|[A-Z]{2,4}-[0-9A-HJKMNP-TV-Z]{26})$/;
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      if (!ID.test(text) || !node.parentElement || node.parentElement.closest('[aria-hidden="true"]')) continue;
      out.push({ text, family: getComputedStyle(node.parentElement).fontFamily.replace(/\s+/g, ' ') });
    }
    return out;
  });
}

/** The patient identifier texts of a record read: the full MRN when sent, otherwise the visible digits of the masked one. */
function patientIdentifiers(record) {
  const values = [];
  if (typeof record.content?.mrn === 'string' && record.content.mrn !== '') values.push(record.content.mrn);
  const masked = record.mrnMasked ?? record.content?.mrnMasked;
  if (typeof masked === 'string') {
    const visible = masked.replace(/[•\s]/g, '');
    if (visible.length >= 4) values.push(visible);
  }
  return values;
}

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl 3d: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001, UI-DS-A11Y-024, UI-DS-A11Y-025, UI-DS-A11Y-026, UI-DS-A11Y-027, UI-DS-PRIM-017, UI-DS-STYLE-003, NOTIF-LINK-010, UI-PAGE-TIME-013
      test('My Work, the pipeline views, the evaluation list and one evaluation page pass axe, have one h1 and a skip link, and log no console error', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(420_000);
        expect(browserName).toBe('chromium');
        const { context, page, user, watch } = await signInAs(browser, role);
        try {
          const record = await firstRecord(page, user);
          expect.soft(record, `${role}: the seeded store has an evaluation this role can read`).not.toBeNull();
          for (const visit of visitsFor(user, record?.id)) {
            const label = `${role}/${theme} ${visit.hash}`;
            watch.reset();
            await openRoute(page, visit);
            await applyTheme(page, theme);

            // UI-DS-PAGE-001 pattern: exactly one h1.
            expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);

            // UI-DS-A11Y-024: a skip link to #main-content, and the target exists.
            expect.soft(await page.getByRole('link', { name: SKIP_LINK_NAME }).count(), `${label}: one skip link`).toBe(1);
            expect.soft(await page.locator('#main-content').count(), `${label}: #main-content exists`).toBe(1);

            // UI-DS-A11Y-025, -026, -001: axe with the WCAG 2.2 AA rule tags.
            const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
            const summary = (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`;
            expect.soft(results.violations.map(summary), `${label}: any WCAG 2.2 AA violation`).toEqual([]);

            // UI-DS-PRIM-017.
            const offenders = await primitiveOffenders(page);
            expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
            expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);

            // UI-DS-STYLE-003.
            for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);

            if (visit.record) {
              // NOTIF-LINK-010: the summary, sla and timeline regions exist in every state.
              // While an action panel is hosted, the left column holds the Record, Timeline and Versions
              // tabs (evaluation-page Page Modes), so the timeline is read on its tab.
              for (const id of ['summary', 'sla']) {
                expect.soft(await page.locator(`#${id} h2`).count(), `${label}: #${id} with its h2`).toBeGreaterThan(0);
              }
              const timelineTab = page.getByRole('tablist', { name: `${record.id} views` }).getByRole('tab', { name: 'Timeline', exact: true });
              if ((await timelineTab.count()) > 0) await timelineTab.click();
              expect.soft(await page.locator('#timeline h2').count(), `${label}: #timeline with its h2`).toBeGreaterThan(0);
              // UI-PAGE-TIME-013: no patient identifier in the timeline.
              const timelineText = (await page.locator('#timeline').first().textContent()) ?? '';
              for (const value of patientIdentifiers(record)) expect.soft(timelineText, `${label}: the timeline shows no MRN`).not.toContain(value);
              expect.soft(timelineText, `${label}: the timeline names no MRN`).not.toMatch(/\bMRN\b/);
            }

            // UI-DS-A11Y-027: no console error and no page error.
            expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}
