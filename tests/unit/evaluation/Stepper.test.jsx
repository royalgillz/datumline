// The evaluation page's stage stepper, src/evaluation/Stepper.jsx (sub-slice
// 3d, area D7): the ordered list of five steps, each state's rendering, the
// rework and coaching-return badges, the reopened note and "Earlier cycle"
// label, step buttons that open the SLA attempts section filtered to their
// attempt, times in each attempt's calendar timezone, the allowance meter on
// the current step only, and the danger notice that replaces the stepper on a
// data error.
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it
// unchanged to tests/unit/evaluation/, so the relative imports below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Stage
// Stepper: the state table, rule 5 on data errors, the ordered list and step
// buttons, Allowance meter; Deep-Link Parameters: focus and attempt), the
// UI-PAGE-STEP specs beside it, the design-system SlaChip meter variant (the
// data-slot hooks of tests/unit/status/SlaChip.test.jsx), the SLA design
// (allowanceUsage, attemptLiveState) and decision G14 in
// docs/research/slice3/decisions-3.md (the stepper writes "Met: {elapsed} of
// {allowance} business" through formatBusinessDuration with the suffix).
//
// Contract choices where the designs leave the detail open:
//   - Stepper({ evaluation, now }), a named export. `evaluation` is the
//     GET /api/evaluations/:id projection: the stored record fields
//     buildStageSteps reads (status, closure, deleted, slaAttempts,
//     administrativeReopenings) plus `id` and `activeAttempt` (SLA's
//     attemptView shape of the open attempt, or null). `now` is the
//     server-adjusted ISO instant the page computes (browser time plus
//     liveStatus.serverOffsetMs, decision G13); the stepper passes it to
//     SlaChip and allowanceUsage unchanged.
//   - The stepper's steps are the `li` children of its one `ol`, in the fixed
//     order QAS scoring, QA Lead review, Ops coaching, QA Lead verification,
//     Closed; each `li` holds its step label.
//   - Each step's marker carries data-slot="stage-step-marker" and
//     data-marker "check", "filled", "dashed" or "hollow"; the check marker
//     is also a lucide check icon (svg.lucide-check, svg.lucide-circle-check
//     or svg.lucide-circle-check-big).
//   - A step button navigates through the router to the same evaluation
//     route with the query focus=sla&attempt={attemptId}.
//   - The danger notice uses the status-danger tokens.
//
// Vitest project 'ui' (jsdom). Test data only: every ID is fictional.

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Stepper } from '@/evaluation/Stepper.jsx';
import { allowanceUsage, attemptLiveState, attemptView } from '@/domain/sla.js';
import { serverNowMs } from '@/data/status.js';
import { HashRouterProvider } from '@/shell/router.jsx';
import { parseLocation } from '@/shell/routes.js';
import { SlaChip } from '@/ui/SlaChip.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import {
  CALENDAR_SNAPSHOT,
  DIRECTORY,
  attemptIdOf,
  buildEvaluation,
  buildOpenAttempt,
  storedBreach,
} from '../../helpers/server/sla-close-fixtures.js';
import { norm } from '../helpers/formatting.js';
import { hasIcon, installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState } from '../helpers/shell.jsx';

// ---------------------------------------------------------------------------
// Fixtures
//
// America/New_York, EDT (UTC-4), the 09:00 to 18:00 Monday to Friday
// calendar of sla-close-fixtures.js, 9-hour allowances. Friday 2026-10-02:
//   QAS scoring   10:00 to 12:00 local (2h; deadline Mon 10:00): "Met: 2h of 9h business"
//   QA Lead review 12:00 to 15:00 local (3h; deadline Mon 12:00): "Met: 3h of 9h business"
// Monday 2026-10-05:
//   Ops coaching  the anchor attempt, open from 10:00 local (deadline Tue
//                 10:00, Due Soon Mon 14:30, follow-up Wed 10:00); closed at
//                 12:00 local (2h) on later records
//   Verification  12:00 to 15:00 local (3h; deadline Tue 12:00)
// The missed review closes Monday 16:00 local, 4 business hours after its
// Monday 12:00 deadline: "Missed: 4h over (business hours)", category Workload.

const EVALUATION_ID = 'EV-1061';

const NOW = Object.freeze({
  // Mon 11:40 local: the anchor attempt is on track.
  onTrack: '2026-10-05T15:40:00.000Z',
  // Tue 14:00 local: 4h business past the anchor deadline.
  overdue: '2026-10-06T18:00:00.000Z',
  // Wed 12:00 local: past the follow-up instant.
  followUp: '2026-10-07T16:00:00.000Z',
  // Fri 11:00 local: after every closed fixture.
  later: '2026-10-09T15:00:00.000Z',
});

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

