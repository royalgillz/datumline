// @vitest-environment node
//
// API tests for the transaction of inline recurrence reconciliation: the
// evaluation change and the case changes it causes commit together or not at
// all, as system effects, with live updates after commit (sub-slice 2f,
// area A3).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Unplaceable evaluations; Recurrence Case Record: `cause` and the
// `systemEffect` write flag; Version and system writes; Server wrapper and
// triggers, step 1) and the data platform design (Optimistic concurrency:
// side-effect records never cause STALE_VERSION; Repository interface:
// `systemEffect` on `tx.insert` and `tx.update`; Live update events), and
// RECUR's specs RECUR-OCC-025, RECUR-INLINE-005 to 009, RECUR-CASE-034,
// 035 and 041 and RECUR-API-022:
//   - an unplaceable counted evaluation found inline fails the evaluation
//     action with `500 INTEGRITY_VIOLATION` and `details.invariant`
//     `recurrence_placeable`, writing nothing;
//   - a case opened or changed inline is written with `systemEffect`
//     (`createdByUserId` and `updatedByUserId` null, history `byUserId`
//     null), records the acting person only in `cause.actorUserId`, and
//     commits with the evaluation, its audit event and its notification
//     request in the same transaction;
//   - an evaluation action never answers `409 STALE_VERSION` because a case
//     was written;
//   - a live `change` ref for `recurrenceCases` reaches a QA Lead's stream
//     after the commit.
//
// The unplaceable evaluation is made by a store edit between two servers
// that removes the severity snapshot of a flag on a counted version
// (eval-store-edits.js `editEvaluation`); the slice-2 API can never write such
// a version.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { editEvaluation } from '../../helpers/server/eval-store-edits.js';
import { EVAL_ACCOUNTS } from '../../helpers/server/eval-test-server.js';
import {
  encounterLocal,
  evaluationCause,
  mrn,
  submitAndValidate,
  submitWithFlags,
  TEXTS,
  validate,
} from '../../helpers/server/recur-scenarios.js';
import { prepareRecurStore } from '../../helpers/server/recur-store-setup.js';
import { identityKey, reloadRecurServer, startRecurServer } from '../../helpers/server/recur-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = EVAL_ACCOUNTS;
const RC_RE = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;
const RCE_RE = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
const EVENT_WAIT_MS = 5000;

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareRecurStore();
}, 120000);

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

async function start() {
  h = await startRecurServer({ document: prepared.document, fixture: prepared.fixture, policy: prepared.policy });
  return h;
}

function call(n, cn = 'avery', flags = ['RF-03']) {
  return { cn, flags, mrn: mrn(n), encounterLocal: encounterLocal(n) };
}

function averyKey() {
  return identityKey(prepared.fixture.careNavigators.avery.id, 'RF-03');
}

/** A deep copy of a value with every `cause` and `createdCause` key removed. */
function withoutCauses(value) {
  if (Array.isArray(value)) return value.map(withoutCauses);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'cause' && key !== 'createdCause')
        .map(([key, v]) => [key, withoutCauses(v)]),
    );
  }
  return value;
}

/** Every history entry of a case, across its embedded arrays. */
function historyEntries(kase) {
  return [...kase.statusHistory, ...kase.actionLog, ...kase.tierChanges, ...kase.adjustments];
}

