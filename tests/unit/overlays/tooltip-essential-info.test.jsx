// No essential information only in a tooltip (build slice 11, sub-slice 11b,
// area B8; UI-DS-OVERLAY-009):
//
//   - the KPI tile's comparison tooltip anchors to the comparison line and
//     opens below it, so it never covers the value it explains (slice-5
//     finding C24, decision G296), and the comparison sentence itself stays
//     on the tile;
//   - on a report page, every report fact (the version banner, the warnings,
//     the "Small sample" marker, the period in words) is visible text, and
//     every tooltip any control of the page opens carries only what the spec
//     allows a tooltip alone: the absolute form of a time already shown, an
//     unavailable control's reason, or text already on the page;
//   - in the export dialog, the confirmation and the failure with its request
//     ID are visible text, and its tooltips follow the same rule.
//
// The geometry of the comparison tooltip on a real layout
// (its box below the value's box) is checked in the browser by
// tests/e2e/every-screen-rules.spec.js.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-OVERLAY-009 and the design's Tooltip row (the trigger keeps its
//     own visible content; the tooltip only adds a description);
//   - docs/research/slice5/slice5-critique.md C24 ("anchor it to the delta
//     line and open it below") and decision G296 in
//     docs/research/slice11/decisions-11.md;
//   - docs/intent/reporting/reporting-specs.md RPT-RUN-013, RPT-VIEW-008,
//     RPT-VALUE-020, RPT-PERIOD-017 and RPT-EXPORT-009 (the facts that must
//     be on screen) and decisions G270 and G277.
//
// Module contracts: MetricTile({ figure, name, ... }) in
// src/insights/overview/MetricTile.jsx; the report page at `#/reports/:id`
// (src/insights/ReportPage.jsx, G277); ExportCsvButton({ kind, body,
// rowSetLabel }) in src/work/ExportCsv.jsx (G270).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and
// ID is fictional.
import '../helpers/primitives-part1.jsx';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { MetricTile } from '../../../src/insights/overview/MetricTile.jsx';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { UnsavedChangesProvider } from '../../../src/shell/unsavedChanges.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { ExportCsvButton } from '../../../src/work/ExportCsv.jsx';
import { reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { capabilitiesFor, exportResponse, fakeExportBoot, stubBlobUrls } from '../../helpers/ui/export-fixtures.js';
import {
  closeReportBoot,
  metricValueFixture,
  REPORT_DEFINITIONS_FIXTURE as D,
  reportBoot,
  reportResultFixture,
  reportRunBody,
  RUN_PATH,
} from '../../helpers/ui/report-fixtures.js';
import { authMeFor, openAttempt } from '../../helpers/ui/work-item-fixtures.js';
import { norm } from '../helpers/formatting.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const squash = (text) => norm(String(text ?? '')).replace(/\s+/g, ' ').trim();
const textOf = (el) => squash(el?.textContent);
const FOCUSABLE = 'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])';

/** The open tooltips' texts (Radix renders one role="tooltip" copy per open tooltip). */
function openTooltips() {
  return [...document.querySelectorAll('[role="tooltip"]')].map(textOf).filter(Boolean);
}

/**
 * Focus every focusable element inside `root`, one at a time, and record each
 * tooltip that opens with the element that opened it.
 */
async function sweepTooltips(root) {
  const found = [];
  for (const el of [...root.querySelectorAll(FOCUSABLE)]) {
    if (el.closest('[aria-hidden="true"]')) continue;
    await act(async () => {
      el.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (const text of openTooltips()) found.push({ el, text });
    await act(async () => {
      el.blur();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return found;
}

/** The supplementary details a tooltip may add to a reading its trigger shows (UI-DS-OVERLAY-009). */
const SUPPLEMENTARY = [
  /^Compared with .+, n = \d+\.?$/, // a KPI tile's comparison window and its n
  /^Deadline .+\.$/, // the absolute deadline behind an SLA chip's reading
  /^Durations are business hours\.$/, // a unit note
  /\((?:Ctrl|⌘) K\)$/, // a keyboard shortcut
];

/** An element's text without its visually hidden parts. */
function visibleTextOf(el) {
  const copy = el.cloneNode(true);
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return squash(copy.textContent);
}

/**
 * Whether a tooltip may carry `text` alone (UI-DS-OVERLAY-009): the trigger is
 * unavailable (its reason), the trigger shows a time whose absolute form the
 * tooltip gives, the text is already in `root`, or, while the trigger states
 * its own reading as visible text, each sentence of the tooltip is in `root`
 * (visually hidden text included) or a supplementary detail of that reading.
 */
function allowedAlone({ el, text }, root) {
  if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) return true;
  const time = el.matches('time') ? el : el.querySelector('time');
  if (time && squash(time.getAttribute('title')) === text) return true;
  if (textOf(root).includes(text)) return true;
  if (!visibleTextOf(el)) return false;
  const known = textOf(root).toLowerCase();
  return text
    .split(/(?<=\.)\s+/)
    .every((sentence) => known.includes(sentence.replace(/\.$/, '').toLowerCase()) || SUPPLEMENTARY.some((re) => re.test(sentence)));
}

// ---------------------------------------------------------------------------
// The KPI tile's comparison tooltip

describe('the comparison tooltip of a KPI tile', () => {
  const VALUE = '78.7 (n = 16)';
  const COMPARISON = 'down 2.1 points from the previous 30 days';
  const figure = {
    key: 'quality.avg_score',
    params: {},
    unit: 'score',
    value: 78.7,
    n: 16,
    display: VALUE,
    smallSample: false,
    comparison: { previousValue: 80.8, delta: -2.1, previousN: 14, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null, timezone: 'America/New_York' },
    basis: { fromDate: '2026-09-09', toDate: '2026-10-08', periodBasis: 'encounter_date' },
    asOfIso: '2026-10-08T16:00:00.000Z',
  };

  /** A layout box for jsdom, which has none: `top` px down a 768 px viewport. */
  const box = (top, height) => () => ({ x: 100, y: top, top, left: 100, right: 300, bottom: top + height, width: 200, height, toJSON() {} });

  // jsdom gives <html> no client size, which the tooltip's collision check reads as the viewport; give it the
  // 1024 x 768 viewport the boxes below sit in, so "room below" means what it means in a browser.
  const html = document.documentElement;
  beforeEach(() => {
    Object.defineProperty(html, 'clientWidth', { configurable: true, value: 1024 });
    Object.defineProperty(html, 'clientHeight', { configurable: true, value: 768 });
  });
  afterEach(() => {
    delete html.clientWidth;
    delete html.clientHeight;
  });

  // @spec UI-DS-OVERLAY-009
  it('anchors to the comparison line, below the value, and opens below it so it never covers the value', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <HashRouterProvider>
        <TooltipProvider delayDuration={0}>
          <MetricTile figure={figure} name="Average score" />
        </TooltipProvider>
      </HashRouterProvider>,
    );
    const value = within(container).getByText(VALUE);
    const comparison = within(container).getByText(COMPARISON);
    // The comparison sentence is on the tile itself, not only in the tooltip.
    expect(textOf(container)).toContain(COMPARISON);
    // The value sits above the comparison line, as on screen; give both a layout box mid-viewport.
    value.getBoundingClientRect = box(300, 32);
    comparison.getBoundingClientRect = box(340, 16);

    await user.hover(comparison);
    const tip = await screen.findByRole('tooltip', {}, FIND);
    expect(textOf(tip)).toMatch(/^Compared with /);

    // The tooltip describes the comparison line, never the value.
    const trigger = container.querySelector(`[aria-describedby="${tip.id}"]`);
    expect(trigger, 'the tooltip trigger').not.toBeNull();
    expect(trigger.contains(comparison) || trigger === comparison).toBe(true);
    expect(trigger.contains(value)).toBe(false);
    expect(value.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING, 'the trigger comes after the value').toBeTruthy();

    // It opens below its trigger, on the side away from the value.
    const content = tip.closest('[data-side]');
    expect(content, 'the positioned tooltip content').not.toBeNull();
    await waitFor(() => expect(content.getAttribute('data-side')).toBe('bottom'));
  });
});

// ---------------------------------------------------------------------------
// Overview tiles and compact SLA chips

describe('the tooltips of an Overview tile row and a compact SLA chip', () => {
  const tileFigure = (key, display, value) => ({
    key,
    params: {},
    unit: 'score',
    value,
    n: 16,
    display,
    smallSample: false,
    comparison: { previousValue: value + 2, delta: -2, previousN: 14, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null, timezone: 'America/New_York' },
    basis: { fromDate: '2026-09-09', toDate: '2026-10-08', periodBasis: 'encounter_date' },
    asOfIso: '2026-10-08T16:00:00.000Z',
  });
  // Overdue past its follow-up and with no owner, so the compact chip folds the clause and "Unassigned" into its tooltip.
  const attempt = {
    ...openAttempt({
      n: 3,
      stageType: 'qa_lead_review',
      startedAtIso: '2026-10-05T13:00:00.000Z',
      dueSoonAtIso: '2026-10-06T13:00:00.000Z',
      deadlineIso: '2026-10-06T15:00:00.000Z',
      followUpAtIso: '2026-10-07T15:00:00.000Z',
      allowanceBusinessHours: 9,
      stampedAtIso: '2026-10-08T14:00:00.000Z',
    }),
    missingOwnerReason: 'user_inactive',
  };

  // @spec UI-DS-OVERLAY-009
  it('lets each tooltip add only a supplementary detail to the reading its trigger shows', async () => {
    const { container } = render(
      <HashRouterProvider>
        <TooltipProvider delayDuration={0}>
          <div>
            <MetricTile figure={tileFigure('quality.avg_score', '78.7 (n = 16)', 78.7)} name="Average score" />
            <MetricTile figure={tileFigure('quality.avg_score', '81.0 (n = 16)', 81)} name="Average score, Harbor" />
            <SlaChip attempt={attempt} now="2026-10-08T14:00:00.000Z" compact />
          </div>
        </TooltipProvider>
      </HashRouterProvider>,
    );
    const tooltips = await sweepTooltips(container);
    expect(tooltips.some((t) => /^Compared with /.test(t.text)), 'the comparison tooltip').toBe(true);
    expect(tooltips.some((t) => /Durations are business hours\.$/.test(t.text)), 'the chip tooltip').toBe(true);
    const alone = tooltips.filter((t) => !allowedAlone(t, container)).map((t) => t.text);
    expect(alone, 'tooltip text that is neither on the page nor a supplementary detail').toEqual([]);
    // The chip's folded parts stay in its accessible text.
    const chip = container.querySelector('[data-slot="sla-chip"]');
    expect(textOf(chip)).toMatch(/Unassigned/);
  });
});

// ---------------------------------------------------------------------------
// Report facts

describe('the facts of a report run', () => {
  afterEach(() => {
    closeReportBoot();
  });

  const WARNINGS = ['metric_redefined', 'programs_outside_scope'];
  // An archived definition, with warnings and a small-sample cell.
  const result = reportResultFixture({
    chartType: 'table',
    definitionId: D.archived.id,
    publishedVersion: 1,
    isLatestPublishedVersion: true,
    definitionStatus: 'archived',
    warnings: WARNINGS,
    rows: [
      { groupKey: 'HARBOR', groupLabel: 'Harbor', metrics: [metricValueFixture({ value: 3, smallSample: true })] },
      { groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [metricValueFixture({ value: 14 })] },
    ],
  });

  // @spec UI-DS-OVERLAY-009
  it.each(['qa_lead', 'administrator'])('for %s, shows the version banner, warnings, small-sample marker and period as page text, and no tooltip carries anything else alone', async (role) => {
    await reportBoot({ role, hash: `#/reports/${D.archived.id}`, responses: { [`POST ${RUN_PATH}`]: reply(200, reportRunBody(result)) } });
    const main = document.getElementById('main-content');
    await waitFor(() => expect(textOf(main)).toContain('Haven'), FIND);

    const text = textOf(main);
    expect(text).toMatch(/Version 1 of 1 \(archived\)\. Figures are computed from current data/);
    for (const warning of result.warnings) expect(text).toContain(warning.message);
    expect(text).toContain('Small sample');
    expect(text).toContain('Sep 9 to Oct 8, 2026 (Eastern Time)');

    const tooltips = await sweepTooltips(main);
    const alone = tooltips.filter((t) => !allowedAlone(t, main)).map((t) => t.text);
    expect(alone, 'tooltip text found nowhere else on the page').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Export facts

describe('the facts of an export', () => {
  let blobs;
  beforeEach(() => {
    blobs = stubBlobUrls();
  });
  afterEach(() => {
    blobs.restore();
  });

  function renderExport(responses) {
    const account = authMeFor('program_director').data.user;
    const boot = fakeExportBoot({ responses, userId: account.id });
    render(
      <SessionProvider user={account} capabilities={capabilitiesFor('program_director')} boot={boot} state="ready">
        <UnsavedChangesProvider>
          <HashRouterProvider>
            <TooltipProvider delayDuration={0}>
              <ExportCsvButton kind="evaluations" body={{ kind: 'ids', ids: Array.from({ length: 50 }, (_, i) => `EV-${1001 + i}`) }} rowSetLabel="50 selected" />
            </TooltipProvider>
          </HashRouterProvider>
        </UnsavedChangesProvider>
      </SessionProvider>,
    );
    return userEvent.setup();
  }

  async function exportOnce(user) {
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    const dialog = await waitFor(() => {
      const open = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')][0];
      expect(open, 'the export dialog is open').toBeDefined();
      return open;
    }, FIND);
    const send = within(dialog)
      .getAllByRole('button')
      .find((b) => /^\s*(Export|Download)\b/i.test(b.textContent ?? ''));
    expect(send, 'the dialog has a send button').toBeDefined();
    await user.click(send);
    return dialog;
  }

  // @spec UI-DS-OVERLAY-009
  it('states the exported and unavailable counts as dialog text, and no tooltip carries anything else alone', async () => {
    const user = renderExport([reply(200, exportResponse({ rowCount: 48, excluded: { not_available: 2 } }))]);
    const dialog = await exportOnce(user);
    await within(dialog).findByText(/Exported 48 rows\./, {}, FIND);
    expect(textOf(dialog)).toContain('Exported 48 rows. 2 selected evaluations were not available.');

    const tooltips = await sweepTooltips(dialog);
    const alone = tooltips.filter((t) => !allowedAlone(t, dialog)).map((t) => t.text);
    expect(alone, 'tooltip text found nowhere else in the dialog').toEqual([]);
  });

  // @spec UI-DS-OVERLAY-009
  it('shows an export failure and its request ID as dialog text, not in a tooltip', async () => {
    const message = 'More than 50,000 rows match. Narrow the filters and export again.';
    const user = renderExport([replyError(422, 'EXPORT_TOO_LARGE', message, { limit: 50000, requestId: 'req-export-too-large' })]);
    const dialog = await exportOnce(user);
    await waitFor(() => expect(textOf(dialog)).toContain(message), FIND);
    expect(textOf(dialog)).toContain('req-export-too-large');

    const tooltips = await sweepTooltips(dialog);
    expect(tooltips.filter((t) => !allowedAlone(t, dialog)).map((t) => t.text)).toEqual([]);
  });
});
