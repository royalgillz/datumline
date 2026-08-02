// @vitest-environment node
//
// API tests for inline recurrence reconciliation driven by real evaluation
// actions: which evaluations count (sub-slice 2f, area A3).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Which evaluations count; Occurrence fields; Server wrapper and triggers;
// Version and system writes) and its specs RECUR-COUNT-*, RECUR-OCC-014,
// RECUR-INLINE-001, 002, 004 and 010 and RECUR-API-021, together with the
// evaluation workflow's Counting Rule:
//   - a first submission or a resubmission awaiting the QA Lead never counts,
//     so neither it nor an ordinary rework return of a never-validated
//     evaluation changes any case;
//   - `closeNotEscalated` and `assignToOperations` validate the version they
//     decide on, so the second validated RF-03 occurrence of one Care
//     Navigator opens a Targeted Coaching case under the default policy;
//   - an Administrator reopening to QAS Rework, or a QA Lead return after an
//     Administrator reopening to QA Lead Review, removes the evaluation's
//     occurrences with removal reason `no_longer_counted`, while a reopening
//     to QA Lead Review keeps the evaluation counted from the reopening
//     version until the QA Lead decides;
//   - re-validating unchanged content, deleting a draft and restoring it
//     write no case;
//   - deactivating a Care Navigator removes no occurrence.
//
// The server runs in-process with the real IAM, MDATA, SLA, EVAL and RECUR
// components and a stub NOTIF (recur-test-server.js), on a store holding the
// organization default recurrence policy (recur-store-setup.js). Every
// action runs at EVAL_START_ISO, Tuesday 2026-10-06 10:00 in New York.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { EVAL_ACCOUNTS, EVAL_START_ISO } from '../../helpers/server/eval-test-server.js';
import {
  adminReopen,
  createDraftWithFlags,
  deleteDraft,
  encounterLocal,
  evaluationCause,
  mrn,
  occurrence,
  restoreDraft,
  resubmit,
  returnForRework,
  submitWithFlags,
  validate,
} from '../../helpers/server/recur-scenarios.js';
import { DEFAULT_POLICY_ID, prepareRecurStore } from '../../helpers/server/recur-store-setup.js';
import { edits, setFlagFields, setProgramStatus, storedCareNavigator } from '../../helpers/server/eval-store-edits.js';
import { runReconcile } from '../../helpers/server/recur-policy-commits.js';
import { identityKey, reloadRecurServer, startRecurServer } from '../../helpers/server/recur-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = EVAL_ACCOUNTS;
const RC_RE = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;
const RCE_RE = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;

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

/** The call inputs of scenario call n for a Care Navigator and flags. */
function call(n, cn = 'avery', flags = ['RF-03']) {
  return { cn, flags, mrn: mrn(n), encounterLocal: encounterLocal(n) };
}

function averyKey(flagCode = 'RF-03') {
  return identityKey(prepared.fixture.careNavigators.avery.id, flagCode);
}

/** Submits calls n1 and n2 for Avery with RF-03 and validates both; resolves to the two submitted projections and the case. */
async function openedAveryCase(n1 = 1, n2 = 2) {
  const qas = await h.as('qas');
  const a = await submitWithFlags(qas, h.fixture, call(n1));
  const b = await submitWithFlags(qas, h.fixture, call(n2));
  await validate(h, a.id);
  await validate(h, b.id);
  const cases = h.casesFor(averyKey());
  expect(cases).toHaveLength(1);
  return { a, b, kase: cases[0] };
}

/** The recurrence case refs of a success body's effects. */
function caseRefs(res) {
  const { created = [], changed = [] } = res.body.effects ?? {};
  return [...created, ...changed].filter((ref) => ref.collection === 'recurrenceCases');
}

