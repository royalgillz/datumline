// @vitest-environment node
//
// Server tests for the rule that no background job writes an evaluation
// (sub-slice 2e, area A10): `sla.scan` crossing every deadline,
// `sla.activations` applying a scheduled change, and every other registered
// job leave each evaluation record, its `version` and `updatedAtIso`
// unchanged and publish no evaluation change.
//
// Expected behavior comes from:
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md: no
//     background job writes an evaluation, so crossing a deadline produces no
//     change event (Allowed Actions and Deadlines in the UI); only the
//     evaluation actions and SLA's `reassignSlaOwner` write it (Interfaces
//     with Other Components);
//   - docs/intent/sla/sla-design.md, SLA scan job: the scan never writes an
//     evaluation; its writes are `slaOwnerEpisodes` records,
//     `evaluation.sla_breached` audit events and notification and recheck
//     requests (a breach record per overdue chain; a missing-owner episode
//     with `startedBy: scan`, `reasonAtStart` and `missingOwnerSinceIso` the
//     scan time);
//   - docs/intent/data-platform/data-platform-design.md: Test seams
//     (`runner.run(name, trigger)` with scheduling off, `runner.statuses()`),
//     Live Updates (`GET /api/changes?epoch=&sinceRev=` answers the change
//     refs `{ collection, id, version }` since a store revision).
//
// The server is the A10 evaluation server (eval-sla-a10-server.js): real
// IAM, MDATA, SLA and EVAL, stub RECUR and NOTIF, scheduling off, the clock
// at Monday 2026-10-05 11:00 in New York (15:00Z). The evaluations built
// there (drafts, a submitted evaluation, an assigned_ops evaluation and a
// deleted draft) all have deadlines by Wednesday 2026-10-07 11:00 in New York
// (15:00Z), so at Wednesday 12:00 (16:00Z) every open attempt is overdue.
//
// Assumptions where no design fixes the detail:
//   - `repo.storeRev()` may be sync or async (awaited);
//   - a user is made inactive by a store edit, so the fixture needs no
//     access-change confirmation of the deactivate action.
//
// Test data only. Vitest project 'server' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  A10_ACCOUNTS as ACC,
  DELETE_REASON,
  openAttemptIn,
  prepareA10Store,
  startA10Server,
} from '../../helpers/server/eval-sla-a10-server.js';

const SCAN_ISO = '2026-10-07T16:00:00.000Z';
const LATER_SCAN_ISO = '2026-10-08T16:00:00.000Z';

let server;
let built;
let epoch;
let revBeforeJobs;
let snapshot;

function evaluationsNow() {
  return structuredClone(server.repo.list('evaluations', {}));
}

beforeAll(async () => {
  await prepareA10Store();
  server = await startA10Server();

  const draft = await server.createDraft();
  const leaving = await server.createDraft({ key: 'qasLeaving' });
  const submitted = await server.createSubmitted();
  const assigned = await server.createSubmitted();
  const assign = await server.step('qaLead', assigned.id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
  const deleted = await server.createDraft();
  const removed = await server.step('qas', deleted.id, 'deleteDraft', {});
  expect(removed.record.deleted).not.toBeNull();
  epoch = assign.res.body.meta.storeEpoch;

  await server.scheduleBreachCategoryChange({ operations: [{ op: 'create', label: 'Training session' }], activationLocal: '2026-10-05T12:00' });
  await server.deactivateUser('qasLeaving');

  built = { draft: draft.id, leaving: leaving.id, submitted: submitted.id, assigned: assigned.id, deleted: deleted.id };
  snapshot = evaluationsNow();
  revBeforeJobs = await server.repo.storeRev();
}, 120_000);

afterAll(async () => {
  await server?.close();
  server = null;
});

describe('background jobs never write evaluations', () => {
  // @spec EVAL-IFACE-007, EVAL-IFACE-009
  it('sla.scan past every deadline records breaches and a missing-owner episode but leaves every evaluation, its version and updatedAtIso unchanged', async () => {
    server.setClock(SCAN_ISO);
    const record = await server.runner.run('sla.scan', { kind: 'manual' });
    expect(record.lastOutcome).toBe('changed');

    const breached = server.auditWith('evaluation.sla_breached');
    const openIds = [built.draft, built.leaving, built.submitted, built.assigned].map((id) => openAttemptIn(snapshot.find((e) => e.id === id)).id).sort();
    expect(breached.map((e) => e.details.chainRootAttemptId).sort()).toEqual(openIds);
    for (const event of breached) expect(event).toMatchObject({ source: 'job', jobName: 'sla.scan', actorUserId: null });

    const leavingAttempt = openAttemptIn(snapshot.find((e) => e.id === built.leaving));
    const episodes = server.repo.list('slaOwnerEpisodes', {}).filter((e) => e.attemptId === leavingAttempt.id);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      evaluationId: built.leaving,
      ownershipEntryId: leavingAttempt.ownershipHistory[0].id,
      missingOwnerSinceIso: SCAN_ISO,
      startedBy: 'scan',
      reasonAtStart: 'user_inactive',
      endedAtIso: null,
    });

    const now = evaluationsNow();
    expect(now.map((e) => [e.id, e.version, e.updatedAtIso])).toEqual(snapshot.map((e) => [e.id, e.version, e.updatedAtIso]));
    expect(now).toEqual(snapshot);
  }, 120_000);

  // @spec EVAL-IFACE-009
  it('sla.activations applying a due change set, a later scan and every other registered job leave every evaluation unchanged', async () => {
    server.setClock(LATER_SCAN_ISO);
    const activations = await server.runner.run('sla.activations', { kind: 'manual' });
    expect(activations.lastOutcome).toBe('changed');
    expect(server.category('Training session').active).toBe(true);

    await server.runner.run('sla.scan', { kind: 'manual' });
    const names = server.runner.statuses().map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['sla.scan', 'sla.activations']));
    for (const name of names) await server.runner.run(name, { kind: 'manual' });

    const now = evaluationsNow();
    expect(now.map((e) => [e.id, e.version, e.updatedAtIso])).toEqual(snapshot.map((e) => [e.id, e.version, e.updatedAtIso]));
    expect(now).toEqual(snapshot);
  }, 120_000);

  // @spec EVAL-IFACE-007
  it('publishes no evaluation change ref for anything the jobs committed', async () => {
    expect(await server.repo.storeRev()).toBeGreaterThan(revBeforeJobs);
    const admin = await server.clientFor('admin');
    const res = await admin.get('/api/changes', { query: { epoch, sinceRev: revBeforeJobs } });
    expect(res.status, res.text).toBe(200);
    const result = res.body?.data ?? res.body;
    expect(result.resync ?? false).toBe(false);
    expect(result.changes.filter((ref) => ref.collection === 'evaluations')).toEqual([]);
  }, 120_000);
});
