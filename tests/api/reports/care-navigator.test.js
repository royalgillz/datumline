// @vitest-environment node
//
// API tests for the Care Navigator overview and profile queries (sub-slice
// 3e, area E5): POST /api/reports/queries/careNavigatorOverview and
// POST /api/reports/queries/careNavigatorProfile, who may call them, what
// each overview column and profile section holds (checked against the
// metrics query and the stored records, never against hand-copied numbers),
// the "Needs support first" order, the trend window and Direction, the
// Operational Personnel rules (open under assignment history, compute only
// over visible evaluations, no program average, no Flags and recurrence
// section, 404 otherwise), QAS refusal, program scope from each evaluation
// or case, and the absence of any MRN.
//
// Staged under tests/_pending/api/reports/; the 3e pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Care Navigator Views: overview table, profile; Period basis and time
// zones: Trend anchor; The MetricValue contract; Quality and Recurrence
// metrics; API Summary), docs/intent/identity-access/identity-access-design.md
// (IAM-VIS-009, IAM-VIS-033), docs/intent/evaluation-workflow (EVAL-VIS-020)
// and docs/intent/master-data (MDATA-VIS-010), with decisions G22 (module
// server/services/reports/careNavigators.js), G23 (strict bodies with the
// drill-target names) and G54 (the overview rows the Insights bundle embeds)
// of docs/research/slice3/decisions-3.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock
// frozen at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The
// seeded store holds one program (HAVEN) and one account per role. The tests
// that change figures through the test seam `commit` run last, in the final
// describe; the one earlier change adds a Care Navigator with no evaluations
// (strangerCareNavigator), which changes no figure.
//
// Contract the tests fix where the reporting design leaves the shape open:
//   - overview request `{ preset?, fromDate?, toDate?, programCodes? }`;
//     response `{ data: { asOfIso, trendWindow: { fromWeek, toWeek }, rows },
//     meta: { storeEpoch, storeRev, nextChangeAtIso } }`, each row
//     `{ careNavigatorId, name, evaluations, avgScore, trend, direction,
//     redFlagOccurrences, criticalFailureOccurrences, activeCases,
//     lastEvaluated }`: the figures are MetricValues (quality.evaluations,
//     quality.avg_score, quality.red_flag_occurrences,
//     quality.critical_failure_occurrences, queue.recurrence_active), `trend`
//     the 8 weekly quality.avg_score MetricValues in week order (a point's
//     week is its basis.fromDate), `direction` 'up' | 'steady' | 'down' |
//     null and `lastEvaluated` a date key or null; rows arrive in the
//     default order;
//   - profile request `{ careNavigatorId, preset?, fromDate?, toDate?,
//     programCodes? }`; response `{ data: { careNavigatorId, asOfIso, basis,
//     header, trend, rubrics, strengths, developmentFocus,
//     flagsAndRecurrence?, coaching }, meta }`:
//       basis 'program' (reports.read roles) or 'own_evaluations'
//         (Operational Personnel);
//       header `{ name, programCodes, status, evaluations,
//         evaluationsAllTime, avgScore, redFlagOccurrences,
//         criticalFailureOccurrences, activeCases?, lastEvaluated }`;
//       trend `{ window: { fromWeek, toWeek }, points }` as the overview's;
//       rubrics `[{ rubricCode, label, careNavigator, programAverage? }]`
//         (rubric.avg_rating for the Care Navigator, and for the program);
//       strengths and developmentFocus: arrays of two rubric codes, or null
//         when omitted;
//       flagsAndRecurrence `{ occurrences, cases: [{ id, flagCode,
//         requiredActionKey, status }] }`, absent for Operational Personnel;
//         occurrences: one entry per deduplicated Red Flag or Critical
//         Failure occurrence in the period (the two header counts summed);
//       coaching `{ rounds: [{ evaluationId, outcome, focus,
//         correctiveAction }], scoreChangeAfter }`, outcome 'submitted' |
//         'returned' | 'accepted', scoreChangeAfter the
//         coaching.score_change_after MetricValue;
//   - a QAS profile request is 403 FORBIDDEN with details.action
//     'careNavigator.profile.read' (the action the context query names).
//
// Not covered here: the screens (tests/unit/insights/CareNavigatorProfile
// .test.jsx), the bundle embedding (insights-bundle.test.js, RPT-PAGE-002),
// the All Evaluations list behind the profile's Evaluations section
// (tests/api/evaluations/list-read.test.js).
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolvePeriod } from '../../../src/domain/metrics.js';
import { isActiveCase } from '../../../src/domain/recurrence.js';
import { countedVersion } from '../../../src/domain/workflow.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { REPORT_READER_ROLE_KEYS, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SEPTEMBER = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });
const DAY_MS = 24 * 60 * 60 * 1000;
const PROFILE_ACTION = 'careNavigator.profile.read';

let server;
let overview;
let opsUserId;

