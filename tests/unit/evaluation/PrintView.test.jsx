// App-level tests for the evaluation print view, src/evaluation/PrintView.jsx
// registered as `evaluation.print` in PAGE_COMPONENTS (sub-slice 10b, area
// B11): the view renders without navigation, top bar or banners; reads one
// record through the client data layer with the expected-user header and
// renders everything from that one response, for the current record; shows
// the eight parts in order (header, score block, rubric results table,
// narrative, administrator reopenings and corrections, SLA summary table,
// timeline oldest first, footer); the footer names the printing time, the
// reader and the MRN policy line; Print calls window.print(); nothing opens
// an API resource by browser navigation or saves a Blob.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Print
// View; Record Column for the wording the print view shares: counting state,
// return reason codes "beside its target", "Whole evaluation"), the
// identity-access design (Expected-user header; Patient Identifier Display
// Policy: the evaluation page and the print view get the full `mrn` plus
// `mrnMasked` where the projection includes content), the design-system
// design (formatDateTime, formatMrn, formatScore, the display timezone rule)
// and decisions G236, G244, G248, G249 and G250 of
// docs/research/slice10/decisions-10.md.
//
// DOM contract the tests rely on (contract choices where the design leaves
// the detail open):
//   - the view renders inside main#main-content (AppShell renders a route
//     with `chrome: false` as main alone);
//   - each of the eight parts of UI-PAGE-PRINT-010 is one element with a
//     `data-print-section` attribute: `header`, `score`, `rubric-results`,
//     `narrative` (overall comment, review decisions and instructions, rework
//     rounds, coaching attempts, closure), `administration` (reopenings and
//     corrections), `sla`, `timeline` and `footer`;
//   - the rubric results and the SLA summary are each a `table`: one
//     `tbody tr` per snapshot rubric; one `tr[data-print-attempt]` per
//     attempt, a cycle header `tr[data-print-cycle]` per cycle once the
//     record has been reopened, and a `tr[data-print-breach]` under each
//     attempt with breach documentation (Print View: "one row per attempt,
//     with cycle header and breach rows");
//   - the timeline is a table with one body row per entry, oldest first,
//     its two cells the time then the event (UI-PAGE-PRINT-030);
//   - the view's Print control is the button named "Print"; the way back is
//     the link "Back to {ID}" (G250), hidden from print output (CSS, checked
//     in tests/e2e/print-view.spec.js);
//   - the Groundline mark is an `img`, `svg` or role `img` element in the
//     header, with the product name as visible text or accessible name.
//
// The App is the black box (tests/helpers/ui/evaluation-projections.js
// openEvaluationPage at `#/evaluations/{id}/print`), fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT). Bootstrap's `settings.organization.name`
// is BOOTSTRAP_ORGANIZATION.name ("CARE NETWORK Pilot"), the held branding of a
// signed-in session; the fixture evaluation's `content.timezone` and the
// organization timezone are both America/New_York.
//
// Print CSS (hidden chrome, black on white, rows and headings kept together,
// page numbers in page margin boxes) needs a real browser:
// tests/e2e/print-view.spec.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { PrintView } from '../../../src/evaluation/PrintView.jsx';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { PRODUCT_NAME } from '../../../src/ui/brand.js';
import { formatDateTime, formatEncounter, formatMrn, formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, CLOSURE_KIND_LABELS, STAGE_LABELS, STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { BOOTSTRAP_ORGANIZATION, expectedUserOf } from '../../helpers/server/boot-fake-api.js';
import { configSnapshot, result } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  careNavigatorRecord,
  closeEvaluationPage,
  EVAL_ID,
  fullClosedRecord,
  mainRegion,
  openEvaluationPage,
  pageBanners,
  PEOPLE,
  reopenedRecord,
  scoredContent,
  squash,
  START_ISO,
  storedAttempt,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const ZONE = 'America/New_York';
const FULL_MRN = 'TST-0042-7781';
const PRINT_SECTIONS = ['header', 'score', 'rubric-results', 'narrative', 'administration', 'sla', 'timeline', 'footer'];
const FULL_POLICY = 'Contains a patient identifier; handle according to policy.';
const MASKED_POLICY = 'Patient identifier masked.';

// The rubric name frozen in the record's configuration snapshot; the bootstrap rubric library holds no rubric.
const SNAPSHOT_L2_NAME = 'Needs assessment as scored';
const VERSION_ONE_COMMENT = 'Version 1 overall comment, replaced by the resubmission.';
const CN_CORRECTION_REASON = 'The call was logged under the wrong navigator.';
const RETURN_CODES = Object.freeze([
  { code: 'RRC-01', labelSnapshot: 'Evidence timestamp missing', target: 'L2' },
  { code: 'RRC-02', labelSnapshot: 'Comment does not match the call', target: null },
]);
const RESULTS = Object.freeze({
  L1: result(5, { comment: 'Verified the caller with two test identifiers.', evidenceTimestamp: '00:40' }),
  L2: result(2, { comment: TEXT.l2Comment, evidenceTimestamp: '02:40' }),
  L3: result(4, { comment: 'Clear closing summary with next steps.', evidenceTimestamp: '04:35' }),
});

// Timeline actors the bootstrap directory does not list, so each entry shows its own name snapshot.
const TIMELINE = Object.freeze([
  timelineEntry('A', '2026-10-01T17:00:00.000Z', 'created', 'qas', 'draft'),
  timelineEntry('B', '2026-10-02T17:00:00.000Z', 'submitted', 'qas', 'submitted', { versionNumber: 1 }),
  timelineEntry('C', '2026-10-02T19:00:00.000Z', 'returned_for_rework', 'qa_lead', 'returned', { reason: TEXT.firstReturnReason, versionNumber: 1 }),
  timelineEntry('D', '2026-10-05T14:00:00.000Z', 'resubmitted', 'qas', 'submitted', { versionNumber: 2 }),
  timelineEntry('E', '2026-10-06T17:00:00.000Z', 'closed', 'qa_lead', 'closed', { versionNumber: 2 }),
]);

function timelineEntry(letter, atIso, kind, actorRole, statusAfter, fields = {}) {
  return {
    key: `print:${letter}:${kind}`,
    atIso,
    kind,
    actorUserId: ulidId('USR', 970 + letter.charCodeAt(0)),
    actorRole,
    actorNameSnapshot: `Test Person ${letter}`,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter,
    ...fields,
  };
}

function printSnapshot() {
  const snapshot = configSnapshot();
  snapshot.rubrics = snapshot.rubrics.map((rubric) => (rubric.code === 'L2' ? { ...rubric, name: SNAPSHOT_L2_NAME } : rubric));
  return snapshot;
}

/**
 * EV-1034, closed with accepted coaching and read in full: a QA Lead return
 * with two frozen return reason codes, a rework round, an assignment with
 * instructions, a returned and an accepted coaching attempt, an
 * administrator reopening, an encounter and a Care Navigator correction, six
 * SLA attempts and a five-entry timeline. Version 1 carries a different
 * overall comment than the current content (version 2).
 */
function printRecord(overrides = {}) {
  const snapshot = printSnapshot();
  const content = scoredContent({ results: { ...RESULTS } });
  const base = fullClosedRecord({ content, configSnapshot: snapshot, timeline: TIMELINE.map((e) => ({ ...e })) });
  const versions = base.versions.map((v, i) => ({
    ...v,
    configSnapshot: snapshot,
    content: i === 0 ? { ...content, overallComment: VERSION_ONE_COMMENT } : { ...content },
  }));
  const [returned, ...rest] = base.reviewDecisions;
  return {
    ...base,
    versions,
    reviewDecisions: [{ ...returned, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) }, ...rest],
    administrativeReopenings: [
      {
        id: ulidId('HIS', 60),
        sequence: 1,
        reason: TEXT.reopenReason,
        destination: 'qa_lead_review',
        actorUserId: PEOPLE.administrator.id,
        reopenedAtIso: '2026-10-06T19:00:00.000Z',
        priorStatus: 'closed',
        priorClosure: { ...base.closure },
        withdrawnAttemptId: null,
        openedAttemptId: ulidId('ATT', 8),
        createdVersionNumber: 2,
        withdrawnOpsUserId: null,
      },
    ],
    careNavigatorCorrectionHistory: [
      {
        id: ulidId('HIS', 31),
        fromCareNavigatorId: ulidId('CN', 402),
        fromNameSnapshot: 'Test Navigator Two',
        toCareNavigatorId: content.careNavigatorId,
        toNameSnapshot: 'Test Navigator One',
        reason: CN_CORRECTION_REASON,
        actorUserId: PEOPLE.qa_lead.id,
        actorRole: 'qa_lead',
        workflowContext: 'correction',
        atIso: '2026-10-06T16:00:00.000Z',
        relatedVersionNumber: 2,
      },
    ],
    ...overrides,
  };
}

