// @vitest-environment node
//
// API tests for the send contract of SLA's `reassignSlaOwner` action on the
// evaluation endpoint (sub-slice 7a, area A1): how EVAL registers it, the
// `Idempotency-Key` and `baseVersion` it requires, the one NOTIF request a
// reassignment carries, and the end of a former coach's read access.
//
// Expected behavior comes from:
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md,
//     Reassignment on the evaluation endpoint: EVAL registers
//     `reassignSlaOwner` as a record action of `evaluations` whose handler is
//     the function `platform.use('sla.reassignSlaOwner')` returns and declares
//     no permission for it; SLA declares `evaluations.reassignSlaOwner` with
//     the capability `sla.reassign` and no responsibility predicate
//     (server/components/sla.js SLA_PERMISSIONS), so a reader without the
//     capability gets 403 FORBIDDEN with `details.action`;
//   - docs/intent/sla/sla-design.md, API: every SLA create and action
//     endpoint requires `Idempotency-Key` (422 VALIDATION_FAILED at
//     `header.Idempotency-Key`) and every SLA action that changes an existing
//     record requires `baseVersion` (422 VALIDATION_FAILED at `baseVersion`),
//     the same envelopes tests/api/sla/endpoints.test.js asserts for the
//     governance endpoints;
//   - sla-design.md, Recheck requests (decision G162): a reassignment
//     carries exactly one NOTIF request for the evaluation,
//     `sla_owner_reassigned`, which also closes the previous owner's items,
//     and sends no recheck;
//   - sla-design.md, Active Attempt Reassignment: moving `ops_coaching` away
//     from an Operational Personnel owner ends that user's read access to the
//     evaluation and its SLA attempts at that commit and keeps their
//     ownership entries and audited actions unchanged. NOTIF sending that
//     user no `sla_owner_reassigned` item and rendering their earlier items
//     without a link are proven with the real NOTIF in
//     tests/api/notifications/sla-reassignment.test.js and
//     tests/unit/shell/notification-open.test.jsx; this server runs a stub
//     NOTIF, so the clauses added here are the evaluation read, the audited
//     actions and the request carrying no item addressed to the former coach.
//
// Times: Monday 2026-10-05 11:00 New York (15:00Z) at start
// (eval-sla-a10-server.js). Scheduling is off, so no `sla.scan` run adds
// requests of its own.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { register as registerEval } from '../../../server/components/eval.js';
import { SLA_PERMISSIONS } from '../../../server/components/sla.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A10_ACCOUNTS as ACC,
  currentEntryOf,
  openAttemptIn,
  prepareA10Store,
  startA10Server,
} from '../../helpers/server/eval-sla-a10-server.js';

const ACTION = 'evaluations.reassignSlaOwner';
const OWN_ID = /^OWN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

function userOwner(account) {
  return { ownerKind: 'user', ownerUserId: account.id };
}

/**
 * A platform double for EVAL's register(platform): `use(name)` returns one
 * recording function per name, `action` records its definitions, and every
 * other registration call is accepted and ignored.
 */
function recordingPlatform() {
  const provided = new Map();
  const actions = [];
  const use = (name) => {
    if (!provided.has(name)) {
      const fn = (...args) => {
        fn.calls.push(args);
        return undefined;
      };
      fn.calls = [];
      fn.useName = name;
      provided.set(name, fn);
    }
    return provided.get(name);
  };
  const platform = new Proxy(
    { use, action: (def) => actions.push(def) },
    { get: (target, key) => (key in target ? target[key] : () => undefined) },
  );
  return { platform, provided, actions };
}

let server;

beforeAll(async () => {
  await prepareA10Store();
}, 60_000);

beforeEach(async () => {
  server = await startA10Server();
}, 60_000);

afterEach(async () => {
  await server?.close();
  server = null;
});

/** The notification requests the stub NOTIF received since a call index mark. */
function requestsSince(mark) {
  return server.notify.calls.slice(mark).flatMap((call) => call.requests);
}

