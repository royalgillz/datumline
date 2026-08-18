// The signed-in top bar from 1024 px, in Chromium against the seeded store on
// port 5174 (shell-and-navigation design, App Shell: "Top-bar priority";
// Breadcrumb; Decisions rows "Top-bar priority from 1024 px" and "Breadcrumb
// parent label").
//
// Each role signs in once and opens a child page at 1024 and 1280 px with the
// sidebar expanded: the breadcrumb shows whole, the controls keep their full
// size, the search trigger shows its icon and the user menu trigger its avatar,
// and from 1024 to 1279 px the environment name moves to the strip beneath the
// bar. The drill page without a key is used for the drill-down: it is a child
// page whose title is "Figure drill-down" whatever the store holds. Test data
// only.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const ENVIRONMENT_NAME = 'Local pilot · synthetic data only';
const DRILL = '#/insights/drill';
const NEW_EVALUATION = '#/evaluations/new';

const CASES = [
  ['qas', [[NEW_EVALUATION, 'My evaluations', 'New evaluation'], [DRILL, 'My performance', 'Figure drill-down']]],
  ['ops_personnel', [[DRILL, 'My performance', 'Figure drill-down']]],
  ['administrator', [[DRILL, 'Overview', 'Figure drill-down']]],
  ['qa_lead', [[DRILL, 'Overview', 'Figure drill-down']]],
];

/** Console errors other than the browser's log line for the designed 401 of the signed-out session check. */
function unexpectedErrors(errors) {
  return errors.filter((text) => !/status of 401/.test(text));
}

async function openChild(page, hash, current) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: current })).toBeVisible({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
}

/** What the top bar shows for the signed-in `userName`: the crumbs and whether each is cut, and the controls' rendered and needed widths. */
async function readBar(page, userName) {
  return page.evaluate(([environmentName, userName]) => {
    const header = document.querySelector('header');
    const nav = header.querySelector('nav[aria-label="Breadcrumb"]');
    const [parentItem, currentItem] = nav ? [...nav.querySelectorAll('li')] : [];
    const current = currentItem?.querySelector('[aria-current="page"]');
    const visible = (el) => Boolean(el) && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
    const cut = (el) => el.scrollWidth > el.clientWidth + 1;
    // The link's 1 px hit layer on each side (after:-inset-px) adds to scrollWidth, so 2 px of it is not a cut.
    const control = (el) => (el ? { cut: el.scrollWidth > el.clientWidth + 2, shown: visible(el) } : null);
    const newEvaluation = [...header.querySelectorAll('a')].find((a) => (a.textContent ?? '').includes('New evaluation'));
    const search = [...header.querySelectorAll('button')].find((b) => /search/i.test(b.textContent ?? ''));
    const userMenu = [...header.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(userName));
    const searchWord = search ? [...search.querySelectorAll('span')].find((s) => s.textContent.trim() === 'Search') : null;
    const shortcut = search?.querySelector('kbd');
    const nameSpan = userMenu ? [...userMenu.querySelectorAll('span')].find((s) => s.textContent.trim().startsWith(userName) && s.getBoundingClientRect().width > 1) : null;
    const tag = header.querySelector(`[title="${environmentName}"]`);
    const strip = header.nextElementSibling?.getAttribute('title') === environmentName ? header.nextElementSibling : null;
    // Every control after the breadcrumb: the save and live indicators, the bell and the user menu trigger among them.
    // A control is cut when its content overflows it and shrunk when it is narrower than its content and may shrink.
    const trail = nav?.closest('header > *') ?? null;
    const controls = [...header.children]
      .filter((el) => el !== trail && el.getBoundingClientRect().width > 1)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          name: (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
          cut: el.scrollWidth > el.clientWidth + 2,
          shrunk: getComputedStyle(el).flexShrink !== '0' && rect.width + 0.5 < el.scrollWidth,
        };
      });
    return {
      controls,
      crumbShown: visible(nav),
      parent: parentItem ? { text: parentItem.textContent.trim(), cut: cut(parentItem) || cut(parentItem.firstElementChild) } : null,
      current: current ? { text: current.textContent.trim(), cut: cut(current) } : null,
      newEvaluation: control(newEvaluation),
      newEvaluationLabelShown: Boolean(newEvaluation) && [...newEvaluation.querySelectorAll('span')].some((s) => s.textContent.trim() === 'New evaluation' && s.getBoundingClientRect().width > 1),
      search: search ? { width: search.getBoundingClientRect().width } : null,
      searchWordShown: Boolean(searchWord) && searchWord.getBoundingClientRect().width > 1,
      shortcutShown: visible(shortcut),
      userNameShown: Boolean(nameSpan),
      tagShown: visible(tag),
      tagCut: visible(tag) ? cut(tag.querySelector('span') ?? tag) : null,
      stripShown: visible(strip) ? strip.textContent : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  }, [ENVIRONMENT_NAME, userName]);
}

