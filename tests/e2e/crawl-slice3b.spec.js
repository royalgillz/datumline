// The sub-slice 3b crawl in Chromium against the seeded store on port 5174:
// the notification center (#/notifications) and the search page (#/search)
// for each of the six seeded role accounts in both themes, signed in through
// the real sign-in screen (helpers/sessions.js). The pattern of
// tests/e2e/crawl.spec.js: each page is checked for console errors, exactly
// one h1 holding the page title, the skip link, and @axe-core/playwright with
// the WCAG 2.2 AA tags. On the real app it also checks:
//   - the browser title "{route title} · Groundline", and the organization
//     name shown only through the sidebar endorsement line (MDATA-ORG-010,
//     UI-NAV-URL-012);
//   - controls rendered only through the src/ui primitives: every button,
//     input, select and textarea carries a primitive's marker (its own
//     data-slot, or the attributes Radix and cmdk give the elements they
//     render inside a primitive), and no link has the primary-button look
//     unless it is rendered by Button (data-slot="button") (UI-DS-PRIM-017);
//   - IDs in the ID font stack (UI-DS-STYLE-003): every text node whose whole
//     text is a record ID.
// Two more scenarios cover the slice-1 leftovers: the "+ New evaluation"
// link and the not-found page's "Go to My Work" link (UI-DS-PRIM-017), and
// the gallery's Record ID field and MrnText (UI-DS-STYLE-003).
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, the way the gate
// opening work evaluates the dark theme before the gate opens.
//
// Final location: tests/e2e/crawl-slice3b.spec.js (imports below are relative
// to that location). Test data only: the accounts are the fictional ones in
// START-HERE.txt.
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

import { SKIP_LINK_NAME, THEMES, WCAG_22_AA_TAGS, galleryUrl, watchPage } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const VISITS = [
  { hash: '#/notifications', title: 'Notifications' },
  { hash: '#/search', title: 'Search' },
];

const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';

/** The organization name and endorsement line as GET /api/public/branding serves them. */
async function branding(page) {
  const res = await page.request.get('/api/public/branding');
  expect(res.status()).toBe(200);
  const { data } = await res.json();
  expect(typeof data.organizationName).toBe('string');
  expect(typeof data.endorsementLine).toBe('string');
  return data;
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
  await page.waitForTimeout(300);
}

/**
 * Where the organization name appears: the elements whose own text is the
 * endorsement line, whether each sits in the sidebar, and every place the
 * name appears once those elements are removed (text or attribute).
 */
function organizationPlaces(page, { organizationName, endorsementLine }) {
  return page.evaluate(
    ({ name, line }) => {
      const ownText = (el) =>
        [...el.childNodes]
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent)
          .join('')
          .trim();
      const lines = [...document.body.querySelectorAll('*')].filter((el) => ownText(el) === line);
      const sidebarNav = [...document.querySelectorAll('nav')].find((nav) =>
        [...nav.querySelectorAll('a')].some((a) => a.textContent.trim() === 'My Work'),
      );
      const sidebar = sidebarNav ? sidebarNav.closest('aside') ?? sidebarNav.parentElement : null;
      const clone = document.body.cloneNode(true);
      const originals = [...document.body.querySelectorAll('*')];
      const clones = [...clone.querySelectorAll('*')];
      for (const el of lines) clones[originals.indexOf(el)]?.remove();
      const leaks = [];
      if ((clone.textContent ?? '').includes(name)) leaks.push('text');
      for (const el of clone.querySelectorAll('*')) {
        for (const attr of el.attributes) if (attr.value.includes(name)) leaks.push(`${el.tagName.toLowerCase()}[${attr.name}]`);
      }
      return {
        lineCount: lines.length,
        inSidebar: lines.map((el) => Boolean(sidebar && sidebar.contains(el))),
        leaks,
        title: document.title,
      };
    },
    { name: organizationName, line: endorsementLine },
  );
}

/**
 * Controls not rendered by a src/ui primitive: a visible button, input,
 * select or textarea with no data-slot and none of the attributes Radix
 * (data-radix-*) or cmdk (cmdk-*) put on the elements their primitives
 * render; and links with the primary-button look (the --brand fill and
 * --on-brand text) not rendered by Button.
 */
