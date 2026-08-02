// @vitest-environment node
//
// API tests for the evaluation list read, GET /api/evaluations (sub-slice
// 3a, area A4): the EvaluationSummary row, the list envelope with meta.total
// and meta.excluded, RPT's filters as EvaluationFilter decodes them, the
// sort keys with their tie-breakers, cursor paging and the validation
// errors. Read as the Administrator unless a test says otherwise, so every
// row is the full projection (the latest version view for a returned
// evaluation). Visibility by reader is in list-visibility.test.js.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Endpoints:
// GET /api/evaluations and EvaluationSummary), docs/intent/reporting/
// reporting-design.md (All Evaluations List and Filters: Query, Columns and
// sorting) and docs/intent/data-platform/data-platform-design.md (list
// conventions: ids with meta.missing, cursor, limit 1 to 200,
// 422 VALIDATION_FAILED at query.<name>). Decision G29 of
// docs/research/slice3/decisions-3.md: the route parses the query with
// decodeEvaluationFilter and evaluates slaLiveState at the request time.
//
// Assumptions where no design fixes the detail:
//   - the EvaluationSummary encounter fields are the content fields
//     `encounterTypeId`, `encounterLocal`, `encounterAtIso` and `timezone`,
//     flat on the row like `careNavigatorId`;
//   - `allowedActions` on the row is the array of action keys (strings);
//   - "status order" is the lifecycle order of EVALUATION_STATUSES;
//   - rows with no value for the sort key sort last in both directions, and a
//     descending sort otherwise reverses the whole order, tie-breakers
//     included (reporting design, Columns and sorting).
//
// The scenario (eval-list-scenario.js) is built once for the file; the clock
// moves only in the last describe block.
//
// Test data only: every name and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EVALUATION_STATUSES } from '../../../src/domain/constants.js';
import { parseEvaluationNumber } from '../../../src/domain/ids.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { attemptLiveState } from '../../../src/domain/sla.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { keysDeep } from '../../helpers/server/eval-pipeline-server.js';
import { idsOf, LIST_ENCOUNTERS, startEvalListScenario } from '../../helpers/server/eval-list-scenario.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const SORT_KEYS = Object.freeze(['slaUrgency', 'updatedAtIso', 'submittedAtIso', 'encounterDate', 'score', 'status', 'evaluationNumber']);
const SCORED_STATUSES = 'submitted,assigned_ops,coaching_delivered,closed';
const ATTEMPT_VIEW_KEYS = Object.freeze([
  'attemptId',
  'stageType',
  'liveState',
  'startedAtIso',
  'deadlineIso',
  'dueSoonAtIso',
  'followUpAtIso',
  'allowanceBusinessHours',
  'calendarSnapshot',
  'currentOwner',
  'missingOwnerReason',
]);

let s;
let ids;

beforeAll(async () => {
  s = await startEvalListScenario();
  ids = s.ids;
}, 240000);

afterAll(async () => {
  await s?.close();
});

/** GET /api/evaluations as the Administrator, one page of up to 200 rows. */
function adminList(query = {}) {
  return s.listAs('admin', { limit: 200, ...query });
}

/** The row IDs as the Administrator, checked to answer 200. */
async function adminIds(query = {}) {
  const res = await adminList(query);
  expect(res.status, res.text).toBe(200);
  return idsOf(res);
}

/** The scenario IDs of the given keys, sorted. */
function idSet(...keys) {
  return keys.map((key) => ids[key]).sort();
}

function sorted(list) {
  return [...list].sort();
}

/** The open SLA attempts of a stored evaluation. */
function openAttempts(record) {
  return (record.slaAttempts ?? []).filter((attempt) => attempt.closedAtIso === null);
}

/** The slaLiveState key of a stored evaluation at an instant. */
function liveStateKey(record, nowIso) {
  const open = openAttempts(record);
  if (open.length === 0) return 'no_open_attempt';
  if (open.length > 1) return 'multiple_open_attempts';
  return attemptLiveState(open[0], nowIso);
}