for (const [roleKey, pages] of CASES) {
  // @spec UI-NAV-SHELL-033, UI-NAV-SHELL-034, UI-NAV-SHELL-035, UI-NAV-MENU-025
  test(`keeps the breadcrumb whole at 1024 and 1280 px for the ${roleKey} role`, async ({ browser }) => {
    test.setTimeout(120000);
    const { context, page, watch, user } = await signInAs(browser, roleKey, { viewport: { width: 1280, height: 800 } });
    try {
      for (const width of [1024, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        for (const [hash, parent, current] of pages) {
          await openChild(page, hash, current);
          const bar = await readBar(page, user.name);
          const where = `${roleKey} ${hash} at ${width} px`;

          // The breadcrumb, whole: the parent crumb is the reader's label and neither crumb is cut.
          expect(bar.crumbShown, where).toBe(true);
          expect(bar.parent, where).toEqual({ text: parent, cut: false });
          expect(bar.current, where).toEqual({ text: current, cut: false });

          // The controls keep their full size.
          if (bar.newEvaluation) {
            expect(bar.newEvaluation.shown, where).toBe(true);
            expect(bar.newEvaluation.cut, where).toBe(false);
            expect(bar.newEvaluationLabelShown, where).toBe(true);
          }
          // The search trigger: its icon alone below 1536 px, the shortcut in its tooltip.
          expect(bar.searchWordShown, where).toBe(false);
          expect(bar.shortcutShown, where).toBe(false);
          expect(Math.round(bar.search.width), where).toBe(40);
          const searchTrigger = page.getByRole('banner').getByRole('button', { name: /search/i });
          await expect(searchTrigger).toHaveAttribute('title', /^Search \((Ctrl|⌘) K\)$/);
          await expect(searchTrigger).toHaveAttribute('aria-keyshortcuts', /^(Control|Meta)\+K$/);
          await expect(searchTrigger).toHaveAccessibleName('Search');
          // The user menu trigger: the avatar and chevron, the name kept as its accessible name.
          expect(bar.userNameShown, where).toBe(false);
          await expect(page.getByRole('banner').getByRole('button', { name: user.name, exact: true })).toBeVisible();
          // The save indicator, the live indicator, the bell and the user menu trigger keep their full size.
          expect(bar.controls.some((c) => /^Notifications/.test(c.name)), `${where}: the bell is measured`).toBe(true);
          expect(bar.controls.some((c) => c.name.includes(user.name)), `${where}: the user menu trigger is measured`).toBe(true);
          expect(bar.controls.filter((c) => c.cut || c.shrunk), `${where}: no control cut or shrunk`).toEqual([]);
          // The environment name: in the strip below 1280 px, in the bar's tag from 1280 px.
          expect(bar.tagShown, where).toBe(width >= 1280);
          if (width >= 1280) expect(bar.tagCut, `${where}: the environment tag in full`).toBe(false);
          expect(bar.stripShown, where).toBe(width >= 1280 ? null : ENVIRONMENT_NAME);
          expect(bar.overflow, where).toBeLessThanOrEqual(0);
        }
      }
      expect(unexpectedErrors(watch.consoleErrors)).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
