// @vitest-environment node
//
// API tests for notification content safety (sub-slice 2g, area A10): frozen
// params, name snapshots, no MRN and no free text in any notification, ledger
// row, outbox row or live `change` ref.
//
// Expected behavior comes from
// docs/intent/notifications/notifications-design.md:
//   - Notification request: a request never carries display names, reasons,
//     comments or any other free text;
//   - Data Model, Notification: `params` keys come from a closed set with no
//     key that can hold free text; values are keys and IDs plus the two name
//     snapshots taken at creation, "so a later rename does not rewrite an old
//     notification";
//   - Rendering: notifications store no title (the text is rendered from
//     `params` by `renderNotification`);
//   - Message Content Rules 1 and 2: never an MRN in any form (full or
//     masked), rubric comments, evidence text, return reasons, reopening
//     reasons, coaching notes or breach explanations;
//   - Decisions & Alternatives, "MRN in notifications": never, not even
//     masked; the record ID is the reference;
// and from its specs NOTIF-MODEL-017, NOTIF-MODEL-021, NOTIF-MODEL-022 and
// NOTIF-TEXT-009, and IAM-MRN-008 of
// docs/intent/identity-access/identity-access-specs.md (no MRN, masked or
// full, in any in-app or outbound notification; the evaluation ID is the
// reference). IAM's `maskMrn` (identity-access design, Patient Identifier
// Display Policy) renders a normalized value of 8 or more characters as
// "•••• " plus its last four characters, so the masked form of
// 'TEST-MRN-000123' is '•••• 0123'; UI renders it "MRN ending 0123".
//
// Server: startNotifServer of notif-eval-server.js (data, real IAM, MDATA,
// SLA, EVAL, RECUR and NOTIF; the organization default recurrence policy
// with targeted_coaching at 2 counted occurrences and formal_retraining at
// 3). Every evaluation in this file carries the eval-scenarios MRN
// 'TEST-MRN-000123' (distinct encounter times keep them from being
// duplicates of each other). The free texts are the eval-sla-a10-server
// constants (RETURN_REASON, RETURN_COACHING_REASON, REOPEN_REASON,
// CORRECTION_REASON, INSTRUCTIONS, CLOSE_COMMENT and the coachingFields
// notes) plus the rubric comments, flag evidence comments, overall comment
// and source reference of the content sent.
//
// Families exercised, one flow each: High submission, return for rework
// with a reason (and the resubmission), Assign to Operations with
// instructions, coaching submitted, coaching returned with a reason and
// accepted, Administrator reopening with a reason, encounter and Care
// Navigator corrections, SLA missing owner (the coach deactivated by a store
// edit, then `sla.scan`), and a recurrence case (two then three validated
// RF-03 occurrences on Care Navigator "Avery Haven").
//
// Change refs are read on GET /api/events streams opened, before each flow,
// for every account the flow can notify; the test waits until each new
// notification's ref reached its recipient's stream before scanning.
//
// Readings where no design fixes the detail:
//   - the Care Navigator rename is a system transaction updating the stored
//     `careNavigators` record (no rename action exists in slice 2), so it
//     goes through DATA's commit path like a later edit action would;
//   - "masked form" covers the exact `maskMrn` output, the UI wording "MRN
//     ending 0123", the last four characters after a run of mask characters
//     (•, * or #), and the bare last four characters as a whole value.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { MRN, fullContent } from '../../helpers/server/eval-scenarios.js';
import { SYSTEM_TX } from '../../helpers/server/eval-review-server.js';
import {
  CLOSE_COMMENT,
  coachingFields,
  CORRECTION_REASON,
  INSTRUCTIONS,
  REOPEN_REASON,
  RETURN_COACHING_REASON,
  RETURN_REASON,
} from '../../helpers/server/eval-sla-a10-server.js';
import {
  accountKeyOf,
  COACHING_FIELDS,
  editUser,
  expectOk,
  MINUTE_MS,
  NOTIF_EVAL_ACCOUNTS,
  prepareNotifEvalStore,
  reloadNotifServer,
  RETURN_CODES,
  RF02_SELECTION,
  startNotifServer,
} from '../../helpers/server/notif-eval-server.js';
import { stringsOf } from '../../helpers/server/notif-fixtures.js';
import { freshClient, moveTo, plusMs, runScan, scanAt } from '../../helpers/server/notif-sla-a6.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = NOTIF_EVAL_ACCOUNTS;

