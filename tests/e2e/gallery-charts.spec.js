// The Charts section of the design-system gallery (#/dev/gallery) in
// Chromium, in both themes (sub-slice 3e, area E1): the ChartFrame,
// Sparkline, BulletGraph and MetricCard specimens, their painted geometry
// and colours, the quiet chart frame (gridlines, axes, zero baseline, no
// legend, no filter or shadow) and no console error.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts;
// Data-visualization ramp: Chart chrome; Design-System Gallery: the Charts
// row) and decision G28 in docs/research/slice3/decisions-3.md.
//
// Contract assumed (the test hooks of tests/unit/charts/*.test.jsx): each
// ChartFrame is a <figure> labelled by its heading, with small-multiple
// panels data-slot="chart-panel"; Sparkline parts carry data-slot
// "sparkline-line", "sparkline-dot", "sparkline-small-sample",
// "sparkline-latest" and "sparkline-marker"; BulletGraph parts carry
// "bullet-graph", "bullet-display", "bullet-band", "bullet-measure",
// "bullet-tick", "bullet-band-label" and "bullet-caption"; each MetricCard
// root carries data-slot="metric-card". Recharts' own class names
// (recharts-surface, recharts-cartesian-grid-horizontal and -vertical,
// recharts-cartesian-axis-tick-value, recharts-legend-wrapper) identify the
// Recharts parts. The gallery's fixture values are its own, so specimens are
// found by their structure, not by their figures.
//
// Roles affected: none (the gallery is development-only and sends no /api
// request). Screenshots of the Charts section are written per theme under
// docs/research/slice3/screens/3e/after/, the "after" half of the sub-slice
// 3e captures AGENTS.md asks for; they are evidence for human review, never
// compared.
//
// Final location: tests/e2e/gallery-charts.spec.js (imports below are
// relative to that location). Test data only.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, THEMES, gallerySection, gotoGallery, hexToRgbString, rootToken, watchPage } from './helpers/dev-a11y-style.js';

const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice3', 'screens', '3e', 'after');

async function tokenRgb(page, name) {
  return hexToRgbString(await rootToken(page, name));
}

async function chartsSection(page) {
  const section = gallerySection(page, 'Charts');
  await expect(section).toBeVisible();
  await expect(section.locator('figure').first()).toBeVisible();
  return section;
}