beforeAll(async () => {
  server = await startRptServer();
  overview = await overviewAs('qa_lead', SEPTEMBER);
  opsUserId = (await server.sessionFor('ops_personnel')).user.id;
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

async function overviewAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'careNavigatorOverview', body);
  if (res.status !== 200) throw new Error(`careNavigatorOverview as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

async function profileAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'careNavigatorProfile', body);
  if (res.status !== 200) throw new Error(`careNavigatorProfile as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

/** The metrics query grouped by Care Navigator: Map careNavigatorId -> metrics in request order. */
async function byCareNavigator(roleKey, keys, request) {
  const body = await server.figuresAs(roleKey, { metrics: keys.map((key) => ({ key, params: {} })), ...request, groupBy: 'care_navigator' });
  return new Map(body.data.rows.map((row) => [row.groupKey, row.metrics]));
}

/** One metric for one Care Navigator through the metrics query's filter. */
async function figureFor(roleKey, key, params, careNavigatorId, request) {
  const body = await server.figuresAs(roleKey, { metrics: [{ key, params }], ...request, filter: { careNavigatorId } });
  return body.data.values[0];
}

/** The parts of a MetricValue two computations of the same figure must share. */
const essence = (figure) => ({
  key: figure.key,
  value: figure.value,
  n: figure.n,
  display: figure.display,
  smallSample: figure.smallSample,
  numerator: figure.numerator,
  denominator: figure.denominator,
});

const evaluations = () => server.records('evaluations');
const careNavigatorRecord = (id) => server.records('careNavigators').find((cn) => cn.id === id);

/** The counted version's Care Navigator, program and encounter date key, or null when not counted. */
function countedFacts(evaluation) {
  const version = countedVersion(evaluation);
  if (!version) return null;
  return {
    careNavigatorId: version.content?.careNavigatorId ?? null,
    programCode: version.programCode ?? evaluation.programCode,
    dateKey: typeof version.content?.encounterLocal === 'string' ? version.content.encounterLocal.slice(0, 10) : null,
  };
}

const inPeriod = (dateKey, { fromDate, toDate }) => dateKey !== null && dateKey >= fromDate && dateKey <= toDate;

/** The Care Navigator IDs any version or the current record of `evaluation` names. */
function namedCareNavigators(evaluation) {
  const ids = new Set();
  if (evaluation.careNavigatorId) ids.add(evaluation.careNavigatorId);
  for (const version of evaluation.versions ?? []) if (version?.content?.careNavigatorId) ids.add(version.content.careNavigatorId);
  return ids;
}

/** The current record's Care Navigator. */
const currentCareNavigatorOf = (evaluation) => evaluation.careNavigatorId ?? evaluation.versions?.at(-1)?.content?.careNavigatorId ?? null;

/** MDATA-VIS-010: current assignment, or closed with the user's accepted coaching. */
function visibleToOps(evaluation, userId) {
  if (evaluation.deleted) return false;
  if (evaluation.assignedOpsUserId === userId) return true;
  return evaluation.status === 'closed' && evaluation.closure?.kind === 'coaching_accepted' && evaluation.coachingResponse?.submittedByUserId === userId;
}

/** IAM-VIS-009: some evaluation whose assignment history holds the user names the Care Navigator. */
function opsMayOpen(careNavigatorId, userId) {
  return evaluations().some((e) => (e.opsAssigneeUserIds ?? []).includes(userId) && namedCareNavigators(e).has(careNavigatorId));
}

/** Monday date key of the ISO week holding `dateKey`. */
function mondayOf(dateKey) {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  const day = new Date(ms).getUTCDay();
  return new Date(ms - ((day + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

const addDays = (dateKey, days) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The active recurrence cases of a Care Navigator whose program is in `programs` (null: any). */
function activeCasesOf(careNavigatorId, programs = null) {
  return server
    .records('recurrenceCases')
    .filter((c) => !c.deleted && c.careNavigatorId === careNavigatorId && isActiveCase(c.status) && (programs === null || programs.includes(c.programCode)));
}

/**
 * A store edit outside any job, for evaluation writes: the test seam
 * `server.commit` runs as a job, and a job transaction may not write
 * evaluations (DATA-JOB-038); drilldown.test.js edits evaluations the same way.
 */
function storeEdit(work) {
  return server.repo.transact(work, { source: 'system', actor: { system: true, jobName: null }, requestId: null });
}

/**
 * A live Care Navigator never named on an evaluation assigned to Operational
 * Personnel. The seed's one Operational Personnel user has assignment history
 * over every seeded Care Navigator, so when none exists one is added through
 * the test seam: a HAVEN Care Navigator with no evaluations, which changes no
 * figure of the overview.
 */
let addedStranger = null;
async function strangerCareNavigator() {
  const existing = server.records('careNavigators').find((cn) => !cn.deleted && !opsMayOpen(cn.id, opsUserId));
  if (existing) return existing;
  if (!addedStranger) {
    await server.commit(async (tx) => {
      const template = server.records('careNavigators').find((cn) => !cn.deleted);
      const id = tx.allocateId('CN');
      await tx.insert('careNavigators', { ...structuredClone(template), id, version: 1, name: 'Test Stranger Navigator', employeeId: null, programCodes: ['HAVEN'] });
      await tx.appendAudit({ action: 'care_navigator.created', entityType: 'care_navigator', entityId: id, programCode: null, details: {} });
      addedStranger = id;
    });
  }
  return server.records('careNavigators').find((cn) => cn.id === addedStranger);
}

function busiestRow(body = overview) {
  return [...body.data.rows].sort((a, b) => b.evaluations.value - a.evaluations.value)[0];
}

/** Every string anywhere in `node`, and every key. */
function walk(node, visit, path = '') {
  if (Array.isArray(node)) node.forEach((item, i) => walk(item, visit, `${path}.${i}`));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      visit({ key: k, path: `${path}.${k}` });
      walk(v, visit, `${path}.${k}`);
    }
  } else if (typeof node === 'string') visit({ text: node, path });
}

// ---------------------------------------------------------------------------

describe('who may call the Care Navigator queries', () => {
  // @spec RPT-API-006, RPT-CNAV-001
  it('serves the overview at POST /api/reports/queries/careNavigatorOverview to the reports.read roles and refuses QAS and Operational Personnel', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const res = await server.queryAs(roleKey, 'careNavigatorOverview', { preset: 'last_30_days' });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(Array.isArray(res.body.data.rows), roleKey).toBe(true);
      expect(res.body.meta).toEqual(expect.objectContaining({ storeEpoch: server.repo.storeEpoch(), storeRev: server.repo.storeRev() }));
    }
    for (const roleKey of ['qas', 'ops_personnel']) {
      expectErrorEnvelope(await server.queryAs(roleKey, 'careNavigatorOverview', { preset: 'last_30_days' }), { status: 403, code: 'FORBIDDEN' });
    }
  });

  // @spec RPT-PERIOD-018
  it('returns the resolved period and its anchoring zone with the overview and the profile', async () => {
    const timezone = server.repo.get('settings', 'settings').organization.timezone;
    const careNavigatorId = overview.data.rows[0].careNavigatorId;
    for (const request of [{ preset: 'last_30_days' }, { preset: 'current_month' }]) {
      const listed = await overviewAs('qa_lead', request);
      expect(listed.data.period, `overview ${request.preset}`).toEqual(resolvePeriod(request.preset, { asOfIso: listed.data.asOfIso, timezone }));
      const one = (await profileAs('qa_lead', { careNavigatorId, ...request })).data;
      expect(one.period, `profile ${request.preset}`).toEqual(resolvePeriod(request.preset, { asOfIso: one.asOfIso, timezone }));
    }
    expect(overview.data.period).toEqual({ preset: 'custom', ...SEPTEMBER, timezone });
    expect((await profileAs('qa_lead', { careNavigatorId, ...SEPTEMBER })).data.period).toEqual({ preset: 'custom', ...SEPTEMBER, timezone });
  });

  // @spec RPT-API-005, RPT-PROFILE-010, RPT-PROFILE-016
  it('serves the profile at POST /api/reports/queries/careNavigatorProfile to the reports.read roles and refuses a QAS with 403', async () => {
    const { careNavigatorId } = busiestRow();
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const res = await server.queryAs(roleKey, 'careNavigatorProfile', { careNavigatorId, ...SEPTEMBER });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(res.body.data.careNavigatorId).toBe(careNavigatorId);
      expect(res.body.data.basis).toBe('program');
    }
    expectErrorEnvelope(await server.queryAs('qas', 'careNavigatorProfile', { careNavigatorId, ...SEPTEMBER }), {
      status: 403,
      code: 'FORBIDDEN',
      details: { action: PROFILE_ACTION },
    });
  });

  // @spec RPT-API-005, IAM-VIS-033
  it('serves the profile to Operational Personnel for a Care Navigator on an evaluation ever assigned to them', async () => {
    const eligible = overview.data.rows.map((row) => row.careNavigatorId).find((id) => opsMayOpen(id, opsUserId));
    expect(eligible, 'the seed assigns Operational Personnel an evaluation of some Care Navigator').toBeDefined();
    const res = await server.queryAs('ops_personnel', 'careNavigatorProfile', { careNavigatorId: eligible, ...SEPTEMBER });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.basis).toBe('own_evaluations');
  });

  // @spec RPT-PROFILE-011
  it('answers 404 NOT_FOUND to Operational Personnel for a Care Navigator on no evaluation ever assigned to them', async () => {
    const stranger = await strangerCareNavigator();
    expect(stranger, 'a Care Navigator never on an evaluation assigned to Operational Personnel').toBeDefined();
    expectErrorEnvelope(await server.queryAs('ops_personnel', 'careNavigatorProfile', { careNavigatorId: stranger.id, ...SEPTEMBER }), {
      status: 404,
      code: 'NOT_FOUND',
    });
    // A reports.read role opens the same profile when the Care Navigator is on an evaluation in scope.
    if (evaluations().some((e) => namedCareNavigators(e).has(stranger.id))) {
      expect((await server.queryAs('qa_lead', 'careNavigatorProfile', { careNavigatorId: stranger.id, ...SEPTEMBER })).status).toBe(200);
    }
  });

  // @spec RPT-PROFILE-001
  it('takes a careNavigatorId, a period and program codes, and rejects a request without careNavigatorId', async () => {
    const { careNavigatorId } = busiestRow();
    for (const period of [SEPTEMBER, { preset: 'last_30_days' }, { preset: 'previous_quarter' }]) {
      const res = await server.queryAs('qa_lead', 'careNavigatorProfile', { careNavigatorId, ...period, programCodes: ['HAVEN'] });
      expect(res.status, `${JSON.stringify(period)}: ${res.text}`).toBe(200);
    }
    const september = (await profileAs('qa_lead', { careNavigatorId, ...SEPTEMBER, programCodes: ['HAVEN'] })).data;
    expect(september.header.evaluations.basis).toEqual(expect.objectContaining({ fromDate: SEPTEMBER.fromDate, toDate: SEPTEMBER.toDate }));
    expectErrorEnvelope(await server.queryAs('qa_lead', 'careNavigatorProfile', { ...SEPTEMBER }), { status: 422, code: 'VALIDATION_FAILED', fields: ['careNavigatorId'] });
  });
});

