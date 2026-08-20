// The evaluation page's record sections changed by build slice 11, sub-slice
// 11b, area B9 (slice-10 closure carry-overs C12 to C15): the Closure section
// names a closing decision the record column already shows instead of
// repeating its comment; the SLA attempts table writes a closed attempt's
// outcome in SlaChip's closed form; the timeline's newest-first view is the
// exact reverse of EVAL's order, ties of one instant included, and leaves out
// an `sla_started` entry that the first `sla_opened` repeats; the print view
// prints the timeline oldest first in two columns and the ThresholdBand with
// its captions.
//
// Spec citations: UI-PAGE-RECORD-046, UI-PAGE-RECORD-047, UI-PAGE-TIME-017,
// UI-PAGE-TIME-018 and UI-PAGE-PRINT-030 (evaluation-page design, Record
// Column, Timeline and Print View; Decisions rows "Closure section", "SLA
// outcome in the attempts table" and "Timeline ties and the first stage").
//
// DOM contract these tests read beside the design text:
//   - the Closure section is the `#closure` region; the closing decision is
//     named by "See the {short closure label} decision under {section}.";
//   - a closed attempt's outcome cell holds `[data-slot="sla-outcome"]` with
//     an `svg` icon and the success or danger status tint;
//   - a timeline entry is identified by its actor name "Test Person {letter}";
//   - the print timeline is a table whose header cells read "Time" and
//     "Event", one row per entry, the time cell first.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through
// openEvaluationPage. Test data only: every name, MRN and ID is fictional.

import { waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLASSIFICATION_LABELS, CLOSURE_KIND_LABELS, SLA_START_BASIS_LABELS, STAGE_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { userId } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  closedRecord,
  closeEvaluationPage,
  EVAL_ID,
  fullClosedRecord,
  openEvaluationPage,
  PEOPLE,
  squash,
  storedAttempt,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';

vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor drives the clock only through a `jest` global under Vitest fake timers.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
});

afterEach(() => {
  closeEvaluationPage();
});

async function region(id) {
  let found = null;
  await waitFor(() => {
    found = document.getElementById(id);
    expect(found, `#${id}`).not.toBeNull();
  }, FIND);
  await settle(20);
  return found;
}

/** A timeline entry whose actor, a user the directory does not list, shows as "Test Person {letter}". */
function entry(letter, atIso, kind, fields = {}) {
  return {
    key: `test:${letter}:${kind}`,
    atIso,
    kind,
    actorUserId: userId(71),
    actorRole: 'qas',
    actorNameSnapshot: `Test Person ${letter}`,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: 'submitted',
    ...fields,
  };
}

const T1 = '2026-10-02T13:50:00.000Z';
const T2 = '2026-10-02T15:12:00.000Z';
// EVAL's order: ascending instants, then EVAL's kind order within an instant.
const TIES = [
  entry('A', T1, 'created', { statusAfter: 'draft' }),
  entry('B', T1, 'sla_opened', { stageType: 'qas_submission', statusAfter: 'draft' }),
  entry('C', T2, 'submitted', { versionNumber: 1 }),
  entry('D', T2, 'sla_closed', { stageType: 'qas_submission', outcome: 'compliant' }),
  entry('E', T2, 'sla_opened', { stageType: 'qa_lead_review' }),
];

/** The fixture letters in the order the element shows their actor names. */
function lettersIn(root, letters) {
  const text = root.textContent ?? '';
  return letters
    .map((l) => [l, text.indexOf(`Test Person ${l}`)])
    .filter(([, at]) => at >= 0)
    .sort((a, b) => a[1] - b[1])
    .map(([l]) => l);
}

// ---------------------------------------------------------------------------