const VERIFY_TIMES = Object.freeze({
  startedAtIso: '2026-10-05T16:00:00.000Z',
  dueSoonAtIso: '2026-10-05T20:30:00.000Z',
  deadlineIso: '2026-10-06T16:00:00.000Z',
  followUpAtIso: '2026-10-07T16:00:00.000Z',
});

const qasMet = (extra = {}) =>
  buildOpenAttempt({ n: 1, stageType: 'qas_submission', ...QAS_TIMES, ...closedFields('2026-10-02T16:00:00.000Z', 'submitted'), ...extra });
const reviewMet = (extra = {}) =>
  buildOpenAttempt({ n: 2, stageType: 'qa_lead_review', ...REVIEW_TIMES, ...closedFields('2026-10-02T19:00:00.000Z', 'assigned_to_operations'), ...extra });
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
const opsOpen = (extra = {}) => buildOpenAttempt({ n: 3, stageType: 'ops_coaching', ...extra });
const opsMet = () => opsOpen(closedFields('2026-10-05T16:00:00.000Z', 'coaching_submitted'));
const verifyOpen = (extra = {}) => buildOpenAttempt({ n: 4, stageType: 'qa_lead_verification', ...VERIFY_TIMES, ...extra });
const verifyMet = () => verifyOpen(closedFields('2026-10-05T19:00:00.000Z', 'coaching_accepted'));

function closure(kind, atIso) {
  return { id: 'HIS-01JA4M3Z8K00000000000000C1', kind, atIso, byUserId: DIRECTORY[0].id, comment: null };
}

function reopening(sequence, reopenedAtIso, openedAttemptId) {
  return {
    id: `HIS-01JA4M3Z8K00000000000000R${sequence}`,
    sequence,
    reason: 'Reopened to correct the review decision.',
    destination: 'qa_lead_review',
    actorUserId: DIRECTORY[0].id,
    reopenedAtIso,
    priorStatus: 'closed',
    priorClosure: closure('not_escalated', reopenedAtIso),
    withdrawnAttemptId: null,
    openedAttemptId,
    createdVersionNumber: sequence + 1,
    withdrawnOpsUserId: null,
  };
}

/** The page projection of a record: the stored fields plus `activeAttempt` at `now`. */
function projection({ status, attempts, closure: closed = null, administrativeReopenings = [], deleted = false }, now) {
  const evaluation = buildEvaluation({ status, attempts, closure: closed, administrativeReopenings, deleted });
  const openOne = attempts.find((a) => a.closedAtIso === null) ?? null;
  return { ...evaluation, id: EVALUATION_ID, activeAttempt: openOne ? attemptView(openOne, now, DIRECTORY) : null };
}

const withOperations = (now, opsExtra = {}) => projection({ status: 'assigned_ops', attempts: [qasMet(), reviewMet(), opsOpen(opsExtra)] }, now);
const closedAccepted = () =>
  projection({ status: 'closed', attempts: [qasMet(), reviewMet(), opsMet(), verifyMet()], closure: closure('coaching_accepted', '2026-10-05T19:00:00.000Z') }, NOW.later);
const closedNotEscalated = () =>
  projection({ status: 'closed', attempts: [qasMet(), reviewMissed()], closure: closure('not_escalated', '2026-10-05T20:00:00.000Z') }, NOW.later);

const LABELS = ['QAS scoring', 'QA Lead Review', 'Ops Coaching', 'QA Lead Verification', 'Closed'];

// ---------------------------------------------------------------------------
// Helpers

