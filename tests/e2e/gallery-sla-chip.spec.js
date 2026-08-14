// The SlaChip specimens of the design-system gallery (#/dev/gallery, Status
// encodings section) in Chromium, in both themes (sub-slice 3b, area B10):
// every state of the SlaChip table, the allowance meter variant on track, Due
// Soon, overdue and over the allowance, each with a fixed now; the meter's
// painted geometry and colours; the deadline tooltip; and no console error.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Status
// Encodings: "SlaChip states"; Allowance meter; Data-visualization ramp:
// LIVE_STATE_FILLS, --viz-grid; Development Gallery: the Status encodings
// row) and decision G14 in docs/research/slice3/decisions-3.md.
//
// Contract assumed (the test hooks of tests/unit/status/SlaChip.test.jsx):
// each SlaChip root carries data-slot="sla-chip"; its meter bar
// data-slot="sla-meter", the fill data-slot="sla-meter-fill" and the Due
// Soon tick data-slot="sla-meter-tick"; visually hidden text uses the
// `sr-only` utility. The gallery's fixture values are its own, so texts are
// matched by their form, not by their durations.
//
// Roles affected: none (the gallery is development-only and sends no /api
// request). Screenshots of the Status encodings section are written per theme
// under docs/research/slice3/screens/3b/after/, the "after" half of the
// sub-slice 3b captures AGENTS.md asks for; they are evidence for human
// review, never compared.
//
// Final location: tests/e2e/gallery-sla-chip.spec.js (imports below are
// relative to that location). Test data only.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  REPO_ROOT,
  THEMES,
  gallerySection,
  galleryUrl,
  gotoGallery,
  hexToRgbString,
  rootToken,
  watchPage,
} from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice3', 'screens', '3b', 'after');

/** Every row of the SlaChip states table, by the form of its visible text. */
const STATE_FORMS = Object.freeze([
  { row: 'not started', form: /^SLA not started$/ },
  { row: 'on_track', form: /^On track: \d+[dhm]( \d+[hm])? left$/ },
  { row: 'due_soon', form: /^Due soon: \d+[dhm]( \d+[hm])? left$/ },
  { row: 'overdue', form: /^Overdue: \d+[dhm]( \d+[hm])? over$/ },
  { row: 'overdue_follow_up, QA Lead stages', form: /^Overdue: \d+[dhm]( \d+[hm])? over, escalated to Program Director$/ },
  { row: 'overdue_follow_up, other stages', form: /^Overdue: \d+[dhm]( \d+[hm])? over, follow-up sent$/ },
  { row: 'missing owner', form: /^(On track:|Due soon:|Overdue:) .*Unassigned$/ },
  { row: 'closed, compliant', form: /^Met: \d+[dhm]( \d+[hm])? of \d+[dhm]( \d+[hm])?$/ },
  { row: 'closed, noncompliant', form: /^Missed: \d+[dhm]( \d+[hm])? over$/ },
  { row: 'closed, not_applicable', form: /^Withdrawn$/ },
]);

const NO_METER_FORMS = [/^SLA not started$/, /^Met: /, /^Missed: /, /^Withdrawn$/];

/** The fill token of each live-state text prefix (LIVE_STATE_FILLS). */
const FILL_TOKEN_BY_PREFIX = Object.freeze([
  { prefix: /^On track: /, token: '--text-muted' },
  { prefix: /^Due soon: /, token: '--status-warning-fg' },
  { prefix: /^Overdue: /, token: '--status-danger-fg' },
]);

/**
 * Reads every SlaChip in the Status encodings section: its visible text (text
 * nodes that are painted, outside sr-only and aria-hidden parts), its hidden
 * text, its box, its colours and, when it has one, its meter's geometry.
 */