describe('validated flags only', () => {
  // @spec RECUR-COUNT-004, RECUR-INLINE-001, RECUR-INLINE-002
  it('opens no case for first submissions or a single validation, and opens one when a second validation (assignToOperations) makes two counted occurrences', async () => {
    await start();
    const qas = await h.as('qas');
    const a = await submitWithFlags(qas, h.fixture, call(1));
    const b = await submitWithFlags(qas, h.fixture, call(2));
    const c = await submitWithFlags(qas, h.fixture, call(3));

    // Three unvalidated RF-03 flags on one Care Navigator count for nothing.
    expect(h.cases()).toEqual([]);
    expect(h.recurAudit()).toEqual([]);
    expect(h.recurRequests()).toEqual([]);

    const first = await validate(h, a.id);
    expect(first.body.data.status).toBe('closed');
    expect(h.cases()).toEqual([]);
    expect(caseRefs(first)).toEqual([]);

    const second = await validate(h, b.id, { decision: 'assignToOperations' });
    expect(second.body.data.status).toBe('assigned_ops');
    const [kase] = h.casesFor(averyKey());
    expect(kase.id).toMatch(RC_RE);
    expect(kase).toMatchObject({
      version: 1,
      identityKey: averyKey(),
      programCode: 'HAVEN',
      careNavigatorId: prepared.fixture.careNavigators.avery.id,
      flagCode: 'RF-03',
      flagKind: 'red_flag',
      flagNameSnapshot: 'Missed callback',
      severity: 'medium',
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      requiredActionSetAtIso: EVAL_START_ISO,
      policyId: DEFAULT_POLICY_ID,
      policyRevisionNumber: 1,
      windowStartDate: null,
      status: 'open',
      episode: 1,
    });
    // C is still awaiting the QA Lead, so it is not an occurrence.
    expect(kase.occurrences).toEqual([
      occurrence({ evaluationId: a.id, encounterLocal: encounterLocal(1) }),
      occurrence({ evaluationId: b.id, encounterLocal: encounterLocal(2) }),
    ]);
    expect(kase.occurrences.map((o) => o.evaluationId)).not.toContain(c.id);
    expect(kase.createdCause).toEqual(evaluationCause(b.id, 'assignToOperations', ACC.qaLead.id));
    expect(h.cases()).toHaveLength(1);
  });

  // @spec RECUR-COUNT-006, RECUR-COUNT-004
  it('changes no case when a never-validated evaluation is returned for rework or resubmitted', async () => {
    await start();
    const { kase } = await openedAveryCase();
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));
    const auditMark = h.recurAudit().length;
    h.notify.reset();

    const returned = await returnForRework(h, c.id);
    expect(returned.body.data.status).toBe('returned');
    expect(caseRefs(returned)).toEqual([]);
    expect(h.caseById(kase.id)).toEqual(kase);

    const resubmitted = await resubmit(h, c.id);
    expect(resubmitted.body.data.status).toBe('submitted');
    expect(caseRefs(resubmitted)).toEqual([]);
    expect(h.caseById(kase.id)).toEqual(kase);

    expect(h.recurAudit().slice(auditMark)).toEqual([]);
    expect(h.recurRequests()).toEqual([]);
  });
});

