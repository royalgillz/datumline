// Rubric rows in the evaluation page's read views (build slice 11, sub-slice
// 11b, area B9; decision G292 in docs/research/slice11/decisions-11.md;
// slice-4 finding C12): one row layout for every read view, the record
// column of a submitted record and the read layout of a draft alike: the
// rubric name, "{n} of 5" as text beside the pips, "Weight {n}%", the
// evidence chip and the comment; the weighted contribution bar is labelled
// with its value or dropped, never an unlabelled bar.
//
// Spec citations: UI-PAGE-RECORD-005 is reworded by G292 with its [x]
// marker kept and is re-verified here; UI-PAGE-RECORD-037 ("Weight {n}%")
// is re-verified on the same rows. No other new ID: G292 rewords only.
//
// Pre-flight markers to re-check: the rubric names of a draft's read layout
// come from slice 10 (G252); the draft case below asserts the rating text
// only, by rubric code, so it does not depend on that work.
//
// DOM contract these tests read beside the design text (G292):
//   - each rubric result is one `tr` or `li` of the Rubric results region
//     (as tests/unit/evaluation/RecordColumn.test.jsx reads it);
//   - "{n} of 5" is visible text of the row (in its textContent, not only an
//     aria-label);
//   - a contribution bar that stays is a role "meter" whose value, as its
//     aria-valuetext or its aria-valuenow with one decimal, is also visible
//     text of the row.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO through
// openEvaluationPage. Test data only: every name, MRN and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { closedRecord, closeEvaluationPage, deletedDraft, openEvaluationPage, scoredContent, TEXT } from '../../helpers/ui/evaluation-projections.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor drives the clock only through a `jest` global under Vitest fake timers.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
});

const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ');

async function rubricRegion() {
  let region = null;
  await waitFor(() => {
    region = screen.getByRole('region', { name: 'Rubric results' });
  }, FIND);
  return region;
}

/** The deepest element under `root` whose text holds every one of `texts`. */
function smallestContaining(root, ...texts) {
  const holds = (el) => texts.every((t) => text(el).includes(t));
  if (!holds(root)) return null;
  let current = root;
  for (;;) {
    const next = [...current.children].find(holds);
    if (!next) return current;
    current = next;
  }
}

function rubricRow(region, ...texts) {
  const row = smallestContaining(region, ...texts)?.closest('tr, li');
  if (!row) throw new Error(`No rubric row for ${texts.join(' ')}`);
  return row;
}

/** The meter's value as the row should write it: its aria-valuetext, else aria-valuenow to one decimal. */
function meterTexts(meter) {
  const out = [];
  const valueText = meter.getAttribute('aria-valuetext');
  if (valueText) out.push(valueText);
  const now = meter.getAttribute('aria-valuenow');
  if (now !== null) out.push(Number(now).toFixed(1));
  return out;
}

describe('the record column of a submitted record', () => {
  // The snapshot (eval-domain-fixtures configSnapshot): L1 Greeting and verification 40, L2 Needs assessment 30, L3 Closing summary 30.
  const ROWS = [
    ['L1', 'Greeting and verification', 40, 5],
    ['L2', 'Needs assessment', 30, 2],
    ['L3', 'Closing summary', 30, 4],
  ];

  // @spec UI-PAGE-RECORD-005, UI-PAGE-RECORD-037
  it('writes each rating as "{n} of 5" text beside the name, weight, evidence chip and comment (G292)', async () => {
    const content = scoredContent({
      results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment, evidenceTimestamp: '03:10' }), L3: result(4) },
    });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ content })] });
    const region = await rubricRegion();
    for (const [code, name, weight, rating] of ROWS) {
      const row = rubricRow(region, code, name);
      const rowText = text(row);
      expect(rowText, `${code} rating text`).toMatch(new RegExp(`\\b${rating} of 5\\b`));
      expect(rowText, `${code} weight`).toContain(`Weight ${weight}%`);
    }
    const low = text(rubricRow(region, 'L2', 'Needs assessment'));
    expect(low).toContain('03:10');
    expect(low).toContain(TEXT.l2Comment);
  });

  // @spec UI-PAGE-RECORD-005
  it('shows no unlabelled contribution bar: a bar that stays writes its value as text (G292)', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ content: scoredContent() })] });
    const region = await rubricRegion();
    for (const [code, name] of ROWS) {
      const row = rubricRow(region, code, name);
      for (const meter of within(row).queryAllByRole('meter')) {
        const shown = meterTexts(meter);
        const visible = text(row).replace(text(meter), ' ');
        expect(
          shown.some((value) => visible.includes(value)),
          `${code}: the contribution bar's value (${shown.join(' or ')}) is written in the row`,
        ).toBe(true);
      }
    }
  });

  // @spec UI-PAGE-RECORD-005
  it('keeps "N/A" with the justification and no rating text for a rubric rated N/A (G292)', async () => {
    const content = scoredContent({
      results: { L1: result(5), L2: result(4), L3: result('na', { naJustification: 'Caller ended the call before the summary.' }) },
    });
    await openEvaluationPage({ role: 'qa_lead', records: [closedRecord({ content })] });
    const region = await rubricRegion();
    const row = rubricRow(region, 'L3', 'Closing summary');
    expect(text(row)).toContain('N/A');
    expect(text(row)).toContain('Caller ended the call before the summary.');
    expect(text(row)).not.toMatch(/\bof 5\b/);
  });
});

describe("a draft's read layout", () => {
  // @spec UI-PAGE-RECORD-005
  it('uses the same row layout, with "{n} of 5" text, on a deleted draft the Administrator reads (G292)', async () => {
    const content = validContent({
      results: { L1: result(4), L2: result(2, { comment: TEXT.l2Comment }) },
      flags: {},
      overallComment: null,
    });
    await openEvaluationPage({ role: 'administrator', records: [deletedDraft({ content })] });
    const region = await rubricRegion();
    expect(text(rubricRow(region, 'L1'))).toMatch(/\b4 of 5\b/);
    const low = rubricRow(region, 'L2', TEXT.l2Comment);
    expect(text(low)).toMatch(/\b2 of 5\b/);
    expect(text(low)).toContain(TEXT.l2Comment);
  });
});
