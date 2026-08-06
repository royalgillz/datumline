// @vitest-environment node
//
// API tests for the review drill rows of slice 5 through
// POST /api/reports/queries/drilldown over the seeded store: the decision
// rows of review.return_reasons with their cited reasons and targets, the
// drill of a `target` group (G111), the rating pair rows of
// review.ratings_changed (G113), the QAS guard on the agreement drill-downs
// (G114), and the no_reason_code exclusion drill-down (G112).
//
// Staged under tests/_pending/api/reports/; the 5a pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Why work is returned; Ratings changed in review; Drill rows and Row
// fields; Failures) and decisions G111 to G114 of
// docs/research/slice5/decisions-5.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor. Since sub-slice 2h every seeded return cites one code
// on a rubric code and one on the whole evaluation, and reworked evaluations
// are resubmitted and decided again, so the store holds validated reworked
// review cycles.
//
// Contract the tests fix where the designs leave the shape open:
//   - the metrics and drill-down shapes of rpt-test-server.js;
//   - a decision row of review.return_reasons carries `returnReasons`, the
//     decision's frozen entries `{ code, labelSnapshot, target, nameSnapshot }`,
//     `nameSnapshot` the rubric's nameSnapshot in the returned version for a
//     rubric target and null otherwise;
//   - a `target` group drills with `group` = its `groupKey`;
//   - a rating pair row is `{ rowType: 'rating_pair', id:
//     '<evaluationId>:<validatingDecisionId>:<rubricCode>', version,
//     evaluationId, rubricCode, nameSnapshot, submittedRating,
//     validatedRating, submittedVersionNumber, validatedVersionNumber,
//     decidedAtIso }` with no QAS field;
//   - part `excluded` with group `no_reason_code` drills to decision rows,
//     fingerprinted as the figure's `drill.fingerprints.excluded`.
//
// The last test inserts an evaluation into this file's temporary store, so it
// runs last.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { drillBodyFor, expectedTotalOf, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const KEY = 'review.return_reasons';
const AGREEMENT_KEYS = Object.freeze(['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa']);
const VALIDATING = Object.freeze(['not_escalated', 'assigned_to_operations']);

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Stored records

const liveEvaluations = () => server.records('evaluations').filter((e) => !e.deleted);
const evaluationById = (id) => server.records('evaluations').find((e) => e.id === id);

function storedReturns() {
  return liveEvaluations().flatMap((evaluation) => (evaluation.reviewDecisions ?? []).filter((d) => d.decision === 'returned_for_rework').map((decision) => ({ evaluation, decision })));
}

/** The first seeded return entry with a rubric target, and one on the whole evaluation. */
function seededEntries() {
  const entries = storedReturns().flatMap(({ decision }) => decision.returnReasonCodes);
  return { rubric: entries.find((e) => e.target !== null), whole: entries.find((e) => e.target === null) };
}

/** The submitted version number of the cycle a validating decision closes: the version its first return decided. */
function submittedVersionOf(evaluation, validating) {
  const decisions = evaluation.reviewDecisions;
  const end = decisions.findIndex((d) => d.id === validating.id);
  let start = end - 1;
  while (start >= 0 && !VALIDATING.includes(decisions[start].decision)) start -= 1;
  return decisions.slice(start + 1, end).find((d) => d.decision === 'returned_for_rework')?.versionNumber ?? null;
}

const metric = (reasonCode) => ({ key: KEY, params: { reasonCode } });

async function figureOf(body, roleKey = 'administrator') {
  const figures = await server.figuresAs(roleKey, body);
  return { figures, value: figures.data.values[0] };
}

// ---------------------------------------------------------------------------
// Decision rows of review.return_reasons

