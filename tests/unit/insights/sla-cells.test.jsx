// App-level tests for the SLA cells of the report tables (build slice 7,
// sub-slice 7c, area C3; decision G167, the reporting half of slice-4
// finding C14): the SLA cell of evaluation drill rows on the drill page
// (src/insights/DrillPage.jsx) and the Live state cell of the SLA compliance
// table (src/insights/SlaCompliancePage.jsx) render `SlaChip` compact with
// `now` set to the figure's `asOfIso`, so each row reads the state it was
// counted in, not a live countdown; the drill page keeps its "Data issue"
// text for the `no_open_attempt` and `multiple_open_attempts` buckets; the
// compliance Outcome column keeps its `OUTCOME_LABELS` words.
//
// Staged under tests/_pending/slice7/unit/insights/; the 7c pre-flight moves
// it to tests/unit/insights/ (decision G173), so the imports below are
// relative to that final place.
//
// Expected behavior comes from decision G167 of
// docs/research/slice7/decisions-7.md (option a: `src/domain/metrics/rows.js`
// adds `sla`, the attempt view of the open attempt or null, to evaluation
// drill rows; the drill SLA cell and the compliance Live state cell render
// `SlaChip` compact with `now` set to the figure's `asOfIso`; the Data issue
// buckets keep their text; the Outcome column keeps `OUTCOME_LABELS`), the
// design-system Status Encodings (`SlaChip` compact: one line, the follow-up
// clause moved to the tooltip and visually hidden text, UI-DS-SLA-021) and
// docs/intent/reporting/reporting-design.md (Drill rows; SLA Compliance
// Reporting; "Evaluation instant": drill rows are pinned to the figure's
// `asOfIso`).
//
// Spec IDs: G167's new RPT-DRILL and RPT-COMPLY specs are added to
// reporting-specs.md by the 7c pre-flight; until their IDs exist these tests
// cite RPT-DRILL-013 (the evaluation row's SLA live state) and UI-DS-SLA-021
// (the compact chip in a table cell), and the pre-flight adds the new IDs to
// their annotations.
//
// The expected chip of a cell is the chip itself: `SlaChip` rendered alone
// with the same attempt, `now` and `compact`, read through its
// `data-slot="sla-chip"` root, as tests/unit/evaluation/EvaluationPage.test.jsx
// does. Every open fixture reads differently at the figure's `asOfIso`
// (AS_OF_ISO, 10:00 EDT) and at the App's clock (START_ISO, 12:00 EDT), so a
// cell that used the clock fails.
//
// DOM contract: a table's columns are found by their `thead th` text ("SLA"
// on the drill page, "Live state" and "Outcome" on the compliance view); a
// row is the `tbody tr` holding its evaluation ID.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import '../helpers/primitives-part1.jsx';
import { act, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeDrillTarget } from '../../../src/domain/metrics.js';
import { attemptLiveState, effectiveBreach, slaAttemptOutcome } from '../../../src/domain/sla.js';
import { LIVE_STATE_BUCKET_LABELS, OUTCOME_LABELS, STAGE_LABELS } from '../../../src/ui/labels.js';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, useBootClock, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  authMeFor,
  bootstrapWithDirectory,
  CALENDARS,
  DIRECTORY_USERS,
  MY_WORK_PATH,
  myWorkBody,
  openAttempt,
  START_ISO,
  STORE_EPOCH,
  textOf,
  ulidId,
  userAttemptOwner,
} from '../../helpers/ui/work-item-fixtures.js';

const DRILL_PATH = '/api/reports/queries/drilldown';
const COMPLIANCE_PATH = '/api/reports/queries/slaAttempts';
const FIGURE_FP = 'c0ffee00c0ffee00';
/** The figure's instant: Thursday 2026-10-08 10:00 EDT, two hours before the App's clock (START_ISO). */
const AS_OF_ISO = '2026-10-08T14:00:00.000Z';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph once.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// The expected chip

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The text of `SlaChip` rendered alone (sr-only text included), or null when it renders no chip. */
function chipText(attempt, now, { compact = true } = {}) {
  const { container, unmount } = render(
    <TooltipProvider delayDuration={0}>
      <SlaChip attempt={attempt} now={now} compact={compact} />
    </TooltipProvider>,
  );
  const chip = container.querySelector('[data-slot="sla-chip"]');
  const text = chip ? squash(chip.textContent) : null;
  unmount();
  return text;
}

/** A chip's visible text: its text without the visually hidden parts. */
function visibleText(chip) {
  const copy = chip.cloneNode(true);
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return squash(copy.textContent);
}