/** The slaUrgency order of list rows, from the stored attempts and the rows' updatedAtIso. */
function slaUrgencyOrder(rows) {
  return rows
    .map((row) => {
      const record = s.h.evaluation(row.id);
      const open = openAttempts(record);
      return {
        id: row.id,
        group: open.length > 0 ? 0 : record.status === 'closed' ? 2 : 1,
        deadline: open.length > 0 ? Math.min(...open.map((a) => Date.parse(a.deadlineIso))) : 0,
        updated: Date.parse(row.updatedAtIso),
        n: parseEvaluationNumber(row.id),
      };
    })
    .sort((a, b) => a.group - b.group || a.deadline - b.deadline || b.updated - a.updated || b.n - a.n)
    .map((entry) => entry.id);
}

/** Asserts that keyOf(row) never decreases (or never increases for `desc`) along the rows. */
function expectMonotonic(rows, keyOf, desc = false) {
  for (let i = 1; i < rows.length; i += 1) {
    const a = keyOf(rows[i - 1]);
    const b = keyOf(rows[i]);
    if (desc) expect(a >= b, `${rows[i - 1].id} (${a}) before ${rows[i].id} (${b})`).toBe(true);
    else expect(a <= b, `${rows[i - 1].id} (${a}) before ${rows[i].id} (${b})`).toBe(true);
  }
}