describe('the decision rows of review.return_reasons', () => {
  // @spec RPT-REVIEW-017, RPT-DRILL-015
  it('drills to as many decision rows as the figure counts, each with its evaluation, decision time, decider and the cited targets of the code', async () => {
    const { rubric } = seededEntries();
    const request = { metrics: [metric(rubric.code)], ...SEEDED_PERIOD };
    const { figures, value } = await figureOf(request);
    expect(value.value).toBeGreaterThan(0);
    const drill = await server.drillAllAs('administrator', drillBodyFor(figures, value, 'population', { request }));
    expect(drill.total).toBe(expectedTotalOf(value, 'population'));
    expect(drill.metas[0].changedSinceFigure).toBe(false);
    for (const row of drill.rows) {
      const evaluation = evaluationById(row.evaluationId);
      const decision = evaluation.reviewDecisions.find((d) => d.id === row.id);
      expect(decision, row.id).toBeDefined();
      expect(row, row.id).toMatchObject({ rowType: 'decision', decision: 'returned_for_rework', decidedAtIso: decision.decidedAtIso, decidedByUserId: decision.decidedByUserId });
      const returnedVersion = evaluation.versions[decision.versionNumber - 1];
      const cited = decision.returnReasonCodes.filter((e) => e.code === rubric.code);
      expect(cited.length, row.id).toBeGreaterThan(0);
      expect(row.returnReasons, row.id).toEqual(
        expect.arrayContaining(
          cited.map((e) =>
            expect.objectContaining({
              code: e.code,
              labelSnapshot: e.labelSnapshot,
              target: e.target,
              nameSnapshot: e.target !== null && returnedVersion.content.results?.[e.target] ? returnedVersion.content.results[e.target].nameSnapshot : null,
            }),
          ),
        ),
      );
    }
  });

  // @spec RPT-REVIEW-020, RPT-DRILL-015
  it('drills each target group with group set to its key, to the returns citing the code for that target', async () => {
    const { rubric, whole } = seededEntries();
    for (const code of [rubric.code, whole.code]) {
      const request = { metrics: [metric(code)], ...SEEDED_PERIOD, groupBy: 'target' };
      const figures = await server.figuresAs('administrator', request);
      expect(figures.data.rows.length, code).toBeGreaterThan(0);
      for (const row of figures.data.rows.slice(0, 3)) {
        const value = row.metrics[0];
        const drill = await server.drillAllAs('administrator', drillBodyFor(figures, value, 'population', { request: SEEDED_PERIOD, group: row.groupKey }));
        expect(drill.total, `${code} ${row.groupKey}`).toBe(value.value);
        const target = row.groupKey === 'whole_evaluation' ? null : row.groupKey;
        for (const drillRow of drill.rows) {
          const decision = evaluationById(drillRow.evaluationId).reviewDecisions.find((d) => d.id === drillRow.id);
          expect(decision.returnReasonCodes.some((e) => e.code === code && e.target === target), `${code} ${row.groupKey} ${drillRow.id}`).toBe(true);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Rating pair rows

describe('the rating pair rows of review.ratings_changed', () => {
  // @spec RPT-DRILL-015, RPT-DRILL-025
  it('drills to rating pair rows matching the stored versions and validating decisions, as many as the figure counts', async () => {
    const rubricCode = seededEntries().rubric.target;
    const request = { metrics: [{ key: 'review.ratings_changed', params: { rubricCode } }], ...SEEDED_PERIOD };
    const { figures, value } = await figureOf(request);
    expect(value.denominator, 'the seed validates reworked cycles').toBeGreaterThan(0);
    for (const part of ['numerator', 'denominator']) {
      const drill = await server.drillAllAs('administrator', drillBodyFor(figures, value, part, { request }));
      expect(drill.total, part).toBe(expectedTotalOf(value, part));
      for (const row of drill.rows) {
        const [evaluationId, decisionId, code] = row.id.split(':');
        const evaluation = evaluationById(evaluationId);
        const validating = evaluation.reviewDecisions.find((d) => d.id === decisionId);
        expect(VALIDATING, row.id).toContain(validating.decision);
        const submittedVersionNumber = submittedVersionOf(evaluation, validating);
        const submitted = evaluation.versions[submittedVersionNumber - 1].content.results[code];
        const validated = evaluation.versions[validating.versionNumber - 1].content.results[code];
        expect(row, row.id).toMatchObject({
          rowType: 'rating_pair',
          version: evaluation.version,
          evaluationId,
          rubricCode,
          nameSnapshot: validated.nameSnapshot,
          submittedRating: submitted.rating,
          validatedRating: validated.rating,
          submittedVersionNumber,
          validatedVersionNumber: validating.versionNumber,
          decidedAtIso: validating.decidedAtIso,
        });
        if (part === 'numerator') expect(row.submittedRating, row.id).not.toBe(row.validatedRating);
      }
    }
  });

  // @spec RPT-DRILL-025, RPT-AGREE-010
  it('carries no QAS field and no QAS name or ID on any rating pair row', async () => {
    const qas = (await server.sessionFor('qas')).user;
    const rubricCode = seededEntries().rubric.target;
    for (const key of AGREEMENT_KEYS) {
      const request = { metrics: [{ key, params: { rubricCode } }], ...SEEDED_PERIOD };
      const { figures, value } = await figureOf(request, 'qa_lead');
      const part = value.drill.parts.includes('denominator') ? 'denominator' : value.drill.parts[0];
      const drill = await server.drillAllAs('qa_lead', drillBodyFor(figures, value, part, { request }));
      expect(drill.rows.length, key).toBeGreaterThan(0);
      for (const row of drill.rows) {
        expect(row.rowType, key).toBe('rating_pair');
        expect(Object.keys(row).filter((name) => /qas/i.test(name)), `${key} ${row.id}`).toEqual([]);
        const text = JSON.stringify(row);
        expect(text.includes(qas.id) || text.includes(qas.name), `${key} ${row.id}`).toBe(false);
      }
    }
  });

  // @spec RPT-AGREE-010
  it('refuses the drill-down of an agreement figure filtered by QAS with 422 at the filter', async () => {
    const qas = (await server.sessionFor('qas')).user;
    const rubricCode = seededEntries().rubric.target;
    for (const key of AGREEMENT_KEYS) {
      const request = { metrics: [{ key, params: { rubricCode } }], ...SEEDED_PERIOD };
      const { figures, value } = await figureOf(request);
      const body = drillBodyFor(figures, value, value.drill.parts[0], { request });
      for (const name of ['qasUserId', 'assignedQasUserId']) {
        const res = await server.drillAs('administrator', { ...body, filter: { [name]: qas.id } });
        expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
        expect(Object.keys(res.body.error.fields), `${key} ${name}: ${res.text}`).toContain(`filter.${name}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The no_reason_code exclusion (runs last: it writes to the store)

describe('a return without a return reason code', () => {
  // @spec RPT-REVIEW-019, RPT-VALUE-023, RPT-DRILL-027, RPT-DRILL-028
  it('is excluded as no_reason_code and drills through part excluded to its decision rows', async () => {
    const { rubric } = seededEntries();
    const request = { metrics: [metric(rubric.code)], ...SEEDED_PERIOD };
    const { value: before } = await figureOf(request);
    expect(before.excluded?.no_reason_code ?? 0).toBe(0);
    expect(before.drill.fingerprints.excluded).toBeUndefined();

    // A live copy of a returned evaluation whose returns carry no code. The
    // return decisions of an existing record are append-only, so the copy is
    // inserted, with fresh decision IDs.
    const source = storedReturns()[0].evaluation;
    let serial = 0;
    const reviewDecisions = source.reviewDecisions.map((d) =>
      d.decision === 'returned_for_rework' ? { ...structuredClone(d), id: `HIS-${testUlid(990000 + (serial += 1))}`, returnReasonCodes: [] } : structuredClone(d),
    );
    const emptied = reviewDecisions.filter((d) => d.decision === 'returned_for_rework').map((d) => d.id);
    const { value: insertedId } = await server.repo.transact(
      async (tx) => {
        const id = await tx.allocateId('evaluation');
        await tx.insert('evaluations', { ...structuredClone(source), id, reviewDecisions });
        return id;
      },
      // A store edit outside any job: a job transaction may not write evaluations (DATA-JOB-038).
      { source: 'system', actor: { system: true, jobName: null }, requestId: null },
    );

    const { figures, value } = await figureOf(request);
    expect(value.value, 'a return with no code counts for no code').toBe(before.value);
    expect(value.excluded.no_reason_code).toBe(emptied.length);
    expect(value.drill.parts).toEqual(before.drill.parts);
    expect(value.drill.fingerprints.excluded).toMatch(/^[0-9a-f]{16}$/);

    const body = { ...drillBodyFor(figures, value, 'population', { request }), part: 'excluded', group: 'no_reason_code', fp: value.drill.fingerprints.excluded };
    const drill = await server.drillAllAs('administrator', body);
    expect(drill.total).toBe(emptied.length);
    expect(drill.rows.map((row) => row.id).sort()).toEqual([...emptied].sort());
    for (const row of drill.rows) expect(row, row.id).toMatchObject({ rowType: 'decision', evaluationId: insertedId, decision: 'returned_for_rework' });
    expect(drill.metas[0].changedSinceFigure).toBe(false);
  });
});