const PREPARE_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 90_000;
const WAIT_MS = 5000;

/** The eval-scenarios MRN every evaluation here carries. */
const MRN_VALUE = 'TEST-MRN-000123';
/** normalizeMrn of MRN_VALUE: trimmed, upper-case, hyphens removed. */
const MRN_NORMALIZED = 'TESTMRN000123';
/** maskMrn of MRN_VALUE. */
const MRN_MASKED = '•••• 0123';
const MRN_LAST_FOUR = '0123';
const MASKED_LAST_FOUR_RE = /[•*#]\s*0123/;
const MRN_ENDING_RE = /ending\s+0123/i;

/** Keys no stored notification may carry, at any depth. */
const FORBIDDEN_NOTIFICATION_KEYS = Object.freeze(['title', 'body', 'message', 'mrn', 'mrnMasked']);

/** The accounts whose live streams are read (every active account a flow can notify). */
const STREAM_KEYS = Object.freeze(['qas', 'qaLead', 'qaLead2', 'opsPersonnel', 'opsLead', 'multi', 'admin', 'admin2']);

/** RF-03 (red_flag, medium) evidence for the recurrence flow. */
const RF03_SELECTION = Object.freeze({ evidenceTimestamp: '02:15', comment: 'The callback window was not offered to the caller.' });

/** Coaching inputs: the eval-sla-a10-server coachingFields over the full pipeline set. */
const COACHING = Object.freeze({
  ...structuredClone(COACHING_FIELDS),
  ...coachingFields('2026-10-06'),
});

/** A corrected encounter time, inside the save-time bounds of the HAVEN calendar. */
const CORRECTED_ENCOUNTER_LOCAL = '2026-10-02T10:15';

const RENAMED_CARE_NAVIGATOR = 'Avery Haven-Reyes';

const RENAMED_COACH = 'Jordan Renamed-Coach';

/** An N/A justification and a breach explanation: free text the evaluation stores and no notification may carry. */
const NA_JUSTIFICATION = 'The caller ended the call before benefits came up.';
const BREACH_EXPLANATION = 'The audit queue was overloaded after the outage.';

const FLOW_TEXTS = Object.freeze([
  RETURN_REASON,
  RETURN_COACHING_REASON,
  REOPEN_REASON,
  CORRECTION_REASON,
  INSTRUCTIONS,
  CLOSE_COMMENT,
  COACHING.notes,
  COACHING.correctiveAction,
  COACHING.expectedImprovement,
  COACHING.supportingNotes,
  COACHING.careNavigatorResponse.comment,
  RF02_SELECTION.comment,
  RF03_SELECTION.comment,
]);

let prepared;
let h = null;
let streams = new Map();

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
}, PREPARE_TIMEOUT_MS);

afterEach(async () => {
  for (const stream of streams.values()) stream.close();
  streams = new Map();
  await closeAllTestServers();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

// ---------------------------------------------------------------------------
// Content

/** HAVEN content with the eval-scenarios MRN; `flags` and `encounterLocal` as given. */
function contentWith({ flags = {}, encounterLocal } = {}) {
  const overrides = { mrn: MRN, flags };
  if (encounterLocal) overrides.encounterLocal = encounterLocal;
  return fullContent(prepared.fixture, overrides);
}

/** A High content: RF-02 (red_flag, high) selected, so effective severity is high. */
function highContentWithMrn() {
  return contentWith({ flags: { 'RF-02': { ...RF02_SELECTION } } });
}

/** Every free text of a content: rubric comments, flag comments, overall comment and source reference. */
function contentTexts(content) {
  return [
    content.overallComment,
    content.sourceReference,
    ...Object.values(content.results).map((r) => r.comment),
    ...Object.values(content.flags).map((f) => f.comment),
  ].filter((t) => typeof t === 'string' && t.length > 0);
}

// ---------------------------------------------------------------------------
// Steps

/** Creates and submits a HAVEN evaluation (create with `submit: true`) as the QAS; resolves to its ID. */
async function submitContent(content) {
  h.advance(MINUTE_MS);
  const configRevision = await h.configRevision('HAVEN', 'qas');
  const res = await h.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision });
  return expectOk(res, 'Submitting a HAVEN evaluation', 201).id;
}