// ---------------------------------------------------------------------------
// Drill rows: open-attempt views (SLA's attemptView shape)

/** Due Soon at AS_OF_ISO (deadline 11:00 EDT), overdue at START_ISO. */
const DUE_SOON_VIEW = openAttempt({
  n: 1,
  stageType: 'qa_lead_review',
  startedAtIso: '2026-10-07T13:00:00.000Z',
  dueSoonAtIso: '2026-10-08T13:30:00.000Z',
  deadlineIso: '2026-10-08T15:00:00.000Z',
  followUpAtIso: '2026-10-09T15:00:00.000Z',
  allowanceBusinessHours: 9,
  stampedAtIso: AS_OF_ISO,
});

/** Overdue with the Program Director escalation at AS_OF_ISO (QA Lead stage, so the compact chip folds the clause). */
const FOLLOW_UP_VIEW = openAttempt({
  n: 2,
  stageType: 'qa_lead_review',
  startedAtIso: '2026-10-05T13:00:00.000Z',
  dueSoonAtIso: '2026-10-06T13:00:00.000Z',
  deadlineIso: '2026-10-06T15:00:00.000Z',
  followUpAtIso: '2026-10-07T15:00:00.000Z',
  allowanceBusinessHours: 9,
  currentOwner: userAttemptOwner(DIRECTORY_USERS.qaLeadTwo, 2),
  stampedAtIso: AS_OF_ISO,
});

function evaluationDrillRow(id, { slaLiveState, sla }) {
  return {
    rowType: 'evaluation',
    id,
    version: 3,
    evaluationId: id,
    countedVersionNumber: null,
    countedVersionId: null,
    programCode: 'HAVEN',
    careNavigatorId: ulidId('CN', 1),
    careNavigatorName: 'Test CN One',
    careNavigatorRecordedAs: null,
    qasUserId: userId(1),
    qasName: 'Test QAS',
    encounterDate: '2026-10-01',
    score: 88.5,
    scoreClassification: 'meets_standard',
    flags: [],
    status: 'submitted',
    slaLiveState,
    sla,
    mrnMasked: '*****4321',
  };
}

const DRILL_ROWS = Object.freeze([
  evaluationDrillRow('EV-1801', { slaLiveState: 'due_soon', sla: DUE_SOON_VIEW }),
  evaluationDrillRow('EV-1802', { slaLiveState: 'overdue_follow_up', sla: FOLLOW_UP_VIEW }),
  evaluationDrillRow('EV-1803', { slaLiveState: 'no_open_attempt', sla: null }),
  evaluationDrillRow('EV-1804', { slaLiveState: 'multiple_open_attempts', sla: null }),
]);

const DRILL_TARGET = Object.freeze({ key: 'queue.awaiting_review', params: {}, part: 'population', asOfIso: AS_OF_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP });

// ---------------------------------------------------------------------------
// Compliance rows: stored attempts

function storedAttempt({ n, stageType, calendar = CALENDARS.ET, startedAtIso, dueSoonAtIso, deadlineIso, followUpAtIso, owner, closedAtIso = null, outcome = null }) {
  const id = ulidId('ATT', n);
  return {
    id,
    programCode: 'HAVEN',
    stageType,
    attemptNumber: 1,
    startedAtIso,
    startBasis: stageType === 'qas_submission' ? 'first_save' : 'transition',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: stageType.startsWith('qa_lead') ? 'high' : null,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    calendarSnapshot: calendar,
    slaConfigRevisionSnapshot: 3,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 8 },
    ownershipHistory: [
      {
        id: ulidId('OWN', n),
        ownerKind: 'user',
        ownerUserId: owner.id,
        ownerRole: owner.role,
        ownerNameSnapshot: owner.name,
        assignedAtIso: startedAtIso,
        releasedAtIso: closedAtIso,
        reason: null,
        assignedByUserId: null,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ],
    closedAtIso,
    closureKind: closedAtIso ? 'completed' : null,
    closureReason: closedAtIso ? 'submitted' : null,
    closedByUserId: closedAtIso ? owner.id : null,
    outcome,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: closedAtIso ? 'not_required' : null,
    continuesAttemptId: null,
    chainRootAttemptId: id,
  };
}

