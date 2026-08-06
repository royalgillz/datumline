// @vitest-environment node
//
// API tests for the server half of the verification panel's next-owner field
// (build slice 6, sub-slice 6a, area A4): once the assigned Operational
// Personnel user is inactive, the QA Lead's read of a coaching_delivered
// record reports `requires.nextStageOwner` on `returnCoaching` (the flag the
// panel's Combobox follows, SLA-UI-017), a Return to Operations without
// `nextStageOwnerUserId` answers `422 DEFAULT_OWNER_INELIGIBLE` with the
// message at `fields.nextStageOwnerUserId` (where the panel shows it), and the
// same return naming an eligible Operational Personnel user succeeds and
// reopens Ops Coaching for that user. This is the UI-facing contract the
// fixture records of tests/unit/evaluation/verification-next-owner.test.jsx
// stand on (decision G150, docs/research/slice6/decisions-6.md); the server
// rules themselves (EVAL-ERR-006, SLA-OWNER-017 to 019) are already [x].
//
// Staged under tests/_pending/slice6/api/evaluations/ (G147); the 6a
// pre-flight moves it unchanged to tests/api/evaluations/, so the imports
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (the
// `returnCoaching` row: optional `nextStageOwnerUserId`; `allowedActions[]`
// `requires.nextStageOwner`), docs/intent/sla/sla-design.md (Owner model:
// `defaultOwnerFor` of `ops_coaching` is the owner of the latest
// `ops_coaching` attempt; eligibility; `DEFAULT_OWNER_INELIGIBLE`) and
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 5).
//
// The record is driven through the real actions on eval-coaching-server.js
// (Monday 2026-10-05 in New York: submitted 10:00, assigned to Operations
// 11:00, coaching submitted 12:00; the QA Lead Verification deadline is
// Tuesday 12:00, so a return at 12:30 needs no breach documentation). The
// Operational Personnel user is made inactive with a store edit in a system
// transaction, as eval-pipeline-server.js `deactivateUser` does:
// eval-store-edits.js edits a store document between two servers and has no
// user edit, and the coaching server is one server per test.
//
// Test data only: every name and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { attemptsOf, COACH_ACCOUNTS, currentOwnerOf, openAttemptOf, prepareCoachingStore, startCoachingServer } from '../../helpers/server/eval-coaching-server.js';

const OPS1 = COACH_ACCOUNTS.opsPersonnel;
const OPS2 = COACH_ACCOUNTS.ops2;
const RETURN_ISO = '2026-10-05T16:30:00.000Z';
const RETURN_REASON = 'Add the corrective action the instructions asked for.';
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });

let document;
const servers = [];

beforeAll(async () => {
  document = await prepareCoachingStore();
});

afterEach(async () => {
  const open = servers.splice(0);
  await Promise.allSettled(open.map((s) => s.close()));
});

async function start() {
  const server = await startCoachingServer(document);
  servers.push(server);
  return server;
}

/** Makes a user inactive with a store edit in a system transaction. */
async function deactivate(server, userId) {
  await server.repo.transact(async (tx) => {
    const current = await tx.get('users', userId);
    if (!current) throw new Error(`No users record ${userId} in the store.`);
    await tx.update('users', userId, {
      ...structuredClone(current),
      status: 'inactive',
      deactivation: { atIso: server.clock.nowIso(), byUserId: COACH_ACCOUNTS.admin.id, reason: 'Moved to another team.' },
    });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
  }, SYSTEM_TX);
}

/** The QA Lead's read of the record: the full projection with `allowedActions`. */
async function readAsQaLead(server, id) {
  const res = await (await server.clientFor('qaLead')).get(`/api/evaluations/${encodeURIComponent(id)}`);
  expect(res.status).toBe(200);
  return res.body.data;
}

function entryOf(record, action) {
  return (record.allowedActions ?? []).find((e) => e.action === action) ?? null;
}

