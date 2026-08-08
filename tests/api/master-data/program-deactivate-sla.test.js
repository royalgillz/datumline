// @vitest-environment node
//
// API tests for SLA under program deactivation and reactivation (sub-slice
// 10a, area A5): deactivating and then reactivating a program through the
// real `deactivate` and `activate` actions leaves every open SLA attempt of
// its evaluations (deadline, alert instants, ownership) and every evaluation
// record unchanged, writes no evaluation audit event and calls no RECUR
// function; and an open attempt keeps running while the program is
// Inactive, so a stage completed after its deadline needs breach
// documentation as usual.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Deactivation with open work: program status never changes open SLA
// deadlines or alerts; open attempts keep running and breaches are
// documented as usual), docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Programs Deactivated with Open Work: SLA unchanged; deactivating a
// program changes no evaluation record, so it writes no evaluation audit
// event and calls no RECUR function) and docs/intent/sla/sla-design.md
// (Inactive programs; the attempt's `deadlineIso`, its alert instants
// `dueSoonAtIso` and `followUpAtIso`, and `ownershipHistory`; Breach
// Documentation).
//
// The server is the pipeline server (eval-pipeline-server.js over
// eval-test-server.js prepareEvalStore and startEvalServer's assembly):
// real IAM, MDATA, SLA and EVAL, the stub RECUR and NOTIF siblings, the
// EVAL_MASTER programs HAVEN and OTHER, scheduling off. Evaluations are built
// through the real actions with driveTo; the clock is manual.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  driveTo,
  HOUR_MS,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const DEACTIVATION_REASON = 'The pilot contract for this program ended.';
const REACTIVATION_REASON = 'The pilot contract was renewed for another term.';

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

function storedProgram(h, programCode) {
  return h.repo.get('programs', programCode);
}

/** A program action as the Administrator, with `baseVersion` from the stored program. */
async function programAction(h, programCode, name, inputs = {}) {
  const body = { baseVersion: storedProgram(h, programCode).version, ...inputs };
  return (await h.as('admin')).action('programs', programCode, name, body);
}

function allEvaluations(h) {
  return h.repo.list('evaluations', { includeDeleted: true });
}

/** The open attempts of every evaluation, keyed by attempt ID. */
function openAttempts(h) {
  const byId = {};
  for (const e of allEvaluations(h)) {
    for (const attempt of e.slaAttempts ?? []) if (attempt.closedAtIso === null) byId[attempt.id] = attempt;
  }
  return byId;
}

/**
 * Asserts that a program status change committed only the program: one
 * `program.<auditAction>` event, no evaluation audit event, no RECUR call,
 * and the evaluations, their open attempts and the owner episodes deep-equal
 * the snapshot taken before it.
 */
function expectEvaluationsUntouched(h, res, snapshot, auditAction) {
  const body = expectActionEnvelope(res, {
    status: 200,
    primary: { id: 'HAVEN' },
    created: [],
    changed: [{ collection: 'programs', id: 'HAVEN' }],
  });
  const events = h.auditEventsById(body.meta.auditEventIds);
  expect(events.map((e) => e.action)).toEqual([auditAction]);
  expect(events.filter((e) => e.entityType === 'evaluation')).toEqual([]);
  expect(h.recurCallsOf(res)).toEqual([]);

  expect(allEvaluations(h)).toEqual(snapshot.evaluations);
  const attempts = openAttempts(h);
  expect(Object.keys(attempts).sort()).toEqual(Object.keys(snapshot.attempts).sort());
  for (const [id, before] of Object.entries(snapshot.attempts)) {
    const after = attempts[id];
    expect(after).toEqual(before);
    expect({
      deadlineIso: after.deadlineIso,
      dueSoonAtIso: after.dueSoonAtIso,
      followUpAtIso: after.followUpAtIso,
      ownershipHistory: after.ownershipHistory,
    }).toEqual({
      deadlineIso: before.deadlineIso,
      dueSoonAtIso: before.dueSoonAtIso,
      followUpAtIso: before.followUpAtIso,
      ownershipHistory: before.ownershipHistory,
    });
  }
  expect(h.repo.list('slaOwnerEpisodes', {})).toEqual(snapshot.episodes);
}

