// Style checks from computed styles in Chromium (UI-DS Typography, spacing,
// shape and motion; Accessibility Foundations), measured on the design-system
// gallery and the shell preview: self-hosted Inter, the 12 px text floor and
// the table-header overline, the type scale, spacing, radius, elevation,
// control heights, hit areas, motion, breakpoints, the focus ring,
// scroll-padding under the sticky header, reflow and text spacing.
//
// Contract assumed beyond accessible names: Card parts carry data-slot
// attributes ("card-header", "card-content"), as in the area 3 browser tests.
import { test, expect } from '@playwright/test';
import {
  gallerySection,
  gotoGallery,
  gotoPreview,
  hexToRgbString,
  hitAreaFailures,
  rootToken,
} from './helpers/dev-a11y-style.js';
import { revealNavLink } from './helpers/shell.js';

const SPACING_SCALE = [0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64];
const BREAKPOINTS = [640, 768, 1024, 1280, 1536];
const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 375, height: 760 };

/** The pages every page-wide style rule is checked on. */
const PAGES = [
  { kind: 'gallery', theme: 'light' },
  { kind: 'shell', role: 'administrator', path: '#/work' },
  { kind: 'shell', role: 'qas', path: '#/evaluations/EV-1034?focus=sla' },
  { kind: 'shell', role: 'qas', path: '#/users' },
  { kind: 'shell', role: 'qa_lead', path: '#/no-such-page' },
];

function pageLabel(p) {
  return p.kind === 'gallery' ? `gallery (${p.theme})` : `shell ${p.role} ${p.path}`;
}

async function open(page, p) {
  if (p.kind === 'gallery') await gotoGallery(page, p.theme);
  else await gotoPreview(page, { role: p.role, path: p.path, theme: p.theme ?? 'light' });
  await page.evaluate(() => document.fonts.ready);
}

/** Every visible text run on the page with its computed typography. */
function textRuns(page) {
  return page.evaluate(() => {
    const runs = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.textContent.trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el || el.closest('script, style, noscript, [aria-hidden="true"]')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue; // visually hidden text
      runs.push({
        text: text.slice(0, 40),
        tag: el.tagName.toLowerCase(),
        inTh: Boolean(el.closest('th')),
        size: parseFloat(cs.fontSize),
        lineHeight: cs.lineHeight,
        weight: cs.fontWeight,
        transform: cs.textTransform,
        letterSpacing: cs.letterSpacing,
      });
    }
    return runs;
  });
}

function parseEasing(easing) {
  if (easing === 'ease-out') return true;
  const m = /cubic-bezier\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/.exec(easing);
  return Boolean(m && Number(m[1]) === 0 && Number(m[2]) === 0 && Number(m[4]) === 1);
}

