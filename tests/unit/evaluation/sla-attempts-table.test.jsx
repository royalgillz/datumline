// The Outcome cell of the evaluation page's SLA attempts table,
// `SlaSection` in src/evaluation/RecordColumn.jsx (build slice 7, sub-slice
// 7b, area B6; decision G164 in docs/research/slice7/decisions-7.md,
// slice-4 finding C14, page half).
//
// Expected behavior comes from UI-DS-SLA-013 (the evaluation page's stage
// stepper and SLA attempts table write closed-attempt durations through
// `formatBusinessDuration` with the "business" suffix; `SlaChip` writes its
// durations without it) as G164 applies it to the table: a closed attempt's
// Outcome cell reads the stepper's closed text with the suffix ("Met: 2h of
// 9h business", "Missed: {overrun} over (business hours)", "Withdrawn"), and an open
// attempt's Outcome cell is `SlaChip` compact. The stepper and chip halves
// of the spec are covered by tests/unit/evaluation/Stepper.test.jsx and
// tests/unit/status/SlaChip.test.jsx.
//
// Contract choices where no design fixes the detail:
//   - `SlaSection({ evaluation, bootstrap, now })` stays a named export, as
//     the scoring form's History disclosure imports it today.
//   - Each attempt is one `tbody tr`; its cells follow the header order
//     Stage, Attempt, Owner, Opened, Deadline, Completed, Outcome: seven
//     columns. Its breach documentation, the `[data-slot="attempt-breach"]`
//     block, sits in a row of its own directly under it: an empty cell under
//     the stage, then one cell spanning the six other columns whose header is
//     the Outcome column (UI-PAGE-RECORD-038; evaluation-page Decisions row
//     "SLA attempts table width").
//   - The open attempt's chip is the one `[data-slot="sla-chip"]` in its
//     Outcome cell, with the text of `<SlaChip compact>` for the same
//     attempt view and `now`.
//   - An Outcome cell's reading is its text outside any breach block, so a
//     missed attempt reads the overrun text alone and its category stays in
//     the breach row under it.
//
// Fixtures: America/New_York, EDT, the 09:00 to 18:00 Monday to Friday
// calendar and 9-hour allowances of sla-close-fixtures.js, the same instants
// as Stepper.test.jsx:
//   QAS scoring    Fri 2026-10-02 10:00 to 12:00 local: "Met: 2h of 9h business"
//                  (to 12:30 local: "Met: 2h 30m of 9h business")
//   QA Lead review Fri 12:00 to 15:00 local: "Met: 3h of 9h business"
//   missed review  deadline Mon 12:00, closed Mon 16:00 local: "Missed: 4h over (business hours)"
//   Ops coaching   open from Mon 10:00 local, deadline Tue 10:00; at Tue 14:00
//                  local it is 4h business overdue: the chip reads "Overdue: 4h over"
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/, so the imports below are relative to
// that place.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { attemptView } from '@/domain/sla.js';
import { SlaSection } from '@/evaluation/RecordColumn.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { SlaChip } from '@/ui/SlaChip.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { DIRECTORY, buildEvaluation, buildOpenAttempt, storedBreach } from '../../helpers/server/sla-close-fixtures.js';
import { norm } from '../helpers/formatting.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState } from '../helpers/shell.jsx';

const EVALUATION_ID = 'EV-1061';

const NOW = Object.freeze({
  // Tue 14:00 local: 4h business past the Ops coaching deadline, before its follow-up.
  overdue: '2026-10-06T18:00:00.000Z',
  // Fri 11:00 local: after every closed fixture.
  later: '2026-10-09T15:00:00.000Z',
});

const COLUMNS = ['Stage', 'Attempt', 'Owner', 'Opened', 'Deadline', 'Completed', 'Outcome'];

function closedFields(closedAtIso, closureReason, extra = {}) {
  return {
    closedAtIso,
    closureKind: 'completed',
    closureReason,
    closedByUserId: DIRECTORY[0].id,
    outcome: 'compliant',
    breachDocumentationStatus: 'not_required',
    ...extra,
  };
}

const QAS_TIMES = Object.freeze({
  startedAtIso: '2026-10-02T14:00:00.000Z',
  dueSoonAtIso: '2026-10-02T18:30:00.000Z',
  deadlineIso: '2026-10-05T14:00:00.000Z',
  followUpAtIso: '2026-10-06T14:00:00.000Z',
});

const REVIEW_TIMES = Object.freeze({
  startedAtIso: '2026-10-02T16:00:00.000Z',
  dueSoonAtIso: '2026-10-02T20:30:00.000Z',
  deadlineIso: '2026-10-05T16:00:00.000Z',
  followUpAtIso: '2026-10-06T16:00:00.000Z',
});