function snapshotOf(h) {
  return {
    evaluations: structuredClone(allEvaluations(h)),
    attempts: structuredClone(openAttempts(h)),
    episodes: structuredClone(h.repo.list('slaOwnerEpisodes', {})),
  };
}

describe('deactivating and reactivating a program with open work', () => {
  // @spec SLA-ATTEMPT-020, EVAL-IFACE-014, MDATA-PLIFE-020
  it('leaves every open attempt, deadline, alert instant and owner, and every evaluation record, unchanged both ways', async () => {
    const h = await startPipelineServer({ document: prepared.document });
    server = h;
    const f = prepared.fixture;
    const ids = {
      draft: (await driveTo(h, f, 'draft')).id,
      submitted: (await driveTo(h, f, 'submitted')).id,
      returned: (await driveTo(h, f, 'returned')).id,
      assigned: (await driveTo(h, f, 'assigned_ops')).id,
      delivered: (await driveTo(h, f, 'coaching_delivered')).id,
    };
    // One open attempt per open evaluation, each with its deadline and alert instants.
    for (const id of Object.values(ids)) {
      const open = h.openAttemptOf(id);
      expect(open, `${id} has an open attempt`).not.toBeNull();
      expect(open).toMatchObject({ deadlineIso: expect.any(String), dueSoonAtIso: expect.any(String), followUpAtIso: expect.any(String) });
      expect(open.ownershipHistory.length).toBeGreaterThan(0);
    }

    const before = snapshotOf(h);
    expect(Object.keys(before.attempts)).toHaveLength(Object.keys(ids).length);

    h.advance(MINUTE_MS);
    const deactivated = await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true });
    expect(storedProgram(h, 'HAVEN').status).toBe('inactive');
    expectEvaluationsUntouched(h, deactivated, before, 'program.deactivated');

    h.advance(HOUR_MS);
    const reactivated = await programAction(h, 'HAVEN', 'activate', { reason: REACTIVATION_REASON });
    expect(storedProgram(h, 'HAVEN').status).toBe('active');
    expectEvaluationsUntouched(h, reactivated, before, 'program.activated');
  }, 90000);

  // Open attempts keep running while the program is Inactive.
  // @spec MDATA-PLIFE-020, SLA-ATTEMPT-020
  it('documents a breach as usual when the QA Lead decides an evaluation of the Inactive program after its review deadline', async () => {
    const h = await startPipelineServer({ document: prepared.document });
    server = h;
    const id = (await driveTo(h, prepared.fixture, 'submitted')).id;
    const attempt = structuredClone(h.openAttemptOf(id));
    expect(attempt).toMatchObject({ stageType: 'qa_lead_review' });

    h.advance(MINUTE_MS);
    expectActionEnvelope(await programAction(h, 'HAVEN', 'deactivate', { reason: DEACTIVATION_REASON, confirmOpenWork: true }), {
      status: 200,
      primary: { id: 'HAVEN' },
    });
    expect(h.openAttemptOf(id)).toEqual(attempt);

    await h.jumpTo(new Date(Date.parse(attempt.deadlineIso) + HOUR_MS).toISOString());
    expect(storedProgram(h, 'HAVEN').status).toBe('inactive');
    const before = structuredClone(h.evaluation(id));

    const missing = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: attempt.id, stageType: 'qa_lead_review', deadlineIso: attempt.deadlineIso, breachedAtIso: attempt.deadlineIso },
    });
    expect(h.evaluation(id)).toEqual(before);

    h.advance(MINUTE_MS);
    const breach = h.breach('HAVEN');
    const res = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment, breach });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    expect(h.evaluation(id).status).toBe('closed');
    const closed = h.evaluation(id).slaAttempts.find((a) => a.id === attempt.id);
    expect(closed).toMatchObject({
      deadlineIso: attempt.deadlineIso,
      closedAtIso: h.clock.nowIso(),
      closedByUserId: ACC.qaLead.id,
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
    });
    expect(closed.breach).toMatchObject({ breachCategoryId: breach.breachCategoryId, documentedByUserId: ACC.qaLead.id });
  }, 90000);
});