describe('unplaceable counted evaluation', () => {
  // @spec RECUR-OCC-025, RECUR-INLINE-006, RECUR-INLINE-008
  it('fails the evaluation action with 500 INTEGRITY_VIOLATION recurrence_placeable and writes neither the evaluation nor the case', async () => {
    await start();
    const a = await submitAndValidate(h, call(1));
    await submitAndValidate(h, call(2));
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));
    const [kase] = h.casesFor(averyKey());
    expect(kase).toMatchObject({ status: 'open', count: 2 });

    // A's counted version loses its RF-03 severity snapshot.
    h = await reloadRecurServer(h, {
      edit: (document, { atIso }) =>
        editEvaluation(
          document,
          a.id,
          (record) => {
            const counted = record.versions[record.validation.validatedVersionNumber - 1];
            delete counted.content.flags['RF-03'].severity;
            if (record.content?.flags?.['RF-03']) delete record.content.flags['RF-03'].severity;
          },
          { atIso },
        ),
    });
    const beforeC = h.evaluation(c.id);
    const caseBefore = h.caseById(kase.id);
    const storeRev = h.storeRev();
    const auditCount = h.auditEvents().length;
    h.notify.reset();

    const res = await h.act('qaLead', c.id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'recurrence_placeable' } });
    expect(h.evaluation(c.id)).toEqual(beforeC);
    expect(h.evaluation(c.id)).toMatchObject({ status: 'submitted', version: beforeC.version });
    expect(h.caseById(kase.id)).toEqual(caseBefore);
    expect(h.storeRev()).toBe(storeRev);
    expect(h.auditEvents()).toHaveLength(auditCount);
    // Nothing from the failed transaction reaches NOTIF. The only request allowed is the runner's own
    // `system` recheck after a job's first success since the reload (DATA-JOB-034), sent in a transaction
    // of its own with no request ID.
    expect(h.notifyCalls().filter((c) => c.requestId === res.headers['x-request-id'])).toEqual([]);
    expect(h.notifyRequests().filter((r) => r?.entity?.entityType !== 'system')).toEqual([]);
  });
});

describe('one transaction, system attribution', () => {
  // @spec RECUR-INLINE-005, RECUR-INLINE-006, RECUR-INLINE-008, RECUR-INLINE-009, RECUR-CASE-041, RECUR-CASE-034, RECUR-CASE-035, RECUR-CASE-033
  it('opens the case inside the validating transaction as a system effect, with the QA Lead recorded only in cause.actorUserId', async () => {
    await start();
    const a = await submitAndValidate(h, call(1));
    const b = await submitWithFlags(await h.as('qas'), h.fixture, call(2));
    h.notify.reset();

    const res = await validate(h, b.id);

    // The evaluation action itself is unaltered.
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: b.id, status: 'closed' });
    const evaluation = h.evaluation(b.id);
    expect(evaluation.updatedByUserId).toBe(ACC.qaLead.id);

    const cause = evaluationCause(b.id, 'closeNotEscalated', ACC.qaLead.id);
    const [kase] = h.casesFor(averyKey());
    expect(kase.id).toMatch(RC_RE);
    expect(kase).toMatchObject({
      version: 1,
      createdAtIso: evaluation.updatedAtIso,
      updatedAtIso: evaluation.updatedAtIso,
      createdByUserId: null,
      updatedByUserId: null,
      status: 'open',
      count: 2,
    });
    expect(kase.createdCause).toEqual(cause);
    expect(kase.statusHistory).toHaveLength(1);
    expect(kase.statusHistory[0]).toMatchObject({ fromStatus: null, toStatus: 'open', byUserId: null, cause, episode: 1 });
    for (const entry of historyEntries(kase)) expect(entry.id).toMatch(RCE_RE);
    for (const entry of [...kase.statusHistory, ...kase.actionLog, ...kase.tierChanges]) expect(entry.byUserId).toBeNull();
    expect(kase.actionLog.map((e) => e.type)).toEqual(['system']);
    expect(kase.tierChanges.map((e) => e.direction)).toEqual(['reset']);
    expect(JSON.stringify(withoutCauses(kase))).not.toContain(ACC.qaLead.id);

    // Case, audit event and notification request commit with the evaluation.
    expect(res.body.effects.created).toEqual(expect.arrayContaining([{ collection: 'recurrenceCases', id: kase.id, version: 1 }]));
    const opened = h.recurAudit().filter((e) => e.entityId === kase.id);
    expect(opened).toHaveLength(1);
    expect(res.body.meta.auditEventIds).toContain(opened[0].id);
    expect(opened[0].requestId).toBe(res.headers['x-request-id']);
    const sameTx = h.notifyCalls().filter((c) => c.requestId === res.headers['x-request-id']);
    expect(sameTx).toHaveLength(1);
    const types = sameTx[0].requests.map((r) => `${r.entity?.entityType}:${r.type}`);
    expect(types).toContain('recurrence_case:recurrence_case_opened');
    expect(types.some((t) => t.startsWith('evaluation:'))).toBe(true);
    expect(kase.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id]);
  });

  // @spec RECUR-CASE-034, RECUR-CASE-035, RECUR-INLINE-009
  it('updates an escalated case as a system effect: envelope and new history entries carry no user, the cause names the validating QA Lead', async () => {
    await start();
    await submitAndValidate(h, call(1));
    await submitAndValidate(h, call(2));
    const [opened] = h.casesFor(averyKey());
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));

    await validate(h, c.id, { decision: 'assignToOperations' });

    const escalated = h.caseById(opened.id);
    expect(escalated).toMatchObject({
      version: opened.version + 1,
      createdByUserId: null,
      updatedByUserId: null,
      updatedAtIso: h.evaluation(c.id).updatedAtIso,
      count: 3,
      requiredActionKey: 'formal_retraining',
    });
    const up = escalated.tierChanges.at(-1);
    expect(up).toMatchObject({ direction: 'up', toKey: 'formal_retraining', byUserId: null, reason: null });
    expect(up.cause).toEqual(evaluationCause(c.id, 'assignToOperations', ACC.qaLead.id));
    expect(escalated.actionLog.at(-1)).toMatchObject({ type: 'system', byUserId: null });
    expect(JSON.stringify(withoutCauses(escalated))).not.toContain(ACC.qaLead.id);
  });
});