async function readChips(page) {
  const section = gallerySection(page, 'Status encodings');
  await expect(section.locator('[data-slot="sla-chip"]').first()).toBeVisible();
  return section.locator('[data-slot="sla-chip"]').evaluateAll((chips) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    return chips.map((chip) => {
      const parts = [];
      let textBottom = -Infinity;
      const walker = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent.trim() || parent.closest('.sr-only, [aria-hidden="true"]')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue;
        parts.push(node.textContent);
        textBottom = Math.max(textBottom, r.bottom);
      }
      const visible = parts.join('').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
      const hidden = [...chip.querySelectorAll('.sr-only')].map((el) => el.textContent).join(' ').replace(/\s+/g, ' ').trim();
      const cs = getComputedStyle(chip);
      const meter = chip.querySelector('[data-slot="sla-meter"]');
      let meterInfo = null;
      if (meter) {
        const fill = meter.querySelector('[data-slot="sla-meter-fill"]');
        const tick = meter.querySelector('[data-slot="sla-meter-tick"]');
        const mcs = getComputedStyle(meter);
        meterInfo = {
          box: box(meter),
          ariaHidden: Boolean(meter.closest('[aria-hidden="true"]')) && chip.contains(meter.closest('[aria-hidden="true"]')),
          trackColor: mcs.backgroundColor,
          radius: Number.parseFloat(mcs.borderTopLeftRadius),
          fill: fill ? { box: box(fill), color: getComputedStyle(fill).backgroundColor } : null,
          tick: tick ? { box: box(tick), color: getComputedStyle(tick).backgroundColor } : null,
        };
      }
      return {
        visible,
        hidden,
        all: chip.textContent.replace(/\s+/g, ' ').trim(),
        box: box(chip),
        color: cs.color,
        background: cs.backgroundColor,
        borderStyle: cs.borderTopStyle,
        padding: {
          left: Number.parseFloat(cs.paddingLeft) + Number.parseFloat(cs.borderLeftWidth),
          right: Number.parseFloat(cs.paddingRight) + Number.parseFloat(cs.borderRightWidth),
          bottom: Number.parseFloat(cs.paddingBottom) + Number.parseFloat(cs.borderBottomWidth),
        },
        textBottom,
        clockIcon: Boolean(chip.querySelector('svg[class*="lucide-clock"], svg[class*="lucide-alarm-clock"], [data-icon="clock"]')),
        meter: meterInfo,
      };
    });
  });
}

async function tokenRgb(page, name) {
  return hexToRgbString(await rootToken(page, name));
}