describe('Care Navigator overview rows', () => {
  // @spec RPT-CNAV-003, RPT-CNAV-004
  it('has one row per careNavigatorId with a counted evaluation in the period, labelled with the current master-data name', async () => {
    const expected = new Set();
    for (const evaluation of evaluations()) {
      const facts = countedFacts(evaluation);
      if (facts && facts.careNavigatorId && inPeriod(facts.dateKey, SEPTEMBER)) expected.add(facts.careNavigatorId);
    }
    const ids = overview.data.rows.map((row) => row.careNavigatorId);
    expect(new Set(ids).size, 'one row per careNavigatorId').toBe(ids.length);
    expect([...ids].sort()).toEqual([...expected].sort());
    for (const row of overview.data.rows) {
      expect(row.name, row.careNavigatorId).toBe(careNavigatorRecord(row.careNavigatorId).name);
    }
  });

  // @spec RPT-CNAV-005, RPT-CNAV-006, RPT-CNAV-012
  it('shows quality.evaluations, quality.avg_score (small sample under n = 3) and both flag occurrence counts per Care Navigator', async () => {
    const keys = ['quality.evaluations', 'quality.avg_score', 'quality.red_flag_occurrences', 'quality.critical_failure_occurrences'];
    const grouped = await byCareNavigator('qa_lead', keys, SEPTEMBER);
    for (const row of overview.data.rows) {
      const [evaluationsFigure, avgFigure, redFigure, criticalFigure] = grouped.get(row.careNavigatorId);
      expect(row.evaluations.key).toBe('quality.evaluations');
      expect(essence(row.evaluations), row.name).toEqual(essence(evaluationsFigure));
      expect(row.avgScore.key).toBe('quality.avg_score');
      expect(essence(row.avgScore), row.name).toEqual(essence(avgFigure));
      expect(row.avgScore.smallSample, row.name).toBe(row.avgScore.n < 3);
      expect(row.redFlagOccurrences.key).toBe('quality.red_flag_occurrences');
      expect(essence(row.redFlagOccurrences), row.name).toEqual(essence(redFigure));
      expect(row.criticalFailureOccurrences.key).toBe('quality.critical_failure_occurrences');
      expect(essence(row.criticalFailureOccurrences), row.name).toEqual(essence(criticalFigure));
    }
  });

  // @spec RPT-CNAV-013
  it('shows queue.recurrence_active: the Care Navigator\'s active recurrence cases', () => {
    for (const row of overview.data.rows) {
      expect(row.activeCases.key, row.name).toBe('queue.recurrence_active');
      expect(row.activeCases.value, row.name).toBe(activeCasesOf(row.careNavigatorId, ['HAVEN']).length);
    }
  });

  // @spec RPT-CNAV-014
  it('shows the most recent encounter date among the Care Navigator\'s counted evaluations in the period', () => {
    const latest = new Map();
    for (const evaluation of evaluations()) {
      const facts = countedFacts(evaluation);
      if (!facts || !inPeriod(facts.dateKey, SEPTEMBER)) continue;
      if (!latest.has(facts.careNavigatorId) || latest.get(facts.careNavigatorId) < facts.dateKey) latest.set(facts.careNavigatorId, facts.dateKey);
    }
    for (const row of overview.data.rows) expect(row.lastEvaluated, row.name).toBe(latest.get(row.careNavigatorId));
  });

  // @spec RPT-CNAV-007
  it('carries an 8-week trend of weekly quality.avg_score ending with the week of toDate, empty weeks as null values', async () => {
    const toWeek = mondayOf(SEPTEMBER.toDate);
    const fromWeek = addDays(toWeek, -49);
    expect(overview.data.trendWindow).toEqual({ fromWeek, toWeek });
    const weeks = Array.from({ length: 8 }, (_, i) => addDays(fromWeek, i * 7));

    const weekly = await server.figuresAs('qa_lead', {
      metrics: [{ key: 'quality.avg_score', params: {} }],
      fromDate: fromWeek,
      toDate: addDays(toWeek, 6),
      groupBy: 'week',
      filter: { careNavigatorId: busiestRow().careNavigatorId },
    });
    const weekValue = new Map(weekly.data.rows.map((row) => [row.groupKey, row.metrics[0]]));

    for (const row of overview.data.rows) {
      expect(row.trend.map((point) => point.key), row.name).toEqual(Array(8).fill('quality.avg_score'));
      expect(row.trend.map((point) => point.basis.fromDate), row.name).toEqual(weeks);
      expect(row.trend.map((point) => point.basis.toDate), row.name).toEqual(weeks.map((w) => addDays(w, 6)));
      for (const point of row.trend) {
        if (point.n === 0) expect(point.value, `${row.name} ${point.basis.fromDate} is a gap`).toBeNull();
      }
    }
    const busiest = busiestRow();
    for (const point of busiest.trend) {
      const oracle = weekValue.get(point.basis.fromDate);
      expect(point.value, point.basis.fromDate).toBe(oracle ? oracle.value : null);
    }
    // The trend ignores the period start: a one-day period keeps the same window.
    const oneDay = await overviewAs('qa_lead', { fromDate: SEPTEMBER.toDate, toDate: SEPTEMBER.toDate });
    expect(oneDay.data.trendWindow).toEqual({ fromWeek, toWeek });
  });

  // @spec RPT-CNAV-008, RPT-CNAV-009, RPT-CNAV-010, RPT-CNAV-011
  it('derives Direction from the counted-score means of the two 4-week halves: none under n = 3, Steady under 1.0 point, else Up or Down', async () => {
    const { fromWeek, toWeek } = overview.data.trendWindow;
    const first = await byCareNavigator('qa_lead', ['quality.avg_score'], { fromDate: fromWeek, toDate: addDays(fromWeek, 27) });
    const second = await byCareNavigator('qa_lead', ['quality.avg_score'], { fromDate: addDays(fromWeek, 28), toDate: addDays(toWeek, 6) });
    const seen = new Set();
    let checked = 0;
    for (const row of overview.data.rows) {
      const a = first.get(row.careNavigatorId)?.[0];
      const b = second.get(row.careNavigatorId)?.[0];
      if (!a || !b || a.n < 3 || b.n < 3) {
        expect(row.direction ?? null, `${row.name}: a half has n below 3`).toBeNull();
        seen.add('none');
        continue;
      }
      const diff = b.value - a.value;
      // Displayed means may be rounded; skip the rare row within rounding of the 1.0 boundary.
      if (Math.abs(Math.abs(diff) - 1) < 0.06) continue;
      const expected = Math.abs(diff) < 1 ? 'steady' : diff > 0 ? 'up' : 'down';
      expect(row.direction, `${row.name}: ${a.value} then ${b.value}`).toBe(expected);
      seen.add(expected);
      checked += 1;
    }
    expect(checked, 'at least one row has both halves at n of 3 or more').toBeGreaterThan(0);
    for (const row of overview.data.rows) expect([null, 'up', 'steady', 'down']).toContain(row.direction ?? null);
  });

  // @spec RPT-CNAV-015
  it('arrives in the "Needs support first" order: active cases desc, Critical Failure occurrences desc, average score asc, then name', () => {
    const score = (row) => (row.avgScore.value === null ? Number.POSITIVE_INFINITY : row.avgScore.value);
    const expected = [...overview.data.rows].sort(
      (x, y) =>
        y.activeCases.value - x.activeCases.value ||
        y.criticalFailureOccurrences.value - x.criticalFailureOccurrences.value ||
        score(x) - score(y) ||
        x.name.localeCompare(y.name),
    );
    expect(overview.data.rows.map((row) => row.careNavigatorId)).toEqual(expected.map((row) => row.careNavigatorId));
  });

  // @spec RPT-CNAV-016, RECUR-UI-022
  it('carries no rank, medal, highlight or top-list field, and no recurrence tier or count to order Care Navigators by', () => {
    walk(overview.data, ({ key, path }) => {
      if (key === undefined) return;
      expect(/rank|medal|highlight|^top|position|tier|recurrenceCount/i.test(key), path).toBe(false);
    });
  });
});

