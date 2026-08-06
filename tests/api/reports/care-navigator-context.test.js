// @vitest-environment node
//
// API tests for the Care Navigator context query (sub-slice 5a, area A3):
// POST /api/reports/queries/careNavigatorContext with { evaluationId }, per
// role on the seeded store: who may call it (404 when the caller cannot see
// the evaluation, 403 naming careNavigator.profile.read for every QAS), the
// strict body, the trend points and coaching markers, the basis by role, the
// earlier coaching items and their outcomes, and what it never carries.
//
// Staged under tests/_pending/api/reports/; the 5a pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Care Navigator context query; API Summary), RPT-API-014, RPT-CONTEXT-001
// to 008 and 010, and decision G116 of docs/research/slice5/decisions-5.md
// (the strict body careNavigatorContextQueryRequest). The selection logic on
// hand-built records (shared low-rated codes, the counted version, order,
// the cap of five, every outcome) is
// tests/server/reports/care-navigator-context.test.js.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York), so the 8-week
// trend window runs from the week of 2026-08-17 to the week of 2026-10-05.
// The tests only read; no record changes.
//
// Contract the tests fix where the design leaves the shape open:
//   - the response is `{ data: CareNavigatorContext, meta }`, the data
//     `{ careNavigatorId, programCode, asOfIso, basis, trend: { window:
//     { fromWeek, toWeek }, points, coachingMarkers: [{ closureId,
//     evaluationId, dateKey, weekKey }] }, earlierCoaching: [{ evaluationId,
//     rubricCodes, outcome, returnCount, lastAtIso }], totalEarlierCoaching }`;
//   - the points are the Care Navigator profile's trend restricted to the
//     evaluation's program ("Same computation as the profile"), so a profile
//     request for that Care Navigator and program over today alone (which
//     anchors its trend window on today) is their oracle;
//   - the current record of a reports.read reader is the latest version view
//     of a `returned` evaluation and the current content otherwise
//     (reporting design, The current record); "the same Care Navigator" of
//     an earlier evaluation is the Care Navigator of its current record;
//     `rubricCodes` is compared as a set;
//   - an item's `lastAtIso` is the latest of its submitted responses'
//     `submittedAtIso`, its ended rounds' `endedAtIso` and its accepted
//     closures' `atIso` (current and prior), and "most recent first" orders
//     items by it, descending;
//   - a marker's `dateKey` is the closure's day in the organization zone.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EARLIER_COACHING_OUTCOMES } from '../../../src/domain/metrics.js';
import { countedVersion } from '../../../src/domain/workflow.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { REPORT_READER_ROLE_KEYS, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QUERY = 'careNavigatorContext';
const PROFILE_ACTION = 'careNavigator.profile.read';
const DAY_MS = 24 * 60 * 60 * 1000;
const IN_PROGRESS = new Set(['assigned_ops', 'coaching_delivered']);

let server;
let qasUserId;
let opsUserId;
let zone;
let today;