function primitiveOffenders(page) {
  return page.evaluate(() => {
    const describe = (el) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 40)}"`;
    const hidden = (el) =>
      el.type === 'hidden' || Boolean(el.closest('[aria-hidden="true"]')) || el.getClientRects().length === 0;
    const marked = (el) =>
      el.hasAttribute('data-slot') || [...el.attributes].some((a) => a.name.startsWith('data-radix') || a.name.startsWith('cmdk'));
    const rawControls = [...document.querySelectorAll('button, input, select, textarea')]
      .filter((el) => !hidden(el) && !marked(el))
      .map(describe);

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

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl 3b: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001, UI-DS-A11Y-024, UI-DS-A11Y-025, UI-DS-A11Y-026, UI-DS-A11Y-027, UI-DS-PAGE-001, MDATA-ORG-010, UI-NAV-URL-012, UI-DS-PRIM-017, UI-DS-STYLE-003
      test('#/notifications and #/search pass axe, have one h1 and a skip link, log no console error, keep the organization in the sidebar and render controls and IDs as the design system says', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(300_000);
        expect(browserName).toBe('chromium');
        const { context, page, watch } = await signInAs(browser, role);
        try {
          const org = await branding(page);
          for (const visit of VISITS) {
            const label = `${role}/${theme} ${visit.hash}`;
            watch.reset();
            await openRoute(page, visit);
            await applyTheme(page, theme);

            // UI-DS-PAGE-001: exactly one h1, holding the page title.
            expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
            const h1 = ((await page.locator('h1').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
            expect.soft(h1, `${label}: the h1 holds the page title`).toBe(visit.title);

            // UI-DS-A11Y-024: a skip link to #main-content, and the target exists.
            expect.soft(await page.getByRole('link', { name: SKIP_LINK_NAME }).count(), `${label}: one skip link`).toBe(1);
            expect.soft(await page.locator('#main-content').count(), `${label}: #main-content exists`).toBe(1);

            // UI-DS-A11Y-025, -026, -001: axe with the WCAG 2.2 AA rule tags.
            const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
            const summary = (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`;
            expect.soft(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map(summary), `${label}: axe serious or critical`).toEqual([]);
            expect.soft(results.violations.map(summary), `${label}: any WCAG 2.2 AA violation`).toEqual([]);

            // MDATA-ORG-010, UI-NAV-URL-012.
            const places = await organizationPlaces(page, org);
            expect.soft(places.title, `${label}: browser title`).toBe(`${visit.title} · Groundline`);
            expect.soft(places.lineCount, `${label}: one endorsement line`).toBe(1);
            expect.soft(places.inSidebar, `${label}: the endorsement line sits in the sidebar`).toEqual([true]);
            expect.soft(places.leaks, `${label}: the organization name outside the endorsement line`).toEqual([]);

            // UI-DS-PRIM-017.
            const offenders = await primitiveOffenders(page);
            expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
            expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);

            // UI-DS-STYLE-003.
            for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);

            // UI-DS-A11Y-027: no console error.
            expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
          }
        } finally {
          await context.close();
        }
      });
    });
  }
}

test.describe('slice-1 leftovers', () => {
  // @spec UI-DS-PRIM-017
  test('renders "+ New evaluation" and the not-found page\'s "Go to My Work" through the Button primitive', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page, watch } = await signInAs(browser, 'qas');
    try {
      watch.reset();
      await page.evaluate(() => {
        window.location.hash = '#/no-such-page';
      });
      await expect(page).toHaveTitle('Page not found · Groundline', { timeout: 30000 });
      await expect(page.getByRole('heading', { level: 1, name: 'This page does not exist' })).toBeVisible();

      const home = page.getByRole('main').getByRole('link', { name: 'Go to My Work' });
      await expect(home).toHaveAttribute('data-slot', 'button');
      await expect(home).toHaveAttribute('data-variant', 'primary');
      await expect(home).toHaveAttribute('href', /#\/work$/);

      const create = page.getByRole('banner').getByRole('link', { name: 'New evaluation' });
      await expect(create).toHaveAttribute('data-slot', 'button');
      await expect(create).toHaveAttribute('data-variant', 'primary');
      await expect(create).toHaveAttribute('href', /#\/evaluations\/new$/);

      const offenders = await primitiveOffenders(page);
      expect(offenders.rawControls).toEqual([]);
      expect(offenders.primaryLookLinks).toEqual([]);
      expect([...watch.consoleErrors]).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const theme of THEMES) {
    // @spec UI-DS-STYLE-003
    test(`renders the gallery's Record ID field and MrnText in the ID font stack, ${theme} theme`, async ({ page }) => {
      const watch = watchPage(page);
      await page.goto(galleryUrl(theme));
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);

      const recordId = page.getByLabel('Record ID', { exact: true });
      await expect(recordId).toBeVisible();
      expect(await recordId.inputValue()).toMatch(/^EV-[1-9]\d*$/);
      expect((await recordId.evaluate((el) => getComputedStyle(el).fontFamily)).replace(/\s+/g, ' ')).toBe(ID_FONT);

      const mrnFamilies = await page.evaluate(() =>
        [...document.querySelectorAll('dt')]
          // The masked and full specimens show an MRN; the hidden one shows none.
          .filter((dt) => /^MrnText, (masked|full)$/.test(dt.textContent.trim()))
          .map((dt) => {
            const dd = dt.nextElementSibling;
            const text = dd?.querySelector('span') ?? dd;
            return { label: dt.textContent.trim(), family: text ? getComputedStyle(text).fontFamily.replace(/\s+/g, ' ') : null };
          }),
      );
      expect(mrnFamilies.length, 'MrnText specimens showing an MRN').toBe(2);
      for (const { label, family } of mrnFamilies) expect.soft(family, label).toBe(ID_FONT);

      const ids = await idFonts(page);
      expect(ids.length, 'the gallery shows record IDs').toBeGreaterThan(0);
      for (const id of ids) expect.soft(id.family, id.text).toBe(ID_FONT);
      expect([...watch.consoleErrors]).toEqual([]);
    });
  }
});