/** Builds an assigned_ops evaluation (coach: Operational Personnel) at the current clock. */
async function assignedOps() {
  const submitted = await server.createSubmitted();
  await server.step('qaLead', submitted.id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
  return server.stored(submitted.id);
}

describe('EVAL registration of reassignSlaOwner', () => {
  // @spec EVAL-CHECK-028
  it("registers a record action of evaluations whose handler is platform.use('sla.reassignSlaOwner'), declares no permission for it, and leaves SLA's sla.reassign declaration without a responsibility predicate", () => {
    const { platform, provided, actions } = recordingPlatform();
    registerEval(platform);

    const registered = actions.filter((a) => a.collection === 'evaluations' && a.name === 'reassignSlaOwner');
    expect(registered).toHaveLength(1);
    expect(registered[0].kind).toBe('record');
    expect(registered[0].handler).toBe(provided.get('sla.reassignSlaOwner'));

    const declare = provided.get('iam.declarePermissions');
    expect(declare?.calls.length).toBeGreaterThan(0);
    const declared = declare.calls.flatMap(([list]) => list).map((d) => d.action);
    expect(declared).not.toContain(ACTION);

    const sla = SLA_PERMISSIONS.filter((p) => p.action === ACTION);
    expect(sla).toHaveLength(1);
    expect(sla[0].capability).toBe('sla.reassign');
    expect(sla[0].responsibility ?? null).toBeNull();
  });

  // @spec EVAL-CHECK-028
  it('answers 403 FORBIDDEN with details.action evaluations.reassignSlaOwner to a reader without sla.reassign, and 200 from SLA\'s handler to a holder', async () => {
    const submitted = await server.createSubmitted();
    const before = await server.read('qas', submitted.id);
    expect(before.status, before.text).toBe(200);

    const refused = await server.reassign('qas', submitted.id, { newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(refused, { status: 403, code: 'FORBIDDEN', details: { action: ACTION } });
    expect(server.stored(submitted.id)).toEqual(submitted);

    // A QA Lead of the program holds sla.reassign without owning the pooled review: no responsibility predicate stands between.
    const auditBefore = server.auditWith('evaluation.sla_owner_reassigned', submitted.id).length;
    const res = await server.reassign('qaLead', submitted.id, { newOwner: userOwner(ACC.qaLead2) });
    expectActionEnvelope(res, { status: 200, primary: { id: submitted.id, version: submitted.version + 1 } });
    const entry = currentEntryOf(openAttemptIn(server.stored(submitted.id)));
    expect(entry.id).toMatch(OWN_ID);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id, assignedByUserId: ACC.qaLead.id });
    expect(server.auditWith('evaluation.sla_owner_reassigned', submitted.id)).toHaveLength(auditBefore + 1);
  }, 60_000);
});

describe('Idempotency-Key and baseVersion on the reassignment send', () => {
  // @spec SLA-API-008
  it('refuses a reassignment sent without Idempotency-Key at header.Idempotency-Key, changing nothing', async () => {
    const submitted = await server.createSubmitted();
    await server.clientFor('admin');
    const storeRev = server.repo.storeRev();

    const res = await server.reassign('admin', submitted.id, { newOwner: userOwner(ACC.qaLead2) }, { idempotencyKey: null });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.stored(submitted.id)).toEqual(submitted);
    expect(server.repo.storeRev()).toBe(storeRev);
  }, 60_000);

  // @spec SLA-API-008
  it('refuses a reassignment sent without baseVersion at baseVersion, changing nothing', async () => {
    const submitted = await server.createSubmitted();
    await server.clientFor('admin');
    const storeRev = server.repo.storeRev();

    const res = await server.reassign('admin', submitted.id, { baseVersion: undefined, newOwner: userOwner(ACC.qaLead2) });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    expect(server.stored(submitted.id)).toEqual(submitted);
    expect(server.repo.storeRev()).toBe(storeRev);
  }, 60_000);
});

