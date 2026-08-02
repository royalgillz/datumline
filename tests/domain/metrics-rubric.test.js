// RPT rubric metrics in the shared reporting module (src/domain/metrics.js):
// rubric.avg_rating, rubric.rated_count, rubric.na_count,
// rubric.care_navigator_avg_rating, their drill rows, and how a rubric is
// identified and labelled (snapshot code, nameSnapshot, weightSnapshot range,
// retired rubrics, library fallback).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Metric Catalog: Quality, the rubric rows and the paragraph on rubric
// identity; The MetricValue contract: ratings with one decimal on 1 to 5).
// Module contract: decision G22 of docs/research/slice3/decisions-3.md.
//
// Contract: computeMetrics, drillRows and the snapshot shape are those of
// tests/helpers/server/rpt-domain-fixtures.js (valueOf, drillAt, snapshotOf),
// read through figure() and drill() below. Beyond it, the tests fix:
//   - params: rubric.avg_rating[rubricCode] takes { rubricCode };
//     rubric.care_navigator_avg_rating[careNavigatorId][rubricCode] takes
//     { careNavigatorId, rubricCode };
//   - a rubric figure names its rubric row with label, alsoRecordedAs (the
//     other recorded names, compared sorted) and weightRange { min, max }
//     (label and alsoRecordedAs as in metrics-sla.test.js);
//   - the rubric library, for the label fallback only, is the snapshot's
//     `rubrics` collection (records with code, name, status, deleted);
//   - rubric result drill rows carry evaluationId, encounterDate (the date
//     key), careNavigatorId, rubricCode, nameSnapshot, weightSnapshot, rating
//     and comment.
// A rating is 1 to 5, 'na' (NA_RATING in src/domain/scoring.js) or null
// (blank).
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import {
  actorOf,
  CN_A,
  CN_B,
  drillAt,
  evaluationIdsOf,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const SEPTEMBER = Object.freeze({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });

// ---------------------------------------------------------------------------
// Fixture builders

/** One `content.results.<code>` entry with its server snapshots. */
function result(rating, nameSnapshot, weightSnapshot, comment = null) {
  return { rating, comment, commentSnippet: null, evidenceTimestamp: null, naJustification: null, nameSnapshot, weightSnapshot };
}

/** An evaluation whose single version carries `results`; counted when closed. */
function rated(id, { careNavigatorId = CN_A, encounterLocal, results, status = 'closed', workingResults }) {
  const content = rptContent({ careNavigatorId, encounterLocal, mrn: `TST-${id.slice(3)}-0001`, results });
  return rptEvaluation({
    id,
    status,
    versions: [rptVersion(1, { content, score: 80, scoreClassification: 'medium', effectiveSeverity: 'medium' })],
    ...(workingResults ? { workingContent: { ...structuredClone(content), results: workingResults } } : {}),
  });
}

/**
 * The rubric set (period September 2026). L1 was renamed twice and reweighted;
 * the latest encounter in the period (EV-404, 09-25) recorded "Opening and
 * identity check". L9 shares a name with L1's old name but is its own code.
 *   EV-401 CN_A 09-03  L1 4 "Greeting" w10 | L2 na | L3 blank | L9 2 "Greeting"
 *   EV-402 CN_A 09-10  L1 2 "Greeting and identity check" w20 | L2 5 w30
 *   EV-403 CN_B 09-12  L1 3 "Greeting" w10 | L2 na
 *   EV-404 CN_B 09-25  L1 5 "Opening and identity check" w15 (working copy says 1)
 *   EV-405 CN_A 09-14  L1 1, submitted and not counted
 *   EV-406 CN_A 08-28  L1 1, counted but dated in August
 */
function rubricSet() {
  return [
    rated('EV-401', {
      encounterLocal: '2026-09-03T10:00',
      results: {
        L1: result(4, 'Greeting', 10, 'Warm opening, identity confirmed.'),
        L2: result('na', 'Needs assessment', 30),
        L3: result(null, 'Closing summary', 20),
        L9: result(2, 'Greeting', 5),
      },
    }),
    rated('EV-402', { encounterLocal: '2026-09-10T10:00', results: { L1: result(2, 'Greeting and identity check', 20), L2: result(5, 'Needs assessment', 30) } }),
    rated('EV-403', { careNavigatorId: CN_B, encounterLocal: '2026-09-12T10:00', results: { L1: result(3, 'Greeting', 10), L2: result('na', 'Needs assessment', 30) } }),
    rated('EV-404', {
      careNavigatorId: CN_B,
      encounterLocal: '2026-09-25T10:00',
      results: { L1: result(5, 'Opening and identity check', 15) },
      workingResults: { L1: result(1, 'Opening and identity check', 15) },
    }),
    rated('EV-405', { encounterLocal: '2026-09-14T10:00', status: 'submitted', results: { L1: result(1, 'Greeting', 10) } }),
    rated('EV-406', { encounterLocal: '2026-08-28T10:00', results: { L1: result(1, 'Greeting', 10) } }),
  ];
}

/** The rubric library: L1 active, L2 inactive, L5 active; L3 and L9 are not in it (removed). */
const LIBRARY = Object.freeze([
  { id: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E01', code: 'L1', name: 'Library greeting label', status: 'active', deleted: null },
  { id: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E02', code: 'L2', name: 'Needs assessment', status: 'inactive', deleted: null },
  { id: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E05', code: 'L5', name: 'Closing summary and next steps', status: 'active', deleted: null },
]);

const admin = () => actorOf('admin');
const snapshotWith = (evaluations, rubrics) => ({ ...snapshotOf({ evaluations }), rubrics });

function figure(key, params, { evaluations = rubricSet(), rubrics = LIBRARY } = {}) {
  return valueOf(key, snapshotWith(evaluations, rubrics), admin(), { params, period: SEPTEMBER });
}

function drill(key, params, part = 'population', { evaluations = rubricSet() } = {}) {
  return drillAt({ key, params, part, ...SEPTEMBER }, snapshotWith(evaluations, LIBRARY), admin());
}

// ---------------------------------------------------------------------------

describe('rubric.avg_rating', () => {
  // @spec RPT-RUBRIC-001
  it('is the mean numeric rating of one code over counted version snapshots dated in the period', () => {
    // 4, 2, 3, 5: EV-404 counts its snapshot 5, not its working copy 1; EV-405
    // (not counted) and EV-406 (August) are left out.
    expect(figure('rubric.avg_rating', { rubricCode: 'L1' })).toMatchObject({ key: 'rubric.avg_rating', params: { rubricCode: 'L1' }, value: 3.5, n: 4 });
  });

  // @spec RPT-RUBRIC-002
  it('excludes NA and blank ratings', () => {
    expect(figure('rubric.avg_rating', { rubricCode: 'L2' })).toMatchObject({ value: 5, n: 1 });
    const blankOnly = figure('rubric.avg_rating', { rubricCode: 'L3' });
    expect(blankOnly.value).toBeNull();
    expect(blankOnly.n).toBe(0);
    expect(blankOnly.display).toMatch(/^No data/);
  });

  // @spec RPT-RUBRIC-003
  it('reports a rating on the 1 to 5 scale, never a percentage of the maximum', () => {
    const value = figure('rubric.avg_rating', { rubricCode: 'L1' });
    expect(value.unit).toBe('rating');
    expect(value.value).toBe(3.5);
    expect(value.display).toMatch(/^3\.5\b/);
    expect(value.display).not.toContain('%');
    expect(value.display).not.toMatch(/\b70\b/);
  });
});

describe('rubric.rated_count and rubric.na_count', () => {
  // @spec RPT-RUBRIC-004
  it('counts entries of one code with a numeric rating in counted evaluations dated in the period', () => {
    expect(figure('rubric.rated_count', { rubricCode: 'L1' })).toMatchObject({ unit: 'count', value: 4 });
    expect(figure('rubric.rated_count', { rubricCode: 'L2' }).value).toBe(1);
    expect(figure('rubric.rated_count', { rubricCode: 'L3' }).value).toBe(0);
  });

  // @spec RPT-RUBRIC-005
  it('counts entries of one code rated NA, never blank ones', () => {
    expect(figure('rubric.na_count', { rubricCode: 'L2' })).toMatchObject({ unit: 'count', value: 2 });
    expect(figure('rubric.na_count', { rubricCode: 'L1' }).value).toBe(0);
    expect(figure('rubric.na_count', { rubricCode: 'L3' }).value).toBe(0);
  });
});

describe('rubric.care_navigator_avg_rating', () => {
  // @spec RPT-RUBRIC-006
  it('is rubric.avg_rating restricted to one Care Navigator', () => {
    expect(figure('rubric.care_navigator_avg_rating', { careNavigatorId: CN_A, rubricCode: 'L1' })).toMatchObject({ unit: 'rating', value: 3, n: 2 });
    expect(figure('rubric.care_navigator_avg_rating', { careNavigatorId: CN_B, rubricCode: 'L1' })).toMatchObject({ value: 4, n: 2 });
    expect(evaluationIdsOf(drill('rubric.care_navigator_avg_rating', { careNavigatorId: CN_B, rubricCode: 'L1' }))).toEqual(['EV-403', 'EV-404']);
  });
});

describe('rubric drill rows', () => {
  // @spec RPT-RUBRIC-007
  it('drills a numeric-rating metric to one row per counted evaluation with the entry fields', () => {
    for (const key of ['rubric.avg_rating', 'rubric.rated_count']) {
      const rows = drill(key, { rubricCode: 'L1' });
      expect(rows, key).toHaveLength(4);
      expect(evaluationIdsOf(rows), key).toEqual(['EV-401', 'EV-402', 'EV-403', 'EV-404']);
    }
    const rows = drill('rubric.avg_rating', { rubricCode: 'L1' });
    expect(rows.find((r) => r.evaluationId === 'EV-401')).toMatchObject({
      evaluationId: 'EV-401',
      encounterDate: '2026-09-03',
      careNavigatorId: CN_A,
      rubricCode: 'L1',
      nameSnapshot: 'Greeting',
      weightSnapshot: 10,
      rating: 4,
      comment: 'Warm opening, identity confirmed.',
    });
    expect(rows.find((r) => r.evaluationId === 'EV-404').rating).toBe(5);
  });

  // @spec RPT-RUBRIC-007
  it('drills rubric.na_count to the entries rated NA, and the Care Navigator metric to that navigator only', () => {
    const naRows = drill('rubric.na_count', { rubricCode: 'L2' });
    expect(evaluationIdsOf(naRows)).toEqual(['EV-401', 'EV-403']);
    expect(naRows.every((r) => r.rating === 'na' && r.rubricCode === 'L2')).toBe(true);
    expect(evaluationIdsOf(drill('rubric.avg_rating', { rubricCode: 'L2' }))).toEqual(['EV-402']);
    expect(evaluationIdsOf(drill('rubric.care_navigator_avg_rating', { careNavigatorId: CN_A, rubricCode: 'L1' }))).toEqual(['EV-401', 'EV-402']);
  });
});

describe('rubric identity and labels', () => {
  // @spec RPT-RUBRIC-008
  it('identifies a rubric by its snapshot code, whatever its name', () => {
    // L1 under three names is one rubric; L9 shares the name "Greeting" and stays apart.
    expect(figure('rubric.avg_rating', { rubricCode: 'L1' }).n).toBe(4);
    expect(figure('rubric.avg_rating', { rubricCode: 'L9' })).toMatchObject({ value: 2, n: 1, params: { rubricCode: 'L9' } });
  });

  // @spec RPT-RUBRIC-009
  it('labels the row with the name of the latest encounter in the period and lists the others as also recorded', () => {
    const value = figure('rubric.avg_rating', { rubricCode: 'L1' });
    expect(value.label).toBe('Opening and identity check');
    expect([...value.alsoRecordedAs].sort()).toEqual(['Greeting', 'Greeting and identity check']);
  });

  // @spec RPT-RUBRIC-009
  it('lists no other name when one name was recorded', () => {
    expect(figure('rubric.avg_rating', { rubricCode: 'L2' })).toMatchObject({ label: 'Needs assessment', alsoRecordedAs: [] });
  });

  // @spec RPT-RUBRIC-010
  it('shows the range of weightSnapshot values when they differ, and one weight when they do not', () => {
    expect(figure('rubric.avg_rating', { rubricCode: 'L1' }).weightRange).toEqual({ min: 10, max: 20 });
    expect(figure('rubric.avg_rating', { rubricCode: 'L2' }).weightRange).toEqual({ min: 30, max: 30 });
  });

  // @spec RPT-RUBRIC-011
  it('reports rubrics that are inactive or removed from the library', () => {
    // L2 is inactive in the library; L9 is not in it at all.
    expect(figure('rubric.avg_rating', { rubricCode: 'L2' }).value).toBe(5);
    expect(figure('rubric.rated_count', { rubricCode: 'L9' }).value).toBe(1);
    // With an empty library every figure and label is unchanged.
    expect(figure('rubric.avg_rating', { rubricCode: 'L1' }, { rubrics: [] })).toMatchObject({ value: 3.5, n: 4, label: 'Opening and identity check' });
  });

  // @spec RPT-RUBRIC-012
  it('uses the current library label only when the snapshot lacks a name', () => {
    // L1 snapshots carry names, so the library label "Library greeting label" is never used.
    expect(figure('rubric.avg_rating', { rubricCode: 'L1' }).label).not.toBe('Library greeting label');

    const unnamed = rated('EV-407', { encounterLocal: '2026-09-18T10:00', results: { L5: result(4, null, 10) } });
    expect(figure('rubric.avg_rating', { rubricCode: 'L5' }, { evaluations: [unnamed] }).label).toBe('Closing summary and next steps');
  });
});