/** The same record as a reader the server sent only `mrnMasked` (no full `mrn` anywhere). */
function maskedOnly(record) {
  const strip = (content) => {
    if (!content) return content;
    const { mrn, mrnMasked, ...rest } = content;
    return { ...rest, mrnMasked: mrnMasked ?? maskMrn(mrn) };
  };
  return { ...record, content: strip(record.content), versions: record.versions.map((v) => ({ ...v, content: strip(v.content) })) };
}

// ---------------------------------------------------------------------------
// Harness

let page;
let printSpy;
let openSpy;
let createObjectURL;
let previousCreateObjectURL;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
  previousCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  createObjectURL = vi.fn(() => 'blob:test');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
});

afterEach(() => {
  closeEvaluationPage();
  printSpy.mockRestore();
  openSpy.mockRestore();
  if (previousCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
  else delete URL.createObjectURL;
  page = undefined;
});

async function openPrint({ role = 'qa_lead', record = printRecord() } = {}) {
  page = await openEvaluationPage({ role, records: [record], careNavigators: [careNavigatorRecord()], hash: `#/evaluations/${record.id}/print` });
  return page;
}

function part(name) {
  return document.querySelector(`[data-print-section="${name}"]`);
}

function partText(name) {
  const el = part(name);
  expect(el, `the print view's ${name} part`).not.toBeNull();
  return squash(el.textContent);
}

function expectPartHas(name, ...texts) {
  const text = partText(name);
  for (const t of texts) expect(text, `${name} holds "${t}"`).toContain(squash(t));
}

function precedes(a, b) {
  return Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The smallest element inside `root` whose text holds every one of `texts`. */
function smallestContaining(root, ...texts) {
  const wanted = texts.map(squash);
  const hits = [...root.querySelectorAll('*')].filter((el) => wanted.every((t) => squash(el.textContent).includes(t)));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

function printButton() {
  return within(mainRegion()).getByRole('button', { name: 'Print' });
}

const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;

// ---------------------------------------------------------------------------

describe('route and chrome', () => {
  // @spec UI-PAGE-PRINT-001
  it('registers PrintView as the page of the evaluation.print route', () => {
    expect(PAGE_COMPONENTS['evaluation.print']).toBe(PrintView);
  });

  // @spec UI-PAGE-PRINT-002
  it('renders without navigation, top bar or banners, even for a record whose page shows a banner', async () => {
    // A reopened record with an open reopened cycle shows the Reopened banner on the evaluation page.
    await openPrint({ role: 'qa_lead', record: reopenedRecord() });
    expect(part('header'), 'the print view rendered').not.toBeNull();
    expect(screen.queryByRole('banner'), 'no top bar').toBeNull();
    expect(screen.queryAllByRole('navigation'), 'no sidebar, drawer or breadcrumb').toEqual([]);
    expect(screen.queryByRole('link', { name: /skip to main content/i })).toBeNull();
    expect(pageBanners().map((b) => b.textContent), 'no page banners').toEqual([]);
    const outsideMain = [...document.querySelectorAll('[role="alert"], [role="status"]')].filter(
      (el) => !mainRegion().contains(el) && squash(el.textContent) !== '',
    );
    expect(outsideMain.map((el) => el.textContent), 'no shell banners').toEqual([]);
  });
});

describe('the record read', () => {
  // @spec UI-PAGE-PRINT-008, IAM-CLIENT-009
  it('reads the record through the client data layer with the expected-user header, never as a Blob', async () => {
    await openPrint({ role: 'qa_lead' });
    const reads = page.fake.requestsTo('GET', RECORD_PATH);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(expectedUserOf(read), 'X-Groundline-Expected-User').toBe(PEOPLE.qa_lead.id);
    expect(createObjectURL, 'the print view is a page, not a saved Blob (G236)').not.toHaveBeenCalled();
  });

  // @spec UI-PAGE-PRINT-009
  it('renders all its content from the one record response, for the current record', async () => {
    await openPrint({ role: 'qa_lead' });
    // One record endpoint: no version, timeline or history reads of its own, and no version query.
    const evaluationReads = page.fake.requests.filter((r) => r.path.startsWith('/api/evaluations/'));
    expect(evaluationReads.map((r) => `${r.method} ${r.path}${r.query}`)).toEqual(evaluationReads.map(() => `GET ${RECORD_PATH}`));
    expect(page.fake.requests.filter((r) => /^\/api\/(care-navigators|programs|rubrics|flags|master-data|users)\//.test(r.path))).toEqual([]);
    // The current content (version 2), never version 1's.
    expectPartHas('narrative', TEXT.overallComment);
    expect(squash(mainRegion().textContent)).not.toContain(squash(VERSION_ONE_COMMENT));
  });
});

describe('content', () => {
  // @spec UI-PAGE-PRINT-010
  it('renders the eight parts in order: header, score, rubric results, narrative, administration, SLA summary, timeline, footer', async () => {
    await openPrint({ role: 'qa_lead' });
    const parts = PRINT_SECTIONS.map((name) => [name, part(name)]);
    for (const [name, el] of parts) expect(el, name).not.toBeNull();
    for (let i = 1; i < parts.length; i += 1) {
      const [prevName, prev] = parts[i - 1];
      const [name, el] = parts[i];
      expect(precedes(prev, el), `${prevName} before ${name}`).toBe(true);
      expect(prev.contains(el) || el.contains(prev), `${prevName} and ${name} are separate parts`).toBe(false);
    }
    // Inside the narrative: overall comment, review decisions, rework rounds, coaching, closure.
    const narrative = part('narrative');
    const order = [TEXT.overallComment, TEXT.instructions, TEXT.firstReturnReason, TEXT.coachingNotes, TEXT.closureComment].map((t) =>
      smallestContaining(narrative, t),
    );
    for (let i = 1; i < order.length; i += 1) expect(precedes(order[i - 1], order[i]), `narrative item ${i - 1} before ${i}`).toBe(true);
  });

  // @spec UI-PAGE-PRINT-011
  it('shows the Groundline mark, the organization name, ID, status, program, Care Navigator, QAS, encounter with timezone and the full MRN', async () => {
    const record = printRecord();
    await openPrint({ role: 'qa_lead', record });
    const header = part('header');
    const mark = header.querySelector('img, svg, [role="img"]');
    expect(mark, 'the Groundline mark').not.toBeNull();
    const names = [header.textContent, ...[...header.querySelectorAll('[aria-label], img[alt]')].map((el) => el.getAttribute('aria-label') ?? el.getAttribute('alt'))];
    expect(names.some((n) => (n ?? '').includes(PRODUCT_NAME)), 'the product name with the mark').toBe(true);
    expectPartHas(
      'header',
      BOOTSTRAP_ORGANIZATION.name,
      EVAL_ID,
      label(STATUS_LABELS, 'closed'),
      'Test Navigator One',
      PEOPLE.qas.name,
      formatEncounter(record.content),
      FULL_MRN,
    );
    expect(partText('header').toLowerCase()).toContain('haven');
    expect(formatEncounter(record.content), 'the encounter names its zone').toMatch(/\b(EDT|EST)\b/);
  });

  // @spec UI-PAGE-PRINT-011
  it('shows the MRN as the server sent it: only the masked value when the response carries no full MRN', async () => {
    const record = maskedOnly(printRecord());
    await openPrint({ role: 'ops_personnel', record });
    const header = partText('header');
    expect(header.includes(squash(formatMrn(record.content))) || header.includes(squash(record.content.mrnMasked)), 'the masked MRN').toBe(true);
    expect(squash(document.body.textContent)).not.toContain(squash(FULL_MRN));
  });

  // @spec UI-PAGE-PRINT-028
  it('shows the patient identifier under the term "Patient", so "MRN" appears once in the header', async () => {
    const record = printRecord();
    await openPrint({ role: 'qa_lead', record });
    const header = part('header');
    const terms = [...header.querySelectorAll('dt')].map((dt) => squash(dt.textContent));
    expect(terms).toContain('Patient');
    expect(terms).not.toContain('MRN');
    const patient = [...header.querySelectorAll('dt')].find((dt) => squash(dt.textContent) === 'Patient').nextElementSibling;
    expect(squash(patient.textContent)).toBe(squash(formatMrn(record.content)));
    expect(partText('header').match(/MRN/g)).toHaveLength(1);
  });

  // @spec UI-PAGE-PRINT-012
  it('shows the score, classification, effective severity, counting state and flags', async () => {
    await openPrint({ role: 'qa_lead' });
    expectPartHas(
      'score',
      formatScore(76),
      label(CLASSIFICATION_LABELS, 'medium'),
      label(CLASSIFICATION_LABELS, 'high'),
      'Counts in quality reporting and recurrence',
      'RF-04',
      'Missed follow-up booking',
    );
  });

  // @spec UI-PAGE-PRINT-013
  it('shows a rubric results table with snapshot names and weights, ratings, evidence and comments', async () => {
    await openPrint({ role: 'qa_lead' });
    const table = part('rubric-results').querySelector('table');
    expect(table, 'the rubric results table').not.toBeNull();
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(3);
    const expected = [
      ['L1', 'Greeting and verification', 40, 5, RESULTS.L1],
      ['L2', SNAPSHOT_L2_NAME, 30, 2, RESULTS.L2],
      ['L3', 'Closing summary', 30, 4, RESULTS.L3],
    ];
    for (const [code, name, weight, rating, entry] of expected) {
      const row = rows.find((tr) => squash(tr.textContent).includes(squash(name)));
      expect(row, `the ${code} row named by the snapshot`).toBeDefined();
      const text = row.textContent.replace(/\s+/g, ' ');
      expect(text, `${code} weight`).toMatch(new RegExp(`\\b${weight}\\b`));
      expect(text, `${code} rating`).toMatch(new RegExp(`\\b${rating}\\b`));
      expect(squash(text), `${code} evidence`).toContain(squash(entry.evidenceTimestamp));
      expect(squash(text), `${code} comment`).toContain(squash(entry.comment));
    }
  });

  // @spec UI-PAGE-PRINT-014
  it('shows the overall comment, review decisions and instructions with frozen return reason labels and targets, rework rounds, coaching attempts and closure', async () => {
    await openPrint({ role: 'qa_lead' });
    const narrative = part('narrative');
    expectPartHas(
      'narrative',
      TEXT.overallComment,
      TEXT.reviewComment,
      TEXT.instructions,
      TEXT.firstReturnReason,
      TEXT.coachingNotes,
      TEXT.priorCoachingNotes,
      TEXT.closureComment,
      label(CLOSURE_KIND_LABELS, 'coaching_accepted'),
    );
    const onTarget = smallestContaining(narrative, RETURN_CODES[0].labelSnapshot);
    expect(onTarget, 'the first return reason label').not.toBeNull();
    const targetRow = smallestContaining(narrative, RETURN_CODES[0].labelSnapshot, 'L2');
    expect(targetRow, 'the label beside its target').not.toBeNull();
    expect(squash(targetRow.textContent)).not.toContain(squash(RETURN_CODES[1].labelSnapshot));
    const whole = smallestContaining(narrative, RETURN_CODES[1].labelSnapshot, 'Whole evaluation');
    expect(whole, 'a code with no target reads "Whole evaluation"').not.toBeNull();
    expect(squash(whole.textContent)).not.toContain(squash(RETURN_CODES[0].labelSnapshot));
  });

  // @spec UI-PAGE-PRINT-015
  it('shows administrator reopenings with their reasons, and corrections', async () => {
    await openPrint({ role: 'qa_lead' });
    expectPartHas('administration', TEXT.reopenReason, TEXT.encounterCorrectionReason, CN_CORRECTION_REASON, 'Test Navigator Two');
  });

  // @spec UI-PAGE-PRINT-016
  it('shows an SLA summary table with one row per attempt', async () => {
    const record = printRecord();
    await openPrint({ role: 'qa_lead', record });
    const table = part('sla').querySelector('table');
    expect(table, 'the SLA summary table').not.toBeNull();
    const rows = [...table.querySelectorAll('tbody tr[data-print-attempt]')];
    expect(rows).toHaveLength(record.slaAttempts.length);
    record.slaAttempts.forEach((attempt, i) => {
      expect(rows[i].getAttribute('data-print-attempt'), `row ${i + 1}`).toBe(attempt.id);
      expect(squash(rows[i].textContent), `row ${i + 1}`).toContain(squash(label(STAGE_LABELS, attempt.stageType)));
    });
  });

  // @spec UI-PAGE-PRINT-016
  it('groups the attempts under a cycle header per cycle once reopened, with a breach row under a missed attempt', async () => {
    const BREACH_EXPLANATION = 'Queue volume exceeded capacity for the day.';
    const base = printRecord();
    const missed = {
      ...base.slaAttempts[1],
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
      breach: {
        breachCategoryId: ulidId('BRC', 1),
        categoryLabelSnapshot: 'Workload',
        explanation: BREACH_EXPLANATION,
        otherReason: null,
        documentedByUserId: PEOPLE.qa_lead.id,
        documentedAtIso: base.slaAttempts[1].closedAtIso,
      },
    };
    // The QA Lead Review the reopening (2026-10-06 19:00 UTC) opened, in the current cycle.
    const reopened = storedAttempt({
      n: 8,
      stageType: 'qa_lead_review',
      startedAtIso: '2026-10-07T13:00:00.000Z',
      dueSoonAtIso: '2026-10-07T17:30:00.000Z',
      deadlineIso: '2026-10-07T22:00:00.000Z',
      followUpAtIso: '2026-10-07T23:00:00.000Z',
      closedAtIso: '2026-10-07T17:00:00.000Z',
    });
    const attempts = [base.slaAttempts[0], missed, ...base.slaAttempts.slice(2), reopened];
    await openPrint({ role: 'qa_lead', record: { ...base, slaAttempts: attempts } });
    const table = part('sla').querySelector('table');

    // Each attempt still has its own row, in order.
    const attemptRows = [...table.querySelectorAll('tr[data-print-attempt]')];
    expect(attemptRows.map((row) => row.getAttribute('data-print-attempt'))).toEqual(attempts.map((a) => a.id));

    const cycleRows = [...table.querySelectorAll('tr[data-print-cycle]')];
    expect(cycleRows).toHaveLength(2);
    expect(cycleRows[0].textContent.replace(/\s+/g, ' ').trim()).toMatch(/^Cycle 1 \(before the reopening on Oct 6(, 2026)?\)$/);
    expect(cycleRows[1].textContent.replace(/\s+/g, ' ').trim()).toBe('Cycle 2 (current)');
    for (const row of cycleRows) expect(row.querySelector('th[scope="colgroup"]').colSpan).toBe(7);
    // Cycle 1 heads the six attempts before the reopening, Cycle 2 the one after it.
    expect(precedes(cycleRows[0], attemptRows[0])).toBe(true);
    expect(precedes(attemptRows[5], cycleRows[1]) && precedes(cycleRows[1], attemptRows[6])).toBe(true);

    const breachRows = [...table.querySelectorAll('tr[data-print-breach]')];
    expect(breachRows).toHaveLength(1);
    const [breachRow] = breachRows;
    expect(breachRow.getAttribute('data-print-breach')).toBe(missed.id);
    expect(breachRow.previousElementSibling).toBe(attemptRows[1]);
    const cells = breachRow.querySelectorAll('td');
    expect(cells).toHaveLength(2);
    expect(squash(cells[0].textContent)).toBe('');
    expect(cells[1].colSpan).toBe(6);
    expect(squash(cells[1].textContent)).toContain(squash('Breach category: Workload'));
    expect(squash(cells[1].textContent)).toContain(squash(BREACH_EXPLANATION));
  });

  // @spec EVAL-REOPEN-013
  it("shows an Administrator reopening's reason in its timeline entry", async () => {
    const reopening = timelineEntry('F', '2026-10-06T19:00:00.000Z', 'reopened', 'administrator', 'submitted', { reason: TEXT.reopenReason, versionNumber: 2 });
    await openPrint({ role: 'qa_lead', record: printRecord({ timeline: [...TIMELINE, reopening] }) });
    const entry = smallestContaining(part('timeline'), 'Reopened', 'Test Person F', TEXT.reopenReason);
    expect(entry, 'the reopening entry holds its reason').not.toBeNull();
    expect(entry.closest('tbody tr')).not.toBeNull();
  });

  // @spec UI-PAGE-PRINT-017
  it('shows the timeline oldest first', async () => {
    await openPrint({ role: 'qa_lead' });
    const rows = [...part('timeline').querySelectorAll('tbody tr')].filter((tr) => /Test Person [A-E]\b/.test(tr.textContent ?? ''));
    const letters = rows.map((tr) => tr.textContent.match(/Test Person ([A-E])\b/)[1]);
    expect(letters).toEqual(['A', 'B', 'C', 'D', 'E']);
    // Two columns: the time, then the event.
    for (const tr of rows) {
      expect(tr.cells).toHaveLength(2);
      expect(tr.cells[1].textContent).toMatch(/Test Person [A-E]\b/);
    }
  });
});

describe('footer', () => {
  const printedLine = (name) => `Printed ${formatDateTime(START_ISO, { timeZone: ZONE, variant: 'datetime' })} by ${name}.`;

  // @spec UI-PAGE-PRINT-018, UI-PAGE-PRINT-019
  it('reads "Printed {datetime with timezone} by {name}." then the patient identifier line when the full MRN was rendered', async () => {
    await openPrint({ role: 'qa_lead' });
    const text = partText('footer');
    const printed = squash(printedLine(PEOPLE.qa_lead.name));
    expect(printedLine(PEOPLE.qa_lead.name), 'the printing time names its zone').toMatch(/\b(EDT|EST)\b/);
    expect(text).toContain(printed);
    expect(text).toContain(squash(FULL_POLICY));
    expect(text.indexOf(printed)).toBeLessThan(text.indexOf(squash(FULL_POLICY)));
    expect(text).not.toContain(squash(MASKED_POLICY));
  });

  // @spec UI-PAGE-PRINT-018, UI-PAGE-PRINT-020
  it('continues "Patient identifier masked." when only mrnMasked was rendered', async () => {
    await openPrint({ role: 'ops_personnel', record: maskedOnly(printRecord()) });
    const text = partText('footer');
    const printed = squash(printedLine(PEOPLE.ops_personnel.name));
    expect(text).toContain(printed);
    expect(text).toContain(squash(MASKED_POLICY));
    expect(text.indexOf(printed)).toBeLessThan(text.indexOf(squash(MASKED_POLICY)));
    expect(text).not.toContain(squash(FULL_POLICY));
  });
});

describe('printing and leaving', () => {
  // @spec UI-PAGE-PRINT-025
  it('calls window.print() when the user activates Print', async () => {
    await openPrint({ role: 'qa_lead' });
    expect(printSpy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(printButton());
    });
    await settle(10);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  // @spec IAM-CLIENT-010
  it('never opens an API resource by browser navigation: Print and the view stay on the hash route', async () => {
    await openPrint({ role: 'qa_lead' });
    const before = { pathname: window.location.pathname, hash: window.location.hash };
    await act(async () => {
      fireEvent.click(printButton());
    });
    await settle(10);
    expect({ pathname: window.location.pathname, hash: window.location.hash }).toEqual(before);
    expect(openSpy).not.toHaveBeenCalled();
    const apiLinks = [...document.querySelectorAll('a[href], form[action], iframe[src]')].filter((el) =>
      /(^|\/)api\//.test(el.getAttribute('href') ?? el.getAttribute('action') ?? el.getAttribute('src') ?? ''),
    );
    expect(apiLinks.map((el) => el.outerHTML)).toEqual([]);
  });

  // @spec UI-PAGE-PRINT-027
  it('offers "Back to {ID}" to the evaluation page in the same tab', async () => {
    await openPrint({ role: 'qa_lead' });
    const back = within(mainRegion()).getByRole('link', { name: `Back to ${EVAL_ID}` });
    expect(back.getAttribute('href')).toBe(`#/evaluations/${EVAL_ID}`);
    expect(back.getAttribute('target')).toBeNull();
  });
});
