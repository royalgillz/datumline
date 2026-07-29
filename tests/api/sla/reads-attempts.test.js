// @vitest-environment node
//
// API tests for GET /api/sla-attempts (sub-slice 2d, area A10): the filters
// (`programCode`, `stageType`, `liveState` computed at the server clock,
// `outcome`, `fromIso`, `toIso`), the `evaluationId` each row carries, and
// the scoping of rows through IAM `canSee` on the parent evaluation, including
// both Operational Personnel rules and the rule that `opsAssigneeUserIds`
// never grants visibility.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Read Access: SLA attempts are read by whoever can read the evaluation
//     (IAM `canSee` on the parent); for Operational Personnel only under the
//     current-assignment rule (`assignedOpsUserId`) and the completed-coaching
//     rule (closed `coaching_accepted` evaluation whose
//     `coachingResponse.submittedByUserId` is the user), never through
//     `opsAssigneeUserIds`; `GET /api/sla-attempts` returns exactly the
//     attempts embedded in the evaluations the actor can read, so it never
//     hides one that `GET /api/evaluations/:id` returns; a role without
//     visibility gets an empty list, and a query flag it may not use is
//     ignored;
//   - Interfaces, Server endpoints owned here: `GET /api/sla-attempts?
//     programCode=&stageType=&liveState=&outcome=&fromIso=&toIso=`, a
//     read-only attempt projection with `evaluationId`;
//   - Live State: `attemptLiveState(attempt, now)` keys `closed`, `on_track`,
//     `due_soon`, `overdue`, `overdue_follow_up`; Outcome rules (closed
//     attempts carry their stored outcome);
//   - Allowances and Alert thresholds: the default allowances and
//     `dueSoonRemainingFraction` 0.5, follow-up one business day;
// docs/intent/identity-access/identity-access-design.md, Visibility by
// collection and Operational Personnel and assignment;
// docs/intent/evaluation-workflow/evaluation-workflow-design.md, Visibility
// (assigned QAS sees every status; QA Lead sees draft summaries; Operational
// Lead and Program Director do not see drafts);
// and docs/intent/data-platform/data-platform-design.md, Shared conventions
// (list body; time ranges are `fromIso` and `toIso`) and Test seams (manual
// clock).
//
// The evaluations and their attempts are built by startSlaServer
// (tests/helpers/server/sla-read-server.js, which lists every instant). At
// the server clock (Tuesday 2026-10-06T19:00Z) the HAVEN attempts are: the
// draft's qas_submission (opened Monday) overdue; the submitted
// evaluation's review due_soon; the assigned, reassigned and reopened
// evaluations' open attempts on_track; 13 closed attempts, all compliant,
// opened and closed on Tuesday. OTHER holds one submitted evaluation (one
// closed attempt, one due_soon review).
//
// Assumptions where no design fixes the detail:
//   - a row of the projection keeps the stored attempt's `id` beside
//     `evaluationId`;
//   - the MONDAY and TUESDAY periods give the same rows under any time
//     basis; the period basis itself (`fromIso <= startedAtIso < toIso`,
//     Read Access) is pinned by its own test on exact instants.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  attemptIdsOf,
  evaluationIdByAttempt,
  LATER_CLOCK_ISO,
  openAttemptOfBuilt,
  startSlaServer,
} from '../../helpers/server/sla-read-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const MONDAY = { fromIso: '2026-10-05T00:00:00.000Z', toIso: '2026-10-06T00:00:00.000Z' };
const TUESDAY = { fromIso: '2026-10-06T00:00:00.000Z', toIso: '2026-10-07T00:00:00.000Z' };

let ctx;
let clients;
let E;
let evaluationIdOf;
let haven;

function attempts(key, query) {
  return clients[key].get('/api/sla-attempts', { query });
}

function rowIds(res) {
  return expectReadEnvelope(res, { list: true }).data.map((row) => row.id).sort();
}

function closedIds(...evaluations) {
  return evaluations.flatMap((e) => e.slaAttempts.filter((a) => a.closedAtIso !== null).map((a) => a.id)).sort();
}

function openIds(...evaluations) {
  return evaluations.map((e) => openAttemptOfBuilt(e).id).sort();
}

beforeAll(async () => {
  ctx = await startSlaServer({ governance: false });
  clients = ctx.clients;
  E = ctx.evaluations;
  evaluationIdOf = evaluationIdByAttempt(E);
  haven = [E.draft, E.submitted, E.assignedOps, E.reassigned, E.closedAccepted, E.reopened];
});

afterAll(async () => {
  await ctx?.close();
  await closeAllTestServers();
});