test.describe('typography', () => {
  // @spec UI-DS-STYLE-001
  test('uses Inter Variable from the app origin, with nothing loaded from the internet', async ({ page }) => {
    const external = [];
    const fonts = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname)) external.push(request.url());
      if (request.resourceType() === 'font') fonts.push(request.url());
    });
    for (const p of [PAGES[0], PAGES[1]]) {
      await open(page, p);
      for (const selector of ['body', 'h1', 'button']) {
        const family = await page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily);
        expect(family, `${pageLabel(p)} ${selector}`).toMatch(/^["']?Inter Variable["']?\s*(,|$)/);
      }
      const loaded = await page.evaluate(() =>
        [...document.fonts].filter((f) => f.family.replace(/["']/g, '') === 'Inter Variable' && f.status === 'loaded').length,
      );
      expect(loaded, pageLabel(p)).toBeGreaterThan(0);
    }
    expect(fonts.length).toBeGreaterThan(0);
    for (const url of fonts) {
      expect(new URL(url).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
      expect(url).toMatch(/inter/i);
    }
    expect(external).toEqual([]);
  });

  // @spec UI-DS-STYLE-002
  test('renders scores and numeric table cells with tabular numbers', async ({ page }) => {
    await open(page, PAGES[0]);
    const numeric = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.children.length) continue;
        const text = el.textContent.trim();
        const isScore = /^\d{1,3}\.\d%$/.test(text);
        const isNumericCell = Boolean(el.closest('td')) && /^[\d.,:%\s]+$/.test(text) && /\d/.test(text);
        if (isScore || isNumericCell) out.push({ text, variant: getComputedStyle(el).fontVariantNumeric });
      }
      return out;
    });
    expect(numeric.some((n) => /%$/.test(n.text)), 'the gallery shows a formatted score').toBe(true);
    for (const n of numeric) expect(n.variant, n.text).toContain('tabular-nums');
    // The numbers come out tabular through the production base layer and the
    // Score primitive, not through classes the gallery adds to its own markup.
    const galleryAdded = await page.evaluate(() =>
      [...document.querySelectorAll('table, td, th, dd')].filter((el) => el.classList.contains('tabular-nums')).length,
    );
    expect(galleryAdded).toBe(0);
    expect(await page.locator('[data-slot="score"]').count(), 'scores rendered by the Score primitive').toBeGreaterThan(0);
  });

  // @spec UI-DS-STYLE-003
  test('renders record IDs in ui-monospace, "Cascadia Mono", Consolas, monospace', async ({ page }) => {
    await open(page, PAGES[0]);
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => !el.children.length && /^(EV|RC|CN|SCR|BCS|USR)-\d{3,}$/.test(el.textContent.trim()))
        .map((el) => ({ text: el.textContent.trim(), family: getComputedStyle(el).fontFamily })),
    );
    expect(ids.length, 'the gallery shows record IDs').toBeGreaterThan(0);
    for (const id of ids) expect(id.family.replace(/\s+/g, ' '), id.text).toMatch(/^ui-monospace, "Cascadia Mono", Consolas, monospace$/);
  });

  // @spec UI-DS-STYLE-004
  test('applies the type scale to headings, body, badges, table cells and table headers', async ({ page }) => {
    await open(page, PAGES[0]);
    const style = (loc) =>
      loc.evaluate((el) => {
        const cs = getComputedStyle(el);
        return [cs.fontSize, cs.lineHeight, cs.fontWeight];
      });
    expect(await style(page.locator('h1'))).toEqual(['24px', '32px', '600']);
    for (const h of await page.locator('h2').all()) expect(await style(h)).toEqual(['18px', '28px', '600']);
    for (const h of await page.locator('h3').all()) expect(await style(h)).toEqual(['15px', '22px', '600']);
    expect(await style(page.locator('body'))).toEqual(['14px', '20px', '400']);
    for (const td of (await page.locator('td').all()).slice(0, 20)) expect(await style(td)).toEqual(['13px', '18px', '400']);
    const th = page.locator('th').first();
    await expect(th).toBeAttached();
    expect(await th.evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.fontSize, cs.lineHeight, cs.fontWeight, cs.textTransform, cs.letterSpacing];
    })).toEqual(['11px', '16px', '600', 'uppercase', '0.44px']);
    // Caption (badges) and display (KPI values) appear in the gallery's type specimens.
    const combos = await page.evaluate(() =>
      [...new Set([...document.querySelectorAll('body *')].map((el) => {
        const cs = getComputedStyle(el);
        return `${cs.fontSize}/${cs.lineHeight}/${cs.fontWeight}`;
      }))],
    );
    for (const combo of ['30px/36px/600', '14px/20px/500', '13px/18px/400', '12px/16px/500']) expect(combos, combo).toContain(combo);
  });

  // @spec UI-DS-STYLE-021
  test('renders the nav label style as 12/16/500, uppercase, +0.04em', async ({ page }) => {
    await open(page, PAGES[0]);
    const specimen = page.locator('.nav-label').first();
    await expect(specimen).toBeAttached();
    expect(await specimen.evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.fontSize, cs.lineHeight, cs.fontWeight, cs.textTransform, cs.letterSpacing];
    })).toEqual(['12px', '16px', '500', 'uppercase', '0.48px']);
  });

  for (const p of PAGES) {
    // @spec UI-DS-STYLE-005, UI-DS-STYLE-006
    test(`no text under 12 px, and the 11 px overline only in table headers: ${pageLabel(p)}`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await open(page, p);
      const runs = await textRuns(page);
      expect(runs.length).toBeGreaterThan(0);
      const tooSmall = runs.filter((r) => r.size < 12 && !(r.inTh && r.size === 11 && r.transform === 'uppercase'));
      expect(tooSmall.map((r) => `${r.tag} "${r.text}" ${r.size}px`)).toEqual([]);
      const overline = runs.filter((r) => r.size === 11 && r.transform === 'uppercase');
      expect(overline.filter((r) => !r.inTh).map((r) => `${r.tag} "${r.text}"`)).toEqual([]);
      const headers = await page.locator('th').evaluateAll((ths) =>
        ths.map((el) => {
          const cs = getComputedStyle(el);
          return [cs.fontSize, cs.lineHeight, cs.fontWeight, cs.textTransform, cs.letterSpacing].join(' ');
        }),
      );
      expect(new Set(headers).size, 'one overline style for every table header').toBeLessThanOrEqual(1);
      if (headers.length) expect(headers[0]).toBe('11px 16px 600 uppercase 0.44px');
    });
  }
});

test.describe('table headers', () => {
  for (const theme of ['light', 'dark']) {
    // @spec UI-DS-TOKEN-004
    test(`paints every table header on --bg: gallery (${theme})`, async ({ page }) => {
      await open(page, { kind: 'gallery', theme });
      const bg = hexToRgbString(await rootToken(page, '--bg'));
      const backgrounds = await page.locator('th').evaluateAll((ths) => ths.map((el) => getComputedStyle(el).backgroundColor));
      expect(backgrounds.length, 'the gallery has table headers').toBeGreaterThan(0);
      expect([...new Set(backgrounds)]).toEqual([bg]);
    });
  }
});