describe('the Closure section', () => {
  // @spec UI-PAGE-RECORD-046
  it('names the not-escalated review decision instead of repeating its comment', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ kind: 'not_escalated' })] });
    const closure = await region('closure');
    const text = squash(closure.textContent);
    expect(text).toContain(squash(label(CLOSURE_KIND_LABELS, 'not_escalated')));
    expect(text).toContain(squash(`See the ${label(CLOSURE_KIND_LABELS, 'not_escalated', { short: true })} decision under Review decisions.`));
    expect(text).not.toContain(squash(TEXT.notEscalatedComment));
    // The decision itself still carries the comment once.
    expect(squash(document.getElementById('decision').textContent)).toContain(squash(TEXT.notEscalatedComment));
  });

  // @spec UI-PAGE-RECORD-046
  it('names the accepting verification instead of repeating its comment', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [fullClosedRecord()] });
    const closure = await region('closure');
    const text = squash(closure.textContent);
    expect(text).toContain(squash('See the Coaching accepted decision under Verification.'));
    expect(text).not.toContain(squash(TEXT.closureComment));
    expect(squash(document.getElementById('verification').textContent)).toContain(squash(TEXT.closureComment));
  });
});

describe('the SLA attempts table', () => {
  // @spec UI-PAGE-RECORD-047
  it("writes a closed attempt's outcome in SlaChip's closed form: success for Met, danger for Missed, each with its icon", async () => {
    const day = '2026-10-05';
    const met = storedAttempt({
      n: 1,
      stageType: 'qas_submission',
      owner: PEOPLE.qas,
      startedAtIso: `${day}T13:00:00.000Z`,
      deadlineIso: `${day}T22:00:00.000Z`,
      closedAtIso: `${day}T15:00:00.000Z`,
    });
    const missed = storedAttempt({
      n: 2,
      stageType: 'qa_lead_review',
      startedAtIso: `${day}T13:00:00.000Z`,
      deadlineIso: `${day}T15:00:00.000Z`,
      closedAtIso: `${day}T19:00:00.000Z`,
      outcome: 'noncompliant',
    });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ slaAttempts: [met, missed] })] });
    const sla = await region('sla');
    const chips = [...sla.querySelectorAll('[data-slot="sla-outcome"]')];
    expect(chips).toHaveLength(2);
    const [metChip, missedChip] = chips;
    expect(squash(metChip.textContent)).toMatch(/^Met:/);
    expect(metChip.className).toMatch(/\bbg-status-success-bg\b/);
    expect(metChip.querySelector('svg'), 'the Met icon').not.toBeNull();
    expect(squash(missedChip.textContent)).toMatch(/^Missed:/);
    expect(missedChip.className).toMatch(/\bbg-status-danger-bg\b/);
    expect(missedChip.querySelector('svg'), 'the Missed icon').not.toBeNull();
  });
});

describe('a restore continuation in the SLA attempts table', () => {
  // @spec UI-PAGE-RECORD-048
  it("names the continuation's start basis under its stage label, and not on the withdrawn attempt it continues", async () => {
    const day = '2026-10-02';
    const withdrawn = storedAttempt({
      n: 1,
      stageType: 'qas_submission',
      owner: PEOPLE.qas,
      startedAtIso: `${day}T13:00:00.000Z`,
      deadlineIso: `${day}T22:00:00.000Z`,
      closedAtIso: `${day}T14:00:00.000Z`,
      closureKind: 'withdrawn',
    });
    const continuation = {
      ...storedAttempt({
        n: 2,
        stageType: 'qas_submission',
        owner: PEOPLE.qas,
        startedAtIso: `${day}T13:00:00.000Z`,
        deadlineIso: `${day}T22:00:00.000Z`,
        closedAtIso: `${day}T17:00:00.000Z`,
      }),
      attemptNumber: withdrawn.attemptNumber,
      chainRootAttemptId: withdrawn.id,
      startBasis: 'restore_continuation',
      continuesAttemptId: withdrawn.id,
    };
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ slaAttempts: [withdrawn, continuation] })] });
    const sla = await region('sla');
    const text = label(SLA_START_BASIS_LABELS, 'restore_continuation');
    const rows = [...sla.querySelectorAll('tbody tr')].filter((tr) => squash(tr.textContent).startsWith(squash(label(STAGE_LABELS, 'qas_submission'))));
    expect(rows, 'two QAS Submission rows').toHaveLength(2);
    const [first, second] = rows;
    expect(squash(first.textContent), 'the withdrawn attempt').not.toContain(squash(text));
    const stageCell = second.children[0];
    expect(squash(stageCell.textContent)).toBe(squash(`${label(STAGE_LABELS, 'qas_submission')}${text}`));
    expect([...stageCell.querySelectorAll('.text-muted')].map((el) => el.textContent)).toContain(text);
  });
});