function renderStepper(evaluation, now, { siblings = false } = {}) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/evaluations/${evaluation.id}`);
  return render(
    <HashRouterProvider>
      <TooltipProvider delayDuration={0}>
        <Stepper evaluation={evaluation} now={now} />
        {siblings ? <section data-testid="record-column">Record column</section> : null}
      </TooltipProvider>
    </HashRouterProvider>,
  );
}

function collapse(text) {
  return norm(text ?? '').replace(/\s+/g, ' ').trim();
}

function listOf(container) {
  const lists = container.querySelectorAll('ol');
  expect(lists, 'the stepper renders one ordered list').toHaveLength(1);
  return lists[0];
}

function stepsOf(container) {
  return [...listOf(container).children].filter((el) => el.tagName === 'LI');
}

function markerOf(li) {
  return li.querySelector('[data-slot="stage-step-marker"]')?.getAttribute('data-marker') ?? null;
}

function hasCheckIcon(li) {
  return hasIcon(li, 'check') || hasIcon(li, 'circle-check') || hasIcon(li, 'circle-check-big');
}

function textOf(el) {
  return collapse(el.textContent);
}

function chipOf(li) {
  return li.querySelector('[data-slot="sla-chip"]');
}

function meterOf(el) {
  return el.querySelector('[data-slot="sla-meter"]');
}

/** The chip's visible text: everything except the meter and visually hidden text. */
function visibleChipText(chip) {
  const clone = chip.cloneNode(true);
  for (const el of clone.querySelectorAll('.sr-only, [data-slot="sla-meter"], [aria-hidden="true"]')) el.remove();
  return collapse(clone.textContent);
}

/** A percentage or scale value of an inline style, as a fraction of the track. */
function inlineFraction(el, property) {
  const style = el.getAttribute('style') ?? '';
  const percent = style.match(new RegExp(`${property}\\s*:\\s*(?:calc\\(\\s*)?(-?[\\d.]+)%`));
  if (percent) return Number(percent[1]) / 100;
  const scale = style.match(/scaleX\(\s*(-?[\d.]+)\s*\)/);
  if (property === 'width' && scale) return Number(scale[1]);
  throw new Error(`no inline ${property} fraction in style "${style}"`);
}

/** Every time-zone abbreviation in a text. */
function zonesIn(text) {
  return [...collapse(text).matchAll(/\b(EDT|EST|CDT|CST|MDT|MST|PDT|PST|UTC|GMT)\b/g)].map((m) => m[1]);
}

/** The text a step shows, its title attributes and, for a chip, its hover tooltip. */
async function timeTextOf(li) {
  const parts = [li.textContent, ...[...li.querySelectorAll('[title]')].map((el) => el.getAttribute('title'))];
  const chip = chipOf(li);
  if (chip && !chip.hasAttribute('title') && !chip.querySelector('[title]')) {
    await userEvent.setup().hover(chip);
    parts.push((await screen.findByRole('tooltip')).textContent);
  }
  return collapse(parts.join(' '));
}

beforeAll(() => {
  installResizeObserverStub();
});

let errorSpy;
beforeEach(() => {
  resetBrowserState();
  errorSpy = vi.spyOn(console, 'error');
});

afterEach(() => {
  errorSpy.mockRestore();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Structure

describe('Stepper: structure', () => {
  // @spec UI-PAGE-STEP-044, UI-PAGE-STEP-004
  it('renders the stage stepper as an ordered list of the five steps in the fixed order', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);
    expect(items).toHaveLength(5);
    items.forEach((li, i) => expect(textOf(li)).toContain(LABELS[i]));
    expect(within(listOf(container)).getAllByRole('listitem')).toHaveLength(5);
  });

  // @spec UI-PAGE-STEP-045
  it('renders each complete or current step with an attempt as a button, and no other step', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);
    // QAS scoring and review complete, Ops coaching current: buttons.
    for (const i of [0, 1, 2]) {
      const button = within(items[i]).getByRole('button');
      expect(collapse(button.textContent + ' ' + (button.getAttribute('aria-label') ?? ''))).toContain(LABELS[i]);
    }
    // Verification and Closed are upcoming: no button.
    for (const i of [3, 4]) expect(within(items[i]).queryByRole('button'), LABELS[i]).toBeNull();
  });

  // @spec UI-PAGE-STEP-045
  it('renders no button on not started, skipped or Closed steps', () => {
    const draft = renderStepper(projection({ status: 'draft', attempts: [] }, NOW.onTrack), NOW.onTrack);
    expect(within(listOf(draft.container)).queryAllByRole('button')).toHaveLength(0);
    draft.unmount();
    const { container } = renderStepper(closedNotEscalated(), NOW.later);
    const items = stepsOf(container);
    for (const i of [2, 3, 4]) expect(within(items[i]).queryByRole('button'), LABELS[i]).toBeNull();
  });

  // @spec UI-PAGE-STEP-046
  it('opens the SLA attempts section filtered to the step\'s attempt when a step button is activated', async () => {
    const user = userEvent.setup();
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);

    await user.click(within(items[1]).getByRole('button'));
    let location = parseLocation(window.location.hash);
    expect(location.path).toBe(`#/evaluations/${EVALUATION_ID}`);
    expect(location.query.focus).toBe('sla');
    expect(location.query.attempt).toBe(attemptIdOf(2));

    await user.click(within(stepsOf(container)[2]).getByRole('button'));
    location = parseLocation(window.location.hash);
    expect(location.query.focus).toBe('sla');
    expect(location.query.attempt).toBe(attemptIdOf(3));
  });

  // @spec UI-PAGE-STEP-046
  it('opens the attempt from the keyboard as well', async () => {
    const user = userEvent.setup();
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    within(stepsOf(container)[0]).getByRole('button').focus();
    await user.keyboard('{Enter}');
    const location = parseLocation(window.location.hash);
    expect(location.query.focus).toBe('sla');
    expect(location.query.attempt).toBe(attemptIdOf(1));
  });
});