describe('Care Navigator profile for a reports.read role', () => {
  let profile;
  let row;

  beforeAll(async () => {
    row = busiestRow();
    profile = (await profileAs('qa_lead', { careNavigatorId: row.careNavigatorId, ...SEPTEMBER })).data;
  });

  // @spec RPT-PROFILE-002
  it('heads with name, programs, status, evaluations for the period and all time, average score with delta, flags, active cases and last evaluated', async () => {
    const { header } = profile;
    const record = careNavigatorRecord(row.careNavigatorId);
    expect(header.name).toBe(record.name);
    expect(header.status).toBe(record.status);

    const programs = new Set();
    for (const evaluation of evaluations()) {
      if (!evaluation.deleted && namedCareNavigators(evaluation).has(row.careNavigatorId)) programs.add(evaluation.programCode);
    }
    expect([...header.programCodes].sort()).toEqual([...programs].sort());

    expect(essence(header.evaluations)).toEqual(essence(row.evaluations));
    const allTime = await figureFor('qa_lead', 'quality.evaluations', {}, row.careNavigatorId, {});
    expect(header.evaluationsAllTime.key).toBe('quality.evaluations');
    expect(essence(header.evaluationsAllTime)).toEqual(essence(allTime));
    expect(header.evaluationsAllTime.value).toBeGreaterThanOrEqual(header.evaluations.value);

    const avg = await figureFor('qa_lead', 'quality.avg_score', {}, row.careNavigatorId, SEPTEMBER);
    expect(essence(header.avgScore)).toEqual(essence(avg));
    expect(header.avgScore.comparison).toEqual(avg.comparison);
    expect(header.avgScore.comparison).not.toBeNull();

    expect(essence(header.redFlagOccurrences)).toEqual(essence(row.redFlagOccurrences));
    expect(essence(header.criticalFailureOccurrences)).toEqual(essence(row.criticalFailureOccurrences));
    expect(header.activeCases.value).toBe(activeCasesOf(row.careNavigatorId, ['HAVEN']).length);
    expect(header.lastEvaluated).toBe(row.lastEvaluated);
  });

  // @spec RPT-PROFILE-003
  it('shows the score trend: the same 8 weekly quality.avg_score points as the overview row', () => {
    expect(profile.trend.window).toEqual(overview.data.trendWindow);
    expect(profile.trend.points.map(essence)).toEqual(row.trend.map(essence));
  });

  // @spec RPT-PROFILE-004
  it('shows per rubric code the Care Navigator\'s rubric.avg_rating beside the program average for the same period and programs', async () => {
    expect(profile.rubrics.length).toBeGreaterThan(0);
    for (const rubric of profile.rubrics) {
      const own = await figureFor('qa_lead', 'rubric.avg_rating', { rubricCode: rubric.rubricCode }, row.careNavigatorId, SEPTEMBER);
      const program = (await server.figuresAs('qa_lead', { metrics: [{ key: 'rubric.avg_rating', params: { rubricCode: rubric.rubricCode } }], ...SEPTEMBER })).data.values[0];
      expect(rubric.careNavigator.key, rubric.rubricCode).toMatch(/^rubric\.(care_navigator_)?avg_rating$/);
      expect([rubric.careNavigator.value, rubric.careNavigator.n], rubric.rubricCode).toEqual([own.value, own.n]);
      expect(rubric.programAverage.key, rubric.rubricCode).toBe('rubric.avg_rating');
      expect([rubric.programAverage.value, rubric.programAverage.n], rubric.rubricCode).toEqual([program.value, program.n]);
    }
  });

  // @spec RPT-PROFILE-019
  it('lists the rubric rows by rubric code in natural order (L2 before L10)', async () => {
    const codes = profile.rubrics.map((rubric) => rubric.rubricCode);
    const natural = [...codes].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    expect(codes).toEqual(natural);
    // The seeded rubric library runs past L9, so text order would differ.
    expect(codes.some((code) => /\d{2}$/.test(code)), codes.join(', ')).toBe(true);
    expect(codes).not.toEqual([...codes].sort());
  });

  // Critique C19: the profile draws the Overview's score trend chart over its own period, programs and Care Navigator.
  // @spec RPT-PROFILE-021
  it('returns trendChart, the score_trend chart over the profile period with the Care Navigator filter and no run-chart signals', () => {
    const chart = profile.trendChart;
    expect(chart.key).toBe('score_trend');
    expect(chart.name).toBe('Score trend');
    expect(essence(chart.figure)).toEqual(essence(profile.header.avgScore));
    expect(chart.bucket).toBe('week');
    expect(chart.rows.length).toBeGreaterThan(0);
    expect(chart.signals).toBeNull();
    expect(chart.subtitle).toMatch(/^Average score by week, by encounter date, .+, n = \d+$/);
  });

  // Critique C19: a rubric below the program average is marked, comparing the two figures at the decimal they display.
  // @spec RPT-PROFILE-022
  it('marks belowProgramAverage when the Care Navigator\'s rating, at one decimal, is below the program\'s', () => {
    const tenth = (v) => Math.round(v * 10) / 10;
    for (const rubric of profile.rubrics) {
      const own = rubric.careNavigator.value;
      const program = rubric.programAverage.value;
      const expected = typeof own === 'number' && typeof program === 'number' && tenth(own) < tenth(program);
      expect(rubric.belowProgramAverage, rubric.rubricCode).toBe(expected);
    }
  });

  // @spec RPT-PROFILE-005, RPT-PROFILE-006
  it('names two Strengths and two Development focus rubrics from rubrics with n of at least 3, or omits both under four such rubrics', async () => {
    const check = (data, who) => {
      const qualifying = data.rubrics.filter((r) => r.careNavigator.n >= 3 && r.careNavigator.value !== null);
      if (qualifying.length < 4) {
        expect(data.strengths ?? null, `${who} strengths`).toBeNull();
        expect(data.developmentFocus ?? null, `${who} development focus`).toBeNull();
        return 'omitted';
      }
      const value = new Map(qualifying.map((r) => [r.rubricCode, r.careNavigator.value]));
      expect(data.strengths, who).toHaveLength(2);
      expect(data.developmentFocus, who).toHaveLength(2);
      for (const code of [...data.strengths, ...data.developmentFocus]) expect(value.has(code), `${who} ${code} has n of at least 3`).toBe(true);
      const others = (picked) => qualifying.filter((r) => !picked.includes(r.rubricCode)).map((r) => r.careNavigator.value);
      for (const code of data.strengths) for (const v of others(data.strengths)) expect(value.get(code), `${who} strength ${code}`).toBeGreaterThanOrEqual(v);
      for (const code of data.developmentFocus) for (const v of others(data.developmentFocus)) expect(value.get(code), `${who} focus ${code}`).toBeLessThanOrEqual(v);
      return 'shown';
    };
    const outcomes = new Set([check(profile, row.name)]);
    const smallest = [...overview.data.rows].sort((a, b) => a.evaluations.value - b.evaluations.value)[0];
    const small = (await profileAs('qa_lead', { careNavigatorId: smallest.careNavigatorId, ...SEPTEMBER })).data;
    outcomes.add(check(small, smallest.name));
    if (smallest.evaluations.value < 3) expect(small.strengths ?? null).toBeNull();
    // A whole-window profile of the busiest Care Navigator qualifies four rubrics.
    const wide = (await profileAs('qa_lead', { careNavigatorId: row.careNavigatorId, fromDate: '2026-07-01', toDate: '2026-10-08' })).data;
    outcomes.add(check(wide, `${row.name} (whole window)`));
    expect(outcomes.has('shown')).toBe(true);
  });

  // @spec RPT-PROFILE-008, RECUR-UI-022
  it('lists the flag occurrences with the Care Navigator\'s recurrence cases, their tiers and statuses', () => {
    const section = profile.flagsAndRecurrence;
    expect(section).toBeTruthy();
    const stored = server.records('recurrenceCases').filter((c) => !c.deleted && c.careNavigatorId === row.careNavigatorId && c.programCode === 'HAVEN');
    expect(section.cases.map((c) => c.id).sort()).toEqual(stored.map((c) => c.id).sort());
    for (const item of section.cases) {
      const record = stored.find((c) => c.id === item.id);
      expect(item.requiredActionKey, item.id).toBe(record.requiredActionKey);
      expect(item.status, item.id).toBe(record.status);
      expect(item.flagCode, item.id).toBe(record.flagCode);
    }
    expect(Array.isArray(section.occurrences)).toBe(true);
    const occurrenceTotal = (profile.header.redFlagOccurrences.value ?? 0) + (profile.header.criticalFailureOccurrences.value ?? 0);
    expect(section.occurrences.length).toBe(occurrenceTotal);
  });

  // @spec RPT-PROFILE-009
  it('lists each coaching round on the Care Navigator\'s evaluations with its outcome, and coaching.score_change_after', () => {
    const { coaching } = profile;
    expect(coaching.scoreChangeAfter.key).toBe('coaching.score_change_after');
    const coached = new Set(
      evaluations()
        .filter((e) => !e.deleted && currentCareNavigatorOf(e) === row.careNavigatorId)
        .filter((e) => (e.coachingHistory ?? []).length > 0 || e.coachingResponse?.submittedAtIso)
        .map((e) => e.id),
    );
    const inRounds = new Set(coaching.rounds.map((round) => round.evaluationId));
    for (const id of inRounds) expect(coached.has(id), `${id} is a coached evaluation of ${row.name}`).toBe(true);
    for (const round of coaching.rounds) {
      expect(['submitted', 'returned', 'accepted'], round.evaluationId).toContain(round.outcome);
      expect(round, round.evaluationId).toHaveProperty('focus');
      expect(round, round.evaluationId).toHaveProperty('correctiveAction');
    }
    const accepted = evaluations().filter((e) => currentCareNavigatorOf(e) === row.careNavigatorId && e.closure?.kind === 'coaching_accepted');
    if (accepted.length > 0) expect(coaching.rounds.some((round) => round.outcome === 'accepted')).toBe(true);
  });

  // Critique C19: newest first, as the Evaluations table above it runs.
  // @spec RPT-PROFILE-009, RPT-PROFILE-023
  it('lists every coaching round of the visible evaluations of the Care Navigator, newest first, with its outcome, focus and corrective action as EVAL stores them', async () => {
    const navigatorOf = (e) => e.careNavigatorId ?? e.content?.careNavigatorId ?? e.versions?.at(-1)?.content?.careNavigatorId ?? null;
    /** The rounds the reporting design lists for one evaluation, from its stored coaching history and response. */
    const storedRounds = (e) => {
      const accepted = [e.closure, ...(e.administrativeReopenings ?? []).map((r) => r.priorClosure)].filter((c) => c?.kind === 'coaching_accepted');
      const rounds = (e.coachingHistory ?? [])
        .filter((h) => h.submittedAtIso)
        .map((h) => {
          let outcome = 'submitted';
          if (h.endedKind === 'returned_to_operations') outcome = 'returned';
          else if (accepted.some((c) => c.atIso >= h.submittedAtIso && (!h.endedAtIso || c.atIso <= h.endedAtIso))) outcome = 'accepted';
          return { evaluationId: e.id, outcome, submittedAtIso: h.submittedAtIso, focus: h.notes ?? null, correctiveAction: h.correctiveAction ?? null };
        });
      if (e.coachingResponse?.submittedAtIso) {
        const closedAccepted = e.status === 'closed' && e.closure?.kind === 'coaching_accepted';
        rounds.push({ evaluationId: e.id, outcome: closedAccepted ? 'accepted' : 'submitted', submittedAtIso: e.coachingResponse.submittedAtIso, focus: e.coachingResponse.notes ?? null, correctiveAction: e.coachingResponse.correctiveAction ?? null });
      }
      return rounds;
    };
    const expectedFor = (careNavigatorId) =>
      evaluations()
        .filter((e) => !e.deleted && e.programCode === 'HAVEN' && navigatorOf(e) === careNavigatorId)
        .flatMap(storedRounds)
        .sort((a, b) => (a.submittedAtIso > b.submittedAtIso ? -1 : a.submittedAtIso < b.submittedAtIso ? 1 : a.evaluationId < b.evaluationId ? -1 : 1));
    const shape = (rounds) => rounds.map(({ evaluationId, outcome, submittedAtIso, focus, correctiveAction }) => ({ evaluationId, outcome, submittedAtIso, focus, correctiveAction }));

    // A Care Navigator with a returned round, so every outcome kind is checked across the two profiles.
    const withReturn = overview.data.rows.find((candidate) => expectedFor(candidate.careNavigatorId).some((round) => round.outcome === 'returned'));
    expect(withReturn, 'the seeded store holds a returned coaching round').toBeDefined();
    const checked = new Set();
    for (const careNavigatorId of new Set([row.careNavigatorId, withReturn.careNavigatorId])) {
      const data = careNavigatorId === row.careNavigatorId ? profile : (await profileAs('qa_lead', { careNavigatorId, ...SEPTEMBER })).data;
      const expected = expectedFor(careNavigatorId);
      expect(expected.length, careNavigatorId).toBeGreaterThan(0);
      expect(shape(data.coaching.rounds), careNavigatorId).toEqual(expected);
      for (const round of expected) checked.add(round.outcome);
    }
    expect(checked.has('returned')).toBe(true);
    expect(checked.has('accepted')).toBe(true);
  });

  // @spec RPT-PROFILE-014, RPT-PROFILE-015
  it('keeps the program average and the Flags and recurrence section for reports.read roles', () => {
    expect(profile.rubrics.every((rubric) => rubric.programAverage)).toBe(true);
    expect(profile.flagsAndRecurrence).toBeTruthy();
  });

  // @spec RPT-PROFILE-017, IAM-MRN-004
  it('never carries an MRN, for any reader', async () => {
    const mrns = new Set();
    for (const evaluation of evaluations()) {
      for (const version of evaluation.versions ?? []) {
        const mrn = version?.content?.mrn;
        if (typeof mrn === 'string' && mrn.length >= 4) mrns.add(mrn);
      }
    }
    const bodies = [profile];
    const eligible = overview.data.rows.map((r) => r.careNavigatorId).find((id) => opsMayOpen(id, opsUserId));
    if (eligible) bodies.push((await profileAs('ops_personnel', { careNavigatorId: eligible, ...SEPTEMBER })).data);
    for (const body of bodies) {
      walk(body, ({ key, text, path }) => {
        if (key !== undefined) expect(/mrn/i.test(key), path).toBe(false);
        if (text !== undefined) for (const mrn of mrns) expect(text.includes(mrn), `${path} carries an MRN`).toBe(false);
      });
    }
  });
});