describe('built fixture', () => {
  // @spec SLA-API-001
  it('holds 18 HAVEN attempts and 2 OTHER attempts with the expected open stages', () => {
    expect(attemptIdsOf(...haven)).toHaveLength(18);
    expect(attemptIdsOf(E.otherSubmitted)).toHaveLength(2);
    expect(closedIds(...haven)).toHaveLength(13);
    expect(openAttemptOfBuilt(E.draft)).toMatchObject({ stageType: 'qas_submission', deadlineIso: '2026-10-06T14:00:00.000Z', followUpAtIso: '2026-10-07T14:00:00.000Z' });
    expect(openAttemptOfBuilt(E.submitted)).toMatchObject({ stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-06T17:30:00.000Z', deadlineIso: '2026-10-06T22:00:00.000Z' });
    expect(openAttemptOfBuilt(E.assignedOps)).toMatchObject({ stageType: 'ops_coaching', dueSoonAtIso: '2026-10-06T21:30:00.000Z', deadlineIso: '2026-10-07T17:00:00.000Z' });
    expect(openAttemptOfBuilt(E.reopened)).toMatchObject({ stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-07T13:30:00.000Z' });
    for (const e of haven) for (const a of e.slaAttempts.filter((x) => x.closedAtIso !== null)) expect(a.outcome).toBe('compliant');
  });
});

describe('filters (GET /api/sla-attempts)', () => {
  // @spec SLA-API-001
  it('filters by programCode and carries the parent evaluationId on every row', async () => {
    const res = await attempts('admin', { programCode: 'HAVEN' });
    expect(rowIds(res)).toEqual(attemptIdsOf(...haven));
    for (const row of res.body.data) expect(row.evaluationId, row.id).toBe(evaluationIdOf[row.id]);

    const other = await attempts('admin', { programCode: 'OTHER' });
    expect(rowIds(other)).toEqual(attemptIdsOf(E.otherSubmitted));
    for (const row of other.body.data) {
      expect(row.evaluationId).toBe(E.otherSubmitted.id);
      expect(row.programCode).toBe('OTHER');
    }

    expect(rowIds(await attempts('admin', {}))).toEqual(attemptIdsOf(...haven, E.otherSubmitted));
  });

  // @spec SLA-API-001
  it('filters by stageType', async () => {
    const coaching = await attempts('admin', { programCode: 'HAVEN', stageType: 'ops_coaching' });
    const expected = haven.flatMap((e) => e.slaAttempts.filter((a) => a.stageType === 'ops_coaching').map((a) => a.id)).sort();
    expect(expected).toHaveLength(4);
    expect(rowIds(coaching)).toEqual(expected);
    for (const row of coaching.body.data) expect(row.stageType).toBe('ops_coaching');

    const verification = await attempts('admin', { stageType: 'qa_lead_verification' });
    expect(rowIds(verification)).toEqual(
      [E.closedAccepted, E.reopened].flatMap((e) => e.slaAttempts.filter((a) => a.stageType === 'qa_lead_verification').map((a) => a.id)).sort(),
    );
  });

  // @spec SLA-API-001
  it('filters by liveState computed at the server clock', async () => {
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', liveState: 'overdue' }))).toEqual(openIds(E.draft));
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', liveState: 'due_soon' }))).toEqual(openIds(E.submitted));
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', liveState: 'on_track' }))).toEqual(openIds(E.assignedOps, E.reassigned, E.reopened));
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', liveState: 'overdue_follow_up' }))).toEqual([]);
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', liveState: 'closed' }))).toEqual(closedIds(...haven));
    expect(rowIds(await attempts('admin', { liveState: 'due_soon' }))).toEqual(openIds(E.submitted, E.otherSubmitted));
  });

  // @spec SLA-API-001
  it('filters by outcome', async () => {
    const compliant = await attempts('admin', { programCode: 'HAVEN', outcome: 'compliant' });
    expect(rowIds(compliant)).toEqual(closedIds(...haven));
    expect(compliant.body.data).toHaveLength(13);
    for (const row of compliant.body.data) expect(row.outcome).toBe('compliant');
    expect(rowIds(await attempts('admin', { programCode: 'OTHER', outcome: 'compliant' }))).toEqual(closedIds(E.otherSubmitted));
    expect(rowIds(await attempts('admin', { outcome: 'not_applicable' }))).toEqual([]);

    // The filter matches an open attempt by the outcome derived at the server clock (Outcome rules),
    // not by its stored null; the row's own fields are not asserted, as the projection is not fixed.
    const noncompliant = await attempts('admin', { programCode: 'HAVEN', outcome: 'noncompliant' });
    expect(rowIds(noncompliant)).toEqual(openIds(E.draft));
    const pending = await attempts('admin', { programCode: 'HAVEN', outcome: 'pending' });
    expect(rowIds(pending)).toEqual(openIds(E.submitted, E.assignedOps, E.reassigned, E.reopened));
  });

  // @spec SLA-API-001
  it('filters by fromIso and toIso', async () => {
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', ...MONDAY }))).toEqual(openIds(E.draft));
    const tuesday = attemptIdsOf(...haven).filter((id) => id !== openAttemptOfBuilt(E.draft).id);
    expect(tuesday).toHaveLength(17);
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', ...TUESDAY }))).toEqual(tuesday);
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', fromIso: '2026-10-08T00:00:00.000Z' }))).toEqual([]);
  });

  // Read Access: the period filters startedAtIso, fromIso inclusive and toIso exclusive.
  // @spec SLA-API-001
  it('filters the period on startedAtIso, fromIso inclusive and toIso exclusive', async () => {
    const closed = haven.flatMap((e) => e.slaAttempts).find((a) => a.closedAtIso !== null && a.closedAtIso !== a.startedAtIso);
    expect(closed).toBeDefined();
    const plusMs = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
    const sameStart = (a) => a.startedAtIso === closed.startedAtIso;
    const startingThen = haven.flatMap((e) => e.slaAttempts).filter(sameStart).map((a) => a.id).sort();

    // A one-millisecond period at the start holds the attempt, although it closed later.
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', fromIso: closed.startedAtIso, toIso: plusMs(closed.startedAtIso, 1) }))).toEqual(startingThen);
    // toIso equal to the start leaves it out; fromIso one millisecond after the start leaves it out.
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', fromIso: plusMs(closed.startedAtIso, -1), toIso: closed.startedAtIso }))).not.toContain(closed.id);
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', fromIso: plusMs(closed.startedAtIso, 1), toIso: plusMs(closed.startedAtIso, 2) }))).not.toContain(closed.id);
    // A period holding only the close instant does not select it.
    expect(rowIds(await attempts('admin', { programCode: 'HAVEN', fromIso: closed.closedAtIso, toIso: plusMs(closed.closedAtIso, 1) }))).not.toContain(closed.id);
  });

  // @spec SLA-API-001
  it('is read-only: a write to the attempts route matches no route', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await clients.admin.raw(method, '/api/sla-attempts', { body: {}, headers: { 'Idempotency-Key': `00000000-0000-4000-8000-00000000000${method.length}` } });
      expect(res.status, method).toBe(404);
      expect(res.body.error.code, method).toBe('NOT_FOUND');
    }
  });

  // @spec SLA-API-001
  it('combines filters', async () => {
    const res = await attempts('admin', { programCode: 'HAVEN', stageType: 'qa_lead_review', liveState: 'closed', ...TUESDAY });
    const expected = haven
      .flatMap((e) => e.slaAttempts.filter((a) => a.stageType === 'qa_lead_review' && a.closedAtIso !== null).map((a) => a.id))
      .sort();
    expect(expected).toHaveLength(4);
    expect(rowIds(res)).toEqual(expected);
  });
});

describe('scoping through the parent evaluation', () => {
  // @spec SLA-READ-006, SLA-READ-010
  it('gives Operational Personnel the attempts of the evaluation assigned to them and of their accepted coaching only', async () => {
    const res = await attempts('opsPersonnel', {});
    expect(rowIds(res)).toEqual(attemptIdsOf(E.assignedOps, E.closedAccepted));
    expect(res.body.data).toHaveLength(7);
    for (const row of res.body.data) expect([E.assignedOps.id, E.closedAccepted.id]).toContain(row.evaluationId);
  });

  // @spec SLA-READ-006
  it('gives Operational Personnel nothing through opsAssigneeUserIds alone', async () => {
    const res = await attempts('opsPersonnel', {});
    const ids = rowIds(res);
    for (const id of attemptIdsOf(E.reassigned, E.reopened)) expect(ids).not.toContain(id);
    expect(E.reassigned.opsAssigneeUserIds).toContain(ctx.accounts.opsPersonnel.id);
    expect(E.reopened.opsAssigneeUserIds).toContain(ctx.accounts.opsPersonnel.id);
    // The coach the reassigned evaluation now belongs to sees it, and only it.
    expect(rowIds(await attempts('opsOther', {}))).toEqual(attemptIdsOf(E.reassigned));
  });

  // @spec SLA-READ-010
  it('never omits an attempt that GET /api/evaluations/:id returns to the same actor', async () => {
    const listed = rowIds(await attempts('opsPersonnel', {}));
    for (const e of [E.assignedOps, E.closedAccepted]) {
      const read = await clients.opsPersonnel.get(`/api/evaluations/${e.id}`);
      const record = expectReadEnvelope(read, { list: false }).data;
      const embedded = record.slaAttempts.map((a) => a.id).sort();
      expect(embedded).toEqual(attemptIdsOf(e));
      for (const id of embedded) expect(listed).toContain(id);
    }
    for (const e of [E.reassigned, E.reopened, E.submitted, E.draft]) {
      expect((await clients.opsPersonnel.get(`/api/evaluations/${e.id}`)).status, e.id).toBe(404);
    }
  });

  // @spec SLA-READ-006, SLA-READ-010
  it('applies the stage and program filters inside the visible set', async () => {
    const coaching = await attempts('opsPersonnel', { programCode: 'HAVEN', stageType: 'ops_coaching' });
    expect(rowIds(coaching)).toEqual(
      [E.assignedOps, E.closedAccepted].flatMap((e) => e.slaAttempts.filter((a) => a.stageType === 'ops_coaching').map((a) => a.id)).sort(),
    );
    expect(rowIds(await attempts('opsPersonnel', { liveState: 'on_track' }))).toEqual(openIds(E.assignedOps));
  });

  // @spec SLA-READ-006, SLA-READ-010
  it('follows each role visibility of the parent evaluation', async () => {
    // The assigned QAS sees every HAVEN evaluation, its draft included.
    expect(rowIds(await attempts('qas', {}))).toEqual(attemptIdsOf(...haven));
    // A QA Lead sees the draft in summary, so its attempt is listed.
    expect(rowIds(await attempts('qaLead', {}))).toEqual(attemptIdsOf(...haven));
    expect((await clients.qaLead.get(`/api/evaluations/${E.draft.id}`)).status).toBe(200);
    // A Program Director does not see drafts: no draft attempt.
    expect((await clients.director.get(`/api/evaluations/${E.draft.id}`)).status).toBe(404);
    expect(rowIds(await attempts('director', {}))).toEqual(attemptIdsOf(E.submitted, E.assignedOps, E.reassigned, E.closedAccepted, E.reopened));
    // The two-program Operational Lead sees the non-draft evaluations of both programs.
    expect(rowIds(await attempts('multi', {}))).toEqual(
      attemptIdsOf(E.submitted, E.assignedOps, E.reassigned, E.closedAccepted, E.reopened, E.otherSubmitted),
    );
    // The Administrator sees every attempt.
    expect(rowIds(await attempts('admin', {}))).toEqual(attemptIdsOf(...haven, E.otherSubmitted));
  });

  // @spec SLA-READ-006, SLA-READ-009
  it('gives an actor outside the program an empty list', async () => {
    expect(rowIds(await attempts('outsider', { programCode: 'HAVEN' }))).toEqual([]);
    expect(rowIds(await attempts('outsider', {}))).toEqual(attemptIdsOf(E.otherSubmitted));
    expect(rowIds(await attempts('qas', { programCode: 'OTHER' }))).toEqual([]);
  });

  // @spec SLA-READ-009
  it('ignores a flag the actor may not use instead of refusing it', async () => {
    const res = await attempts('opsPersonnel', { includeDeleted: 'true' });
    expect(res.status).toBe(200);
    expect(rowIds(res)).toEqual(attemptIdsOf(E.assignedOps, E.closedAccepted));
    const qas = await attempts('qas', { includeInactive: 'true', programCode: 'HAVEN' });
    expect(rowIds(qas)).toEqual(attemptIdsOf(...haven));
  });
});

describe('live state follows the server clock', () => {
  // @spec SLA-API-001
  it('recomputes liveState after the manual clock moves to Wednesday 11:00 in New York', async () => {
    ctx.server.clock.set(LATER_CLOCK_ISO);
    // Sessions are re-established at the new instant so idle limits play no part.
    const admin = await ctx.server.signInAs('admin');
    const at = (query) => admin.get('/api/sla-attempts', { query: { programCode: 'HAVEN', ...query } });
    expect(rowIds(await at({ liveState: 'overdue_follow_up' }))).toEqual(openIds(E.draft));
    expect(rowIds(await at({ liveState: 'overdue' }))).toEqual(openIds(E.submitted));
    expect(rowIds(await at({ liveState: 'due_soon' }))).toEqual(openIds(E.assignedOps, E.reassigned, E.reopened));
    expect(rowIds(await at({ liveState: 'on_track' }))).toEqual([]);
    expect(rowIds(await at({ liveState: 'closed' }))).toEqual(closedIds(...haven));
    // The derived outcome follows the clock too: the submitted review is now past its deadline.
    expect(rowIds(await at({ outcome: 'noncompliant' }))).toEqual(openIds(E.draft, E.submitted));
    expect(rowIds(await at({ outcome: 'pending' }))).toEqual(openIds(E.assignedOps, E.reassigned, E.reopened));
  });
});