const STORED = Object.freeze({
  dueSoon: storedAttempt({
    n: 11,
    stageType: 'qa_lead_review',
    startedAtIso: DUE_SOON_VIEW.startedAtIso,
    dueSoonAtIso: DUE_SOON_VIEW.dueSoonAtIso,
    deadlineIso: DUE_SOON_VIEW.deadlineIso,
    followUpAtIso: DUE_SOON_VIEW.followUpAtIso,
    owner: DIRECTORY_USERS.qaLead,
  }),
  followUp: storedAttempt({
    n: 12,
    stageType: 'ops_coaching',
    calendar: CALENDARS.CT,
    startedAtIso: '2026-10-05T14:00:00.000Z',
    dueSoonAtIso: '2026-10-06T14:00:00.000Z',
    deadlineIso: '2026-10-06T16:00:00.000Z',
    followUpAtIso: '2026-10-07T16:00:00.000Z',
    owner: DIRECTORY_USERS.opsPersonnel,
  }),
  met: storedAttempt({
    n: 13,
    stageType: 'qas_submission',
    startedAtIso: '2026-10-06T13:00:00.000Z',
    dueSoonAtIso: '2026-10-06T17:30:00.000Z',
    deadlineIso: '2026-10-07T13:00:00.000Z',
    followUpAtIso: '2026-10-08T13:00:00.000Z',
    owner: DIRECTORY_USERS.qas,
    closedAtIso: '2026-10-06T16:00:00.000Z',
    outcome: 'compliant',
  }),
});

function complianceRow(evaluationId, attempt) {
  return {
    attemptId: attempt.id,
    evaluationId,
    outcome: slaAttemptOutcome(attempt, AS_OF_ISO),
    liveState: attemptLiveState(attempt, AS_OF_ISO),
    breach: effectiveBreach(attempt, [attempt]) ?? null,
    attempt,
  };
}

const COMPLIANCE_ROWS = Object.freeze([
  complianceRow('EV-1811', STORED.dueSoon),
  complianceRow('EV-1812', STORED.followUp),
  complianceRow('EV-1813', STORED.met),
]);

function complianceData() {
  return {
    asOfIso: AS_OF_ISO,
    period: { ...PERIOD },
    stageTypes: Object.keys(STAGE_LABELS),
    headline: [],
    outcomes: [],
    charts: {},
    rows: [...COMPLIANCE_ROWS],
  };
}

// ---------------------------------------------------------------------------
// The App (the harness of DrillPage.test.jsx and SlaCompliancePage.test.jsx)

let current = null;

async function openApp({ role, hash }) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', DRILL_PATH, reply(200, { data: [...DRILL_ROWS], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: DRILL_ROWS.length, nextCursor: null, changedSinceFigure: false } }));
  fake.on('POST', COMPLIANCE_PATH, () => {
    const data = complianceData();
    return reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null, total: data.rows.length, nextCursor: null } });
  });
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live, view: null };
  const view = await renderApp({ fake, hash });
  current.view = view;
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }
  return { view, fake };
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