test.describe('spacing, shape and elevation', () => {
  for (const p of [PAGES[0], PAGES[1]]) {
    // @spec UI-DS-STYLE-007
    test(`uses only the 4 px spacing scale for gaps, padding and margins: ${pageLabel(p)}`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await open(page, p);
      const offScale = await page.evaluate((scale) => {
        const out = [];
        for (const el of document.querySelectorAll('body *')) {
          if (el.matches('input, textarea, select, svg *, svg') || el.closest('[aria-hidden="true"]')) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 1 && r.height <= 1) continue;
          const values = {
            'padding-top': cs.paddingTop,
            'padding-right': cs.paddingRight,
            'padding-bottom': cs.paddingBottom,
            'padding-left': cs.paddingLeft,
            'row-gap': cs.rowGap,
            'column-gap': cs.columnGap,
            'margin-top': cs.marginTop,
            'margin-right': cs.marginRight,
            'margin-bottom': cs.marginBottom,
            'margin-left': cs.marginLeft,
          };
          // An auto margin (mx-auto, ml-auto ...) computes to whatever space
          // is left over, so it is not a spacing value.
          const cls = typeof el.className === 'string' ? el.className : '';
          const autoSides = new Set();
          for (const m of cls.matchAll(/(?:^|\s|:)m([xytrblse]?)-auto\b/g)) {
            const axis = m[1];
            const sides = { '': ['top', 'right', 'bottom', 'left'], x: ['left', 'right'], y: ['top', 'bottom'], t: ['top'], r: ['right'], b: ['bottom'], l: ['left'], s: ['left'], e: ['right'] }[axis];
            for (const s of sides) autoSides.add(`margin-${s}`);
          }
          for (const [prop, raw] of Object.entries(values)) {
            if (raw === 'normal' || autoSides.has(prop)) continue;
            const v = Math.round(Math.abs(parseFloat(raw)) * 100) / 100;
            if (!scale.includes(v)) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${prop}: ${raw}`);
          }
        }
        return out;
      }, SPACING_SCALE);
      expect(offScale).toEqual([]);
    });
  }

  // @spec UI-DS-STYLE-008
  test('pads cards at 20 px, with a 16 px by 20 px header', async ({ page }) => {
    await open(page, PAGES[0]);
    const contents = page.locator('[data-slot="card-content"]');
    expect(await contents.count()).toBeGreaterThan(0);
    for (const c of await contents.all()) {
      expect(await c.evaluate((el) => {
        const cs = getComputedStyle(el);
        return [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
      })).toEqual(['20px', '20px', '20px', '20px']);
    }
    const header = page.locator('[data-slot="card-header"]').first();
    expect(await header.evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
    })).toEqual(['16px', '20px', '16px', '20px']);
  });

  // @spec UI-DS-STYLE-009
  test('uses a 24 px page gutter on desktop and 16 px on mobile', async ({ page }) => {
    for (const [viewport, gutter] of [
      [DESKTOP, 24],
      [MOBILE, 16],
    ]) {
      await page.setViewportSize(viewport);
      await gotoPreview(page, { role: 'qa_lead', path: '#/work' });
      const offsets = await page.evaluate(() => {
        const main = document.getElementById('main-content').getBoundingClientRect();
        const h1 = document.querySelector('main h1').getBoundingClientRect();
        return { left: Math.round(h1.left - main.left), right: Math.round(main.right - h1.right) };
      });
      expect(offsets.left, `${viewport.width} px left gutter`).toBe(gutter);
      expect(offsets.right, `${viewport.width} px right gutter`).toBeGreaterThanOrEqual(gutter);
    }
  });

  // @spec UI-DS-STYLE-010
  test('separates page sections by 24 px and form fields by 16 px', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, PAGES[0]);
    const gaps = await page.evaluate(() => {
      const sections = [...document.querySelectorAll('section')].filter((s) => s.querySelector(':scope > h2, :scope > header h2, :scope > div > h2'));
      const sectionGaps = [];
      for (let i = 1; i < sections.length; i += 1) {
        const [a, b] = [sections[i - 1], sections[i]];
        if (a.parentElement !== b.parentElement || a.nextElementSibling !== b) continue;
        sectionGaps.push(Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom));
      }
      const fields = [...document.querySelectorAll('label[for]')]
        .map((label) => {
          const control = document.getElementById(label.htmlFor);
          if (!control) return null;
          let wrap = label.parentElement;
          while (wrap && !wrap.contains(control)) wrap = wrap.parentElement;
          return wrap;
        })
        .filter(Boolean);
      const fieldGaps = [];
      for (const field of fields) {
        const next = field.nextElementSibling;
        if (!next || !fields.includes(next)) continue;
        const a = field.getBoundingClientRect();
        const b = next.getBoundingClientRect();
        if (b.top >= a.bottom) fieldGaps.push(Math.round(b.top - a.bottom));
      }
      return { sectionGaps, fieldGaps };
    });
    expect(gaps.sectionGaps.length, 'adjacent gallery sections').toBeGreaterThan(0);
    for (const g of gaps.sectionGaps) expect(g).toBe(24);
    expect(gaps.fieldGaps.length, 'stacked form fields').toBeGreaterThan(0);
    for (const g of gaps.fieldGaps) expect(g).toBe(16);
  });

  // @spec UI-DS-STYLE-011, UI-DS-STYLE-012
  test('uses the radius and elevation scales for controls, cards, popovers, menus, dialogs, sheets and pills', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    const radius = (loc) => loc.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
    const shadow = (loc) => loc.evaluate((el) => getComputedStyle(el).boxShadow);

    // Inputs and buttons: 6 px.
    for (const input of (await section.locator('input[type="text"], input:not([type]), input[type="email"]').all()).slice(0, 5)) {
      expect(await radius(input)).toBe('6px');
    }
    // Filled or outlined buttons at a control height (link-style buttons excluded).
    const buttonRadii = await section.evaluate((root) =>
      [...root.querySelectorAll('button')]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          if (r.width <= 1 || b.closest('[aria-hidden="true"]')) return false;
          if (b.matches('[role="checkbox"], [role="switch"], [role="radio"], [role="tab"], [role="combobox"]')) return false;
          const cs = getComputedStyle(b);
          const filled = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
          const outlined = parseFloat(cs.borderTopWidth) > 0;
          return [32, 36, 40].includes(Math.round(r.height)) && (filled || outlined);
        })
        .map((b) => `${b.textContent.trim().slice(0, 30)}: ${getComputedStyle(b).borderTopLeftRadius}`),
    );
    expect(buttonRadii.length).toBeGreaterThan(0);
    for (const entry of buttonRadii) expect(entry).toMatch(/: 6px$/);

    // Cards: 8 px, e0 (border only, no shadow).
    const card = page.locator('[data-slot="card-header"]').first().locator('xpath=..');
    expect(await radius(card)).toBe('8px');
    expect(await shadow(card)).toBe('none');
    expect(await card.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth))).toBeGreaterThan(0);

    // Sticky header: e1.
    await gotoPreview(page, { role: 'qa_lead' });
    const e1 = await shadow(page.getByRole('banner'));
    expect(e1).not.toBe('none');
    await open(page, PAGES[0]);

    // Popovers and menus: 8 px, e2.
    const popupShadows = new Set();
    const overlayTriggerNames = ['Open dialog', 'Open confirm dialog', 'Open sheet'];
    const popoverTriggers = section.locator('button[aria-haspopup="dialog"]');
    let popoverTrigger = null;
    for (const candidate of await popoverTriggers.all()) {
      const name = ((await candidate.getAttribute('aria-label')) || (await candidate.innerText())).trim();
      if (!overlayTriggerNames.includes(name) && (await candidate.isVisible())) {
        popoverTrigger = candidate;
        break;
      }
    }
    expect(popoverTrigger, 'a popover trigger').not.toBeNull();
    for (const [trigger, role] of [
      [section.locator('[aria-haspopup="menu"]').first(), 'menu'],
      [popoverTrigger, 'dialog'],
    ]) {
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const popup = page.getByRole(role).last();
      await expect(popup).toBeVisible();
      expect(await radius(popup), role).toBe('8px');
      popupShadows.add(await shadow(popup));
      await page.keyboard.press('Escape');
      await expect(popup).toBeHidden();
    }
    expect([...popupShadows].every((s) => s !== 'none')).toBe(true);
    expect(popupShadows.size, 'one e2 level for popovers and menus').toBe(1);
    const e2 = [...popupShadows][0];

    // Dialogs and sheets: 12 px, e3.
    for (const name of ['Open dialog', 'Open sheet']) {
      await section.getByRole('button', { name, exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await expect(dialog).toBeVisible();
      expect(await radius(dialog), name).toBe('12px');
      const e3 = await shadow(dialog);
      expect(e3, name).not.toBe('none');
      expect(e3, `${name} e3 differs from e2`).not.toBe(e2);
      expect(e3, `${name} e3 differs from e1`).not.toBe(e1);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    expect(e1).not.toBe(e2);

    // Pills: full rounding.
    const pill = await gallerySection(page, 'Status encodings').getByText('Closed', { exact: true }).first().evaluate((el) => {
      let node = el;
      while (node && parseFloat(getComputedStyle(node).borderTopLeftRadius) === 0) node = node.parentElement;
      const r = node.getBoundingClientRect();
      return { radius: parseFloat(getComputedStyle(node).borderTopLeftRadius), height: r.height };
    });
    expect(pill.radius).toBeGreaterThanOrEqual(pill.height / 2);
  });

  // @spec UI-DS-STYLE-013
  test('offers control heights of 32, 36 and 40 px and uses no other control height', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    const heights = await section.evaluate((root) => {
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && !el.closest('[aria-hidden="true"]');
      };
      const textButtons = [...root.querySelectorAll('button')].filter(
        (b) => visible(b) && b.textContent.trim().length > 1 && !b.matches('[role="checkbox"], [role="switch"], [role="radio"], [role="tab"]'),
      );
      const fields = [...root.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), [role="combobox"]')].filter(visible);
      return {
        buttons: textButtons.map((b) => Math.round(b.getBoundingClientRect().height)),
        fields: fields.map((f) => Math.round(f.getBoundingClientRect().height)),
      };
    });
    for (const h of [32, 36, 40]) expect(heights.buttons, `a ${h} px button`).toContain(h);
    expect(heights.fields.length).toBeGreaterThan(0);
    for (const h of heights.fields) expect([32, 36, 40]).toContain(h);
  });
});

test.describe('hit areas', () => {
  for (const p of PAGES) {
    // @spec UI-DS-STYLE-014
    test(`every pointer target has a 24 by 24 px hit area: ${pageLabel(p)}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(DESKTOP);
      await open(page, p);
      expect(await hitAreaFailures(page, { size: 24 })).toEqual([]);
    });
  }

  // @spec UI-DS-A11Y-017
  test('compact (32 px) controls have a 32 by 32 px hit area', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, PAGES[0]);
    const compact = await page.evaluate(() =>
      [...document.querySelectorAll('button, [role="combobox"], input')].filter((el) => Math.round(el.getBoundingClientRect().height) === 32).length,
    );
    expect(compact, 'the gallery shows compact controls').toBeGreaterThan(0);
    const failures = await hitAreaFailures(page, {
      size: 32,
      selector: 'button, [role="combobox"], input',
      filter: (el) => Math.round(el.getBoundingClientRect().height) === 32,
    });
    expect(failures).toEqual([]);
  });

  // @spec UI-DS-STYLE-015
  test('primary touch targets on a mobile viewport have a 40 by 40 px hit area', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await gotoPreview(page, { role: 'qas', path: '#/work' });
    const banner = page.getByRole('banner');
    const menuButton = page.getByRole('button', { name: /open (navigation|menu)|navigation menu/i });
    await expect(menuButton).toBeVisible();
    const targets = await page.evaluate(() => {
      const banner = document.querySelector('header, [role="banner"]');
      return [...banner.querySelectorAll('button, a[href]')].filter((el) => el.getBoundingClientRect().width > 1).length;
    });
    expect(targets).toBeGreaterThan(1);
    expect(await hitAreaFailures(page, { size: 40, scopeSelector: 'header, [role="banner"]', selector: 'button, a[href]' })).toEqual([]);
    await menuButton.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'My Work', exact: true })).toBeVisible();
    // Measure once the drawer has slid fully in from the left edge.
    await expect.poll(() => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(0);
    expect(await hitAreaFailures(page, { size: 40, scopeSelector: '[role="dialog"]', selector: 'a[href], button' })).toEqual([]);
    // The top bar stays on screen behind the modal drawer. The drawer hides
    // everything outside it from assistive technology (aria-hidden), so the
    // banner landmark is not in the accessibility tree while it is open; the
    // header element is checked instead.
    await expect(page.locator('header')).toBeVisible();
  });
});