describe('leaving and rejoining the counts', () => {
  // @spec RECUR-COUNT-005, RECUR-CASE-026
  it('removes the occurrence with reason no_longer_counted when an Administrator reopens a counted evaluation to QAS Rework, and counts it again only after resubmission and a new validation', async () => {
    await start();
    const { a, b, kase } = await openedAveryCase();

    const reopened = await adminReopen(h, a.id, 'qas_rework');

    expect(reopened.body.data.status).toBe('returned');
    const adjusted = h.caseById(kase.id);
    expect(adjusted).toMatchObject({
      version: kase.version + 1,
      status: 'adjusted_below_threshold',
      count: 1,
      computedActionKey: null,
      requiredActionKey: 'targeted_coaching',
      windowStartDate: null,
      episode: 1,
    });
    expect(adjusted.occurrences).toEqual([occurrence({ evaluationId: b.id, encounterLocal: encounterLocal(2) })]);
    expect(adjusted.adjustments).toHaveLength(1);
    expect(adjusted.adjustments[0].id).toMatch(RCE_RE);
    expect(adjusted.adjustments[0]).toMatchObject({
      previousCount: 2,
      newCount: 1,
      previousRequiredActionKey: 'targeted_coaching',
      cause: evaluationCause(a.id, 'adminReopen', ACC.admin.id),
      policyId: DEFAULT_POLICY_ID,
      policyRevisionNumber: 1,
      episode: 1,
    });
    expect(adjusted.adjustments[0].removedOccurrences).toEqual([{ evaluationId: a.id, reason: 'no_longer_counted' }]);

    // The resubmitted version awaits the QA Lead and does not count yet.
    await resubmit(h, a.id);
    expect(h.caseById(kase.id)).toEqual(adjusted);

    // A new validation counts it again: the case requalifies in episode 2.
    await validate(h, a.id);
    const requalified = h.caseById(kase.id);
    expect(requalified).toMatchObject({
      version: adjusted.version + 1,
      status: 'open',
      episode: 2,
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
    });
    expect(requalified.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id]);
  });

  // @spec RECUR-COUNT-007, RECUR-COUNT-005
  it('keeps counting an evaluation reopened to QA Lead Review until the QA Lead decides, and removes it with no_longer_counted when the QA Lead then returns it', async () => {
    await start();
    const { a, b, kase } = await openedAveryCase();

    const reopened = await adminReopen(h, a.id, 'qa_lead_review');
    expect(reopened.body.data.status).toBe('submitted');
    expect(caseRefs(reopened)).toEqual([]);
    expect(h.caseById(kase.id)).toEqual(kase);

    // While A awaits the QA Lead, a third validated occurrence counts it in.
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));
    await validate(h, c.id);
    const escalated = h.caseById(kase.id);
    expect(escalated).toMatchObject({ version: kase.version + 1, count: 3, computedActionKey: 'formal_retraining', requiredActionKey: 'formal_retraining', status: 'open' });
    expect(escalated.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id, c.id]);

    // The QA Lead returns the reopened evaluation: it no longer counts.
    await returnForRework(h, a.id);
    const reduced = h.caseById(kase.id);
    expect(reduced).toMatchObject({
      version: escalated.version + 1,
      status: 'open',
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'formal_retraining',
    });
    expect(reduced.occurrences.map((o) => o.evaluationId)).toEqual([b.id, c.id]);
    const adjustment = reduced.adjustments.at(-1);
    expect(adjustment.removedOccurrences).toEqual([{ evaluationId: a.id, reason: 'no_longer_counted' }]);
    expect(adjustment).toMatchObject({ previousCount: 3, newCount: 2, previousRequiredActionKey: 'formal_retraining' });
    expect(adjustment.cause).toEqual(evaluationCause(a.id, 'returnForRework', ACC.qaLead.id));
  });
});

describe('writes only when something changed', () => {
  // @spec RECUR-OCC-014, RECUR-API-021, RECUR-INLINE-002
  it('writes no case, audit event or notification request when an evaluation is reopened to QA Lead Review and re-validated with unchanged content', async () => {
    await start();
    const { a, kase } = await openedAveryCase();
    const auditMark = h.recurAudit().length;
    h.notify.reset();

    const reopened = await adminReopen(h, a.id, 'qa_lead_review');
    const revalidated = await validate(h, a.id);

    expect(revalidated.body.data.status).toBe('closed');
    expect(h.evaluation(a.id).validation).toMatchObject({ counted: true, validatedVersionNumber: 2 });
    expect(caseRefs(reopened)).toEqual([]);
    expect(caseRefs(revalidated)).toEqual([]);
    expect(h.caseById(kase.id)).toEqual(kase);
    expect(h.caseById(kase.id).version).toBe(1);
    expect(h.recurAudit().slice(auditMark)).toEqual([]);
    expect(h.recurRequests()).toEqual([]);
  });

  // @spec RECUR-INLINE-010
  it('changes no case when the QAS deletes and restores a never-submitted draft carrying the flag', async () => {
    await start();
    const { kase } = await openedAveryCase();
    const draft = await createDraftWithFlags(await h.as('qas'), h.fixture, call(4));
    const auditMark = h.recurAudit().length;
    h.notify.reset();

    const deleted = await deleteDraft(h, draft.id);
    expect(h.evaluation(draft.id).deleted).not.toBeNull();
    const restored = await restoreDraft(h, draft.id);
    expect(h.evaluation(draft.id).deleted).toBeNull();

    expect(caseRefs(deleted)).toEqual([]);
    expect(caseRefs(restored)).toEqual([]);
    expect(h.cases()).toEqual([kase]);
    expect(h.recurAudit().slice(auditMark)).toEqual([]);
    expect(h.recurRequests()).toEqual([]);
  });
});