describe('concurrency with side-effect writes', () => {
  // @spec RECUR-INLINE-007
  it('never answers STALE_VERSION to an evaluation action because a case was written since the actor read the evaluation', async () => {
    await start();
    const qas = await h.as('qas');
    const a = await submitWithFlags(qas, h.fixture, call(1));
    const b = await submitWithFlags(qas, h.fixture, call(2));
    const c = await submitWithFlags(qas, h.fixture, call(3));
    const versionB = h.evaluation(b.id).version;
    const versionC = h.evaluation(c.id).version;

    await validate(h, a.id);
    const openedRes = await h.act('qaLead', b.id, 'closeNotEscalated', { baseVersion: versionB, comment: TEXTS.closeComment });
    expect(openedRes.status, openedRes.text).toBe(200);
    const [kase] = h.casesFor(averyKey());
    expect(kase.version).toBe(1);
    const versionA = h.evaluation(a.id).version;

    // The case was written after C was read; C's action still succeeds and changes the case again.
    const escalatedRes = await h.act('qaLead', c.id, 'closeNotEscalated', { baseVersion: versionC, comment: TEXTS.closeComment });
    expect(escalatedRes.status, escalatedRes.text).toBe(200);
    expect(h.caseById(kase.id).version).toBe(2);

    // Case writes never touch the evaluations of other occurrences.
    expect(h.evaluation(a.id).version).toBe(versionA);
    const correction = await h.act('admin', a.id, 'correctEncounter', {
      baseVersion: versionA,
      encounterLocal: '2026-10-01T15:00',
      reason: TEXTS.encounterReason,
    });
    expect(correction.status, correction.text).toBe(200);
    expect(h.caseById(kase.id).version).toBe(3);
  });
});

describe('live updates', () => {
  // @spec RECUR-API-022
  it('publishes a recurrenceCases change ref with the evaluation ref after the commit that opens a case, and an updated ref after the commit that changes it', async () => {
    await start();
    const qas = await h.as('qas');
    const a = await submitWithFlags(qas, h.fixture, call(1));
    const b = await submitWithFlags(qas, h.fixture, call(2));
    const c = await submitWithFlags(qas, h.fixture, call(3));
    await validate(h, a.id);
    const stream = await h.openStream('qaLead');

    const openRes = await validate(h, b.id);
    const openEvent = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === openRes.body.meta.storeRev, EVENT_WAIT_MS);
    const [kase] = h.casesFor(averyKey());
    expect(openEvent.data.changes.filter((ref) => ref.collection === 'recurrenceCases')).toEqual([
      { collection: 'recurrenceCases', id: kase.id, version: 1, op: 'created' },
    ]);
    expect(openEvent.data.changes.filter((ref) => ref.collection === 'evaluations' && ref.id === b.id)).toEqual([
      { collection: 'evaluations', id: b.id, version: h.evaluation(b.id).version, op: 'updated' },
    ]);
    expect(openEvent.data.storeRev).toBe(h.storeRev());

    const escalateRes = await validate(h, c.id);
    const escalateEvent = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === escalateRes.body.meta.storeRev, EVENT_WAIT_MS);
    expect(escalateEvent.data.changes.filter((ref) => ref.collection === 'recurrenceCases')).toEqual([
      { collection: 'recurrenceCases', id: kase.id, version: 2, op: 'updated' },
    ]);
  });
});