test.describe('motion', () => {
  // @spec UI-DS-STYLE-016
  test('animates overlays for 120 to 180 ms with ease-out timing', async ({ page }) => {
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    for (const name of ['Open dialog', 'Open sheet']) {
      const trigger = section.getByRole('button', { name, exact: true });
      await trigger.scrollIntoViewIfNeeded();
      const timings = await trigger.evaluate(async (button) => {
        button.click();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return document
          .getAnimations()
          .filter((a) => a.effect && a.effect.getTiming().iterations !== Infinity)
          .map((a) => {
            const target = a.effect.target;
            const cs = target ? getComputedStyle(target) : null;
            const keyframeEasing = a.effect.getKeyframes?.()[0]?.easing;
            const easing = a.constructor.name === 'CSSAnimation' ? cs?.animationTimingFunction ?? keyframeEasing : a.effect.getTiming().easing;
            return {
              duration: Number(a.effect.getTiming().duration),
              easing,
              inOverlay: Boolean(target?.closest?.('[role="dialog"], [role="alertdialog"], [data-state]')),
            };
          });
      });
      for (const t of timings) {
        expect(t.duration, `${name} duration`).toBeGreaterThanOrEqual(120);
        expect(t.duration, `${name} duration`).toBeLessThanOrEqual(180);
        expect(parseEasing(t.easing), `${name} easing ${t.easing}`).toBe(true);
        expect(t.inOverlay, `${name} animates only overlay elements`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  // @spec UI-DS-STYLE-016
  test('animates popovers, menus, tooltips and toasts within 120 to 180 ms ease-out, and nothing else', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [role="status"], [role="alert"], [data-radix-popper-content-wrapper]';

    // Every running animation right after `act`, with its timing and whether it targets an overlay.
    const animationsAfter = (locator, act) =>
      locator.evaluate(
        async (el, { act, overlay }) => {
          if (act === 'click') el.click();
          else el.focus();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return document.getAnimations().map((a) => {
            const target = a.effect?.target ?? null;
            const timing = a.effect?.getTiming() ?? {};
            const cs = target ? getComputedStyle(target) : null;
            return {
              infinite: timing.iterations === Infinity,
              duration: Number(timing.duration),
              easing: a.constructor.name === 'CSSAnimation' ? cs?.animationTimingFunction : timing.easing,
              inOverlay: Boolean(target?.closest?.(overlay)),
              spinner: Boolean(target?.closest?.('[data-slot="spinner"]')),
              what: `${target?.tagName ?? '?'}.${String(target?.className?.baseVal ?? target?.className ?? '').slice(0, 40)}`,
            };
          });
        },
        { act, overlay: OVERLAY },
      );

    const checks = [
      { name: 'Open popover', act: 'click', close: true },
      { name: 'Row actions', act: 'click', close: true },
      { name: 'Show tooltip', act: 'focus', close: true },
      { name: 'Show success toast', act: 'click', close: false },
    ];
    for (const { name, act, close } of checks) {
      const trigger = section.getByRole('button', { name, exact: true });
      await trigger.scrollIntoViewIfNeeded();
      const running = await animationsAfter(trigger, act);
      // The indeterminate Spinner is the one infinite animation the gallery runs.
      expect(running.filter((a) => a.infinite && !a.spinner).map((a) => a.what), `${name}: infinite animations`).toEqual([]);
      for (const t of running.filter((a) => !a.infinite)) {
        expect(t.inOverlay, `${name}: animates only overlay elements (${t.what})`).toBe(true);
        expect(t.duration, `${name} duration`).toBeGreaterThanOrEqual(120);
        expect(t.duration, `${name} duration`).toBeLessThanOrEqual(180);
        expect(parseEasing(t.easing), `${name} easing ${t.easing}`).toBe(true);
      }
      if (close) await page.keyboard.press('Escape');
    }

    // A control state change (the Switch thumb) is not animated.
    const toggle = section.getByRole('switch', { name: 'Email me when an evaluation is assigned' });
    await toggle.scrollIntoViewIfNeeded();
    const switchMoves = await toggle.evaluate(async (el) => {
      el.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return document.getAnimations().filter((a) => el.contains(a.effect?.target ?? null)).length;
    });
    expect(switchMoves).toBe(0);
    // Skeletons are static.
    const skeletonMoves = await page.evaluate(
      () => document.getAnimations().filter((a) => a.effect?.target?.closest?.('[data-slot="skeleton"]')).length,
    );
    expect(skeletonMoves).toBe(0);
  });

  // @spec UI-DS-STYLE-016
  test('rotates the loading Spinner continuously while shown', async ({ page }) => {
    await open(page, PAGES[0]);
    const spinner = gallerySection(page, 'Primitives').locator('[data-slot="spinner"][role="status"]').first();
    await spinner.scrollIntoViewIfNeeded();
    const rotation = await spinner.evaluate((el) =>
      el.getAnimations({ subtree: true }).map((a) => ({ infinite: a.effect.getTiming().iterations === Infinity, name: a.animationName ?? '' })),
    );
    expect(rotation.some((a) => a.infinite), 'an infinite rotation on the spinner glyph').toBe(true);
  });

  // @spec UI-DS-STYLE-020
  test('renders the Spinner static under prefers-reduced-motion, keeping its busy semantics', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    const spinner = section.locator('[data-slot="spinner"][role="status"]').first();
    await spinner.scrollIntoViewIfNeeded();
    await expect(spinner).toHaveText('Loading evaluations');
    const states = await section.locator('[data-slot="spinner"]').evaluateAll((els) =>
      els.map((el) => {
        const glyph = el.querySelector('svg');
        const cs = getComputedStyle(glyph);
        return { animations: el.getAnimations({ subtree: true }).length, animationName: cs.animationName, transform: cs.transform };
      }),
    );
    expect(states.length).toBeGreaterThan(1);
    for (const s of states) {
      expect(s.animations).toBe(0);
      expect(s.animationName).toBe('none');
      expect(s.transform).toBe('none');
    }
    // A loading Button keeps aria-busy and its spinner.
    const busy = section.locator('[data-slot="button"][aria-busy="true"]').first();
    await expect(busy).toBeAttached();
    await expect(busy.locator('[data-slot="spinner"]')).toHaveCount(1);
  });

  // @spec UI-DS-STYLE-017
  test('changes the routed page with no transition animation', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await gotoPreview(page, { role: 'administrator', path: '#/work' });
    for (const name of ['Pipeline', 'Evaluations', 'Users']) {
      const link = (await revealNavLink(page.getByRole('navigation', { name: 'Primary' }), name)).first();
      const during = await link.evaluate(async (a) => {
        a.click();
        const samples = [];
        for (let i = 0; i < 6; i += 1) {
          await new Promise((r) => requestAnimationFrame(r));
          const main = document.getElementById('main-content');
          const animations = document.getAnimations().filter((anim) => main && main.contains(anim.effect?.target ?? null));
          const styles = [main, ...main.querySelectorAll(':scope > *')].map((el) => {
            const cs = getComputedStyle(el);
            return `${cs.opacity}|${cs.transform}`;
          });
          samples.push({ animations: animations.length, styles });
        }
        return samples;
      });
      for (const s of during) {
        expect(s.animations, name).toBe(0);
        for (const style of s.styles) expect(style, name).toMatch(/^1\|(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
      }
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    }
  });

  // @spec UI-DS-STYLE-018
  test('disables all animation while prefers-reduced-motion is reduce', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, PAGES[0]);
    const section = gallerySection(page, 'Primitives');
    await section.getByRole('button', { name: 'Open dialog', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const moving = await page.evaluate(() => {
      const out = [];
      for (const a of document.getAnimations()) {
        const d = Number(a.effect?.getTiming().duration ?? 0);
        if (d > 1) out.push(`${a.effect?.target?.tagName ?? '?'} ${a.animationName ?? a.transitionProperty ?? ''} ${d}ms`);
      }
      for (const el of document.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        const max = (list) => Math.max(...list.split(',').map((v) => (v.trim().endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000)));
        if (cs.animationName !== 'none' && max(cs.animationDuration) > 1) out.push(`${el.tagName} animation ${cs.animationDuration}`);
        if (cs.transitionProperty !== 'none' && max(cs.transitionDuration) > 1) out.push(`${el.tagName} transition ${cs.transitionDuration}`);
      }
      return out;
    });
    expect(moving).toEqual([]);
  });
});

test.describe('breakpoints', () => {
  // @spec UI-DS-STYLE-019
  test('uses only the 640, 768, 1024, 1280 and 1536 px breakpoints in CSS and in matchMedia', async ({ page }) => {
    await page.addInitScript(() => {
      window.__mediaQueries = [];
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        window.__mediaQueries.push(String(query));
        return original(query);
      };
    });
    const queries = [];
    for (const p of [PAGES[0], PAGES[1]]) {
      for (const viewport of [DESKTOP, MOBILE]) {
        await page.setViewportSize(viewport);
        await open(page, p);
        queries.push(
          ...(await page.evaluate(() => {
            const out = [...(window.__mediaQueries ?? [])];
            const visit = (rules) => {
              for (const rule of rules) {
                if (rule.media && rule.conditionText !== undefined) out.push(rule.media.mediaText);
                if (rule.cssRules) visit(rule.cssRules);
              }
            };
            for (const sheet of document.styleSheets) {
              try {
                visit(sheet.cssRules);
              } catch {
                // cross-origin sheets: none expected (STYLE-001)
              }
            }
            return out;
          })),
        );
      }
    }
    const widths = [];
    for (const q of queries) {
      for (const m of q.matchAll(/(?:min-|max-)?width\s*(?::|>=|<=|<|>)\s*([\d.]+)(px|rem|em)/g)) widths.push(Number(m[1]) * (m[2] === 'px' ? 1 : 16));
      for (const m of q.matchAll(/([\d.]+)(px|rem|em)\s*(?:<=|<|>=|>)\s*width/g)) widths.push(Number(m[1]) * (m[2] === 'px' ? 1 : 16));
    }
    expect(widths.length, 'the shell uses at least one width breakpoint').toBeGreaterThan(0);
    for (const w of widths) {
      const ok = BREAKPOINTS.some((b) => Math.abs(w - b) < 0.05 || Math.abs(w + 1 - b) < 0.05 || Math.abs(w + 0.02 - b) < 0.01);
      expect(ok, `${w} px is not one of ${BREAKPOINTS.join(', ')}`).toBe(true);
    }
  });
});

test.describe('focus, scrolling, reflow and text spacing', () => {
  // @spec UI-DS-A11Y-014
  test('shows the 2 px --brand focus ring with a 2 px offset on every focusable element', async ({ page }) => {
    test.setTimeout(180_000);
    for (const p of [PAGES[0], PAGES[1]]) {
      await page.setViewportSize(DESKTOP);
      await open(page, p);
      const brand = hexToRgbString(await rootToken(page, '--brand'));
      await page.evaluate(() => document.activeElement?.blur());
      const failures = [];
      const seen = new Set();
      for (let i = 0; i < 500; i += 1) {
        await page.keyboard.press('Tab');
        const ring = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const cs = getComputedStyle(el);
          const all = [...document.querySelectorAll('*')];
          return {
            index: all.indexOf(el),
            name: `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}"`,
            outline: [cs.outlineStyle, cs.outlineWidth, cs.outlineOffset, cs.outlineColor],
          };
        });
        if (!ring || seen.has(ring.index)) break;
        seen.add(ring.index);
        const [style, width, offset, color] = ring.outline;
        if (style !== 'solid' || width !== '2px' || offset !== '2px' || color !== brand) failures.push(`${ring.name}: ${ring.outline.join(' ')}`);
      }
      expect(seen.size, pageLabel(p)).toBeGreaterThan(5);
      expect(failures, pageLabel(p)).toEqual([]);
    }

    // Native select and textarea, added to the page, get the same ring.
    await gotoPreview(page, { role: 'qa_lead', path: '#/work' });
    const brand = hexToRgbString(await rootToken(page, '--brand'));
    await page.evaluate(() => {
      const main = document.getElementById('main-content');
      const select = document.createElement('select');
      select.id = 'probe-select';
      select.setAttribute('aria-label', 'Probe select');
      select.innerHTML = '<option>One</option><option>Two</option>';
      const textarea = document.createElement('textarea');
      textarea.id = 'probe-textarea';
      textarea.setAttribute('aria-label', 'Probe textarea');
      main.prepend(select, textarea);
    });
    await page.keyboard.press('Tab');
    for (const id of ['probe-select', 'probe-textarea']) {
      await page.locator(`#${id}`).focus();
      const outline = await page.locator(`#${id}`).evaluate((el) => {
        const cs = getComputedStyle(el);
        return [cs.outlineStyle, cs.outlineWidth, cs.outlineOffset, cs.outlineColor];
      });
      expect(outline, id).toEqual(['solid', '2px', '2px', brand]);
    }
  });

  // @spec UI-DS-A11Y-015
  test('sets scroll-padding-top to the 64 px sticky header, so scrolled-to content is not obscured', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await gotoPreview(page, { role: 'qa_lead', path: '#/work' });
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe('64px');
    const top = await page.evaluate(() => {
      const main = document.getElementById('main-content');
      const spacer = document.createElement('div');
      spacer.style.height = '2000px';
      const target = document.createElement('a');
      target.href = '#';
      target.textContent = 'Scroll target';
      target.id = 'scroll-target';
      main.append(spacer, target, Object.assign(document.createElement('div'), { style: 'height: 2000px' }));
      target.scrollIntoView({ block: 'start' });
      return target.getBoundingClientRect().top;
    });
    const header = await page.getByRole('banner').boundingBox();
    expect(Math.round(header.y + header.height)).toBe(64);
    expect(Math.round(top)).toBeGreaterThanOrEqual(64);
    expect(Math.round(top)).toBeLessThanOrEqual(66);
  });

  for (const path of ['#/work', '#/evaluations/EV-1034?focus=sla', '#/no-such-page', '#/users']) {
    // @spec UI-DS-A11Y-005
    test(`reflows without horizontal scrolling at 320 CSS px: ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await gotoPreview(page, { role: 'qas', path });
      const widths = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(widths.doc).toBeLessThanOrEqual(widths.client);
      expect(widths.body).toBeLessThanOrEqual(widths.client);
    });
  }

  for (const p of [PAGES[0], PAGES[1], PAGES[2]]) {
    // @spec UI-DS-A11Y-006
    test(`keeps every text container growing under WCAG 1.4.12 text spacing: ${pageLabel(p)}`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await open(page, p);
      await page.addStyleTag({
        content:
          '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }',
      });
      await page.waitForTimeout(100);
      const clipped = await page.evaluate(() => {
        const out = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const checked = new Set();
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent.trim()) continue;
          let el = node.parentElement;
          if (!el || el.closest('[aria-hidden="true"], script, style')) continue;
          const own = el.getBoundingClientRect();
          if (own.width <= 1 || own.height <= 1) continue; // visually hidden
          for (; el && el !== document.body; el = el.parentElement) {
            if (checked.has(el)) break;
            checked.add(el);
            const cs = getComputedStyle(el);
            if (/(auto|scroll)/.test(cs.overflowY) || el.matches('textarea, input, select')) break;
            if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) {
              out.push(`${el.tagName.toLowerCase()} "${node.textContent.trim().slice(0, 30)}" ${el.clientHeight}px < ${el.scrollHeight}px`);
              break;
            }
          }
        }
        return out;
      });
      expect(clipped).toEqual([]);
    });
  }
});