for (const theme of THEMES) {
  test.describe(`gallery SlaChip, ${theme} theme`, () => {
    // @spec UI-DS-DEV-014, UI-DS-STATUS-001, UI-DS-STATUS-002
    test('shows SlaChip in every state of the SlaChip table, each a clock icon plus words', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const chips = await readChips(page);
      const texts = chips.map((c) => c.visible);
      for (const { row, form } of STATE_FORMS) {
        expect(texts.some((t) => form.test(t)), `${row}: ${JSON.stringify(texts)}`).toBe(true);
      }
      for (const chip of chips) {
        expect(chip.clockIcon, chip.visible).toBe(true);
        expect(chip.visible, 'a state named in words').toMatch(/[A-Za-z]{3,}/);
      }
      // "SLA not started" is the neutral dashed chip; no other state is dashed.
      for (const chip of chips) {
        if (/^SLA not started$/.test(chip.visible)) expect(chip.borderStyle).toBe('dashed');
        else expect(chip.borderStyle, chip.visible).not.toBe('dashed');
      }

      mkdirSync(SHOTS_DIR, { recursive: true });
      await gallerySection(page, 'Status encodings').screenshot({ path: path.join(SHOTS_DIR, `gallery-status-${theme}.png`) });

      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });

    // @spec UI-DS-DEV-014, UI-DS-SLA-014
    test('renders every SlaChip with a fixed now, whatever the browser clock', async ({ page, context }) => {
      await page.clock.setFixedTime(new Date('2026-10-05T15:00:00.000Z'));
      await gotoGallery(page, theme);
      const first = (await readChips(page)).map((c) => c.all);

      const later = await context.newPage();
      try {
        await later.clock.setFixedTime(new Date('2027-03-15T22:30:00.000Z'));
        await gotoGallery(later, theme);
        const second = (await readChips(later)).map((c) => c.all);
        expect(second).toEqual(first);
      } finally {
        await later.close();
      }
    });

    // @spec UI-DS-DEV-014, UI-DS-SLA-015, UI-DS-VIZ-010, SLA-UI-018
    test('shows the meter variant on track, Due Soon, overdue and over the allowance, filled in LIVE_STATE_FILLS', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const chips = await readChips(page);
      const metered = chips.filter((c) => c.meter);
      expect(metered.length, 'meter specimens').toBeGreaterThanOrEqual(4);
      for (const { prefix } of FILL_TOKEN_BY_PREFIX) {
        expect(metered.some((c) => prefix.test(c.visible)), `a meter chip for ${prefix}`).toBe(true);
      }

      const trackRgb = await tokenRgb(page, '--viz-grid');
      for (const chip of metered) {
        const { meter } = chip;
        expect(meter.fill, `${chip.visible}: fill`).not.toBeNull();
        expect(meter.trackColor, `${chip.visible}: track colour`).toBe(trackRgb);
        // The fill starts at the left edge of the track and never passes its end.
        expect(Math.abs(meter.fill.box.left - meter.box.left), `${chip.visible}: fill start`).toBeLessThanOrEqual(0.5);
        expect(meter.fill.box.width, `${chip.visible}: fill capped`).toBeLessThanOrEqual(meter.box.width + 0.5);
        const entry = FILL_TOKEN_BY_PREFIX.find(({ prefix }) => prefix.test(chip.visible));
        expect(entry, `${chip.visible}: a live-state text`).toBeTruthy();
        expect(meter.fill.color, `${chip.visible}: fill colour`).toBe(await tokenRgb(page, entry.token));
      }

      // Over the allowance: an overdue attempt has used more than its allowance,
      // so its fill reaches the track end and stops there.
      const overdue = metered.filter((c) => /^Overdue: /.test(c.visible));
      expect(overdue.length).toBeGreaterThanOrEqual(1);
      for (const chip of overdue) {
        expect(chip.meter.fill.box.width, `${chip.visible}: full fill`).toBeGreaterThanOrEqual(chip.meter.box.width - 0.5);
      }
      // On track: some of the allowance is still unused.
      const onTrack = metered.find((c) => /^On track: /.test(c.visible));
      expect(onTrack.meter.fill.box.width).toBeLessThan(onTrack.meter.box.width - 0.5);

      expect(watch.consoleErrors).toEqual([]);
    });

    // @spec UI-DS-SLA-015, UI-DS-SLA-016, UI-DS-SLA-017
    test('draws a 3 px rounded track along the bottom edge under the text, a 2 by 7 px tick and a 96 px minimum width', async ({ page }) => {
      await gotoGallery(page, theme);
      const chips = await readChips(page);
      const metered = chips.filter((c) => c.meter);
      const textRgb = await tokenRgb(page, '--text');
      for (const chip of metered) {
        const { meter } = chip;
        const label = chip.visible;
        expect(meter.box.height, `${label}: bar height`).toBeCloseTo(3, 0);
        expect(meter.radius, `${label}: fully rounded`).toBeGreaterThanOrEqual(meter.box.height / 2 - 0.01);
        // Across the chip's inner width.
        const inner = chip.box.width - chip.padding.left - chip.padding.right;
        expect(meter.box.width, `${label}: track width`).toBeGreaterThanOrEqual(inner - 1);
        expect(meter.box.left, `${label}: inside the chip`).toBeGreaterThanOrEqual(chip.box.left - 0.5);
        expect(meter.box.right, `${label}: inside the chip`).toBeLessThanOrEqual(chip.box.right + 0.5);
        // Under the text, along the bottom edge.
        expect(meter.box.top, `${label}: under the text`).toBeGreaterThanOrEqual(chip.textBottom - 0.5);
        expect(meter.box.bottom, `${label}: inside the bottom edge`).toBeLessThanOrEqual(chip.box.bottom + 0.5);
        expect(chip.box.bottom - meter.box.bottom, `${label}: at the bottom edge`).toBeLessThanOrEqual(chip.padding.bottom + 0.5);
        // Minimum width.
        expect(chip.box.width, `${label}: min width`).toBeGreaterThanOrEqual(96 - 0.5);
        // The Due Soon tick: 2 px wide, 7 px tall, --text, centred on the track, inside it.
        expect(meter.tick, `${label}: tick`).not.toBeNull();
        expect(meter.tick.box.width, `${label}: tick width`).toBeCloseTo(2, 0);
        expect(meter.tick.box.height, `${label}: tick height`).toBeCloseTo(7, 0);
        expect(meter.tick.color, `${label}: tick colour`).toBe(textRgb);
        const tickMiddleY = (meter.tick.box.top + meter.tick.box.bottom) / 2;
        const trackMiddleY = (meter.box.top + meter.box.bottom) / 2;
        expect(Math.abs(tickMiddleY - trackMiddleY), `${label}: tick centred on the track`).toBeLessThanOrEqual(1);
        expect(meter.tick.box.left, `${label}: tick inside the track`).toBeGreaterThanOrEqual(meter.box.left - 0.5);
        expect(meter.tick.box.right, `${label}: tick inside the track`).toBeLessThanOrEqual(meter.box.right + 0.5);
      }
    });

    // @spec UI-DS-SLA-017, UI-DS-SLA-018, UI-DS-SLA-019
    test('keeps the text and style primary, states the usage in hidden text, and draws no meter on unstarted or closed chips', async ({ page }) => {
      await gotoGallery(page, theme);
      const chips = await readChips(page);
      for (const chip of chips.filter((c) => c.meter)) {
        expect(chip.meter.ariaHidden, `${chip.visible}: bar aria-hidden`).toBe(true);
        expect(chip.hidden, chip.visible).toMatch(/\d+[dhm]( \d+[hm])? of \d+[dhm]( \d+[hm])? business allowance used\.?$/);
        expect(chip.all.indexOf(chip.visible.slice(0, 8)), `${chip.visible}: visible text first`).toBeLessThan(
          chip.all.indexOf('allowance used'),
        );
      }
      for (const chip of chips) {
        if (NO_METER_FORMS.some((form) => form.test(chip.visible))) {
          expect(chip.meter, `${chip.visible}: no meter`).toBeNull();
          expect(chip.all, chip.visible).not.toMatch(/allowance used/);
        }
      }
      // The meter variant keeps the live state's style: a metered chip and a
      // text chip of the same live state are painted alike.
      for (const { prefix } of FILL_TOKEN_BY_PREFIX) {
        const metered = chips.find((c) => c.meter && prefix.test(c.visible) && !/Unassigned$/.test(c.visible));
        const plain = chips.find((c) => !c.meter && prefix.test(c.visible) && !/Unassigned$/.test(c.visible));
        expect(metered, `a metered chip for ${prefix}`).toBeTruthy();
        expect(plain, `a text chip for ${prefix}`).toBeTruthy();
        expect(metered.color, `${prefix}: text colour`).toBe(plain.color);
        expect(metered.background, `${prefix}: background`).toBe(plain.background);
      }
    });

    // @spec UI-DS-SLA-012, UI-DS-SLA-013, SLA-UI-003, UI-DS-OVERLAY-009
    test('offers the absolute deadline with its zone and the word "business" in the tooltip of a Met chip', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = gallerySection(page, 'Status encodings');
      const met = section.locator('[data-slot="sla-chip"]').filter({ hasText: /^Met: / }).first();
      await expect(met).toBeVisible();
      // The chip text is on screen before any tooltip opens.
      await expect(met).toContainText(/Met: \S+ of \S+/);
      // The Tooltip primitive (role "tooltip" on hover), or a title attribute.
      const title = await met.getAttribute('title');
      let raw = title;
      if (raw === null) {
        await met.hover();
        const tip = page.getByRole('tooltip');
        await expect(tip).toBeAttached();
        raw = await tip.textContent();
      }
      const text = raw.replace(/[\u00a0\u202f]/g, ' ');
      expect(text).toMatch(/\b\d{1,2}:\d{2} [AP]M (?:[ECMPA][DS]T|AK[DS]T|HST|UTC|GMT(?:[+-]\d{1,2})?)\b/);
      expect(text).toMatch(/\bbusiness\b/);
      expect(text.trim().endsWith('Durations are business hours.'), text).toBe(true);
      // Closing the tooltip leaves the chip's reading unchanged.
      await page.keyboard.press('Escape');
      await expect(met).toContainText(/Met: \S+ of \S+/);
      expect(watch.consoleErrors).toEqual([]);
    });

    // @spec UI-DS-DEV-014
    test('loads the gallery with the SlaChip specimens through a fresh navigation without a console error', async ({ page }) => {
      const watch = watchPage(page);
      await page.goto(galleryUrl(theme));
      await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
      await expect(gallerySection(page, 'Status encodings').locator('[data-slot="sla-chip"]').first()).toBeVisible();
      await page.reload();
      await expect(gallerySection(page, 'Status encodings').locator('[data-slot="sla-chip"]').first()).toBeVisible();
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });
  });
}