describe('Care Navigator profile for Operational Personnel', () => {
  // @spec RPT-PROFILE-012, IAM-VIS-033, EVAL-VIS-020, MDATA-VIS-010
  it('computes the profile only over the evaluations they can see now: current assignment or closed with their accepted coaching', async () => {
    const eligible = overview.data.rows.map((r) => r.careNavigatorId).filter((id) => opsMayOpen(id, opsUserId));
    expect(eligible.length).toBeGreaterThan(0);
    for (const careNavigatorId of eligible.slice(0, 5)) {
      const data = (await profileAs('ops_personnel', { careNavigatorId, ...SEPTEMBER })).data;
      const expected = evaluations().filter((e) => visibleToOps(e, opsUserId) && countedFacts(e)?.careNavigatorId === careNavigatorId).length;
      expect(data.header.evaluationsAllTime.value, careNavigatorId).toBe(expected);
      const lead = (await profileAs('qa_lead', { careNavigatorId, ...SEPTEMBER })).data;
      expect(data.header.evaluationsAllTime.value).toBeLessThanOrEqual(lead.header.evaluationsAllTime.value);
    }
  });

  // @spec RPT-PROFILE-013, RPT-PROFILE-014, RPT-PROFILE-015
  it('states the own-evaluations basis, and omits the program-average comparison and the Flags and recurrence section', async () => {
    const careNavigatorId = overview.data.rows.map((r) => r.careNavigatorId).find((id) => opsMayOpen(id, opsUserId));
    const data = (await profileAs('ops_personnel', { careNavigatorId, ...SEPTEMBER })).data;
    expect(data.basis).toBe('own_evaluations');
    for (const rubric of data.rubrics) expect(rubric.programAverage ?? null, rubric.rubricCode).toBeNull();
    expect(data.flagsAndRecurrence ?? null).toBeNull();
    walk(data, ({ key, path }) => {
      if (key !== undefined) expect(/programAverage|recurrenceCases|^cases$/.test(key), path).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Tests that change the store: they run last.

describe('after store changes', () => {
  // @spec RPT-PROFILE-011, RPT-PROFILE-012, EVAL-VIS-020, IAM-VIS-033, MDATA-VIS-010
  it('opens the profile under assignment history alone, but never widens it to evaluations only in that history', async () => {
    const eligibleTarget = (e) => {
      const facts = countedFacts(e);
      return facts && !visibleToOps(e, opsUserId) && !opsMayOpen(facts.careNavigatorId, opsUserId) && e.status !== 'assigned_ops' && e.status !== 'coaching_delivered';
    };
    if (!evaluations().some(eligibleTarget)) {
      // Every seeded Care Navigator is on an evaluation assigned to Operational
      // Personnel: add a copy of a counted evaluation never assigned to them,
      // naming a Care Navigator they never had. Versions are append-only, so
      // the copy is inserted rather than an evaluation rewritten.
      const stranger = await strangerCareNavigator();
      const source = evaluations().find((e) => countedFacts(e) && !e.deleted && e.status === 'closed' && !(e.opsAssigneeUserIds ?? []).includes(opsUserId) && !visibleToOps(e, opsUserId));
      expect(source, 'a closed counted evaluation never assigned to Operational Personnel').toBeDefined();
      const renamed = (content) => (content?.careNavigatorId ? { ...content, careNavigatorId: stranger.id, ...('careNavigatorNameSnapshot' in content ? { careNavigatorNameSnapshot: stranger.name } : {}) } : content);
      await storeEdit(async (tx) => {
        const copy = structuredClone(source);
        const id = await tx.allocateId('evaluation');
        await tx.insert('evaluations', { ...copy, id, content: renamed(copy.content), versions: copy.versions.map((version) => (version ? { ...version, content: renamed(version.content) } : version)) });
      });
    }
    const target = evaluations().find(eligibleTarget);
    expect(target, 'a counted evaluation of a Care Navigator Operational Personnel never had').toBeDefined();
    const careNavigatorId = countedFacts(target).careNavigatorId;
    expectErrorEnvelope(await server.queryAs('ops_personnel', 'careNavigatorProfile', { careNavigatorId, ...SEPTEMBER }), { status: 404, code: 'NOT_FOUND' });

    await storeEdit(async (tx) => {
      const current = tx.get('evaluations', target.id);
      await tx.update('evaluations', target.id, { ...structuredClone(current), opsAssigneeUserIds: [...(current.opsAssigneeUserIds ?? []), opsUserId] });
      await tx.appendAudit({ action: 'evaluation.updated', entityType: 'evaluation', entityId: target.id, programCode: current.programCode, details: {} });
    });

    const res = await server.queryAs('ops_personnel', 'careNavigatorProfile', { careNavigatorId, ...SEPTEMBER });
    expect(res.status, res.text).toBe(200);
    const visibleCounted = evaluations().filter((e) => visibleToOps(e, opsUserId) && countedFacts(e)?.careNavigatorId === careNavigatorId).length;
    expect(res.body.data.header.evaluationsAllTime.value).toBe(visibleCounted);
    expect(visibleCounted).toBe(0);
    expect(res.body.data.header.avgScore.value).toBeNull();
    expect(res.body.data.header.avgScore.display).toMatch(/^No data/);
  });

  // @spec RPT-CNAV-004
  it('keeps grouping by careNavigatorId after a rename and labels the row with the new name', async () => {
    const before = busiestRow();
    const newName = `${before.name} Renamed`;
    await server.commit(async (tx) => {
      const current = tx.get('careNavigators', before.careNavigatorId);
      await tx.update('careNavigators', before.careNavigatorId, { ...structuredClone(current), name: newName });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: before.careNavigatorId, programCode: null, details: {} });
    });
    const after = await overviewAs('qa_lead', SEPTEMBER);
    const rows = after.data.rows.filter((r) => r.careNavigatorId === before.careNavigatorId);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe(newName);
    expect(rows[0].evaluations.value).toBe(before.evaluations.value);
    expect(after.data.rows.some((r) => r.name === before.name)).toBe(false);
    expect((await profileAs('qa_lead', { careNavigatorId: before.careNavigatorId, ...SEPTEMBER })).data.header.name).toBe(newName);
  });

  // @spec RPT-CNAV-002, RPT-PROFILE-010
  it('takes program scope from each counted evaluation, not from the Care Navigator\'s current programCodes', async () => {
    const row = busiestRow(await overviewAs('qa_lead', SEPTEMBER));
    const adminBefore = (await overviewAs('administrator', SEPTEMBER)).data.rows.find((r) => r.careNavigatorId === row.careNavigatorId);

    // The seeded store holds HAVEN only: add a second program, NOVA, outside the QA Lead's scope.
    await server.commit(async (tx) => {
      if (tx.get('programs', 'NOVA')) return;
      await tx.insert('programs', { ...structuredClone(tx.get('programs', 'HAVEN')), id: 'NOVA', version: 1, name: 'Nova' });
      await tx.appendAudit({ action: 'program.created', entityType: 'program', entityId: 'NOVA', programCode: 'NOVA', details: {} });
    });

    // The Care Navigator moves to another program: a HAVEN viewer still sees the HAVEN evaluations.
    await server.commit(async (tx) => {
      const current = tx.get('careNavigators', row.careNavigatorId);
      await tx.update('careNavigators', row.careNavigatorId, { ...structuredClone(current), programCodes: ['NOVA'] });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: row.careNavigatorId, programCode: null, details: {} });
    });
    const moved = (await overviewAs('qa_lead', SEPTEMBER)).data.rows.find((r) => r.careNavigatorId === row.careNavigatorId);
    expect(moved, 'the row stays for a HAVEN viewer').toBeDefined();
    expect(moved.evaluations.value).toBe(row.evaluations.value);
    expect((await server.queryAs('qa_lead', 'careNavigatorProfile', { careNavigatorId: row.careNavigatorId, ...SEPTEMBER })).status).toBe(200);

    // A counted evaluation of the same Care Navigator in a program outside the
    // QA Lead's scope. An evaluation's programCode never changes after creation
    // (EVAL invariant 1), so it is a NOVA copy of a HAVEN one, not a move.
    const source = evaluations().find((e) => {
      const facts = countedFacts(e);
      return facts && !e.deleted && facts.careNavigatorId === row.careNavigatorId && inPeriod(facts.dateKey, SEPTEMBER);
    });
    const inNova = (value) => {
      if (Array.isArray(value)) return value.map(inNova);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /^programCode$/.test(k) && v === 'HAVEN' ? 'NOVA' : inNova(v)]));
      return value;
    };
    await storeEdit(async (tx) => {
      const id = await tx.allocateId('evaluation');
      await tx.insert('evaluations', { ...inNova(structuredClone(source)), id });
    });
    const scoped = (await overviewAs('qa_lead', SEPTEMBER)).data.rows.find((r) => r.careNavigatorId === row.careNavigatorId);
    expect(scoped.evaluations.value).toBe(row.evaluations.value);
    const leadProfile = (await profileAs('qa_lead', { careNavigatorId: row.careNavigatorId, ...SEPTEMBER })).data;
    expect(leadProfile.header.programCodes).not.toContain('NOVA');
    expect(leadProfile.header.evaluations.value).toBe(row.evaluations.value);

    const adminAfter = (await overviewAs('administrator', SEPTEMBER)).data.rows.find((r) => r.careNavigatorId === row.careNavigatorId);
    expect(adminAfter.evaluations.value).toBe(adminBefore.evaluations.value + 1);
    const adminProfile = (await profileAs('administrator', { careNavigatorId: row.careNavigatorId, ...SEPTEMBER })).data;
    expect([...adminProfile.header.programCodes].sort()).toEqual(['HAVEN', 'NOVA']);
  });

  // MDATA-VIS-001, the profile part: the Administrator opens the profile of an Inactive
  // Care Navigator and of an Active one in a program no other reader is scoped to.
  // @spec MDATA-VIS-001
  it('opens the profile of an Inactive Care Navigator and of one outside the programs of every other reader to the Administrator', async () => {
    await server.commit(async (tx) => {
      if (!tx.get('programs', 'NOVA')) {
        await tx.insert('programs', { ...structuredClone(tx.get('programs', 'HAVEN')), id: 'NOVA', version: 1, name: 'Nova' });
        await tx.appendAudit({ action: 'program.created', entityType: 'program', entityId: 'NOVA', programCode: 'NOVA', details: {} });
      }
      const template = server.records('careNavigators').find((cn) => !cn.deleted);
      for (const [name, status, programCodes] of [
        ['Test Inactive Navigator', 'inactive', ['HAVEN']],
        ['Test Nova Navigator', 'active', ['NOVA']],
      ]) {
        const id = tx.allocateId('CN');
        await tx.insert('careNavigators', { ...structuredClone(template), id, version: 1, name, employeeId: null, status, programCodes });
        await tx.appendAudit({ action: 'care_navigator.created', entityType: 'care_navigator', entityId: id, programCode: null, details: {} });
      }
    });
    for (const [name, status] of [
      ['Test Inactive Navigator', 'inactive'],
      ['Test Nova Navigator', 'active'],
    ]) {
      const record = server.records('careNavigators').find((cn) => cn.name === name);
      const profile = (await profileAs('administrator', { careNavigatorId: record.id, ...SEPTEMBER })).data;
      expect(profile.careNavigatorId).toBe(record.id);
      expect(profile.header).toMatchObject({ name, status });
    }
  });
});
