// @vitest-environment node
//
// API tests for the RPT work counts behind My Work and the Insights pages
// (sub-slice 3c, area C4): POST /api/reports/queries/metrics for each role's
// work counts over the seeded store, checked against the stored records
// (the formula of each count, the role stage rules, the live-state split),
// their drill through POST /api/reports/queries/drilldown, the absent
// comparison, the roles that need no `reports.read`, and the
// `meta.nextChangeAtIso` of each role's KPI counts.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Work counts (as of the evaluation instant); Evaluation instant;
// Computation and Delivery; API Summary) and its RPT-WORK specs, decision G7
// of docs/research/slice3/decisions-3.md (the work counts each role's My Work
// KPI rail shows), SLA's `attemptLiveState` and RECUR's case visibility.
//
// Servers, both on a copy of the same fullSeed() run with the clock frozen at
// the seed anchor (SEEDED_SERVER_START_ISO):
//   - rpt-test-server.js startRptServer: the production assembly plus `rpt`;
//     `queryAs(roleKey, name, body)` posts /api/reports/queries/<name> as the
//     seeded account of that role key; `records(collection)` and `repo` as
//     startSeededAppServer gives them;
//   - work-test-server.js startSeededWorkServer: the production assembly plus
//     `work`; `myWorkAs(roleKey)` and `sessionFor(roleKey)`.
// Records are selected from the store by query, never by a hard-coded ID.
//
// Contract the tests fix where the designs leave the shape open (each read
// goes through one helper below, so a change of shape is made in one place):
//   - the metrics body is `{ metrics: [{ key, params }] }`; the response is
//     `200 { data: { values }, meta: { storeEpoch, storeRev, nextChangeAtIso } }`
//     with `values[i]` the MetricValue (or MetricError) of `metrics[i]`;
//   - a split figure carries `split` (group key to count); live-state splits
//     carry every LIVE_STATE_BUCKETS key;
//   - the drilldown body is the figure's drill target
//     `{ key, params, part, group? }` plus the figure's `asOfIso`,
//     `storeEpoch` and the part's fingerprint `fp`, with DATA's `cursor`
//     and `limit`; the response is DATA's list envelope `200 { data: rows,
//     meta }` with `meta.total`, `meta.nextCursor` and
//     `meta.changedSinceFigure`; an evaluation row names its evaluation in
//     `evaluationId` (or `id`), a case row its case in `caseId` (or `id`).
//
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { LIVE_STATE_BUCKETS, METRICS } from '../../../src/domain/metrics.js';
import { isActiveCase } from '../../../src/domain/recurrence.js';
import { attemptLiveState } from '../../../src/domain/sla.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { startRptServer } from '../../helpers/server/rpt-test-server.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, SEEDED_SERVER_START_ISO } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { startSeededWorkServer } from '../../helpers/server/work-test-server.js';

const TEST_MS = 120_000;

/** Decision G7: the work counts each role's My Work KPI rail shows. */
const KPI_COUNTS = Object.freeze({
  qas: Object.freeze(['queue.my_drafts', 'queue.my_returned']),
  ops_personnel: Object.freeze(['queue.my_coaching']),
  qa_lead: Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue']),
  ops_lead: Object.freeze(['queue.open_operations', 'queue.overdue', 'queue.recurrence_routed']),
  program_director: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.recurrence_routed']),
  administrator: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.awaiting_review']),
});

/** Every work count each role's own work describes (its KPI counts, its Insights counts, and its own Due Soon and Overdue). */
const ROLE_COUNTS = Object.freeze({
  qas: Object.freeze(['queue.my_drafts', 'queue.my_returned', 'queue.due_soon', 'queue.overdue']),
  ops_personnel: Object.freeze(['queue.my_coaching', 'queue.due_soon', 'queue.overdue']),
  qa_lead: Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.due_soon', 'queue.overdue', 'queue.critical_open', 'queue.recurrence_active']),
  ops_lead: Object.freeze(['queue.open_operations', 'queue.due_soon', 'queue.overdue', 'queue.recurrence_routed']),
  program_director: Object.freeze(['queue.due_soon', 'queue.overdue', 'queue.critical_open', 'queue.recurrence_routed']),
  administrator: Object.freeze([
    'queue.awaiting_review',
    'queue.awaiting_verification',
    'queue.open_operations',
    'queue.due_soon',
    'queue.overdue',
    'queue.critical_open',
    'queue.recurrence_active',
    'queue.recurrence_routed',
  ]),
});