describe('envelope and EvaluationSummary rows', () => {
  // @spec RPT-LIST-006, EVAL-API-010
  it('answers the standard list envelope plus meta.total and meta.excluded', async () => {
    const res = await adminList();
    const body = expectReadEnvelope(res, { list: true });
    expect(Number.isInteger(body.meta.total)).toBe(true);
    expect(body.meta.total).toBe(body.data.length);
    expect(body.meta.excluded).toEqual(expect.any(Object));
    expect(Array.isArray(body.meta.excluded)).toBe(false);
    expect(body.meta.nextCursor).toBeNull();
  });

  // @spec EVAL-API-010, RPT-LIST-031
  it('returns a full row with the EvaluationSummary fields taken from the record', async () => {
    const rows = (await adminList()).body.data;
    const row = rows.find((r) => r.id === ids.submittedRedFlag);
    const stored = s.stored('submittedRedFlag');
    const attempt = openAttempts(stored)[0];

    expect(row).toMatchObject({
      id: ids.submittedRedFlag,
      version: stored.version,
      status: 'submitted',
      programCode: 'HAVEN',
      careNavigatorId: s.fixture.careNavigators.blake.id,
      careNavigatorNameSnapshot: 'Blake Both',
      qasUserId: s.ACC.qas.id,
      assignedQasUserId: s.ACC.qas.id,
      assignedOpsUserId: null,
      score: 96,
      scoreClassification: 'meets_standard',
      effectiveSeverity: 'high',
      mrnMasked: maskMrn(stored.content.mrn),
      encounterTypeId: s.fixture.encounterTypes.outbound.id,
      encounterLocal: LIST_ENCOUNTERS.submittedRedFlag,
      encounterAtIso: '2026-10-01T02:30:00.000Z',
      timezone: 'America/New_York',
      updatedAtIso: stored.updatedAtIso,
    });
    expect(row.flags).toEqual([{ code: 'RF-02', kind: 'red_flag' }]);
    expect(Array.isArray(row.allowedActions)).toBe(true);
    for (const key of row.allowedActions) expect(typeof key).toBe('string');
    expect(Object.keys(row.activeAttempt).sort()).toEqual([...ATTEMPT_VIEW_KEYS].sort());
    expect(row.activeAttempt).toMatchObject({ attemptId: attempt.id, stageType: 'qa_lead_review', deadlineIso: attempt.deadlineIso });
  });

  // @spec EVAL-API-010
  it('gives activeAttempt null when no attempt is open', async () => {
    const rows = (await adminList()).body.data;
    for (const key of ['draftNoEncounter', 'closedAccepted', 'closedNotEscalated']) {
      expect(rows.find((r) => r.id === ids[key]).activeAttempt, key).toBeNull();
    }
    expect(rows.find((r) => r.id === ids.draftLive).activeAttempt.stageType).toBe('qas_submission');
  });

  // @spec EVAL-API-010, EVAL-ACTIVE-011
  it('carries no active time and no full MRN on any row', async () => {
    const rows = (await adminList()).body.data;
    const keys = keysDeep(rows);
    for (const key of keys) expect(key).not.toMatch(/^active(Time|Seconds)/i);
    expect(keys.has('mrn')).toBe(false);
  });

  // @spec EVAL-API-010
  it('reads by ids in the order named and lists the absent ones in meta.missing', async () => {
    const res = await adminList({ ids: [ids.submittedTop, 'EV-999999', ids.submittedRedFlag] });
    const body = expectReadEnvelope(res, { list: true });
    expect(idsOf(res)).toEqual([ids.submittedTop, ids.submittedRedFlag]);
    expect(body.meta.missing).toEqual(['EV-999999']);
  });

  // @spec EVAL-API-010, RPT-LIST-006
  it('pages with limit and keeps meta.total as the count across all pages', async () => {
    const all = await adminIds();
    const res = await s.listAs('admin', { limit: 2 });
    const body = expectReadEnvelope(res, { list: true });
    expect(body.data).toHaveLength(2);
    expect(typeof body.meta.nextCursor).toBe('string');
    expect(body.meta.total).toBe(all.length);
  });

  // @spec EVAL-API-010
  it('rejects a limit outside 1 to 200 at query.limit', async () => {
    for (const limit of [0, 201, 'ten']) {
      expectErrorEnvelope(await s.listAs('admin', { limit }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.limit'] });
    }
  });
});

describe('filters', () => {
  // @spec RPT-LIST-008
  it('matches every status when status is absent', async () => {
    const rows = (await adminList()).body.data;
    expect(sorted(new Set(rows.map((r) => r.status)))).toEqual(sorted(EVALUATION_STATUSES));
  });

  // @spec RPT-LIST-026
  it('matches any of several comma-separated values', async () => {
    expect(sorted(await adminIds({ status: 'returned' }))).toEqual(idSet('returned', 'returnedToQas2'));
    expect(sorted(await adminIds({ status: 'submitted,closed' }))).toEqual(
      idSet('submittedTop', 'submittedRedFlag', 'submittedCritical', 'otherSubmitted', 'closedAccepted', 'closedNotEscalated'),
    );
  });

  // @spec RPT-LIST-011
  it('matches careNavigatorId on the current record', async () => {
    expect(await adminIds({ careNavigatorId: s.fixture.careNavigators.blake.id })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ careNavigatorId: s.fixture.careNavigators.jordanA.id })).toEqual([ids.submittedCritical]);
    expect(await adminIds({ careNavigatorId: s.fixture.careNavigators.emery.id })).toEqual([ids.otherSubmitted]);
  });

  // @spec RPT-LIST-012
  it('matches qasUserId on the authoring QAS', async () => {
    expect(await adminIds({ qasUserId: s.ACC.qas2.id })).toEqual([ids.draftQas2]);
    expect(await adminIds({ qasUserId: s.ACC.outsider.id })).toEqual([ids.otherSubmitted]);
    expect(await adminIds({ qasUserId: s.ACC.qas.id })).toContain(ids.returnedToQas2);
  });

  // @spec RPT-LIST-048
  it('matches qasUserId=me and assignedQasUserId=me as the caller', async () => {
    for (const param of ['qasUserId', 'assignedQasUserId']) {
      const byMe = await s.listAs('qas2', { limit: 200, [param]: 'me' });
      const byId = await s.listAs('qas2', { limit: 200, [param]: s.ACC.qas2.id });
      expect(byMe.status, byMe.text).toBe(200);
      expect(idsOf(byMe)).toEqual(idsOf(byId));
      expect(idsOf(byMe).length).toBeGreaterThan(0);
    }
  });

  // @spec RPT-LIST-048
  it('matches opsAssigneeUserId=me as the Operational Personnel caller, as My coaching asks', async () => {
    const byMe = await s.listAs('ops2', { limit: 200, opsAssigneeUserId: 'me' });
    const byId = await s.listAs('ops2', { limit: 200, opsAssigneeUserId: s.ACC.ops2.id });
    expect(byMe.status, byMe.text).toBe(200);
    expect(idsOf(byMe)).toEqual(idsOf(byId));
    expect(idsOf(byMe)).toContain(ids.movedToOps2);
  });

  // @spec RPT-LIST-013
  it('matches assignedQasUserId on the QAS assigned now', async () => {
    expect(sorted(await adminIds({ assignedQasUserId: s.ACC.qas2.id }))).toEqual(idSet('draftQas2', 'returnedToQas2'));
    expect(await adminIds({ assignedQasUserId: s.ACC.qas.id })).not.toContain(ids.returnedToQas2);
  });

  // @spec RPT-LIST-015
  it('matches scoreClassification, with unclassified matching drafts', async () => {
    expect(await adminIds({ scoreClassification: 'critical' })).toEqual([ids.submittedCritical]);
    const meets = await adminIds({ scoreClassification: 'meets_standard' });
    expect(meets).toEqual(expect.arrayContaining([ids.submittedTop, ids.submittedRedFlag]));
    expect(meets).not.toContain(ids.submittedCritical);
    const unclassified = await adminIds({ scoreClassification: 'unclassified' });
    expect(unclassified).toEqual(expect.arrayContaining([ids.draftLive, ids.draftNoEncounter, ids.draftTwin, ids.draftQas2]));
    expect(unclassified).not.toContain(ids.submittedTop);
  });

  // @spec RPT-LIST-042
  it('matches effectiveSeverity on the current record, and a never-submitted draft matches no value', async () => {
    expect(await adminIds({ effectiveSeverity: 'high' })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ effectiveSeverity: 'critical' })).toEqual([ids.submittedCritical]);
    const any = await adminIds({ effectiveSeverity: 'meets_standard,medium,high,critical' });
    for (const key of ['draftLive', 'draftNoEncounter', 'draftTwin', 'draftQas2']) expect(any).not.toContain(ids[key]);
    expect(any).toContain(ids.submittedTop);
  });

  // @spec RPT-LIST-016
  it('matches counted true and false on whether a counted version exists', async () => {
    const countedKeys = ['assignedOps', 'coachingDelivered', 'closedAccepted', 'closedNotEscalated', 'movedToOps2'];
    const all = await adminIds();
    expect(sorted(await adminIds({ counted: 'true' }))).toEqual(idSet(...countedKeys));
    const countedIds = new Set(countedKeys.map((key) => ids[key]));
    expect(sorted(await adminIds({ counted: 'false' }))).toEqual(sorted(all.filter((id) => !countedIds.has(id))));
  });

  // @spec RPT-LIST-017
  it('matches redFlag and criticalFailure on any, none or flag codes', async () => {
    expect(await adminIds({ redFlag: 'any' })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ redFlag: 'RF-02' })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ redFlag: 'RF-03' })).toEqual([]);
    expect(await adminIds({ redFlag: 'RF-02,RF-03' })).toEqual([ids.submittedRedFlag]);
    const noRed = await adminIds({ redFlag: 'none' });
    expect(noRed).not.toContain(ids.submittedRedFlag);
    expect(noRed).toEqual(expect.arrayContaining([ids.submittedTop, ids.submittedCritical]));

    expect(await adminIds({ criticalFailure: 'any' })).toEqual([ids.submittedCritical]);
    expect(await adminIds({ criticalFailure: 'CF-01' })).toEqual([ids.submittedCritical]);
    const noCritical = await adminIds({ criticalFailure: 'none' });
    expect(noCritical).not.toContain(ids.submittedCritical);
    expect(noCritical).toContain(ids.submittedRedFlag);
  });

  // @spec RPT-LIST-018
  it('matches encounterTypeId on the current record', async () => {
    expect(await adminIds({ encounterTypeId: s.fixture.encounterTypes.outbound.id })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ encounterTypeId: s.fixture.encounterTypes.transfer.id })).toEqual([ids.submittedCritical]);
  });

  // @spec RPT-LIST-019
  it('matches inclusive encounter date keys in the frozen evaluation timezone', async () => {
    // submittedRedFlag: 2026-09-30T22:30 in New York, 2026-10-01 in UTC.
    expect(await adminIds({ encounterFromDate: '2026-09-30', encounterToDate: '2026-09-30' })).toEqual([ids.submittedRedFlag]);
    expect(await adminIds({ encounterFromDate: '2026-10-01', encounterToDate: '2026-10-01' })).toEqual([ids.submittedTop]);
    expect(await adminIds({ encounterToDate: '2026-09-15' })).toEqual([ids.submittedCritical]);
    const fromOct2 = await adminIds({ encounterFromDate: '2026-10-02' });
    expect(fromOct2).toContain(ids.draftLive);
    for (const key of ['submittedTop', 'submittedRedFlag', 'submittedCritical']) expect(fromOct2).not.toContain(ids[key]);
  });

  // @spec RPT-LIST-019
  it('treats an empty bound as unbounded', async () => {
    expect(await adminIds({ encounterFromDate: '', encounterToDate: '2026-09-15' })).toEqual([ids.submittedCritical]);
    expect(sorted(await adminIds({ encounterFromDate: '2026-10-02', encounterToDate: '' }))).toEqual(
      sorted(await adminIds({ encounterFromDate: '2026-10-02' })),
    );
  });

  // @spec RPT-LIST-020
  it('excludes records without an encounter date-time while a bound is set and counts them in meta.excluded', async () => {
    const bounded = await adminList({ encounterFromDate: '2020-01-01' });
    expect(bounded.status).toBe(200);
    expect(bounded.body.meta.excluded.missing_encounter_date).toBe(2);
    expect(idsOf(bounded)).not.toContain(ids.draftNoEncounter);
    expect(idsOf(bounded)).not.toContain(ids.draftTwin);

    const unbounded = await adminList();
    expect(unbounded.body.meta.excluded.missing_encounter_date ?? 0).toBe(0);
    expect(idsOf(unbounded)).toEqual(expect.arrayContaining([ids.draftNoEncounter, ids.draftTwin]));
  });

  // @spec RPT-LIST-021
  it('matches slaLiveState on the open attempt at the request time, including no_open_attempt', async () => {
    const all = await adminIds();
    const nowIso = s.h.clock.nowIso();
    for (const state of ['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts']) {
      const expected = all.filter((id) => liveStateKey(s.h.evaluation(id), nowIso) === state);
      expect(sorted(await adminIds({ slaLiveState: state })), state).toEqual(sorted(expected));
    }
    expect(await adminIds({ slaLiveState: 'no_open_attempt' })).toEqual(
      expect.arrayContaining([ids.draftNoEncounter, ids.closedAccepted, ids.closedNotEscalated]),
    );
  });

  // @spec RPT-LIST-043
  it('matches closedFromIso on closed evaluations closed at or after the instant', async () => {
    const accepted = s.stored('closedAccepted').closure.atIso;
    const notEscalated = s.stored('closedNotEscalated').closure.atIso;
    expect(Date.parse(accepted)).toBeLessThan(Date.parse(notEscalated));
    expect(await adminIds({ closedFromIso: notEscalated })).toEqual([ids.closedNotEscalated]);
    expect(sorted(await adminIds({ closedFromIso: accepted }))).toEqual(idSet('closedAccepted', 'closedNotEscalated'));
    expect(await adminIds({ closedFromIso: new Date(Date.parse(notEscalated) + 1).toISOString() })).toEqual([]);
  });

  // @spec RPT-LIST-027
  it('rejects unknown parameters and values with 422 listing every failing parameter', async () => {
    const res = await s.listAs('admin', { colour: 'red', status: 'archived', counted: 'yes', sort: 'careNavigatorName' });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['query.colour', 'query.counted', 'query.sort', 'query.status'],
    });
  });

  // @spec RPT-LIST-028
  it('rejects encounterFromDate later than encounterToDate on encounterToDate', async () => {
    const res = await s.listAs('admin', { encounterFromDate: '2026-10-02', encounterToDate: '2026-10-01' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.encounterToDate'] });
  });

  // @spec EVAL-ACTIVE-011
  it('offers no sort or filter on active time', async () => {
    expectErrorEnvelope(await s.listAs('admin', { sort: 'activeSeconds' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.sort'] });
    expectErrorEnvelope(await s.listAs('admin', { activeSeconds: '60' }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['query.activeSeconds'],
    });
  });
});

describe('sorting', () => {
  // @spec RPT-LIST-035
  it('sorts by slaUrgency when sort is absent', async () => {
    expect(await adminIds()).toEqual(await adminIds({ sort: 'slaUrgency' }));
  });

  // @spec RPT-LIST-036, RPT-LIST-037
  it('orders by the earliest open deadline, then no open attempt, then closed, with ties by updatedAtIso and number descending', async () => {
    const rows = (await adminList({ sort: 'slaUrgency' })).body.data;
    expect(rows.map((r) => r.id)).toEqual(slaUrgencyOrder(rows));
    // The twins share updatedAtIso, so the higher evaluation number comes first.
    const order = rows.map((r) => r.id);
    expect(s.stored('draftTwin').updatedAtIso).toBe(s.stored('draftNoEncounter').updatedAtIso);
    expect(order.indexOf(ids.draftTwin)).toBeLessThan(order.indexOf(ids.draftNoEncounter));
  });

  // @spec RPT-LIST-032, RPT-LIST-034
  it('sorts score as a number, not as text', async () => {
    const asc = (await adminList({ status: SCORED_STATUSES, sort: 'score' })).body.data;
    expectMonotonic(asc, (r) => r.score);
    // Scores 40, 96 and 100: as text "100" would sort before "40" and "96".
    expect(asc[0].id).toBe(ids.submittedCritical);
    expect(asc.at(-1).score).toBe(100);
    expect(asc.map((r) => r.id)).toContain(ids.submittedTop);
    const desc = (await adminList({ status: SCORED_STATUSES, sort: '-score' })).body.data;
    expectMonotonic(desc, (r) => r.score, true);
    expect(desc[0].score).toBe(100);
    expect(desc.at(-1).id).toBe(ids.submittedCritical);
  });

  // @spec RPT-LIST-032, RPT-LIST-034
  it('sorts updatedAtIso and submittedAtIso as instants', async () => {
    const updated = (await adminList({ sort: 'updatedAtIso' })).body.data;
    expectMonotonic(updated, (r) => Date.parse(r.updatedAtIso));
    const updatedDesc = (await adminList({ sort: '-updatedAtIso' })).body.data;
    expectMonotonic(updatedDesc, (r) => Date.parse(r.updatedAtIso), true);
    const submitted = (await adminList({ status: SCORED_STATUSES, sort: 'submittedAtIso' })).body.data;
    expectMonotonic(submitted, (r) => Date.parse(s.h.evaluation(r.id).submittedAtIso));
  });

  // @spec RPT-LIST-032, RPT-LIST-034
  it('sorts encounterDate on the date key in the evaluation timezone', async () => {
    const rows = (await adminList({ status: SCORED_STATUSES, sort: 'encounterDate' })).body.data;
    expectMonotonic(rows, (r) => s.h.evaluation(r.id).content.encounterLocal.slice(0, 10));
    expect(rows.slice(0, 3).map((r) => r.id)).toEqual([ids.submittedCritical, ids.submittedRedFlag, ids.submittedTop]);
  });

  // @spec RPT-LIST-032, RPT-LIST-034
  it('sorts status in status order and evaluationNumber as a number', async () => {
    const byStatus = (await adminList({ sort: 'status' })).body.data;
    expectMonotonic(byStatus, (r) => EVALUATION_STATUSES.indexOf(r.status));
    const byNumber = (await adminList({ sort: 'evaluationNumber' })).body.data;
    expectMonotonic(byNumber, (r) => parseEvaluationNumber(r.id));
    const byNumberDesc = (await adminList({ sort: '-evaluationNumber' })).body.data;
    expect(byNumberDesc.map((r) => r.id)).toEqual(byNumber.map((r) => r.id).reverse());
  });

  // @spec RPT-LIST-046, RPT-LIST-032
  it('puts rows with no sort value last in both directions, reversing the number tie-breaker on a descending sort', async () => {
    const valueOf = {
      score: (r) => (typeof r.score === 'number' ? r.score : null),
      encounterDate: (r) => (r.encounterAtIso && r.encounterLocal ? r.encounterLocal.slice(0, 10) : null),
      submittedAtIso: (r) => {
        const at = s.h.evaluation(r.id).submittedAtIso;
        return at ? Date.parse(at) : null;
      },
    };
    for (const [key, keyOf] of Object.entries(valueOf)) {
      for (const desc of [false, true]) {
        const sort = desc ? `-${key}` : key;
        const rows = (await adminList({ sort })).body.data;
        const firstEmpty = rows.findIndex((r) => keyOf(r) === null);
        expect(firstEmpty, `${sort}: some row has no value`).toBeGreaterThan(0);
        const valued = rows.slice(0, firstEmpty);
        const empty = rows.slice(firstEmpty);
        expect(empty.every((r) => keyOf(r) === null), `${sort}: no valued row after an empty one`).toBe(true);
        expectMonotonic(valued, keyOf, desc);
        const numbers = empty.map((r) => parseEvaluationNumber(r.id));
        expect(numbers, `${sort}: empty rows by number`).toEqual([...numbers].sort((a, b) => (desc ? b - a : a - b)));
      }
    }
    // The draft twins have no score: ascending keeps the lower number first, descending the higher.
    const asc = (await adminIds({ sort: 'score' })).filter((id) => id === ids.draftTwin || id === ids.draftNoEncounter);
    const desc = (await adminIds({ sort: '-score' })).filter((id) => id === ids.draftTwin || id === ids.draftNoEncounter);
    expect(desc).toEqual([...asc].reverse());
    expect(desc).toHaveLength(2);
  });

  // @spec RPT-LIST-046
  it('reverses the whole ascending order on a descending sort, tie-breakers included, for valued and empty rows alike', async () => {
    const valueOf = {
      updatedAtIso: (r) => (r.updatedAtIso ? Date.parse(r.updatedAtIso) : null),
      score: (r) => (typeof r.score === 'number' ? r.score : null),
      encounterDate: (r) => (r.encounterAtIso && r.encounterLocal ? r.encounterLocal.slice(0, 10) : null),
      submittedAtIso: (r) => {
        const at = s.h.evaluation(r.id).submittedAtIso;
        return at ? Date.parse(at) : null;
      },
    };
    let ties = 0;
    for (const [key, keyOf] of Object.entries(valueOf)) {
      const ascRows = (await adminList({ sort: key })).body.data;
      const descRows = (await adminList({ sort: `-${key}` })).body.data;
      const split = (rows) => [rows.filter((r) => keyOf(r) !== null).map((r) => r.id), rows.filter((r) => keyOf(r) === null).map((r) => r.id)];
      const [ascValued, ascEmpty] = split(ascRows);
      const [descValued, descEmpty] = split(descRows);
      expect(descValued, `-${key}: valued rows`).toEqual([...ascValued].reverse());
      expect(descEmpty, `-${key}: empty rows`).toEqual([...ascEmpty].reverse());
      const values = ascRows.map(keyOf).filter((v) => v !== null);
      ties += values.length - new Set(values).size;
    }
    // At least one sort key has equal values, so the tie-breaker is exercised.
    expect(ties).toBeGreaterThan(0);
  });

  // @spec RPT-LIST-038, RPT-LIST-025, RPT-LIST-006
  it('pages every sort without overlap, matching the unpaged order and meta.total', async () => {
    for (const key of SORT_KEYS) {
      for (const sort of [key, `-${key}`]) {
        const full = await adminIds({ sort });
        const { rows, pages } = await s.listAllAs('admin', { sort }, { limit: 3 });
        const paged = rows.map((r) => r.id);
        expect(new Set(paged).size, sort).toBe(paged.length);
        expect(paged, sort).toEqual(full);
        for (const page of pages) expect(page.body.meta.total, sort).toBe(full.length);
      }
    }
  });

  // @spec RPT-LIST-029
  it('rejects a cursor issued for another sort or filter at query.cursor', async () => {
    const first = await s.listAs('admin', { sort: 'updatedAtIso', limit: 2 });
    const cursor = first.body.meta.nextCursor;
    expect(typeof cursor).toBe('string');

    const next = await s.listAs('admin', { sort: 'updatedAtIso', limit: 2, cursor });
    expect(next.status, next.text).toBe(200);
    for (const id of idsOf(next)) expect(idsOf(first)).not.toContain(id);

    for (const query of [{ sort: 'score' }, { sort: 'updatedAtIso', status: 'draft' }, { sort: 'updatedAtIso', counted: 'true' }]) {
      const res = await s.listAs('admin', { ...query, limit: 2, cursor });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.cursor'] });
    }
  });
});

describe('request time and store epoch', () => {
  // @spec RPT-LIST-021
  it('evaluates slaLiveState at the time of each request', async () => {
    const attempt = openAttempts(s.stored('submittedCritical'))[0];
    const before = liveStateKey(s.stored('submittedCritical'), s.h.clock.nowIso());
    expect(before).not.toBe('overdue_follow_up');
    expect(await adminIds({ slaLiveState: 'overdue_follow_up' })).not.toContain(ids.submittedCritical);

    s.h.setClock(new Date(Date.parse(attempt.followUpAtIso) + 60 * 1000).toISOString());
    expect(liveStateKey(s.stored('submittedCritical'), s.h.clock.nowIso())).toBe('overdue_follow_up');
    expect(await adminIds({ slaLiveState: 'overdue_follow_up' })).toContain(ids.submittedCritical);
    expect(await adminIds({ slaLiveState: before })).not.toContain(ids.submittedCritical);
  });

  // @spec RPT-LIST-029
  it('rejects a cursor issued under another store epoch at query.cursor', async () => {
    const first = await s.listAs('admin', { sort: 'evaluationNumber', limit: 2 });
    const cursor = first.body.meta.nextCursor;
    expect(typeof cursor).toBe('string');
    const newEpoch = testUlid(901, Date.parse('2026-10-05T00:00:00.000Z'));
    await s.reload((document) => {
      document.meta.storeEpoch = newEpoch;
    });
    const res = await s.listAs('admin', { sort: 'evaluationNumber', limit: 2, cursor });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.cursor'] });
  }, 60000);
});