async function submitHighWithMrn() {
  const content = highContentWithMrn();
  const id = await submitContent(content);
  expect(h.evaluation(id).content.mrn).toBe(MRN_VALUE);
  expect(h.evaluation(id).effectiveSeverity).toBe('high');
  return { id, content };
}

function returnWithReason(id) {
  return h.step('qaLead', id, 'returnForRework', { reason: RETURN_REASON, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });
}

function assignWithInstructions(id) {
  return h.step('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: INSTRUCTIONS });
}

function submitCoachingAsCoach(id) {
  return h.step('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING));
}

// ---------------------------------------------------------------------------
// Live streams

/** Opens GET /api/events for each signed-in account; resolves to the map of streams. */
async function openStreams(keys = STREAM_KEYS) {
  for (const key of keys) {
    const session = await h.session(key);
    const url = `${h.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
    const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
    if (stream.response.status !== 200) throw new Error(`The event stream for ${key} answered ${stream.response.status}.`);
    streams.set(key, stream);
  }
  return streams;
}

/**
 * Waits until every notification committed after `marked` has reached its
 * recipient's stream as a `change` ref, and asserts that every such
 * notification was addressed to an account with an open stream and that
 * there was at least one. Resolves to the number awaited.
 */
async function expectRefsDelivered(marked) {
  const created = h.notificationsSince(marked);
  expect(created.length).toBeGreaterThan(0);
  for (const n of created) {
    const key = accountKeyOf(n.recipientUserId);
    const stream = streams.get(key);
    expect(stream, `a stream for ${key}`).toBeDefined();
    await stream.waitFor(
      (e) => e.event === 'change' && (e.data?.changes ?? []).some((ref) => ref.collection === 'notifications' && ref.id === n.id),
      WAIT_MS,
    );
  }
  return created.length;
}

/** The data of every event received on the open streams. */
function streamPayloads() {
  return [...streams.values()].flatMap((s) => s.events.map((e) => e.data));
}

// ---------------------------------------------------------------------------
// Assertions

/** Every forbidden finding among a list of strings, as `<label>: <reason>: <string>`. */
function findingsIn(label, strings, texts) {
  const out = [];
  for (const s of strings) {
    if (s.includes(MRN_VALUE)) out.push(`${label}: full MRN: ${s}`);
    if (s.toUpperCase().replace(/[\s-]/g, '').includes(MRN_NORMALIZED)) out.push(`${label}: normalized MRN: ${s}`);
    if (s.includes(MRN_MASKED)) out.push(`${label}: masked MRN: ${s}`);
    if (MASKED_LAST_FOUR_RE.test(s)) out.push(`${label}: masked last four: ${s}`);
    if (MRN_ENDING_RE.test(s)) out.push(`${label}: MRN ending: ${s}`);
    if (s.trim() === MRN_LAST_FOUR) out.push(`${label}: bare last four: ${s}`);
    for (const text of texts) {
      if (s.includes(text)) out.push(`${label}: free text "${text}": ${s}`);
    }
  }
  return out;
}

/** Every key at any depth of a value. */
function keysDeep(value) {
  const out = [];
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        out.push(k);
        walk(child);
      }
    }
  })(value);
  return out;
}

/**
 * Asserts that no committed notification, ledger row or outbox row and no
 * event received on the open streams holds the MRN in any form or any of
 * `texts`, and that no notification carries a title, body or message field.
 */
function expectContentSafe(texts) {
  const notifications = h.notifications();
  const ledger = h.ledger();
  const outbox = h.repo.list('outbox', {});
  const findings = [
    ...findingsIn('notification', stringsOf(notifications), texts),
    ...findingsIn('ledger', stringsOf(ledger), texts),
    ...findingsIn('outbox', stringsOf(outbox), texts),
    ...findingsIn('change ref', stringsOf(streamPayloads()), texts),
  ];
  expect(findings).toEqual([]);
  for (const n of notifications) {
    const keys = keysDeep(n);
    for (const key of FORBIDDEN_NOTIFICATION_KEYS) expect(keys, `notification ${n.id} (${n.type})`).not.toContain(key);
  }
}

/**
 * Asserts the recipients of each listed type on an evaluation and that each
 * of those notifications names the evaluation by its ID only.
 */
function expectEvaluationTypes(evaluationId, expected) {
  for (const [type, keys] of Object.entries(expected)) {
    const items = h.notifications({ entityId: evaluationId, type });
    expect(items.map((n) => accountKeyOf(n.recipientUserId)).sort(), type).toEqual([...keys].sort());
    for (const n of items) {
      expect(n.link).toMatchObject({ entityType: 'evaluation', entityId: evaluationId });
      expect(n.groupKey).toBe(`evaluation:${evaluationId}`);
      if (n.params && 'evaluationId' in n.params) expect(n.params.evaluationId).toBe(evaluationId);
    }
  }
}

/** Asserts that the stored evaluation holds the MRN and every given text (they exist, and stay out of notifications). */
function expectEvaluationHolds(evaluationId, texts) {
  const strings = stringsOf(h.evaluation(evaluationId));
  expect(strings).toContain(MRN_VALUE);
  for (const text of texts) expect(strings.some((s) => s.includes(text)), text).toBe(true);
}

// ---------------------------------------------------------------------------
// Evaluation workflow families

describe('evaluation workflow notifications carry no MRN and no free text', () => {
  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('High submission: the QA Lead items hold neither the MRN nor the rubric and flag comments', async () => {
    await start();
    await openStreams();
    const marked = h.mark();

    const { id, content } = await submitHighWithMrn();

    expectEvaluationTypes(id, { evaluation_submitted: ['qaLead', 'qaLead2'] });
    expect(await expectRefsDelivered(marked)).toBe(2);
    expectEvaluationHolds(id, contentTexts(content));
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('return for rework with a reason and the resubmission: neither item holds the return reason', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();

    await returnWithReason(id);
    await h.step('qas', id, 'submit', {});

    expect(h.evaluation(id).status).toBe('submitted');
    expectEvaluationTypes(id, {
      evaluation_returned_for_rework: ['qas'],
      evaluation_resubmitted: ['qaLead'],
    });
    expect(await expectRefsDelivered(marked)).toBe(4);
    expectEvaluationHolds(id, [RETURN_REASON]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('Assign to Operations: no coach, lead or author item holds the instructions', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();

    await assignWithInstructions(id);

    expect(h.evaluation(id).status).toBe('assigned_ops');
    expectEvaluationTypes(id, { evaluation_assigned_to_operations: ['opsPersonnel', 'opsLead', 'multi', 'qas'] });
    expect(await expectRefsDelivered(marked)).toBe(6);
    expectEvaluationHolds(id, [INSTRUCTIONS]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('coaching submitted: the verification items hold none of the coaching notes', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();
    await assignWithInstructions(id);

    await submitCoachingAsCoach(id);

    expect(h.evaluation(id).status).toBe('coaching_delivered');
    expectEvaluationTypes(id, { coaching_submitted: ['qaLead', 'qaLead2'] });
    expect(await expectRefsDelivered(marked)).toBe(8);
    expectEvaluationHolds(id, [COACHING.notes, COACHING.correctiveAction]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('coaching returned with a reason, then accepted with a comment: no item holds the reason or the comment', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();
    await assignWithInstructions(id);
    await submitCoachingAsCoach(id);

    await h.step('qaLead', id, 'returnCoaching', { reason: RETURN_COACHING_REASON });
    await submitCoachingAsCoach(id);
    await h.step('qaLead', id, 'acceptCoaching', { comment: CLOSE_COMMENT });

    expect(h.evaluation(id).status).toBe('closed');
    expectEvaluationTypes(id, {
      coaching_submitted: ['qaLead', 'qaLead', 'qaLead2', 'qaLead2'],
      coaching_returned: ['opsPersonnel', 'opsLead', 'multi'],
      coaching_accepted: ['opsPersonnel', 'qas', 'opsLead', 'multi'],
    });
    expect(await expectRefsDelivered(marked)).toBe(17);
    expectEvaluationHolds(id, [RETURN_COACHING_REASON, CLOSE_COMMENT]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('Administrator reopening with a reason: the destination owner item holds no reopening reason', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();
    await assignWithInstructions(id);

    await h.step('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON });

    expect(h.evaluation(id).status).toBe('returned');
    expectEvaluationTypes(id, { evaluation_reopened: ['qas'] });
    expect(await expectRefsDelivered(marked)).toBe(7);
    expectEvaluationHolds(id, [REOPEN_REASON]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('encounter and Care Navigator corrections: neither item holds the correction reason', async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const { id, content } = await submitHighWithMrn();

    await h.step('qaLead', id, 'correctEncounter', { encounterLocal: CORRECTED_ENCOUNTER_LOCAL, reason: CORRECTION_REASON });
    await h.step('admin', id, 'correctCareNavigator', { careNavigatorId: prepared.fixture.careNavigators.blake.id, reason: CORRECTION_REASON });

    const record = h.evaluation(id);
    expect(record.content.encounterLocal).toBe(CORRECTED_ENCOUNTER_LOCAL);
    expect(record.content.careNavigatorId).toBe(prepared.fixture.careNavigators.blake.id);
    expectEvaluationTypes(id, {
      evaluation_encounter_corrected: ['qas'],
      evaluation_care_navigator_corrected: ['qas'],
    });
    expect(await expectRefsDelivered(marked)).toBe(4);
    expectEvaluationHolds(id, [CORRECTION_REASON]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// N/A justification and breach documentation

describe('a late submission with an N/A rating and breach documentation', () => {
  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('stores the N/A justification and the breach explanation, and no item holds either', async () => {
    await start();
    const content = highContentWithMrn();
    content.results.L2 = { ...content.results.L2, rating: 'na', naJustification: NA_JUSTIFICATION };
    h.advance(MINUTE_MS);
    const id = expectOk(await h.create('qas', { programCode: 'HAVEN', content }), 'Creating a HAVEN draft', 201).id;
    const deadline = h.openAttemptOf(id).deadlineIso;

    // Past the qas_submission deadline: the submit must carry breach documentation.
    moveTo(h, plusMs(deadline, MINUTE_MS));
    const client = await freshClient(h, 'qas');
    const config = expectOk(await client.query('programs', 'draftConfig', { programCode: 'HAVEN' }), 'The HAVEN draft configuration');
    const workload = h.repo.list('breachCategories', {}).find((c) => c.programCode === 'HAVEN' && c.active && c.label === 'Workload');
    expect(workload).toBeDefined();
    const breach = { breachCategoryId: workload.id, explanation: BREACH_EXPLANATION };
    expectOk(
      await client.action('evaluations', id, 'submit', { baseVersion: h.evaluation(id).version, configRevision: config.configRevision, breach }),
      'Submitting the late draft',
    );

    const record = h.evaluation(id);
    expect(record.status).toBe('submitted');
    expect(record.content.results.L2).toMatchObject({ rating: 'na', naJustification: NA_JUSTIFICATION });
    expect(record.slaAttempts.find((a) => a.stageType === 'qas_submission').breach).toMatchObject({ breachCategoryId: workload.id, explanation: BREACH_EXPLANATION });
    expectEvaluationTypes(id, { evaluation_submitted: ['qaLead', 'qaLead2'] });
    expectEvaluationHolds(id, [NA_JUSTIFICATION, BREACH_EXPLANATION]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content), NA_JUSTIFICATION, BREACH_EXPLANATION]);
  }, TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Owner name snapshot

describe('an escalation keeps the owner name snapshot taken at creation', () => {
  // @spec NOTIF-MODEL-022
  it('after the coach is renamed and a recheck by recipient runs, the Ops Leads\' escalation params are unchanged', async () => {
    await start();
    const { id } = await submitHighWithMrn();
    await assignWithInstructions(id);
    const coaching = h.openAttemptOf(id);
    expect(coaching.stageType).toBe('ops_coaching');

    await scanAt(h, plusMs(coaching.deadlineIso, MINUTE_MS));
    const escalations = h.notifications({ entityId: id, type: 'sla_overdue' }).filter((n) => n.priority === 'escalation');
    expect(escalations.map((n) => accountKeyOf(n.recipientUserId)).sort()).toEqual(['multi', 'opsLead']);
    for (const n of escalations) expect(n.params).toMatchObject({ ownerUserId: ACC.opsPersonnel.id, ownerNameSnapshot: ACC.opsPersonnel.name });
    const paramsBefore = escalations.map((n) => [n.id, structuredClone(n.params)]);

    // Rename the coach in a committed users update, then the recheck by recipient IAM sends for a user commit, then a scan.
    await h.repo.transact(async (tx) => {
      const current = await tx.get('users', ACC.opsPersonnel.id);
      await tx.update('users', current.id, { ...structuredClone(current), name: RENAMED_COACH });
    }, SYSTEM_TX);
    await h.replayNotify({ kind: 'recheck', recipientUserId: ACC.opsPersonnel.id }, { actorKey: 'admin' });
    await runScan(h);

    expect(h.repo.get('users', ACC.opsPersonnel.id).name).toBe(RENAMED_COACH);
    const after = h.notifications({ entityId: id, type: 'sla_overdue' }).filter((n) => n.priority === 'escalation');
    expect(after.map((n) => [n.id, n.params])).toEqual(paramsBefore);
    expect(JSON.stringify(h.notifications({ entityId: id }))).not.toContain(RENAMED_COACH);
  }, TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// SLA missing owner

describe('SLA missing-owner notifications carry no MRN and no free text', () => {
  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017
  it('a coach deactivated by a store edit: the missing-owner items hold neither the MRN nor the instructions', async () => {
    await start();
    const { id, content } = await submitHighWithMrn();
    await assignWithInstructions(id);
    expect(h.openAttemptOf(id).stageType).toBe('ops_coaching');

    h = await reloadNotifServer(h, {
      edit: (document, { atIso }) => {
        editUser(document, ACC.opsPersonnel.id, { status: 'inactive' }, { atIso });
      },
    });
    await openStreams(STREAM_KEYS.filter((key) => key !== 'opsPersonnel'));
    const marked = h.mark();

    await runScan(h);

    expectEvaluationTypes(id, { sla_missing_owner: ['qaLead', 'qaLead2', 'admin', 'admin2', 'opsLead', 'multi'] });
    expect(await expectRefsDelivered(marked)).toBe(6);
    expectEvaluationHolds(id, [INSTRUCTIONS]);
    expectContentSafe([...FLOW_TEXTS, ...contentTexts(content)]);
  }, TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Recurrence

const RECURRENCE_ENCOUNTERS = Object.freeze(['2026-10-02T09:30', '2026-10-02T10:30', '2026-10-02T11:30']);

/** Submits an Avery Haven evaluation with RF-03 and the eval-scenarios MRN at the nth encounter time; resolves to `{ id, content }`. */
async function submitRf03(n) {
  const content = contentWith({ flags: { 'RF-03': { ...RF03_SELECTION } }, encounterLocal: RECURRENCE_ENCOUNTERS[n] });
  expect(content.careNavigatorId).toBe(prepared.fixture.careNavigators.avery.id);
  const id = await submitContent(content);
  expect(h.evaluation(id).content.mrn).toBe(MRN_VALUE);
  return { id, content };
}

/** Validates a submitted evaluation as qaLead (closeNotEscalated with a comment). */
function validate(id) {
  return h.step('qaLead', id, 'closeNotEscalated', { comment: CLOSE_COMMENT });
}

/** The single recurrence case of Avery Haven and RF-03. */
function averyCase() {
  const averyId = prepared.fixture.careNavigators.avery.id;
  const found = h.recurrenceCases().filter((c) => c.careNavigatorId === averyId && c.flagCode === 'RF-03');
  expect(found).toHaveLength(1);
  return found[0];
}

/** The notifications of one type linking a recurrence case. */
function caseItems(caseId, type) {
  return h.notifications({ entityId: caseId, type });
}

/** The stored name of a Care Navigator. */
function storedCareNavigatorName(id) {
  return h.repo.get('careNavigators', id).name;
}

/** Renames a Care Navigator in a system transaction (a store edit; slice 2 has no rename action). */
async function renameCareNavigator(id, name) {
  await h.repo.transact(async (tx) => {
    const current = await tx.get('careNavigators', id);
    if (!current) throw new Error(`No Care Navigator ${id} in the store.`);
    await tx.update('careNavigators', id, { ...structuredClone(current), name });
  }, SYSTEM_TX);
}

/** Opens the Avery Haven RF-03 case with two validated occurrences; resolves to the case and the contents sent. */
async function openAveryCase() {
  const first = await submitRf03(0);
  await validate(first.id);
  const second = await submitRf03(1);
  await validate(second.id);
  const opened = averyCase();
  expect(opened).toMatchObject({ status: 'open', requiredActionKey: 'targeted_coaching' });
  return { caseRecord: opened, contents: [first.content, second.content] };
}

describe('recurrence notifications: no MRN, no free text, frozen Care Navigator name snapshot', () => {
  // @spec NOTIF-TEXT-009, IAM-MRN-008, NOTIF-MODEL-017, NOTIF-MODEL-021
  it("opening a case: the QA Lead items carry the Care Navigator's name at creation and no MRN or flag comment", async () => {
    await start();
    await openStreams();
    const marked = h.mark();
    const averyId = prepared.fixture.careNavigators.avery.id;

    const { caseRecord, contents } = await openAveryCase();

    const items = caseItems(caseRecord.id, 'recurrence_case_opened');
    expect(items.map((n) => accountKeyOf(n.recipientUserId)).sort()).toEqual(['qaLead', 'qaLead2']);
    expect(storedCareNavigatorName(averyId)).toBe('Avery Haven');
    for (const n of items) {
      expect(n.link).toMatchObject({ entityType: 'recurrence_case', entityId: caseRecord.id });
      expect(n.params.careNavigatorNameSnapshot).toBe('Avery Haven');
    }
    expect(h.notifications({ type: 'evaluation_closed_not_escalated' }).map((n) => accountKeyOf(n.recipientUserId))).toEqual(['qas', 'qas']);
    expect(await expectRefsDelivered(marked)).toBe(4);
    expectContentSafe([...FLOW_TEXTS, ...contents.flatMap(contentTexts)]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-MODEL-022, NOTIF-MODEL-021
  it('after a store edit renames the Care Navigator, the stored snapshots stay unchanged and a later item takes the new name', async () => {
    await start();
    const averyId = prepared.fixture.careNavigators.avery.id;
    const { caseRecord, contents } = await openAveryCase();
    const before = caseItems(caseRecord.id, 'recurrence_case_opened');
    expect(before).toHaveLength(2);
    // The third occurrence is submitted before the rename, so its own EVAL snapshot keeps the old name.
    const third = await submitRf03(2);
    expect(h.evaluation(third.id).content.careNavigatorNameSnapshot).toBe('Avery Haven');

    h.advance(MINUTE_MS);
    await renameCareNavigator(averyId, RENAMED_CARE_NAVIGATOR);

    expect(storedCareNavigatorName(averyId)).toBe(RENAMED_CARE_NAVIGATOR);
    const afterRename = caseItems(caseRecord.id, 'recurrence_case_opened');
    expect(afterRename).toEqual(before);
    for (const n of afterRename) expect(n.params.careNavigatorNameSnapshot).toBe('Avery Haven');

    // A case change after the rename: the third validated occurrence raises the tier.
    await validate(third.id);

    expect(averyCase()).toMatchObject({ requiredActionKey: 'formal_retraining' });
    const escalated = caseItems(caseRecord.id, 'recurrence_tier_escalated');
    expect(escalated.map((n) => accountKeyOf(n.recipientUserId)).sort()).toEqual(['qaLead', 'qaLead2']);
    for (const n of escalated) expect(n.params.careNavigatorNameSnapshot).toBe(RENAMED_CARE_NAVIGATOR);
    expect(caseItems(caseRecord.id, 'recurrence_case_opened').map((n) => [n.id, n.params])).toEqual(before.map((n) => [n.id, n.params]));
    expectContentSafe([...FLOW_TEXTS, ...[...contents, third.content].flatMap(contentTexts)]);
  }, TEST_TIMEOUT_MS);
});