const QA_LEAD_STAGES = Object.freeze(['qa_lead_review', 'qa_lead_verification']);
const STAGES_OF_ROLE = Object.freeze({
  qas: Object.freeze(['qas_submission', 'qas_rework']),
  qa_lead: QA_LEAD_STAGES,
  ops_personnel: Object.freeze(['ops_coaching']),
  ops_lead: Object.freeze(['ops_coaching']),
  program_director: QA_LEAD_STAGES,
});

let run;
let rpt = null;
let work = null;

beforeAll(async () => {
  run = await fullSeed();
  rpt = await startRptServer({ run });
  work = await startSeededWorkServer({ run, clockIso: SEEDED_SERVER_START_ISO });
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await rpt?.close();
  await work?.close();
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Request and response helpers (the contract above)

function metricsAs(role, keys) {
  return rpt.queryAs(role, 'metrics', { metrics: keys.map((key) => ({ key, params: {} })) });
}

function valuesOf(res) {
  return res.body.data.values;
}

/** Every page of a drill-down, as one response: `{ status, text, body: { data: rows, meta } }` (meta of the first page). */
async function drillAs(role, value, storeEpoch, { group } = {}) {
  const body = {
    key: value.key,
    params: value.params ?? {},
    part: 'population',
    ...(group !== undefined ? { group } : {}),
    asOfIso: value.asOfIso,
    storeEpoch,
    fp: value.drill.fingerprints.population,
    limit: 200,
  };
  const first = await rpt.queryAs(role, 'drilldown', body);
  const rows = [...(first.body?.data ?? [])];
  let page = first;
  while (page.status === 200 && page.body.meta.nextCursor) {
    page = await rpt.queryAs(role, 'drilldown', { ...body, cursor: page.body.meta.nextCursor });
    rows.push(...(page.body?.data ?? []));
  }
  return { status: page.status, text: page.text, body: { data: rows, meta: first.body?.meta } };
}

function rowIdsOf(res) {
  return res.body.data.map((row) => row.evaluationId ?? row.caseId ?? row.id).sort();
}

/** The MetricValues of a role's counts; throws unless the query answers 200 with no MetricError. */
async function figuresOf(role, keys) {
  const res = await metricsAs(role, keys);
  if (res.status !== 200) throw new Error(`Metrics of ${role} answered ${res.status}: ${res.text}`);
  const values = valuesOf(res);
  for (const value of values) if (value.error) throw new Error(`${role} ${value.key}: ${JSON.stringify(value.error)}`);
  return { res, values, byKey: Object.fromEntries(values.map((v) => [v.key, v])) };
}

// ---------------------------------------------------------------------------
// The oracle: each count computed from the stored records

async function meOf(role) {
  const session = await work.sessionFor(role);
  return rpt.records('users').find((u) => u.id === session.user.id);
}

const sorted = (ids) => [...ids].sort();
const isLive = (e) => !e.deleted;
const openAttemptsOf = (e) => (e.slaAttempts ?? []).filter((a) => a.closedAtIso === null);
const currentOwnerOf = (attempt) => attempt.ownershipHistory.find((entry) => entry.releasedAtIso === null) ?? null;

function inScope(me, programCode) {
  return me.role === 'administrator' || me.programCodes.includes(programCode);
}

/** The live-state bucket of an evaluation at `asOfIso`. */
function bucketOf(evaluation, asOfIso) {
  const open = openAttemptsOf(evaluation);
  if (open.length === 0) return 'no_open_attempt';
  if (open.length > 1) return 'multiple_open_attempts';
  return attemptLiveState(open[0], asOfIso);
}

/** Whether the open attempt of an evaluation counts toward queue.due_soon and queue.overdue for `me` (RPT-WORK-012 to 017). */
function stageCounts(me, attempt) {
  if (!inScope(me, attempt.programCode)) return false;
  if (me.role === 'administrator') return true;
  if (!STAGES_OF_ROLE[me.role].includes(attempt.stageType)) return false;
  const owner = currentOwnerOf(attempt);
  switch (me.role) {
    case 'qas':
    case 'ops_personnel':
      return owner?.ownerKind === 'user' && owner.ownerUserId === me.id;
    case 'qa_lead':
      return owner?.ownerKind === 'role_pool' || owner?.ownerUserId === me.id;
    default:
      return true;
  }
}

function liveStateIds(me, asOfIso, states) {
  return rpt
    .records('evaluations')
    .filter(isLive)
    .filter((e) => {
      const open = openAttemptsOf(e);
      if (open.length !== 1 || !stageCounts(me, open[0])) return false;
      const state = attemptLiveState(open[0], asOfIso);
      if (me.role === 'program_director') return state === 'overdue_follow_up' && states.includes('overdue_follow_up');
      return states.includes(state);
    })
    .map((e) => e.id);
}

/** The expected record IDs of a work count for `me` at `asOfIso`. */
function expectedIds(key, me, asOfIso) {
  const evaluations = rpt.records('evaluations').filter(isLive).filter((e) => inScope(me, e.programCode));
  const cases = rpt.records('recurrenceCases').filter((c) => inScope(me, c.programCode));
  const ids = (list) => sorted(list.map((r) => r.id));
  switch (key) {
    case 'queue.my_drafts':
      return ids(evaluations.filter((e) => e.status === 'draft' && e.assignedQasUserId === me.id));
    case 'queue.my_returned':
      return ids(evaluations.filter((e) => e.status === 'returned' && e.assignedQasUserId === me.id));
    case 'queue.my_coaching':
      return ids(evaluations.filter((e) => e.status === 'assigned_ops' && e.assignedOpsUserId === me.id));
    case 'queue.awaiting_review':
      return ids(evaluations.filter((e) => e.status === 'submitted'));
    case 'queue.awaiting_verification':
      return ids(evaluations.filter((e) => e.status === 'coaching_delivered'));
    case 'queue.open_operations':
      // Coaching delivered waits on the QA Lead, not on Operations (RPT-WORK-009).
      return ids(evaluations.filter((e) => e.status === 'assigned_ops'));
    case 'queue.critical_open':
      return ids(evaluations.filter((e) => e.status !== 'draft' && e.status !== 'closed' && e.effectiveSeverity === 'critical'));
    case 'queue.due_soon':
      return sorted(liveStateIds(me, asOfIso, ['due_soon']));
    case 'queue.overdue':
      return sorted(liveStateIds(me, asOfIso, ['overdue', 'overdue_follow_up']));
    case 'queue.recurrence_active':
      return ids(cases.filter((c) => isActiveCase(c.status) && (me.role === 'administrator' || me.role === 'qa_lead' || (c.routings ?? []).length > 0)));
    case 'queue.recurrence_routed':
      return ids(cases.filter((c) => c.status === 'routed'));
    default:
      throw new Error(`No oracle for ${key}`);
  }
}

// ---------------------------------------------------------------------------

describe('the seeded servers', () => {
  it('run on one clock over the same store', () => {
    expect(rpt.clock.nowIso()).toBe(SEEDED_SERVER_START_ISO);
    expect(work.nowIso()).toBe(SEEDED_SERVER_START_ISO);
    expect(rpt.records('evaluations').length).toBe(work.records('evaluations').length);
    expect(rpt.records('evaluations').length).toBeGreaterThan(0);
  });
});

describe('POST /api/reports/queries/metrics: work counts per role', () => {
  // @spec RPT-WORK-001, RPT-WORK-029
  it.each(SEEDED_ROLE_KEYS)('serves %s its My Work KPI counts (decision G7) as of the evaluation instant, each a count with no comparison', async (role) => {
    const keys = KPI_COUNTS[role];
    const { res, values } = await figuresOf(role, keys);
    expect(res.body.meta).toMatchObject({ storeEpoch: rpt.repo.storeEpoch() });
    expect(res.body.meta).toHaveProperty('nextChangeAtIso');
    expect(values.map((v) => v.key)).toEqual([...keys]);
    for (const value of values) {
      expect(value.asOfIso).toBe(SEEDED_SERVER_START_ISO);
      expect(value.unit).toBe('count');
      expect(Number.isInteger(value.value) && value.value >= 0).toBe(true);
      expect(value.comparison).toBeNull();
    }
  }, TEST_MS);

  // @spec RPT-WORK-002
  it.each(['qas', 'ops_personnel'])('serves %s, a role without reports.read, the work counts its own work describes', async (role) => {
    expect(capabilitiesFor(role)).not.toContain('reports.read');
    const res = await metricsAs(role, ROLE_COUNTS[role]);
    expect(res.status).toBe(200);
    expect(valuesOf(res).map((v) => v.key)).toEqual([...ROLE_COUNTS[role]]);
    for (const value of valuesOf(res)) expect(value.error, value.key).toBeUndefined();
  }, TEST_MS);

  // @spec RPT-WORK-002
  // A role without reports.read is refused every count outside its Roles
  // column; a report reader is allowed every metric (reporting design,
  // Decisions: "Own-work counts for report readers"), so for it the column is
  // asserted through the catalog roles its counts are allowed by.
  it.each(SEEDED_ROLE_KEYS)('makes each work count of the Roles column available to %s by its catalog roles, and refuses the others to a role without reports.read', async (role) => {
    const queueKeys = Object.keys(METRICS).filter((key) => key.startsWith('queue.'));
    expect(queueKeys).toHaveLength(11);
    expect(queueKeys.filter((key) => METRICS[key].roles.includes(role)).sort()).toEqual([...ROLE_COUNTS[role]].sort());
    const reader = capabilitiesFor(role).includes('reports.read');
    for (const key of queueKeys) {
      const res = await metricsAs(role, [key]);
      if (ROLE_COUNTS[role].includes(key) || reader) {
        expect(res.status, `${role} ${key}: ${res.text}`).toBe(200);
        expect(valuesOf(res)[0].error, `${role} ${key}`).toBeUndefined();
      } else {
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', fields: ['metrics.0.key'], details: { action: 'reports.metrics' } });
      }
    }
  }, TEST_MS);

  // @spec RPT-WORK-003, RPT-WORK-004, RPT-WORK-005, RPT-WORK-006, RPT-WORK-007, RPT-WORK-009, RPT-WORK-010, RPT-WORK-011, RPT-WORK-012, RPT-WORK-013, RPT-WORK-014, RPT-WORK-015, RPT-WORK-016, RPT-WORK-017, RPT-WORK-018, RPT-WORK-019, RPT-WORK-020, RPT-WORK-029
  it.each(SEEDED_ROLE_KEYS)('gives %s each work count of its role equal to the stored records that meet the count definition', async (role) => {
    const me = await meOf(role);
    const { byKey } = await figuresOf(role, ROLE_COUNTS[role]);
    for (const key of ROLE_COUNTS[role]) {
      const value = byKey[key];
      expect(value.value, `${role} ${key}`).toBe(expectedIds(key, me, value.asOfIso).length);
      expect(value.comparison, `${role} ${key}`).toBeNull();
    }
    if (role === 'program_director') expect(byKey['queue.due_soon'].value).toBe(0);
  }, TEST_MS);

  // @spec RPT-WORK-008
  it('splits the Operational Personnel queue.my_coaching into New and Returned to me, summing to the count', async () => {
    const { byKey } = await figuresOf('ops_personnel', ['queue.my_coaching']);
    const value = byKey['queue.my_coaching'];
    expect(Object.keys(value.split).sort()).toEqual(['new', 'returned_to_me']);
    expect(value.split.new + value.split.returned_to_me).toBe(value.value);
  }, TEST_MS);

  // @spec RPT-WORK-005, RPT-WORK-006, RPT-WORK-021, RPT-WORK-022, RPT-WORK-023, RPT-WORK-025
  it.each(['qa_lead', 'administrator'])('splits the %s review and verification queues by live state, matching the stored attempts and summing to the total', async (role) => {
    const me = await meOf(role);
    const keys = ['queue.awaiting_review', 'queue.awaiting_verification'];
    const { byKey } = await figuresOf(role, keys);
    for (const key of keys) {
      const value = byKey[key];
      const expected = Object.fromEntries(LIVE_STATE_BUCKETS.map((bucket) => [bucket, 0]));
      const byId = new Map(rpt.records('evaluations').map((e) => [e.id, e]));
      for (const id of expectedIds(key, me, value.asOfIso)) expected[bucketOf(byId.get(id), value.asOfIso)] += 1;
      expect(value.split, `${role} ${key}`).toEqual(expected);
      expect(Object.values(value.split).reduce((sum, n) => sum + n, 0)).toBe(value.value);
    }
  }, TEST_MS);
});

describe('POST /api/reports/queries/drilldown: the drill behind a work count', () => {
  // @spec RPT-WORK-027
  it.each(SEEDED_ROLE_KEYS)('drills each %s KPI count at the figure asOfIso and storeEpoch to rows that reproduce it', async (role) => {
    const me = await meOf(role);
    const { res, values } = await figuresOf(role, KPI_COUNTS[role]);
    const storeEpoch = res.body.meta.storeEpoch;
    for (const value of values) {
      const drill = await drillAs(role, value, storeEpoch);
      expect(drill.status, `${role} ${value.key}: ${drill.text}`).toBe(200);
      expect(drill.body.meta.changedSinceFigure).toBe(false);
      expect(drill.body.data).toHaveLength(value.value);
      expect(rowIdsOf(drill), `${role} ${value.key}`).toEqual(expectedIds(value.key, me, value.asOfIso));
    }
  }, TEST_MS);

  // @spec RPT-WORK-024, RPT-WORK-027
  it('drills each live-state group of queue.awaiting_review to its own evaluations, Data issue buckets included', async () => {
    const { res, byKey } = await figuresOf('qa_lead', ['queue.awaiting_review']);
    const value = byKey['queue.awaiting_review'];
    const all = [];
    for (const bucket of LIVE_STATE_BUCKETS) {
      const drill = await drillAs('qa_lead', value, res.body.meta.storeEpoch, { group: bucket });
      expect(drill.status, `${bucket}: ${drill.text}`).toBe(200);
      expect(drill.body.data, bucket).toHaveLength(value.split[bucket]);
      const ids = rowIdsOf(drill);
      for (const id of ids) expect(bucketOf(rpt.records('evaluations').find((e) => e.id === id), value.asOfIso), id).toBe(bucket);
      all.push(...ids);
    }
    const me = await meOf('qa_lead');
    expect(sorted(all)).toEqual(expectedIds('queue.awaiting_review', me, value.asOfIso));
  }, TEST_MS);

  // @spec RPT-WORK-008, RPT-WORK-027
  it('drills the New and Returned to me rounds of queue.my_coaching to rows that reproduce each group', async () => {
    const { res, byKey } = await figuresOf('ops_personnel', ['queue.my_coaching']);
    const value = byKey['queue.my_coaching'];
    const ids = [];
    for (const group of ['new', 'returned_to_me']) {
      const drill = await drillAs('ops_personnel', value, res.body.meta.storeEpoch, { group });
      expect(drill.status, `${group}: ${drill.text}`).toBe(200);
      expect(drill.body.data, group).toHaveLength(value.split[group]);
      ids.push(...rowIdsOf(drill));
    }
    const me = await meOf('ops_personnel');
    expect(sorted(ids)).toEqual(expectedIds('queue.my_coaching', me, value.asOfIso));
  }, TEST_MS);
});

describe('meta.nextChangeAtIso of the My Work counts', () => {
  /** Every dueSoonAtIso, deadlineIso and followUpAtIso of an open SLA attempt in the store. */
  function openAttemptInstants() {
    const instants = new Set();
    for (const evaluation of rpt.records('evaluations')) {
      for (const attempt of evaluation.slaAttempts ?? []) {
        if (attempt.closedAtIso) continue;
        for (const iso of [attempt.dueSoonAtIso, attempt.deadlineIso, attempt.followUpAtIso]) if (iso) instants.add(iso);
      }
    }
    return instants;
  }

  // The rail's counts carry their own next change (RPT-INSTANT-006), which
  // the KPI rail refetches at; it is not the myWork query's item instant
  // (reporting design, Work counts; Decisions row "Next change of the KPI
  // rail counts").
  // @spec RPT-WORK-030
  it.each(SEEDED_ROLE_KEYS)('for %s is the earliest next change of its KPI counts, each an open attempt instant', async (role) => {
    const counts = await metricsAs(role, KPI_COUNTS[role]);
    expect(counts.status).toBe(200);
    const value = counts.body.meta.nextChangeAtIso;
    const instants = openAttemptInstants();
    const alone = [];
    for (const key of KPI_COUNTS[role]) {
      const one = await metricsAs(role, [key]);
      expect(one.status, key).toBe(200);
      const iso = one.body.meta.nextChangeAtIso;
      if (iso !== null) {
        expect(iso > SEEDED_SERVER_START_ISO, `${role} ${key}: ${iso}`).toBe(true);
        expect(instants.has(iso), `${role} ${key}: ${iso} is no open attempt instant`).toBe(true);
        alone.push(iso);
      }
    }
    expect(value, role).toBe(alone.length === 0 ? null : alone.sort()[0]);
  }, TEST_MS);

  // Each count's own instant is the earliest at which that count or a bucket
  // of its split changes: unchanged a minute before it, changed a minute after.
  // A new sign-in at each moved clock, since a session lasts at most 8 hours.
  // @spec RPT-WORK-030
  it('is, for every KPI count of every role, the earliest instant at which the count or its split changes', async () => {
    const MINUTE_MS = 60_000;
    const figureAt = async (role, key, iso) => {
      rpt.setClock(iso);
      const { client } = await rpt.signInAs(role);
      const res = await client.query('reports', 'metrics', { metrics: [{ key, params: {} }] });
      expect(res.status, `${role} ${key} at ${iso}: ${res.text}`).toBe(200);
      const [figure] = valuesOf(res);
      return JSON.stringify({ value: figure.value, split: figure.split ?? null });
    };
    let checked = 0;
    try {
      for (const role of SEEDED_ROLE_KEYS) {
        for (const key of KPI_COUNTS[role]) {
          rpt.setClock(SEEDED_SERVER_START_ISO);
          const res = await metricsAs(role, [key]);
          const iso = res.body.meta.nextChangeAtIso;
          if (iso === null) continue;
          const start = await figureAt(role, key, SEEDED_SERVER_START_ISO);
          const before = await figureAt(role, key, new Date(Date.parse(iso) - MINUTE_MS).toISOString());
          const after = await figureAt(role, key, new Date(Date.parse(iso) + MINUTE_MS).toISOString());
          expect(before, `${role} ${key} a minute before ${iso}`).toBe(start);
          expect(after, `${role} ${key} a minute after ${iso}`).not.toBe(start);
          checked += 1;
        }
      }
    } finally {
      rpt.setClock(SEEDED_SERVER_START_ISO);
    }
    expect(checked, 'some KPI count of the seeded store changes with time').toBeGreaterThan(0);
  }, 300_000);
});