function closeApp() {
  current?.view?.unmount();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

afterEach(() => {
  closeApp();
  resetBrowserState();
});

// ---------------------------------------------------------------------------
// Reading tables

const main = () => document.getElementById('main-content');

function tableRowFor(evaluationId) {
  const found = [...(main()?.querySelectorAll('tbody tr') ?? [])].filter((tr) => (tr.textContent ?? '').includes(evaluationId));
  expect(found, `the row of ${evaluationId}`).toHaveLength(1);
  return found[0];
}

/** The cell of `tr` under the column headed `header`. */
function cellUnder(tr, header) {
  const table = tr.closest('table');
  const headers = [...table.querySelectorAll('thead th')].map((th) => textOf(th).toLowerCase());
  const index = headers.indexOf(header.toLowerCase());
  expect(index, `the "${header}" column`).toBeGreaterThanOrEqual(0);
  return tr.children[index];
}

function onlyChipIn(cell, what) {
  const chips = cell.querySelectorAll('[data-slot="sla-chip"]');
  expect(chips, `${what}: one SlaChip in the cell`).toHaveLength(1);
  return chips[0];
}

// ---------------------------------------------------------------------------

describe('fixtures', () => {
  it('read differently at the figure instant and at the App clock, so a cell on the clock is caught', () => {
    expect(attemptLiveState(DUE_SOON_VIEW, AS_OF_ISO)).toBe('due_soon');
    expect(attemptLiveState(DUE_SOON_VIEW, START_ISO)).toBe('overdue');
    expect(attemptLiveState(FOLLOW_UP_VIEW, AS_OF_ISO)).toBe('overdue_follow_up');
    expect(chipText(FOLLOW_UP_VIEW, AS_OF_ISO)).not.toBe(chipText(FOLLOW_UP_VIEW, START_ISO));
    expect(COMPLIANCE_ROWS.map((row) => row.liveState)).toEqual(['due_soon', 'overdue_follow_up', 'closed']);
    expect(chipText(STORED.dueSoon, AS_OF_ISO)).not.toBe(chipText(STORED.dueSoon, START_ISO));
    expect(chipText(STORED.followUp, AS_OF_ISO)).not.toBe(chipText(STORED.followUp, START_ISO));
  });
});

describe('drill page: the SLA cell of evaluation rows', () => {
  // @spec RPT-DRILL-013, UI-DS-SLA-021, RPT-DRILL-036
  it("renders the row's open attempt as a compact SlaChip at the figure's asOfIso, for the QA Lead and the Program Director", async () => {
    for (const role of ['qa_lead', 'program_director']) {
      await openApp({ role, hash: `#/insights/drill?${encodeDrillTarget(DRILL_TARGET)}` });
      for (const [id, view] of [
        ['EV-1801', DUE_SOON_VIEW],
        ['EV-1802', FOLLOW_UP_VIEW],
      ]) {
        const chip = onlyChipIn(cellUnder(tableRowFor(id), 'SLA'), `${role} ${id}`);
        expect(squash(chip.textContent), `${role} ${id} at the figure instant`).toBe(chipText(view, AS_OF_ISO));
        expect(squash(chip.textContent), `${role} ${id} not at the App clock`).not.toBe(chipText(view, START_ISO));
      }
      closeApp();
    }
  });

  // @spec UI-DS-SLA-021, RPT-DRILL-036
  it('keeps the compact form in the drill cell: the escalation clause is visually hidden, not shown', async () => {
    await openApp({ role: 'qa_lead', hash: `#/insights/drill?${encodeDrillTarget(DRILL_TARGET)}` });
    const chip = onlyChipIn(cellUnder(tableRowFor('EV-1802'), 'SLA'), 'EV-1802');
    expect(visibleText(chip)).not.toMatch(/escalated/i);
    expect(textOf(chip.querySelector('.sr-only'))).toMatch(/escalated to Program Director/);
  });

  // @spec RPT-DRILL-013, RPT-DRILL-036
  it('keeps the "Data issue" text, with no chip, for the no_open_attempt and multiple_open_attempts buckets', async () => {
    await openApp({ role: 'qa_lead', hash: `#/insights/drill?${encodeDrillTarget(DRILL_TARGET)}` });
    for (const [id, bucket] of [
      ['EV-1803', 'no_open_attempt'],
      ['EV-1804', 'multiple_open_attempts'],
    ]) {
      const cell = cellUnder(tableRowFor(id), 'SLA');
      expect(cell.querySelector('[data-slot="sla-chip"]'), id).toBeNull();
      expect(textOf(cell), id).toBe(LIVE_STATE_BUCKET_LABELS[bucket]);
    }
  });
});

describe('SLA compliance: the Live state and Outcome cells', () => {
  // @spec UI-DS-SLA-021, RPT-COMPLY-015
  it("renders each attempt's Live state as a compact SlaChip at the figure's asOfIso", async () => {
    await openApp({ role: 'administrator', hash: '#/sla/compliance' });
    for (const row of COMPLIANCE_ROWS) {
      const chip = onlyChipIn(cellUnder(tableRowFor(row.evaluationId), 'Live state'), row.evaluationId);
      expect(squash(chip.textContent), `${row.evaluationId} at the figure instant`).toBe(chipText(row.attempt, AS_OF_ISO));
    }
    for (const id of ['EV-1811', 'EV-1812']) {
      const chip = onlyChipIn(cellUnder(tableRowFor(id), 'Live state'), id);
      const attempt = COMPLIANCE_ROWS.find((row) => row.evaluationId === id).attempt;
      expect(squash(chip.textContent), `${id} not at the App clock`).not.toBe(chipText(attempt, START_ISO));
    }
    // The Ops Coaching follow-up clause is folded out of the visible text.
    const followUp = onlyChipIn(cellUnder(tableRowFor('EV-1812'), 'Live state'), 'EV-1812');
    expect(visibleText(followUp)).not.toMatch(/follow-up sent/i);
    expect(textOf(followUp.querySelector('.sr-only'))).toMatch(/follow-up sent/);
  });

  // @spec UI-DS-SLA-021, RPT-COMPLY-015
  it("keeps the Outcome column on the outcome filter's own words, with no chip", async () => {
    await openApp({ role: 'qa_lead', hash: '#/sla/compliance' });
    for (const row of COMPLIANCE_ROWS) {
      const cell = cellUnder(tableRowFor(row.evaluationId), 'Outcome');
      expect(cell.querySelector('[data-slot="sla-chip"]'), row.evaluationId).toBeNull();
      expect(textOf(cell), row.evaluationId).toBe(OUTCOME_LABELS[row.outcome]);
    }
  });
});