describe('the NOTIF requests of a reassignment', () => {
  // @spec SLA-EVENT-011
  it('queues exactly one request for the evaluation, sla_owner_reassigned, and no recheck, on a QA Lead stage and on a QAS stage', async () => {
    const submitted = await server.createSubmitted();
    const draft = await server.createDraft();
    await server.clientFor('admin');

    for (const [record, to] of [
      [submitted, ACC.qaLead2],
      [draft, ACC.qas2],
    ]) {
      const attempt = openAttemptIn(record);
      const mark = server.notify.calls.length;
      const res = await server.reassign('admin', record.id, { newOwner: userOwner(to) });
      expect(res.status, res.text).toBe(200);
      const entry = currentEntryOf(openAttemptIn(server.stored(record.id)));

      const sent = requestsSince(mark);
      expect(sent.filter((r) => r.kind === 'recheck')).toEqual([]);
      expect(sent.filter((r) => r.entity?.entityId === record.id)).toEqual([
        {
          kind: 'notify',
          type: 'sla_owner_reassigned',
          entity: { entityType: 'evaluation', entityId: record.id },
          programCode: 'HAVEN',
          occurrenceRef: `${attempt.id}#${entry.id}`,
          actorUserId: ACC.admin.id,
          causedByUserId: null,
          context: { attemptId: attempt.id, ownershipEntryId: entry.id },
        },
      ]);
    }
  }, 60_000);
});

describe("the former coach's access after an ops_coaching reassignment", () => {
  // @spec SLA-REASSIGN-026
  it('ends the former coach\'s read of the evaluation and its attempts at the commit, keeps their ownership entry and audited actions, and addresses them no request', async () => {
    const ops = await assignedOps();
    await server.step('opsPersonnel', ops.id, 'saveCoachingDraft', { notes: 'Notes before the reassignment.' });
    const saved = server.stored(ops.id);
    const attempt = openAttemptIn(saved);
    const formerEntry = currentEntryOf(attempt);
    expect(formerEntry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });

    const coach = await server.clientFor('opsPersonnel');
    const readBefore = await server.read('opsPersonnel', ops.id);
    expect(readBefore.status, readBefore.text).toBe(200);
    const listedBefore = await coach.get('/api/sla-attempts', { query: { programCode: 'HAVEN' } });
    expect(listedBefore.body.data.map((row) => row.id)).toContain(attempt.id);

    const auditOf = () => server.repo.list('auditEvents', {}).filter((e) => e.entityId === ops.id && e.actorUserId === ACC.opsPersonnel.id);
    const coachAudit = structuredClone(auditOf());
    expect(coachAudit.length).toBeGreaterThan(0);

    server.at('2026-10-05T12:00');
    const mark = server.notify.calls.length;
    const res = await server.reassign('opsLead', ops.id, { newOwner: userOwner(ACC.ops2) });
    expect(res.status, res.text).toBe(200);
    const record = server.stored(ops.id);

    // Read access ends at that commit: the evaluation and every one of its attempts.
    expectErrorEnvelope(await server.read('opsPersonnel', ops.id), { status: 404, code: 'NOT_FOUND' });
    const listedAfter = await (await server.clientFor('opsPersonnel')).get('/api/sla-attempts', { query: { programCode: 'HAVEN' } });
    expect(listedAfter.status, listedAfter.text).toBe(200);
    const ids = new Set(record.slaAttempts.map((a) => a.id));
    expect(listedAfter.body.data.filter((row) => ids.has(row.id))).toEqual([]);
    const newCoach = await server.read('ops2', ops.id);
    expect(newCoach.status, newCoach.text).toBe(200);

    // Ownership entries unchanged apart from the release at the commit.
    const history = openAttemptIn(record).ownershipHistory;
    expect(history[0]).toEqual({ ...formerEntry, releasedAtIso: '2026-10-05T16:00:00.000Z' });
    expect(history.filter((e) => e.ownerUserId === ACC.opsPersonnel.id)).toEqual([history[0]]);

    // Audited actions unchanged.
    expect(auditOf()).toEqual(coachAudit);

    // The request names the new entry only; nothing is addressed to the former coach.
    const sent = requestsSince(mark).filter((r) => r.entity?.entityId === ops.id);
    expect(sent.map((r) => r.type)).toEqual(['sla_owner_reassigned']);
    expect(sent[0].context).toEqual({ attemptId: attempt.id, ownershipEntryId: currentEntryOf(openAttemptIn(record)).id });
    expect(JSON.stringify(sent)).not.toContain(ACC.opsPersonnel.id);
  }, 60_000);
});