describe('the timeline', () => {
  // @spec UI-PAGE-TIME-017
  it("lists newest first in the exact reverse of EVAL's order, reversing entries that share an instant too", async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ timeline: TIES })] });
    const timeline = await region('timeline');
    // Newest first: T2's entries, then T1's, each instant reversed as well.
    expect(lettersIn(timeline, ['A', 'B', 'C', 'D', 'E'])).toEqual(['E', 'D', 'C', 'B', 'A']);
  });

  // @spec UI-PAGE-TIME-018
  it("leaves out an sla_started entry that the first attempt's sla_opened repeats at the same instant", async () => {
    const started = entry('S', T1, 'sla_started', { stageType: 'qas_submission', statusAfter: 'draft' });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ timeline: [TIES[0], started, ...TIES.slice(1)] })] });
    const timeline = await region('timeline');
    expect(squash(timeline.textContent)).not.toContain(squash('Test Person S'));
    expect(squash(timeline.textContent)).toContain(squash('Test Person B'));
  });

  // @spec UI-PAGE-TIME-018
  it('keeps an sla_started entry at another instant than the first sla_opened', async () => {
    const started = entry('S', '2026-10-02T13:40:00.000Z', 'sla_started', { stageType: 'qas_submission', statusAfter: 'draft' });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ timeline: [started, ...TIES] })] });
    const timeline = await region('timeline');
    expect(squash(timeline.textContent)).toContain(squash('Test Person S'));
  });
});

describe('the print view', () => {
  // @spec UI-PAGE-PRINT-030
  it('prints the timeline oldest first in two columns, time then event, and the ThresholdBand with its band captions', async () => {
    const started = entry('S', T1, 'sla_started', { stageType: 'qas_submission', statusAfter: 'draft' });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ timeline: [TIES[0], started, ...TIES.slice(1)] })], hash: `#/evaluations/${EVAL_ID}/print` });
    let section = null;
    await waitFor(() => {
      section = document.querySelector('[data-print-section="timeline"]');
      expect(section).not.toBeNull();
    }, FIND);
    const table = section.querySelector('table');
    expect(table, 'the timeline is a table').not.toBeNull();
    expect([...table.querySelectorAll('thead th')].map((th) => squash(th.textContent))).toEqual(['Time', 'Event']);
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows.map((tr) => lettersIn(tr, ['A', 'B', 'C', 'D', 'E', 'S'])[0])).toEqual(['A', 'B', 'C', 'D', 'E']);
    for (const tr of rows) {
      const cells = tr.querySelectorAll('td');
      expect(cells).toHaveLength(2);
      expect(cells[0].textContent).toMatch(/\d:\d\d/);
      expect(cells[0].textContent).not.toContain('Test Person');
    }

    const band = document.querySelector('[data-print-section="score"] [data-slot="threshold-band"]');
    expect(band, 'the ThresholdBand in print').not.toBeNull();
    // The captions are in the band's accessible name (UI-DS-PRIM-021).
    const captions = band.getAttribute('aria-label').replace(/^.*Bands: /, '').split(', ').map(squash);
    expect(captions.length).toBeGreaterThan(0);
    for (const caption of captions) expect(caption).toMatch(new RegExp(`^(${Object.values(CLASSIFICATION_LABELS).map(squash).join('|')})\\d+to\\d+$`));
  });
});