/** Reads every ChartFrame figure of the section: heading, panels, chart presence and panel boxes. */
function readFigures(section) {
  return section.locator('figure').evaluateAll((figures) =>
    figures.map((figure) => {
      const ids = String(figure.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const heading = ids.map((id) => document.getElementById(id)).find(Boolean);
      const panels = [...figure.querySelectorAll('[data-slot="chart-panel"]')].map((p) => {
        const r = p.getBoundingClientRect();
        const chart = p.querySelector('svg');
        const c = chart ? chart.getBoundingClientRect() : null;
        return { width: r.width, height: r.height, top: r.top, chartHeight: c ? c.height : null, title: p.querySelector('h1,h2,h3,h4,h5,h6')?.textContent.trim() };
      });
      return {
        headingText: heading ? heading.textContent.replace(/\s+/g, ' ').trim() : null,
        headingTag: heading ? heading.tagName : null,
        hasChart: Boolean(figure.querySelector('.recharts-surface, svg[role="img"]')),
        panels,
        legend: Boolean(figure.querySelector('.recharts-legend-wrapper, legend')),
        table: Boolean(figure.querySelector('table')),
      };
    }),
  );
}

for (const theme of THEMES) {
  test.describe(`gallery Charts section, ${theme} theme`, () => {
    // @spec UI-DS-DEV-015, UI-DS-CHART-001, UI-DS-CHART-003, UI-DS-CHART-011
    test('shows ChartFrame with a headline, with the fallback name, below its minimum and as five small multiples, with no legend', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const figures = await readFigures(section);

      for (const f of figures) {
        expect(f.headingText, 'every figure is labelled by a heading').toBeTruthy();
        expect(f.legend, `${f.headingText}: no legend`).toBe(false);
      }
      const multiples = figures.filter((f) => f.panels.length > 0);
      expect(multiples.map((f) => f.panels.length)).toContain(5);
      const single = figures.filter((f) => f.panels.length === 0);
      const empty = single.filter((f) => !f.hasChart && !f.table);
      expect(empty.length, 'a ChartFrame below its minimum point count').toBeGreaterThanOrEqual(1);
      const drawn = single.filter((f) => f.hasChart);
      // A takeaway sentence carries figures; a plain name is a few words and none.
      expect(drawn.some((f) => /\d/.test(f.headingText) && f.headingText.split(' ').length >= 5), 'a ChartFrame with a headline').toBe(true);
      expect(drawn.some((f) => !/\d/.test(f.headingText) && f.headingText.split(' ').length <= 4), 'a ChartFrame with the fallback name').toBe(true);

      mkdirSync(SHOTS_DIR, { recursive: true });
      await section.screenshot({ path: path.join(SHOTS_DIR, `gallery-charts-${theme}.png`) });

      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });

    // @spec UI-DS-CHART-013
    test('lays the five small multiples on a grid of panels at least 220 px wide and of one height, each titled', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const [figure] = (await readFigures(section)).filter((f) => f.panels.length === 5);
      expect(figure).toBeDefined();
      const heights = figure.panels.map((p) => p.height);
      const chartHeights = figure.panels.map((p) => p.chartHeight);
      for (const p of figure.panels) {
        expect(p.width, 'minimum panel width').toBeGreaterThanOrEqual(220 - 0.5);
        expect(p.title, 'panel title').toBeTruthy();
      }
      expect(Math.max(...heights) - Math.min(...heights), 'equal panel heights').toBeLessThanOrEqual(1);
      expect(Math.max(...chartHeights) - Math.min(...chartHeights), 'equal chart heights').toBeLessThanOrEqual(1);
      // A grid: at 1280 px some panels share a row.
      const rows = new Set(figure.panels.map((p) => Math.round(p.top)));
      expect(rows.size).toBeLessThan(5);
    });

    // @spec UI-DS-VIZ-008, UI-DS-VIZ-009, UI-DS-BUILD-029
    test('draws quiet charts: horizontal 1 px --viz-grid gridlines, muted caption tabular ticks, a zero baseline, no fill, filter or shadow', async ({ page }) => {
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const gridRgb = await tokenRgb(page, '--viz-grid');
      const mutedRgb = await tokenRgb(page, '--text-muted');
      const baselineRgb = await tokenRgb(page, '--border-control');

      const charts = await section.locator('.recharts-surface').evaluateAll((surfaces) =>
        surfaces.map((svg) => {
          const style = (el) => getComputedStyle(el);
          const hLines = [...svg.querySelectorAll('.recharts-cartesian-grid-horizontal line')].map((l) => ({ stroke: style(l).stroke, width: style(l).strokeWidth }));
          const vLines = svg.querySelectorAll('.recharts-cartesian-grid-vertical line').length;
          const gridFills = [...svg.querySelectorAll('.recharts-cartesian-grid rect, .recharts-cartesian-grid-bg')].map((r) => style(r).fill).filter((f) => f && f !== 'none' && f !== 'rgba(0, 0, 0, 0)');
          const ticks = [...svg.querySelectorAll('.recharts-cartesian-axis-tick-value')].map((t) => {
            const r = t.getBoundingClientRect();
            return { text: t.textContent.trim(), fill: style(t).fill, size: style(t).fontSize, numeric: style(t).fontVariantNumeric, y: (r.top + r.bottom) / 2, yAxis: Boolean(t.closest('.recharts-yAxis')) };
          });
          const lines = [...svg.querySelectorAll('line')].map((l) => {
            const r = l.getBoundingClientRect();
            return { y: (r.top + r.bottom) / 2, flat: r.height <= 1.5, wide: r.width > 20, stroke: style(l).stroke, width: style(l).strokeWidth };
          });
          const decorated = [svg, ...svg.querySelectorAll('*')].filter((el) => style(el).filter !== 'none' || (style(el).boxShadow && style(el).boxShadow !== 'none')).length;
          const svgBox = style(svg);
          return { hLines, vLines, gridFills, ticks, lines, decorated, border: svgBox.borderTopStyle, background: svgBox.backgroundColor };
        }),
      );
      expect(charts.length, 'Recharts charts in the section').toBeGreaterThanOrEqual(1);
      expect(charts.some((c) => c.hLines.length > 0), 'at least one chart with gridlines').toBe(true);
      expect(charts.some((c) => c.ticks.length > 0), 'at least one chart with axis ticks').toBe(true);

      for (const chart of charts) {
        expect(chart.vLines, 'no vertical gridlines').toBe(0);
        for (const line of chart.hLines) {
          expect(line.stroke).toBe(gridRgb);
          expect(line.width).toBe('1px');
        }
        expect(chart.gridFills, 'no plot background fill').toEqual([]);
        expect(chart.decorated, 'no filter and no shadow').toBe(0);
        expect(['none', 'hidden']).toContain(chart.border);
        expect(['rgba(0, 0, 0, 0)', 'transparent']).toContain(chart.background);
        for (const tick of chart.ticks) {
          expect(tick.fill, `tick ${tick.text}`).toBe(mutedRgb);
          expect(tick.size, `tick ${tick.text}`).toBe('12px');
          expect(tick.numeric, `tick ${tick.text}`).toContain('tabular-nums');
        }
        // A value axis that includes zero carries a 1 px --border-control baseline at zero.
        const zero = chart.ticks.find((t) => t.yAxis && /^0(?:\.0+)?%?$/.test(t.text));
        if (zero) {
          const baseline = chart.lines.find((l) => l.flat && l.wide && Math.abs(l.y - zero.y) <= 1.5 && l.stroke === baselineRgb);
          expect(baseline, 'zero baseline in --border-control').toBeDefined();
          expect(baseline.width).toBe('1px');
        }
      }
    });

    // @spec UI-DS-DEV-015, UI-DS-CHART-017, UI-DS-CHART-018, UI-DS-CHART-019
    test('shows a Sparkline with a gap, a small-sample point and a marker, painted in the chart tokens', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const tokens = {
        muted: await tokenRgb(page, '--text-muted'),
        text: await tokenRgb(page, '--text'),
        surface: await tokenRgb(page, '--surface'),
        brand: await tokenRgb(page, '--brand'),
      };
      const sparks = await section.locator('svg[role="img"]').evaluateAll((svgs) =>
        svgs
          .filter((svg) => svg.querySelector('[data-slot^="sparkline-"]') && !svg.closest('[data-slot="metric-card"]'))
          .map((svg) => {
            const s = (slot) => [...svg.querySelectorAll(`[data-slot="${slot}"]`)].map((el) => {
              const cs = getComputedStyle(el);
              const r = el.getBoundingClientRect();
              return { stroke: cs.stroke, fill: cs.fill, width: cs.strokeWidth, height: r.height };
            });
            return {
              label: svg.getAttribute('aria-label'),
              height: svg.getBoundingClientRect().height,
              lines: s('sparkline-line'),
              dots: s('sparkline-dot'),
              small: s('sparkline-small-sample'),
              latest: s('sparkline-latest'),
              markers: s('sparkline-marker'),
            };
          }),
      );
      expect(sparks.length, 'Sparkline specimens').toBeGreaterThanOrEqual(1);
      expect(sparks.some((s) => s.lines.length >= 2 || s.dots.length >= 1), 'a Sparkline with a gap').toBe(true);
      expect(sparks.some((s) => s.small.length >= 1), 'a Sparkline with a small-sample point').toBe(true);
      expect(sparks.some((s) => s.markers.length >= 1), 'a Sparkline with a marker').toBe(true);
      for (const spark of sparks) {
        expect(spark.label, 'named by its label').toBeTruthy();
        for (const line of spark.lines) {
          expect(line.stroke).toBe(tokens.muted);
          expect(line.width).toBe('1.5px');
        }
        for (const dot of spark.small) {
          expect(dot.stroke).toBe(tokens.muted);
          expect(dot.fill).toBe(tokens.surface);
        }
        for (const dot of spark.latest) expect(dot.fill).toBe(tokens.text);
        for (const marker of spark.markers) {
          expect(marker.stroke).toBe(tokens.brand);
          expect(marker.width).toBe('1px');
          expect(marker.height, 'marker across the full height').toBeGreaterThanOrEqual(spark.height - 1);
        }
      }
      expect(watch.consoleErrors).toEqual([]);
    });

    // @spec UI-DS-DEV-015, UI-DS-CHART-024, UI-DS-CHART-027, UI-DS-CHART-028
    test('shows a BulletGraph with a tick, with a suppressed tick and its reason, and with a null value, at its painted sizes', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const tokens = {
        grid: await tokenRgb(page, '--viz-grid'),
        band: await tokenRgb(page, '--viz-band'),
        cat1: await tokenRgb(page, '--viz-cat-1'),
        text: await tokenRgb(page, '--text'),
        muted: await tokenRgb(page, '--text-muted'),
      };
      const bullets = await section.locator('[data-slot="bullet-graph"]').evaluateAll((roots) =>
        roots
          .filter((root) => !root.closest('[data-slot="metric-card"]'))
          .map((root) => {
            const box = (el) => {
              const r = el.getBoundingClientRect();
              return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
            };
            const svg = root.querySelector('svg');
            const display = root.querySelector('[data-slot="bullet-display"]');
            const caption = root.querySelector('[data-slot="bullet-caption"]');
            const tick = root.querySelector('[data-slot="bullet-tick"]');
            const measure = root.querySelector('[data-slot="bullet-measure"]');
            const paint = (el) => {
              const cs = getComputedStyle(el);
              return el.tagName.toLowerCase() === 'line' ? cs.stroke : cs.fill;
            };
            return {
              svg: svg ? box(svg) : null,
              display: display ? { text: display.textContent.trim(), color: getComputedStyle(display).color, weight: getComputedStyle(display).fontWeight, numeric: getComputedStyle(display).fontVariantNumeric, box: box(display) } : null,
              caption: caption && caption.textContent.trim() ? { text: caption.textContent.trim(), color: getComputedStyle(caption).color, size: getComputedStyle(caption).fontSize } : null,
              bands: [...root.querySelectorAll('[data-slot="bullet-band"]')].map((b) => ({ box: box(b), fill: paint(b) })),
              measure: measure ? { box: box(measure), fill: paint(measure) } : null,
              tick: tick ? { box: box(tick), fill: paint(tick), strokeWidth: getComputedStyle(tick).strokeWidth, tag: tick.tagName.toLowerCase() } : null,
              labels: [...root.querySelectorAll('[data-slot="bullet-band-label"]')].map((l) => ({ box: box(l), clipped: l.scrollWidth > l.clientWidth + 1, text: l.textContent.trim() })),
            };
          }),
      );
      expect(bullets.length, 'BulletGraph specimens').toBeGreaterThanOrEqual(3);
      const withTick = bullets.filter((b) => b.tick && b.measure);
      const suppressed = bullets.filter((b) => !b.tick && b.caption);
      const nullValue = bullets.filter((b) => !b.measure);
      expect(withTick.length, 'a BulletGraph with a tick').toBeGreaterThanOrEqual(1);
      expect(suppressed.length, 'a BulletGraph with a suppressed tick and its reason').toBeGreaterThanOrEqual(1);
      expect(nullValue.length, 'a BulletGraph with a null value').toBeGreaterThanOrEqual(1);

      for (const b of bullets) {
        expect(b.svg, 'a graph').not.toBeNull();
        expect(b.svg.height, '16 px graph').toBeCloseTo(16, 0);
        expect(b.display.box.bottom, 'display above the graph').toBeLessThanOrEqual(b.svg.top + 0.5);
        expect(Number(b.display.weight), 'body-strong').toBe(500);
        expect(b.display.numeric).toContain('tabular-nums');
        b.bands.forEach((band, i) => {
          // A graded --viz-band ground, or one --viz-grid ground for a single unlabelled range.
          expect(band.fill, `band ${i}`).toBe(b.bands.length === 1 ? tokens.grid : tokens.band);
          expect(band.box.height, 'bands fill the height').toBeCloseTo(b.svg.height, 0);
        });
        for (const label of b.labels) expect(label.clipped, `"${label.text}" is never truncated`).toBe(false);
      }
      for (const b of withTick) {
        expect(b.measure.fill).toBe(tokens.cat1);
        expect(b.measure.box.height, '4 px measure').toBeCloseTo(4, 0);
        const middle = (b.measure.box.top + b.measure.box.bottom) / 2;
        expect(Math.abs(middle - (b.svg.top + b.svg.bottom) / 2), 'measure centred').toBeLessThanOrEqual(0.5);
        expect(Math.abs(b.measure.box.left - b.bands[0].box.left), 'measure starts at the scale start').toBeLessThanOrEqual(0.5);
        expect(b.tick.fill, 'tick in --text').toBe(tokens.text);
        const tickWidth = b.tick.tag === 'line' ? Number.parseFloat(b.tick.strokeWidth) : b.tick.box.width;
        expect(tickWidth, '2 px tick').toBeCloseTo(2, 0);
        expect(b.tick.box.height, 'tick across the full height').toBeCloseTo(b.svg.height, 0);
        expect(b.caption, 'tick label under the graph').not.toBeNull();
        expect(b.caption.size, 'caption size').toBe('12px');
      }
      for (const b of suppressed) expect(b.caption.color, 'reason in muted text').toBe(tokens.muted);
      for (const b of nullValue) expect(b.display.color, 'null display in muted text').toBe(tokens.muted);
      expect(watch.consoleErrors).toEqual([]);
    });

    // @spec UI-DS-CHART-026
    test('keeps each band label under its band, or moves a wider label to a caption line under the graph', async ({ page }) => {
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const graphs = await section.locator('[data-slot="bullet-graph"]').evaluateAll((roots) =>
        roots.map((root) => {
          const svg = root.querySelector('svg');
          const bands = [...root.querySelectorAll('[data-slot="bullet-band"]')].map((b) => b.getBoundingClientRect());
          const labels = [...root.querySelectorAll('[data-slot="bullet-band-label"]')].map((l) => {
            const r = l.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, width: r.width, clipped: l.scrollWidth > l.clientWidth + 1 };
          });
          return { bottom: svg ? svg.getBoundingClientRect().bottom : 0, bands: bands.map((b) => ({ left: b.left, right: b.right, width: b.width })), labels };
        }),
      );
      for (const g of graphs) {
        for (const label of g.labels) {
          expect(label.top, 'under the graph').toBeGreaterThanOrEqual(g.bottom - 0.5);
          expect(label.clipped, 'never truncated').toBe(false);
          const inBand = g.bands.some((b) => label.left >= b.left - 0.5 && label.right <= b.right + 0.5);
          const wider = g.bands.some((b) => label.width > b.width);
          expect(inBand || wider, 'inside its band, or moved to its own line when wider').toBe(true);
        }
      }
    });

    // @spec UI-DS-DEV-015, UI-DS-CHART-007, UI-DS-CHART-008
    test('shows a MetricCard with a sparkline and one with a bullet graph, each linking to the drill route', async ({ page }) => {
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      const section = await chartsSection(page);
      const cards = await section.locator('[data-slot="metric-card"]').evaluateAll((roots) =>
        roots.map((root) => {
          const link = root.tagName === 'A' ? root : root.querySelector('a[href]');
          return {
            href: link ? link.getAttribute('href') : null,
            sparkline: Boolean(root.querySelector('[data-slot^="sparkline-"]')),
            bullet: Boolean(root.querySelector('[data-slot="bullet-graph"]')),
          };
        }),
      );
      expect(cards.some((c) => c.sparkline && !c.bullet), 'a MetricCard with a sparkline').toBe(true);
      expect(cards.some((c) => c.bullet && !c.sparkline), 'a MetricCard with a bullet graph').toBe(true);
      for (const card of cards) {
        expect(card.sparkline && card.bullet, 'never both').toBe(false);
        expect(card.href).toMatch(/^#\/insights\/drill\?key=/);
      }
      expect(watch.consoleErrors).toEqual([]);
      expect(watch.apiRequests).toEqual([]);
    });
  });
}