describe('master data and the evaluation record', () => {
  // @spec RECUR-COUNT-011
  it('keeps the occurrences of a deactivated Care Navigator and counts them when the next validation reconciles the group', async () => {
    await start();
    const { a, b, kase } = await openedAveryCase();
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));
    const averyId = prepared.fixture.careNavigators.avery.id;
    const auditMark = h.recurAudit().length;

    const admin = await h.as('admin');
    const deactivated = await admin.action('careNavigators', averyId, 'deactivate', {
      baseVersion: h.careNavigator(averyId).version,
      reason: 'Left the contact center team.',
    });
    expect(deactivated.status, deactivated.text).toBe(200);
    expect(h.careNavigator(averyId).status).toBe('inactive');

    // The master-data change itself reconciles nothing.
    expect(h.caseById(kase.id)).toEqual(kase);
    expect(h.recurAudit().slice(auditMark)).toEqual([]);

    await validate(h, c.id);
    const escalated = h.caseById(kase.id);
    expect(escalated).toMatchObject({ status: 'open', count: 3, computedActionKey: 'formal_retraining', requiredActionKey: 'formal_retraining' });
    expect(escalated.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id, c.id]);
    expect(escalated.careNavigatorId).toBe(averyId);
  });

  // @spec RECUR-COUNT-011
  it('keeps the occurrences when their flag is deactivated and soft-deleted, their Care Navigator soft-deleted and their program deactivated', async () => {
    await start();
    const { a, b, kase } = await openedAveryCase();
    const c = await submitWithFlags(await h.as('qas'), h.fixture, call(3));
    const averyId = prepared.fixture.careNavigators.avery.id;
    const deleted = (atIso) => ({ atIso, byUserId: ACC.admin.id, reason: 'Removed from master data for the test.' });

    h = await reloadRecurServer(h, {
      edit: edits(
        (document, { atIso }) => setFlagFields(document, 'RF-03', { status: 'inactive', deleted: deleted(atIso) }, { atIso }),
        (document, { atIso }) => {
          storedCareNavigator(document, averyId).deleted = deleted(atIso);
        },
      ),
    });
    expect(h.caseById(kase.id)).toEqual(kase);

    await validate(h, c.id);
    const grown = h.caseById(kase.id);
    expect(grown).toMatchObject({ status: 'open', count: 3, careNavigatorId: averyId, flagCode: 'RF-03' });
    expect(grown.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id, c.id]);
    expect(grown.adjustments).toEqual([]);

    h = await reloadRecurServer(h, { edit: (document, { atIso }) => setProgramStatus(document, 'HAVEN', 'inactive', { atIso }) });
    const run = await runReconcile(h);
    // 'ok': the run committed nothing.
    expect(run.lastOutcome).toBe('ok');
    expect(h.caseById(kase.id)).toEqual(grown);
  });

  // @spec RECUR-COUNT-012, RECUR-INLINE-004
  it('changes nothing on the evaluation and counts the version the action is validating, read from the action transaction', async () => {
    await start();
    const qas = await h.as('qas');
    const a = await submitWithFlags(qas, h.fixture, call(1));
    const b = await submitWithFlags(qas, h.fixture, call(2));
    await validate(h, a.id);
    const beforeB = h.evaluation(b.id);

    const res = await validate(h, b.id);

    const afterB = h.evaluation(b.id);
    expect(afterB.version).toBe(beforeB.version + 1);
    expect(Object.keys(afterB.content.flags)).toEqual(['RF-03']);
    expect(afterB.content.flags['RF-03']).toEqual(beforeB.content.flags['RF-03']);
    expect(afterB.versions).toEqual(beforeB.versions);
    expect(Object.keys(afterB).filter((key) => /recurrence/i.test(key))).toEqual([]);
    // The evaluation appears once among the effects, as the primary record.
    const evaluationRefs = [...res.body.effects.created, ...res.body.effects.changed].filter((ref) => ref.collection === 'evaluations');
    expect(evaluationRefs).toEqual([{ collection: 'evaluations', id: b.id, version: afterB.version }]);
    // The occurrence of B exists only in the transaction that validates it.
    const [kase] = h.casesFor(averyKey());
    expect(kase.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id]);
  });
});