// ---------------------------------------------------------------------------
// States

describe('Stepper: step states', () => {
  // @spec UI-PAGE-STEP-025, UI-DS-SLA-013
  it('renders a complete step that met its deadline with a check icon and "Met: {elapsed} of {allowance} business"', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    const [qas, review] = stepsOf(container);
    expect(hasCheckIcon(qas)).toBe(true);
    expect(markerOf(qas)).toBe('check');
    expect(textOf(qas)).toContain('Met: 2h of 9h business');
    expect(hasCheckIcon(review)).toBe(true);
    expect(textOf(review)).toContain('Met: 3h of 9h business');
  });

  // @spec UI-PAGE-RECORD-043
  it('lets a Met reading wrap only between its phrases and a Missed reading between its words, the overrun kept whole', () => {
    const unbroken = (step) => [...step.querySelectorAll('span.whitespace-nowrap')].map((el) => norm(el.textContent));
    const met = stepsOf(renderStepper(withOperations(NOW.onTrack), NOW.onTrack).container)[0];
    expect(unbroken(met)).toEqual(expect.arrayContaining(['Met: 2h', 'of 9h business']));
    // No unbroken run crosses the phrase boundary, and none splits a phrase.
    expect(unbroken(met).some((t) => /2h of/.test(t))).toBe(false);
    const missed = stepsOf(renderStepper(closedNotEscalated(), NOW.later).container)[1];
    expect(unbroken(missed)).toEqual(['4h']);
    expect(textOf(missed)).toMatch(/Missed: 4h over \(business hours\)/);
  });

  // @spec UI-PAGE-STEP-026, UI-DS-SLA-013
  it('renders a complete step that missed its deadline with a check icon, "Missed: {overrun} over (business hours)" and the breach category', () => {
    const { container } = renderStepper(closedNotEscalated(), NOW.later);
    const review = stepsOf(container)[1];
    expect(hasCheckIcon(review)).toBe(true);
    expect(textOf(review)).toMatch(/Missed: 4h over \(business hours\)/);
    expect(textOf(review)).toContain('Workload');
    expect(textOf(review)).not.toMatch(/\bMet:/);
  });

  // Slice-6 finding C24: the bare category beside the missed reading read as part of the outcome.
  // @spec UI-PAGE-RECORD-041
  it('leads the breach category of a missed complete step with "Breach category:"', () => {
    const { container } = renderStepper(closedNotEscalated(), NOW.later);
    const review = stepsOf(container)[1];
    expect(textOf(review)).toMatch(/Missed: 4h over\b/);
    expect(textOf(review)).toMatch(/Breach category: Workload\b/);
    const leaf = [...review.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Workload');
    expect(leaf, 'the category label is its own element').toBeTruthy();
  });

  // @spec UI-PAGE-STEP-028
  it('renders the current step with a filled ring, aria-current="step" and an SlaChip countdown', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    const ops = stepsOf(container)[2];
    expect(markerOf(ops)).toBe('filled');
    const marked = listOf(container).querySelectorAll('[aria-current="step"]');
    expect(marked).toHaveLength(1);
    expect(ops === marked[0] || ops.contains(marked[0])).toBe(true);
    const chip = chipOf(ops);
    expect(chip, 'the current step\'s SlaChip').not.toBeNull();
    expect(visibleChipText(chip)).toMatch(/^On track: .+ left$/);
  });

  // @spec UI-PAGE-STEP-030
  it('renders a not started step with a dashed ring and "SLA not started"', () => {
    const { container } = renderStepper(projection({ status: 'draft', attempts: [] }, NOW.onTrack), NOW.onTrack);
    const qas = stepsOf(container)[0];
    expect(markerOf(qas)).toBe('dashed');
    expect(textOf(qas)).toContain('SLA not started');
  });

  // @spec UI-PAGE-STEP-032
  it('renders a withdrawn step with a dashed ring and "Draft deleted"', () => {
    const withdrawn = buildOpenAttempt({
      n: 1,
      stageType: 'qas_submission',
      ...QAS_TIMES,
      ...closedFields('2026-10-02T16:00:00.000Z', 'draft_deleted', { closureKind: 'withdrawn', outcome: 'not_applicable' }),
    });
    const deleted = { atIso: '2026-10-02T16:00:00.000Z', byUserId: DIRECTORY[0].id, reason: 'Deleted by the assigned QAS.' };
    const { container } = renderStepper(projection({ status: 'draft', attempts: [withdrawn], deleted }, NOW.later), NOW.later);
    const qas = stepsOf(container)[0];
    expect(markerOf(qas)).toBe('dashed');
    expect(textOf(qas)).toContain('Draft deleted');
  });

  // @spec UI-PAGE-STEP-034
  it('renders each upcoming step with a hollow ring and "Upcoming"', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    for (const li of stepsOf(container).slice(3)) {
      expect(markerOf(li)).toBe('hollow');
      expect(textOf(li)).toContain('Upcoming');
      expect(chipOf(li)).toBeNull();
    }
  });

  // @spec UI-PAGE-STEP-036
  it('renders the skipped coaching and verification steps of a record closed not escalated with a dashed ring and "Not needed"', () => {
    const { container } = renderStepper(closedNotEscalated(), NOW.later);
    for (const li of stepsOf(container).slice(2, 4)) {
      expect(markerOf(li)).toBe('dashed');
      expect(textOf(li)).toContain('Not needed');
      expect(textOf(li)).not.toContain('Upcoming');
    }
  });

  // @spec UI-PAGE-STEP-037, UI-PAGE-STEP-009
  it('renders the Closed step of a closed record with a check icon and "Closed {date} ({closure kind})"', () => {
    const accepted = renderStepper(closedAccepted(), NOW.later);
    const acceptedClosed = stepsOf(accepted.container)[4];
    expect(hasCheckIcon(acceptedClosed)).toBe(true);
    expect(textOf(acceptedClosed)).toMatch(/Closed Oct 5(, 2026)? \(Coaching accepted\)/);
    accepted.unmount();

    const notEscalated = renderStepper(closedNotEscalated(), NOW.later);
    const notEscalatedClosed = stepsOf(notEscalated.container)[4];
    expect(hasCheckIcon(notEscalatedClosed)).toBe(true);
    expect(textOf(notEscalatedClosed)).toMatch(/Closed Oct 5(, 2026)? \(Not escalated\)/);
  });
});