/** A coaching_delivered record at RETURN_ISO whose assigned Operational Personnel user is inactive. */
async function deliveredWithInactiveCoach() {
  const server = await start();
  const delivered = await server.driveTo('coaching_delivered');
  server.setClock(RETURN_ISO);
  await deactivate(server, OPS1.id);
  return { server, delivered: server.record(delivered.id) };
}

// ---------------------------------------------------------------------------

describe('the returnCoaching next-owner flag on the read', () => {
  // @spec SLA-UI-017, EVAL-ACTIONS-013, UI-PAGE-PANEL-015
  it('reports requires.nextStageOwner on returnCoaching only once the default Ops Coaching owner is ineligible, never on acceptCoaching', async () => {
    const server = await start();
    const delivered = await server.driveTo('coaching_delivered');
    server.setClock(RETURN_ISO);

    const eligible = await readAsQaLead(server, delivered.id);
    expect(entryOf(eligible, 'returnCoaching')?.requires.nextStageOwner, 'the assigned coach is eligible').toBe(false);
    expect(entryOf(eligible, 'acceptCoaching')?.requires.nextStageOwner).toBe(false);

    await deactivate(server, OPS1.id);

    const ineligible = await readAsQaLead(server, delivered.id);
    expect(entryOf(ineligible, 'returnCoaching')?.requires.nextStageOwner, 'the assigned coach is inactive').toBe(true);
    expect(entryOf(ineligible, 'acceptCoaching')?.requires.nextStageOwner, 'Accept and close opens no stage').toBe(false);
  });
});

describe('returnCoaching while the assigned coach is inactive', () => {
  // @spec UI-PAGE-PANEL-015, EVAL-ACTIONS-013, EVAL-ERR-006
  it('answers 422 DEFAULT_OWNER_INELIGIBLE on nextStageOwnerUserId when no next owner is named, and changes nothing', async () => {
    const { server, delivered } = await deliveredWithInactiveCoach();
    const revBefore = server.repo.storeRev();

    const res = await server.act('qaLead', delivered.id, 'returnCoaching', { reason: RETURN_REASON });

    const error = expectErrorEnvelope(res, { status: 422, code: 'DEFAULT_OWNER_INELIGIBLE' });
    expect(error.details).toMatchObject({ stageType: 'ops_coaching', defaultOwnerUserId: OPS1.id, reason: 'user_inactive' });
    expect(Object.keys(error.fields)).toContain('nextStageOwnerUserId');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(delivered.id)).toEqual(delivered);
  });

  // @spec UI-PAGE-PANEL-015, SLA-UI-017, SLA-OWNER-018
  it('succeeds with an eligible nextStageOwnerUserId and reopens Ops Coaching for that user', async () => {
    const { server, delivered } = await deliveredWithInactiveCoach();

    const res = await server.act('qaLead', delivered.id, 'returnCoaching', { reason: RETURN_REASON, nextStageOwnerUserId: OPS2.id });
    expectActionEnvelope(res, { status: 200, primary: { id: delivered.id, version: delivered.version + 1 } });

    const after = server.record(delivered.id);
    expect(after.status).toBe('assigned_ops');
    expect(after.assignedOpsUserId).toBe(OPS2.id);
    expect(after.opsAssigneeUserIds).toEqual([OPS1.id, OPS2.id]);
    const coaching = attemptsOf(after, 'ops_coaching');
    expect(coaching).toHaveLength(2);
    expect(openAttemptOf(after).id).toBe(coaching[1].id);
    expect(currentOwnerOf(coaching[1])).toMatchObject({ ownerKind: 'user', ownerUserId: OPS2.id });
  });

  // @spec UI-PAGE-PANEL-015
  it('refuses the inactive coach as the named next owner with 422 VALIDATION_FAILED on nextStageOwnerUserId', async () => {
    const { server, delivered } = await deliveredWithInactiveCoach();

    const res = await server.act('qaLead', delivered.id, 'returnCoaching', { reason: RETURN_REASON, nextStageOwnerUserId: OPS1.id });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(server.record(delivered.id)).toEqual(delivered);
  });
});