const qasMet = (closedAtIso = '2026-10-02T16:00:00.000Z') =>
  buildOpenAttempt({
    n: 1,
    stageType: 'qas_submission',
    ...QAS_TIMES,
    ...closedFields(closedAtIso, 'submitted'),
  });
const qasWithdrawn = () =>
  buildOpenAttempt({
    n: 1,
    stageType: 'qas_submission',
    ...QAS_TIMES,
    ...closedFields('2026-10-02T15:00:00.000Z', 'draft_deleted', {
      closureKind: 'withdrawn',
      outcome: 'not_applicable',
    }),
  });
const reviewMet = () =>
  buildOpenAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    ...REVIEW_TIMES,
    ...closedFields('2026-10-02T19:00:00.000Z', 'assigned_to_operations'),
  });
const reviewMissed = () =>
  buildOpenAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    ...REVIEW_TIMES,
    ...closedFields('2026-10-05T20:00:00.000Z', 'closed_not_escalated', {
      outcome: 'noncompliant',
      breachedAtIso: REVIEW_TIMES.deadlineIso,
      breach: storedBreach({ documentedAtIso: '2026-10-05T20:00:00.000Z' }),
      breachDocumentationStatus: 'documented',
    }),
  });
const opsOpen = () => buildOpenAttempt({ n: 3, stageType: 'ops_coaching' });

/** The page projection of a record: the stored fields plus `activeAttempt` at `now`. */
function projection({ status, attempts, closure = null }, now) {
  const evaluation = buildEvaluation({ status, attempts, closure });
  const openOne = attempts.find((a) => a.closedAtIso === null) ?? null;
  return {
    ...evaluation,
    id: EVALUATION_ID,
    activeAttempt: openOne ? attemptView(openOne, now, DIRECTORY) : null,
  };
}

const BOOTSTRAP = Object.freeze({ users: DIRECTORY });