// ---------------------------------------------------------------------------
// Badges, reopenings and earlier cycles

describe('Stepper: badges and cycles', () => {
  // @spec UI-PAGE-STEP-010
  it('shows "Rework x{n}" on the QAS scoring step when the cycle has rework rounds', () => {
    const attempts = [
      qasMet(),
      reviewMet({ closureReason: 'returned_for_rework' }),
      buildOpenAttempt({ n: 5, stageType: 'qas_rework', startedAtIso: '2026-10-02T19:00:00.000Z', ...closedFields('2026-10-02T20:00:00.000Z', 'resubmitted') }),
      buildOpenAttempt({ n: 6, stageType: 'qa_lead_review', startedAtIso: '2026-10-02T20:00:00.000Z', ...closedFields('2026-10-02T21:00:00.000Z', 'returned_for_rework') }),
      buildOpenAttempt({ n: 7, stageType: 'qas_rework' }),
    ];
    const { container } = renderStepper(projection({ status: 'returned', attempts }, NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);
    expect(textOf(items[0])).toContain('Rework x2');
    for (const li of items.slice(1)) expect(textOf(li)).not.toMatch(/Rework x/);
  });

  // @spec UI-PAGE-STEP-010
  it('shows no rework badge without rework rounds', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    expect(textOf(listOf(container))).not.toMatch(/Rework x/);
  });

  // @spec UI-PAGE-STEP-011
  it('shows "Returned x{n}" on the Ops coaching step when the cycle has coaching returns', () => {
    const attempts = [
      qasMet(),
      reviewMet(),
      opsMet(),
      verifyOpen(closedFields('2026-10-05T19:00:00.000Z', 'coaching_returned')),
      buildOpenAttempt({ n: 9, stageType: 'ops_coaching', startedAtIso: '2026-10-05T19:00:00.000Z' }),
    ];
    const { container } = renderStepper(projection({ status: 'assigned_ops', attempts }, NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);
    expect(textOf(items[2])).toContain('Returned x1');
    for (const i of [0, 1, 3, 4]) expect(textOf(items[i])).not.toMatch(/Returned x/);
  });

  /** Closed at review twice and reopened to QA Lead review twice; the second reopening's review is open. */
  function reopenedTwice(now) {
    const first = '2026-10-05T14:00:00.000Z';
    const second = '2026-10-05T15:00:00.000Z';
    const attempts = [
      qasMet(),
      reviewMet({ closureReason: 'closed_not_escalated' }),
      buildOpenAttempt({ n: 20, stageType: 'qa_lead_review', startedAtIso: first, ...closedFields('2026-10-05T14:30:00.000Z', 'closed_not_escalated') }),
      buildOpenAttempt({ n: 21, stageType: 'qa_lead_review', startedAtIso: second }),
    ];
    return projection(
      { status: 'submitted', attempts, administrativeReopenings: [reopening(1, first, attemptIdOf(20)), reopening(2, second, attemptIdOf(21))] },
      now,
    );
  }

  // @spec UI-PAGE-STEP-015
  it('says "Reopened {n} times. Earlier cycles are listed under SLA attempts." on a reopened record', () => {
    const { container } = renderStepper(reopenedTwice(NOW.onTrack), NOW.onTrack);
    expect(textOf(container)).toContain('Reopened 2 times. Earlier cycles are listed under SLA attempts.');
    // Earlier cycles are not drawn as steps.
    expect(stepsOf(container)).toHaveLength(5);
  });

  // @spec UI-PAGE-STEP-015
  it('says "Reopened once." on a record reopened one time', () => {
    const at = '2026-10-05T14:00:00.000Z';
    const attempts = [qasMet(), reviewMet({ closureReason: 'closed_not_escalated' }), buildOpenAttempt({ n: 20, stageType: 'qa_lead_review', startedAtIso: at })];
    const record = projection({ status: 'submitted', attempts, administrativeReopenings: [reopening(1, at, attemptIdOf(20))] }, NOW.onTrack);
    const { container } = renderStepper(record, NOW.onTrack);
    expect(textOf(container)).toContain('Reopened once. Earlier cycles are listed under SLA attempts.');
    expect(textOf(container)).not.toContain('Reopened 1 times');
  });

  // @spec UI-PAGE-STEP-015
  it('shows no reopened note on a record never reopened', () => {
    const { container } = renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    expect(textOf(container)).not.toMatch(/Reopened \d+ time/);
  });

  // @spec UI-PAGE-STEP-018
  it('labels a step bound to an earlier cycle "Earlier cycle", and no other step', () => {
    const { container } = renderStepper(reopenedTwice(NOW.onTrack), NOW.onTrack);
    const items = stepsOf(container);
    expect(textOf(items[0])).toContain('Earlier cycle');
    for (const li of items.slice(1)) expect(textOf(li)).not.toContain('Earlier cycle');
    // The earlier-cycle step is still a button to its attempt.
    expect(within(items[0]).getByRole('button')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Times

describe('Stepper: times', () => {
  // @spec UI-PAGE-STEP-047, EVAL-ACTIONS-014
  it('renders each step\'s times in the timezone of that step\'s attempt calendarSnapshot', async () => {
    const chicago = { ...CALENDAR_SNAPSHOT, timezone: 'America/Chicago' };
    const losAngeles = { ...CALENDAR_SNAPSHOT, timezone: 'America/Los_Angeles' };
    const evaluation = projection(
      {
        status: 'assigned_ops',
        attempts: [qasMet({ calendarSnapshot: chicago }), reviewMet(), opsOpen({ calendarSnapshot: losAngeles })],
      },
      NOW.onTrack,
    );
    const { container } = renderStepper(evaluation, NOW.onTrack);
    const items = stepsOf(container);

    // The current step's deadline (Tue 2026-10-06T14:00Z) reads 7:00 AM PDT.
    const current = await timeTextOf(items[2]);
    expect(current).toMatch(/7:00\s?AM PDT/);
    expect(zonesIn(current).every((z) => z === 'PDT')).toBe(true);

    // A complete step shows a duration and no time of day, so it names no zone.
    expect(zonesIn(await timeTextOf(items[0]))).toEqual([]);
    expect(zonesIn(await timeTextOf(items[1]))).toEqual([]);
  });

  // @spec UI-PAGE-STEP-047
  it('dates the Closed step in the timezone of the latest attempt by startedAtIso', () => {
    // 20:00Z on Oct 5 is Oct 5 in New York and Oct 6 in Auckland.
    const auckland = { ...CALENDAR_SNAPSHOT, timezone: 'Pacific/Auckland' };
    const latest = verifyOpen({ ...closedFields('2026-10-05T19:00:00.000Z', 'coaching_accepted'), calendarSnapshot: auckland });
    const attempts = [qasMet(), reviewMet(), opsMet(), latest];
    expect(attempts.every((a) => a === latest || Date.parse(a.startedAtIso) < Date.parse(latest.startedAtIso)), 'the verification attempt starts last').toBe(true);
    const evaluation = projection({ status: 'closed', attempts, closure: closure('coaching_accepted', '2026-10-05T20:00:00.000Z') }, NOW.later);
    const { container } = renderStepper(evaluation, NOW.later);
    expect(textOf(stepsOf(container)[4])).toMatch(/Closed Oct 6(, 2026)? \(Coaching accepted\)/);
  });
});

// ---------------------------------------------------------------------------
// Allowance meter

describe('Stepper: allowance meter', () => {
  const STATES = [
    { now: NOW.onTrack, liveState: 'on_track', danger: false },
    { now: NOW.overdue, liveState: 'overdue', danger: true },
    { now: NOW.followUp, liveState: 'overdue_follow_up', danger: true },
  ];

  for (const c of STATES) {
    // @spec UI-PAGE-STEP-049, UI-DS-SLA-022
    it(`draws the current step's SlaChip in the meter variant from allowanceUsage at ${c.liveState}, the text staying the primary reading`, () => {
      const evaluation = withOperations(c.now);
      expect(attemptLiveState(evaluation.slaAttempts[2], c.now)).toBe(c.liveState);
      const { container } = renderStepper(evaluation, c.now);
      const ops = stepsOf(container)[2];
      const chip = chipOf(ops);
      const meter = meterOf(chip);
      expect(meter, 'the allowance meter').not.toBeNull();

      const usage = allowanceUsage(evaluation.activeAttempt, c.now);
      const fill = meter.querySelector('[data-slot="sla-meter-fill"]');
      expect(inlineFraction(fill, 'width')).toBeCloseTo(Math.min(usage.usedFraction, 1), 2);
      const tick = meter.querySelector('[data-slot="sla-meter-tick"]');
      expect(inlineFraction(tick, 'left')).toBeCloseTo(Math.min(Math.max(usage.dueSoonFraction, 0), 1), 3);

      // The danger colour exactly while overdue or overdue with follow-up.
      if (c.danger) expect(fill.outerHTML).toContain('status-danger-fg');
      else expect(fill.outerHTML).not.toContain('status-danger-fg');

      // The chip text equals the text variant's: the primary reading.
      const reference = render(
        <TooltipProvider delayDuration={0}>
          <SlaChip attempt={evaluation.activeAttempt} now={c.now} variant="text" />
        </TooltipProvider>,
      );
      const referenceChip = reference.container.querySelector('[data-slot="sla-chip"]');
      expect(visibleChipText(chip)).not.toBe('');
      // The meter chip leaves the follow-up clause out of its visible text, as compact does (design-system,
      // Allowance meter; UI-DS-SLA-022); every other state reads exactly as the text variant.
      const textReading = visibleChipText(referenceChip);
      const clause = /, (follow-up sent|escalated to Program Director)$/;
      if (c.liveState === 'overdue_follow_up') {
        expect(textReading).toMatch(clause);
        expect(visibleChipText(chip)).toBe(textReading.replace(clause, ''));
      } else {
        expect(visibleChipText(chip)).toBe(textReading);
      }
      reference.unmount();
    });
  }

  // @spec UI-PAGE-STEP-049
  it('reads the meter at the server-adjusted now: browser time plus liveStatus.serverOffsetMs', () => {
    // The browser clock says Monday 11:40 local (on track); the server is a
    // day and a quarter ahead (overdue). The page passes the server time.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW.onTrack));
    const serverOffsetMs = Date.parse(NOW.overdue) - Date.parse(NOW.onTrack);
    const now = new Date(serverNowMs({ serverOffsetMs })).toISOString();
    expect(now).toBe(NOW.overdue);
    const evaluation = withOperations(now);
    const { container } = renderStepper(evaluation, now);
    const fill = meterOf(chipOf(stepsOf(container)[2])).querySelector('[data-slot="sla-meter-fill"]');
    expect(fill.outerHTML).toContain('status-danger-fg');
    expect(inlineFraction(fill, 'width')).toBe(1);
  });

  // @spec UI-PAGE-STEP-050
  it('draws the meter only on the current step: one meter in the stepper', () => {
    for (const status of ['assigned_ops', 'coaching_delivered']) {
      const attempts = status === 'assigned_ops' ? [qasMet(), reviewMet(), opsOpen()] : [qasMet(), reviewMet(), opsMet(), verifyOpen()];
      const evaluation = projection({ status, attempts }, NOW.onTrack);
      const { container, unmount } = renderStepper(evaluation, NOW.onTrack);
      const meters = listOf(container).querySelectorAll('[data-slot="sla-meter"]');
      expect(meters, status).toHaveLength(1);
      const current = stepsOf(container).find((li) => li.matches('[aria-current="step"]') || li.querySelector('[aria-current="step"]'));
      expect(current.contains(meters[0]), status).toBe(true);
      unmount();
    }
  });

  // @spec UI-PAGE-STEP-050
  it('draws no meter when no step is current: a closed record and a draft not started', () => {
    for (const [evaluation, now] of [
      [closedAccepted(), NOW.later],
      [projection({ status: 'draft', attempts: [] }, NOW.onTrack), NOW.onTrack],
    ]) {
      const { container, unmount } = renderStepper(evaluation, now);
      expect(container.querySelectorAll('[data-slot="sla-meter"]')).toHaveLength(0);
      unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// Data errors

describe('Stepper: data errors', () => {
  const NOTICE = `Stage timing for ${EVALUATION_ID} is inconsistent. Report it to an Administrator.`;

  function twoOpen() {
    return projection({ status: 'submitted', attempts: [qasMet(), buildOpenAttempt({ n: 2, stageType: 'qa_lead_review' }), opsOpen()] }, NOW.onTrack);
  }

  // @spec UI-PAGE-STEP-041
  it('replaces the stepper with the danger notice naming the open attempts\' IDs', () => {
    errorSpy.mockImplementation(() => {});
    const { container } = renderStepper(twoOpen(), NOW.onTrack);
    expect(container.querySelector('ol')).toBeNull();
    const text = textOf(container);
    expect(text).toContain(NOTICE);
    expect(text).toContain(attemptIdOf(2));
    expect(text).toContain(attemptIdOf(3));
    expect(container.innerHTML).toMatch(/status-danger/);
  });

  // @spec UI-PAGE-STEP-041
  it('shows the notice for a missing attempt and a missing closure too', () => {
    errorSpy.mockImplementation(() => {});
    const missingAttempt = projection({ status: 'assigned_ops', attempts: [qasMet(), reviewMet()] }, NOW.later);
    const missingClosure = projection({ status: 'closed', attempts: [qasMet(), reviewMet({ closureReason: 'closed_not_escalated' })], closure: null }, NOW.later);
    for (const evaluation of [missingAttempt, missingClosure]) {
      const { container, unmount } = renderStepper(evaluation, NOW.later);
      expect(container.querySelector('ol')).toBeNull();
      expect(textOf(container)).toContain(NOTICE);
      unmount();
    }
  });

  // @spec UI-PAGE-STEP-042
  it('records the error with console.error', () => {
    errorSpy.mockImplementation(() => {});
    renderStepper(twoOpen(), NOW.onTrack);
    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls.map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')).join('\n');
    expect(logged).toMatch(/multiple_open_attempts/);
  });

  // @spec UI-PAGE-STEP-042
  it('logs nothing for a consistent record', () => {
    renderStepper(withOperations(NOW.onTrack), NOW.onTrack);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-PAGE-STEP-043
  it('replaces only the stepper: the content beside it renders as it would without the error', () => {
    errorSpy.mockImplementation(() => {});
    const healthy = renderStepper(withOperations(NOW.onTrack), NOW.onTrack, { siblings: true });
    const expected = healthy.getByTestId('record-column').outerHTML;
    healthy.unmount();
    const broken = renderStepper(twoOpen(), NOW.onTrack, { siblings: true });
    expect(broken.getByTestId('record-column').outerHTML).toBe(expected);
    expect(textOf(broken.container)).toContain(NOTICE);
  });
});