beforeAll(async () => {
  server = await startRptServer();
  qasUserId = (await server.sessionFor('qas')).user.id;
  opsUserId = (await server.sessionFor('ops_personnel')).user.id;
  zone = server.records('settings')[0].organization.timezone;
  today = localDateKey(server.nowIso());
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers and oracles over the stored records

async function contextAs(roleKey, evaluationId) {
  const res = await server.queryAs(roleKey, QUERY, { evaluationId });
  if (res.status !== 200) throw new Error(`${QUERY} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data;
}

function localDateKey(iso) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function mondayOf(dateKey) {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

const addDays = (dateKey, days) => new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const live = () => server.records('evaluations').filter((e) => !e.deleted);
/** The current record a reader other than the assigned QAS sees: the latest version view while returned, else the current content. */
const currentContentOf = (evaluation) => (evaluation?.status === 'returned' ? evaluation.versions?.at(-1)?.content : evaluation?.content) ?? null;
const careNavigatorOf = (evaluation) => currentContentOf(evaluation)?.careNavigatorId ?? null;
const lowCodes = (content) => Object.entries(content?.results ?? {}).filter(([, result]) => result?.rating === 1 || result?.rating === 2).map(([code]) => code);
const submittedResponses = (e) => [e.coachingResponse, ...(e.coachingHistory ?? [])].filter((response) => response?.submittedAtIso);
const acceptedClosures = (e) => [e.closure, ...(e.administrativeReopenings ?? []).map((r) => r.priorClosure)].filter((c) => c?.kind === 'coaching_accepted');
const returnCountOf = (e) => (e.coachingHistory ?? []).filter((entry) => entry.endedKind === 'returned_to_operations').length;

/** The reports.read roles see every live evaluation of their program; the seed has one program and every lead holds it. */
const visibleToLead = () => live().filter((e) => e.status !== 'draft');

/** MDATA-VIS-010 for Operational Personnel: current assignment, or closed with the user's accepted coaching. */
function visibleToOps(evaluation) {
  if (evaluation.deleted) return false;
  if (evaluation.assignedOpsUserId === opsUserId) return true;
  return evaluation.status === 'closed' && evaluation.closure?.kind === 'coaching_accepted' && evaluation.coachingResponse?.submittedByUserId === opsUserId;
}

function lastAtOf(e) {
  const instants = [
    ...submittedResponses(e).map((r) => r.submittedAtIso),
    ...(e.coachingHistory ?? []).map((entry) => entry.endedAtIso),
    ...acceptedClosures(e).map((c) => c.atIso),
  ].filter(Boolean);
  return instants.sort().at(-1);
}

/** The outcome the design names, or null where these records leave it to the server test. */
function outcomeOf(e) {
  if (IN_PROGRESS.has(e.status)) return 'in_progress';
  if (!e.coachingResponse && (e.coachingHistory ?? []).at(-1)?.endedKind === 'administrative_reopening') return 'ended_by_reopening';
  if (e.status === 'closed' && e.closure?.kind === 'coaching_accepted') return returnCountOf(e) > 0 ? 'accepted_after_return' : 'accepted_first_pass';
  return null;
}

/** RPT-CONTEXT-005 over the stored records: the qualifying earlier evaluations visible in `visible`, with their shared codes. */
function earlierOracle(current, visible) {
  const focus = new Set(lowCodes(currentContentOf(current)));
  if (focus.size === 0) return [];
  const careNavigatorId = careNavigatorOf(current);
  return visible
    .filter((e) => e.id !== current.id && careNavigatorOf(e) === careNavigatorId && e.programCode === current.programCode && submittedResponses(e).length > 0)
    .map((e) => ({ evaluation: e, codes: lowCodes(countedVersion(e)?.content).filter((code) => focus.has(code)).sort() }))
    .filter((entry) => entry.codes.length > 0);
}

/** RPT-CONTEXT-003 markers over the stored records: accepted closures of the Care Navigator's visible evaluations in the window. */
function markerOracle(careNavigatorId, visible, { fromWeek, toWeek }) {
  const lastDay = addDays(toWeek, 6);
  return visible
    .filter((e) => careNavigatorOf(e) === careNavigatorId)
    .flatMap((e) => acceptedClosures(e).map((c) => ({ closureId: c.id, evaluationId: e.id, dateKey: localDateKey(c.atIso) })))
    .filter((m) => m.dateKey >= fromWeek && m.dateKey <= lastDay)
    .map((m) => ({ ...m, weekKey: mondayOf(m.dateKey) }))
    .sort((a, b) => (a.closureId < b.closureId ? -1 : 1));
}

/** The visible evaluation with the most earlier coaching items, for the richest check. */
function richestCurrent(visible) {
  let best = null;
  for (const e of visible) {
    const total = earlierOracle(e, visible).length;
    if (!best || total > best.total) best = { evaluation: e, total };
  }
  return best;
}

/** The parts of a MetricValue two computations of the same figure must share. */
const essence = (figure) => ({ key: figure.key, value: figure.value, n: figure.n, display: figure.display, smallSample: figure.smallSample, basis: { fromDate: figure.basis?.fromDate, toDate: figure.basis?.toDate } });

async function profileTrendAs(roleKey, careNavigatorId, programCode) {
  const res = await server.queryAs(roleKey, 'careNavigatorProfile', { careNavigatorId, programCodes: [programCode], fromDate: today, toDate: today });
  if (res.status !== 200) throw new Error(`careNavigatorProfile as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data.trend;
}

function expectEarlierCoaching(data, oracle, label) {
  const byId = new Map(oracle.map((entry) => [entry.evaluation.id, entry]));
  expect(data.totalEarlierCoaching, label).toBe(oracle.length);
  expect(data.earlierCoaching, label).toHaveLength(Math.min(5, oracle.length));
  for (const item of data.earlierCoaching) {
    const entry = byId.get(item.evaluationId);
    expect(entry, `${label}: ${item.evaluationId} qualifies`).toBeDefined();
    expect([...item.rubricCodes].sort(), `${label}: ${item.evaluationId}`).toEqual(entry.codes);
    expect(item.lastAtIso, `${label}: ${item.evaluationId}`).toBe(lastAtOf(entry.evaluation));
  }
  const instants = data.earlierCoaching.map((item) => item.lastAtIso);
  expect(instants, `${label}: most recent first`).toEqual([...instants].sort().reverse());
  const shown = new Set(data.earlierCoaching.map((item) => item.evaluationId));
  const oldestShown = instants.at(-1);
  for (const entry of oracle) {
    if (!shown.has(entry.evaluation.id)) expect(lastAtOf(entry.evaluation) <= oldestShown, `${label}: ${entry.evaluation.id} is older than every item shown`).toBe(true);
  }
}

// ---------------------------------------------------------------------------

describe('who may call the Care Navigator context query', () => {
  // @spec RPT-API-014, RPT-CONTEXT-004
  it('serves POST /api/reports/queries/careNavigatorContext to every reports.read role with basis "program"', async () => {
    const current = visibleToLead()[0];
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const res = await server.queryAs(roleKey, QUERY, { evaluationId: current.id });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(res.body.data.basis, roleKey).toBe('program');
      expect(res.body.data.careNavigatorId, roleKey).toBe(careNavigatorOf(current));
    }
  });

  // @spec RPT-API-014, RPT-CONTEXT-004
  it('serves Operational Personnel on an evaluation they can see, with basis "own_evaluations"', async () => {
    const current = live().find(visibleToOps);
    expect(current, 'the seed assigns Operational Personnel an evaluation').toBeDefined();
    const res = await server.queryAs('ops_personnel', QUERY, { evaluationId: current.id });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.basis).toBe('own_evaluations');
  });

  // @spec RPT-CONTEXT-002
  it('refuses every QAS with 403 FORBIDDEN naming careNavigator.profile.read, even on an evaluation the QAS authored', async () => {
    const own = live().find((e) => e.qasUserId === qasUserId && e.status !== 'draft');
    expect(own, 'the seed holds a submitted evaluation of the QAS').toBeDefined();
    expectErrorEnvelope(await server.queryAs('qas', QUERY, { evaluationId: own.id }), { status: 403, code: 'FORBIDDEN', details: { action: PROFILE_ACTION } });
  });

  // @spec RPT-CONTEXT-001
  it('answers 404 NOT_FOUND when the caller cannot see the evaluation or it does not exist', async () => {
    const hidden = live().find((e) => e.status !== 'draft' && !visibleToOps(e) && !(e.opsAssigneeUserIds ?? []).includes(opsUserId));
    expect(hidden, 'the seed holds an evaluation Operational Personnel cannot see').toBeDefined();
    expectErrorEnvelope(await server.queryAs('ops_personnel', QUERY, { evaluationId: hidden.id }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.queryAs('qa_lead', QUERY, { evaluationId: 'EV-01JA4M2Q7X9K3T5V8B0C6D1E2F' }), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec RPT-API-014, RPT-CONTEXT-001
  it('takes a strict { evaluationId }: a missing ID or an unknown key is 422 VALIDATION_FAILED at its path', async () => {
    const current = visibleToLead()[0];
    expectErrorEnvelope(await server.queryAs('qa_lead', QUERY, {}), { status: 422, code: 'VALIDATION_FAILED', fields: ['evaluationId'] });
    expectErrorEnvelope(await server.queryAs('qa_lead', QUERY, { evaluationId: current.id, careNavigatorId: careNavigatorOf(current) }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['careNavigatorId'],
    });
  });
});

describe('what the context holds', () => {
  // @spec RPT-CONTEXT-001
  it('takes careNavigatorId and programCode from the evaluation current record', async () => {
    for (const current of visibleToLead().slice(0, 3)) {
      const data = await contextAs('qa_lead', current.id);
      expect(data.careNavigatorId, current.id).toBe(careNavigatorOf(current));
      expect(data.programCode, current.id).toBe(current.programCode);
    }
  });

  // @spec RPT-CONTEXT-003
  it('carries the profile 8-week quality.avg_score trend of the Care Navigator in the evaluation program, anchored on today', async () => {
    const toWeek = mondayOf(today);
    const fromWeek = addDays(toWeek, -49);
    for (const [roleKey, current] of [
      ['qa_lead', richestCurrent(visibleToLead()).evaluation],
      ['ops_personnel', live().find(visibleToOps)],
    ]) {
      const data = await contextAs(roleKey, current.id);
      expect(data.trend.window, roleKey).toEqual({ fromWeek, toWeek });
      expect(data.trend.points.map((point) => point.key), roleKey).toEqual(Array(8).fill('quality.avg_score'));
      expect(data.trend.points.map((point) => point.basis.fromDate), roleKey).toEqual(Array.from({ length: 8 }, (_, i) => addDays(fromWeek, i * 7)));
      const profile = await profileTrendAs(roleKey, careNavigatorOf(current), current.programCode);
      expect(profile.window, roleKey).toEqual(data.trend.window);
      expect(data.trend.points.map(essence), `${roleKey}: the profile's points`).toEqual(profile.points.map(essence));
    }
  });

  // @spec RPT-CONTEXT-003, RPT-CONTEXT-010
  it('marks the accepted coaching closures, current and prior, of the Care Navigator in the window, each on the point of its week', async () => {
    const markersSeen = [];
    for (const [roleKey, visible] of [
      ['qa_lead', visibleToLead()],
      ['ops_personnel', live().filter(visibleToOps)],
    ]) {
      const current = roleKey === 'qa_lead' ? richestCurrent(visible).evaluation : visible[0];
      const data = await contextAs(roleKey, current.id);
      const expected = markerOracle(careNavigatorOf(current), visible, data.trend.window);
      const got = [...data.trend.coachingMarkers].sort((a, b) => (a.closureId < b.closureId ? -1 : 1));
      expect(got, roleKey).toEqual(expected);
      const pointWeeks = data.trend.points.map((point) => point.basis.fromDate);
      for (const marker of got) expect(pointWeeks, `${roleKey}: ${marker.closureId}`).toContain(marker.weekKey);
      markersSeen.push(...got);
    }
    expect(markersSeen.length, 'the seed holds an accepted coaching closure in the window').toBeGreaterThan(0);
  });

  // @spec RPT-CONTEXT-005
  it('lists at most five earlier coaching items on shared low-rated rubrics, most recent first, with totalEarlierCoaching', async () => {
    const visible = visibleToLead();
    const best = richestCurrent(visible);
    expect(best.total, 'the seed holds an evaluation with earlier coaching on a shared low-rated rubric').toBeGreaterThan(0);
    const data = await contextAs('qa_lead', best.evaluation.id);
    expectEarlierCoaching(data, earlierOracle(best.evaluation, visible), 'qa_lead');
    expect(data.earlierCoaching.map((item) => item.evaluationId)).not.toContain(best.evaluation.id);
  });

  // @spec RPT-CONTEXT-005, RPT-CONTEXT-004
  it('computes the earlier coaching of Operational Personnel only over the evaluations they can see', async () => {
    const visible = live().filter(visibleToOps);
    for (const current of visible) {
      const data = await contextAs('ops_personnel', current.id);
      expectEarlierCoaching(data, earlierOracle(current, visible), `ops_personnel on ${current.id}`);
    }
  });

  // @spec RPT-CONTEXT-006
  it('gives each earlier coaching item its outcome and its number of coaching returns', async () => {
    const visible = visibleToLead();
    const byId = new Map(visible.map((e) => [e.id, e]));
    const currents = visible.filter((e) => earlierOracle(e, visible).length > 0).slice(0, 10);
    let checked = 0;
    for (const current of currents) {
      for (const item of (await contextAs('qa_lead', current.id)).earlierCoaching) {
        const evaluation = byId.get(item.evaluationId);
        expect(EARLIER_COACHING_OUTCOMES, item.evaluationId).toContain(item.outcome);
        expect(item.returnCount, item.evaluationId).toBe(returnCountOf(evaluation));
        const expected = outcomeOf(evaluation);
        if (expected !== null) expect(item.outcome, item.evaluationId).toBe(expected);
        checked += 1;
      }
    }
    expect(checked, 'the seed holds earlier coaching items').toBeGreaterThan(0);
  });

  // @spec RPT-CONTEXT-007
  it('returns no earlier coaching item for an evaluation whose current record rates no rubric 1 or 2', async () => {
    const calm = visibleToLead().find((e) => lowCodes(currentContentOf(e)).length === 0 && Object.keys(currentContentOf(e)?.results ?? {}).length > 0);
    expect(calm, 'the seed holds an evaluation with no rubric rated 1 or 2').toBeDefined();
    const data = await contextAs('qa_lead', calm.id);
    expect(data.earlierCoaching).toEqual([]);
    expect(data.totalEarlierCoaching).toBe(0);
  });

  // @spec RPT-CONTEXT-008
  it('carries no MRN, no program average and nothing of another Care Navigator, for any role', async () => {
    const mrns = new Set(server.records('evaluations').flatMap((e) => [e.content?.mrn, ...(e.versions ?? []).map((v) => v?.content?.mrn)]).filter(Boolean));
    const otherNavigators = (careNavigatorId) => new Set(server.records('careNavigators').map((cn) => cn.id).filter((id) => id !== careNavigatorId));
    const cases = [
      ...REPORT_READER_ROLE_KEYS.map((roleKey) => [roleKey, richestCurrent(visibleToLead()).evaluation]),
      ['ops_personnel', live().find(visibleToOps)],
    ];
    for (const [roleKey, current] of cases) {
      const data = await contextAs(roleKey, current.id);
      const others = otherNavigators(careNavigatorOf(current));
      const keys = [];
      const strings = [];
      (function walk(node) {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === 'object') {
          for (const [key, value] of Object.entries(node)) {
            keys.push(key);
            walk(value);
          }
        } else if (typeof node === 'string') strings.push(node);
      })(data);
      expect(keys.filter((key) => /mrn/i.test(key)), roleKey).toEqual([]);
      expect(keys.filter((key) => /programAverage/i.test(key)), roleKey).toEqual([]);
      expect(strings.filter((text) => mrns.has(text)), roleKey).toEqual([]);
      expect(strings.filter((text) => others.has(text)), roleKey).toEqual([]);
      const byId = new Map(server.records('evaluations').map((e) => [e.id, e]));
      for (const id of [...data.earlierCoaching.map((item) => item.evaluationId), ...data.trend.coachingMarkers.map((m) => m.evaluationId)]) {
        expect(careNavigatorOf(byId.get(id)), `${roleKey}: ${id}`).toBe(careNavigatorOf(current));
      }
    }
  });
});