function renderTable(evaluation, now) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/evaluations/${evaluation.id}`);
  return render(
    <HashRouterProvider>
      <TooltipProvider delayDuration={0}>
        <SlaSection evaluation={evaluation} bootstrap={BOOTSTRAP} now={now} />
      </TooltipProvider>
    </HashRouterProvider>,
  );
}

const textOf = (el) =>
  norm(el.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** An Outcome cell's reading: its text outside the breach documentation block (UI-PAGE-RECORD-038). */
function readingOf(cell) {
  const copy = cell.cloneNode(true);
  for (const breach of copy.querySelectorAll('[data-slot="attempt-breach"]')) breach.remove();
  return textOf(copy);
}

/** The Outcome cell of each attempt row, keyed by the attempt's id (rows follow `slaAttempts`). */
function outcomeCells(container, attempts) {
  const table = within(container).getByRole('table');
  const headers = [...table.querySelectorAll('thead th')].map(textOf);
  expect(headers.map((h) => h.toLowerCase())).toEqual(COLUMNS.map((c) => c.toLowerCase()));
  const outcomeIndex = headers.findIndex((h) => h.toLowerCase() === 'outcome');
  const rows = [...table.querySelectorAll('tbody tr')].filter((row) => row.querySelectorAll('td').length === COLUMNS.length);
  expect(rows).toHaveLength(attempts.length);
  return Object.fromEntries(attempts.map((a, i) => [a.id, rows[i].querySelectorAll('td')[outcomeIndex]]));
}

/** The breach row directly under an attempt row, or null (UI-PAGE-RECORD-038). */
function breachRowOf(outcomeCell) {
  const next = outcomeCell.closest('tr').nextElementSibling;
  return next && next.querySelector('[data-slot="attempt-breach"]') ? next : null;
}

beforeAll(() => {
  installResizeObserverStub();
});

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  cleanup();
});

describe('SLA attempts table: the Outcome cell', () => {
  // @spec UI-DS-SLA-013
  it('writes a closed attempt that met its deadline as "Met: {elapsed} of {allowance} business"', () => {
    const attempts = [qasMet('2026-10-02T16:30:00.000Z'), reviewMet(), opsOpen()];
    const { container } = renderTable(projection({ status: 'assigned_ops', attempts }, NOW.overdue), NOW.overdue);
    const cells = outcomeCells(container, attempts);
    expect(readingOf(cells[attempts[0].id])).toBe('Met: 2h 30m of 9h business');
    expect(readingOf(cells[attempts[1].id])).toBe('Met: 3h of 9h business');
  });

  // @spec UI-DS-SLA-013
  it('writes a closed attempt that missed its deadline as "Missed: {overrun} over (business hours)", the category staying in the breach row under it', () => {
    const attempts = [qasMet(), reviewMissed()];
    const evaluation = projection(
      {
        status: 'closed',
        attempts,
        closure: {
          id: 'HIS-01JA4M3Z8K00000000000000C1',
          kind: 'not_escalated',
          atIso: '2026-10-05T20:00:00.000Z',
          byUserId: DIRECTORY[0].id,
          comment: null,
        },
      },
      NOW.later,
    );
    const { container } = renderTable(evaluation, NOW.later);
    const cells = outcomeCells(container, attempts);
    expect(readingOf(cells[attempts[0].id])).toBe('Met: 2h of 9h business');
    expect(readingOf(cells[attempts[1].id])).toBe('Missed: 4h over (business hours)');
    expect(cells[attempts[1].id].querySelector('[data-slot="attempt-breach"]'), 'no breach block in the Outcome cell').toBeNull();
    expect(textOf(breachRowOf(cells[attempts[1].id]).querySelector('[data-slot="attempt-breach"]'))).toContain('Workload');
  });

  // EV-1132 on the seed: under the outcome, a 130 px Outcome column wrapped a category and an explanation to seven lines.
  // @spec UI-PAGE-RECORD-038
  it("lays a missed attempt's breach documentation in a row of its own under the attempt row, across the six columns after Stage, headed by Outcome", () => {
    const attempts = [qasMet(), reviewMissed()];
    const evaluation = projection(
      {
        status: 'closed',
        attempts,
        closure: {
          id: 'HIS-01JA4M3Z8K00000000000000C1',
          kind: 'not_escalated',
          atIso: '2026-10-05T20:00:00.000Z',
          byUserId: DIRECTORY[0].id,
          comment: null,
        },
      },
      NOW.later,
    );
    const { container } = renderTable(evaluation, NOW.later);
    const cells = outcomeCells(container, attempts);
    expect(breachRowOf(cells[attempts[0].id]), 'a met attempt has no breach row').toBeNull();
    const row = breachRowOf(cells[attempts[1].id]);
    expect(row, 'the breach row follows its attempt row').not.toBeNull();
    const tds = [...row.querySelectorAll('td')];
    expect(tds).toHaveLength(2);
    expect(textOf(tds[0]), 'the cell under the stage is empty').toBe('');
    expect(tds[1].colSpan).toBe(COLUMNS.length - 1);
    const outcomeHeader = [...container.querySelectorAll('thead th')].find((th) => textOf(th).toLowerCase() === 'outcome');
    expect(outcomeHeader.id).toBeTruthy();
    expect(tds[1].getAttribute('headers')).toBe(outcomeHeader.id);
    const breach = tds[1].querySelector('[data-slot="attempt-breach"]');
    expect(textOf(breach)).toContain('Breach category: Workload');
  });

  // @spec UI-DS-SLA-013
  it('writes a withdrawn attempt as "Withdrawn", with no duration', () => {
    const attempts = [qasWithdrawn()];
    const { container } = renderTable(projection({ status: 'draft', attempts }, NOW.later), NOW.later);
    const cells = outcomeCells(container, attempts);
    expect(readingOf(cells[attempts[0].id])).toBe('Withdrawn');
  });

  // @spec UI-DS-SLA-013
  it('shows no outcome badge in place of the closed text: the outcome words appear only as the closed text', () => {
    const attempts = [qasMet(), reviewMissed()];
    const { container } = renderTable(projection({ status: 'closed', attempts }, NOW.later), NOW.later);
    const cells = outcomeCells(container, attempts);
    for (const cell of Object.values(cells)) {
      expect(cell.querySelector('[data-slot="outcome-badge"]')).toBeNull();
      expect(readingOf(cell)).not.toMatch(/\b(Compliant|Noncompliant|Not applicable)\b/i);
    }
  });

  // @spec UI-DS-SLA-013
  it('shows an open attempt as SlaChip compact, its durations without the "business" suffix', () => {
    const attempts = [qasMet(), reviewMet(), opsOpen()];
    const evaluation = projection({ status: 'assigned_ops', attempts }, NOW.overdue);
    const { container } = renderTable(evaluation, NOW.overdue);
    const cell = outcomeCells(container, attempts)[attempts[2].id];
    const chips = cell.querySelectorAll('[data-slot="sla-chip"]');
    expect(chips).toHaveLength(1);
    expect(textOf(cell)).toContain('Overdue: 4h over');
    expect(textOf(cell)).not.toContain('business');

    // The same reading as the design system's compact chip for that attempt and instant.
    const reference = render(
      <TooltipProvider delayDuration={0}>
        <SlaChip attempt={evaluation.activeAttempt} now={NOW.overdue} compact />
      </TooltipProvider>,
    );
    const referenceChip = reference.container.querySelector('[data-slot="sla-chip"]');
    expect(textOf(chips[0])).toBe(textOf(referenceChip));
  });
});
