// @vitest-environment node
//
// API tests for the evaluation read projection (sub-slice 3a, area A2):
// GET /api/evaluations/:id with `allowedActions`, `activeAttempt`,
// `breachRequirement` and `timeline`, read over the full seeded store
// (startSeededAppServer on fullSeed(): the seeded HAVEN program, its six
// accounts in START-HERE.txt and about 150 evaluations in every status).
// Records are selected by query over the seeded document, never by a
// hard-coded ID.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Endpoints:
// the GET row and the open-attempt shape; Visibility; Action Processing:
// Pipeline and check order; Allowed Actions and Deadlines in the UI;
// Active-Time Measurement: Boundaries and privacy) and
// docs/intent/sla/sla-design.md (Read Access: attemptView; Action
// requirements; Active Attempt Reassignment: canReassign). The expected
// values are computed with the real shared functions the designs name:
// SLA's attemptView, breachRequirement, actionRequirements and canReassign
// (src/domain/sla.js), IAM's buildActor and project (server/iam), with the
// server's manual clock as `now` and IAM's user directory shape
// `{ id, name, role, status, programCodes }` read from the committed users.
//
// EVAL-ACTIONS-002 is checked as the plan states it: per role, every record
// action listed in allowedActions passes the visibility, permission,
// responsibility and status checks when sent (the answer is a success or a
// business-validation 422, which DATA's check order reaches only after those
// checks), and every record action not listed is refused by one of them
// (404 NOT_FOUND, 403 FORBIDDEN, 403 NOT_CURRENT_OWNER, 409
// INVALID_TRANSITION or 409 ATTEMPT_NOT_ACTIVE). A 409 CONFIG_CHANGED on a
// listed submit also counts as passing: it compares the request's
// configRevision and comes after INVALID_TRANSITION in the status step. Every probe body is checked
// against the request schemas first (evaluationRequestSchemas and
// reassignSlaOwnerRequestSchema), so a 422 can only come from business
// validation. A listed action that commits changes its evaluation, so each
// evaluation takes at most one listed action per server, after its refusal
// probes; a bucket with more listed actions than evaluations continues on a
// fresh server started from the same seed.
//
// Assumptions where no design fixes the detail:
//   - the record part of the GET body is IAM's `project('evaluations', record,
//     actor)`; the computed read fields are compared separately.
//
// Staged under tests/_pending/api/evaluations/; final location
// tests/api/evaluations/read-projection.test.js (imports are relative to it).
//
// Test data only: the seeded store is synthetic and every text below is made up.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { evaluationRequestSchemas } from '../../../src/domain/schemas/evaluation.js';
import { reassignSlaOwnerRequestSchema } from '../../../src/domain/schemas/sla.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { actionRequirements, attemptView, breachRequirement, canReassign, openAttemptOf } from '../../../src/domain/sla.js';
import { buildActor } from '../../../server/iam/actor.js';
import { project } from '../../../server/iam/projection.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, startSeededAppServer } from '../../helpers/server/seeded-server.js';

const READ_TEST_TIMEOUT_MS = 120_000;
const ROLE_TEST_TIMEOUT_MS = 600_000;
const MAX_ROUNDS = 6;

/** The record actions served at POST /api/evaluations/:id/actions/<name>. */
const RECORD_ACTIONS = Object.freeze([
  'update',
  'submit',
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'saveCoachingDraft',
  'submitCoaching',
  'returnCoaching',
  'acceptCoaching',
  'adminReopen',
  'correctEncounter',
  'correctCareNavigator',
  'deleteDraft',
  'restoreDraft',
  'reassignSlaOwner',
]);

const BULK_ACTIONS = Object.freeze(['bulkAssignToOperations', 'bulkAcceptCoaching']);

/** The `requires` keys of EVAL-ACTIONS-001. */
const REQUIRES_KEYS = Object.freeze(
  ['breach', 'comment', 'duplicateAcknowledgement', 'instructions', 'nextStageOwner', 'reason', 'returnReasonCodes'].sort(),
);

/** The computed read fields (EVAL Endpoints); everything else is the reader's record projection. */
const COMPUTED_READ_FIELDS = Object.freeze([
  'allowedActions',
  'activeAttempt',
  'breachRequirement',
  'returnReasonOptions',
  'timeline',
  'configDrift',
  'reworkInProgress',
]);

/** Refusals of the visibility, permission, responsibility and status checks. */
const REFUSALS = Object.freeze({
  404: Object.freeze(['NOT_FOUND']),
  403: Object.freeze(['FORBIDDEN', 'NOT_CURRENT_OWNER']),
  409: Object.freeze(['INVALID_TRANSITION', 'ATTEMPT_NOT_ACTIVE']),
});

const TEXT = Object.freeze({
  reason: 'Read projection test: checking what this reader may do.',
  comment: 'Reviewed during the read projection test.',
  instructions: 'Walk through the verification step with the navigator.',
  notes: 'Reviewed the call opening with the navigator.',
  correctiveAction: 'Use the two-identifier verification script on every call.',
  explanation: 'The audit queue was overloaded this week.',
  overallComment: 'Overall comment saved by the read projection test.',
});

/** The seed anchor's local date in America/New_York (2026-10-08T16:00Z is 12:00 there). */
const ANCHOR_LOCAL_DATE = '2026-10-08';

/** Seeded evaluation buckets, selected by query over the seeded document. */
const BUCKETS = Object.freeze({
  liveDraft: (e) => e.status === 'draft' && !e.deleted,
  deletedDraft: (e) => e.status === 'draft' && Boolean(e.deleted),
  submitted: (e) => e.status === 'submitted',
  returned: (e) => e.status === 'returned',
  assignedOps: (e) => e.status === 'assigned_ops',
  coachingDelivered: (e) => e.status === 'coaching_delivered',
  closedCoachingAccepted: (e) => e.status === 'closed' && e.closure?.kind === 'coaching_accepted',
  closedNotEscalated: (e) => e.status === 'closed' && e.closure?.kind !== 'coaching_accepted',
});

let seed;
let h;
const sessions = {};

beforeAll(async () => {
  seed = await fullSeed();
  h = await startSeededAppServer({ run: seed });
  for (const role of SEEDED_ROLE_KEYS) sessions[role] = await h.signInAs(role);
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await h?.close();
});

// ---------------------------------------------------------------------------
// Helpers

/** Every seeded evaluation that is not closed, plus three closed ones of each closure kind. */
function sampleIds() {
  const evaluations = seed.document.evaluations;
  const pick = (predicate, n = Infinity) => evaluations.filter(predicate).slice(0, n).map((e) => e.id);
  return [...pick((e) => e.status !== 'closed'), ...pick(BUCKETS.closedCoachingAccepted, 3), ...pick(BUCKETS.closedNotEscalated, 3)];
}

function bucketIds(bucket) {
  return seed.document.evaluations.filter(BUCKETS[bucket]).map((e) => e.id);
}

function getEvaluation(client, id) {
  return client.get(`/api/evaluations/${encodeURIComponent(id)}`);
}

function directoryOf(server) {
  return server.records('users').map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...(programCodes ?? [])] }));
}

function actorOf(server, role) {
  const user = server.records('users').find((u) => u.role === role);
  if (!user) throw new Error(`No seeded user with role ${role}.`);
  return buildActor(user);
}

function storedEvaluation(server, id) {
  const record = server.repo.get('evaluations', id);
  if (!record) throw new Error(`No evaluation ${id} in the store.`);
  return record;
}

/** The program's active breach categories as `{ id, label, order, kind }`, in `order`. */
function activeCategories(server, programCode) {
  return server
    .records('breachCategories')
    .filter((c) => c.programCode === programCode && c.active)
    .map(({ id, label, order, kind }) => ({ id, label, order, kind }))
    .sort((a, b) => a.order - b.order);
}

function withoutComputed(data) {
  const out = { ...data };
  for (const key of COMPUTED_READ_FIELDS) delete out[key];
  return out;
}

function json(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Every object key anywhere inside a value. */
function keysDeep(value) {
  const keys = new Set();
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [key, child] of Object.entries(v)) {
        keys.add(key);
        walk(child);
      }
    }
  })(value);
  return keys;
}

/** Every full MRN the stored record holds (working copy and versions). */
function storedMrns(record) {
  const mrns = new Set();
  if (typeof record.content?.mrn === 'string') mrns.add(record.content.mrn);
  for (const version of record.versions ?? []) if (typeof version.content?.mrn === 'string') mrns.add(version.content.mrn);
  return [...mrns];
}

function errorCode(res) {
  return res.body?.error?.code;
}

function isRefusal(res) {
  return Boolean(REFUSALS[res.status]?.includes(errorCode(res)));
}

/**
 * Passed the visibility, permission, responsibility and status checks: a
 * success, a business-validation answer, or CONFIG_CHANGED, the state conflict
 * that compares the request's configRevision (which a read cannot know) and
 * is checked after INVALID_TRANSITION.
 */
function passedChecks(res) {
  return (res.status >= 200 && res.status < 300) || res.status === 422 || (res.status === 409 && errorCode(res) === 'CONFIG_CHANGED');
}

function parseBody(action, body) {
  const schema = action === 'reassignSlaOwner' ? reassignSlaOwnerRequestSchema : evaluationRequestSchemas[action];
  return schema.safeParse(body);
}

/** A schema-valid body for `action`, filled from the reader's allowedActions entry when there is one. */
function bodyFor(action, { record, data, entry, server, configRevision }) {
  const requires = entry?.requires ?? {};
  const baseVersion = data?.version ?? record.version;
  const users = server.records('users');
  const userOf = (role) => users.find((u) => u.role === role)?.id;
  const categories = activeCategories(server, record.programCode);
  const category = categories.find((c) => c.kind !== 'other') ?? categories[0];
  const breach = requires.breach && category ? { breach: { breachCategoryId: category.id, explanation: TEXT.explanation } } : {};
  const open = openAttemptOf(record);
  switch (action) {
    case 'update':
      return { baseVersion, content: { overallComment: TEXT.overallComment } };
    case 'submit':
      return { baseVersion, ...(record.status === 'draft' && configRevision ? { configRevision } : {}), ...breach };
    case 'closeNotEscalated':
    case 'acceptCoaching':
      return { baseVersion, comment: TEXT.comment, ...breach };
    case 'returnForRework':
      return {
        baseVersion,
        reason: TEXT.reason,
        returnReasonCodes: [{ code: data?.returnReasonOptions?.[0]?.code ?? 'rating_too_low', target: null }],
        ...(requires.nextStageOwner ? { nextStageOwnerUserId: userOf('qas') } : {}),
        ...breach,
      };
    case 'assignToOperations':
      return { baseVersion, assignedOpsUserId: userOf('ops_personnel'), instructions: TEXT.instructions, ...breach };
    case 'saveCoachingDraft':
      return { baseVersion, notes: TEXT.notes };
    case 'submitCoaching':
      return { baseVersion, notes: TEXT.notes, correctiveAction: TEXT.correctiveAction, coachingDeliveredDate: ANCHOR_LOCAL_DATE, ...breach };
    case 'returnCoaching':
      return { baseVersion, reason: TEXT.reason, ...(requires.nextStageOwner ? { nextStageOwnerUserId: userOf('ops_personnel') } : {}), ...breach };
    case 'adminReopen':
      return { baseVersion, destination: 'qa_lead_review', reason: TEXT.reason, ...breach };
    case 'correctEncounter': {
      const local = record.content?.encounterLocal ?? '2026-10-01T09:30';
      return { baseVersion, encounterLocal: `${local.slice(0, 14)}${local.endsWith('00') ? '05' : '00'}`, reason: TEXT.reason };
    }
    case 'correctCareNavigator': {
      const other = server
        .records('careNavigators')
        .find((cn) => cn.status === 'active' && cn.programCodes?.includes(record.programCode) && cn.id !== record.content?.careNavigatorId);
      return { baseVersion, careNavigatorId: other.id, reason: TEXT.reason };
    }
    case 'deleteDraft':
      return { baseVersion, reason: TEXT.reason, ...breach };
    case 'restoreDraft':
      return { baseVersion, ...(requires.nextStageOwner ? { nextStageOwnerUserId: userOf('qas') } : {}) };
    case 'reassignSlaOwner': {
      const stage = open?.stageType;
      const newOwner =
        stage === 'qa_lead_review' || stage === 'qa_lead_verification'
          ? { ownerKind: 'role_pool', ownerUserId: null }
          : { ownerKind: 'user', ownerUserId: stage === 'ops_coaching' ? userOf('ops_personnel') : userOf('qas') };
      return { baseVersion, attemptId: open?.id ?? 'no-open-attempt', newOwner, reason: TEXT.reason };
    }
    default:
      throw new Error(`No probe body for ${action}.`);
  }
}

async function sendProbe(client, id, action, body) {
  const parsed = parseBody(action, body);
  if (!parsed.success) throw new Error(`The ${action} probe body fails the request schema: ${JSON.stringify(parsed.error.issues)}`);
  return client.action('evaluations', id, action, body);
}

async function configRevisionFor(session, programCode) {
  const res = await session.client.query('programs', 'draftConfig', { programCode });
  return res.status === 200 ? res.body.data.configRevision : undefined;
}

// ---------------------------------------------------------------------------
// Shape and computed read fields

describe('GET /api/evaluations/:id: the read projection and its computed fields', () => {
  // @spec EVAL-API-007, EVAL-ACTIONS-001
  it('returns the reader projection with allowedActions in the declared shape, activeAttempt and timeline, for every role and sampled status', async () => {
    const now = h.clock.nowIso();
    const directory = directoryOf(h);
    let visibleReads = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      const actor = actorOf(h, role);
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        visibleReads += 1;
        const { data } = expectReadEnvelope(res, { list: false });
        const label = `${role} reading ${id}`;
        expect(data.id, label).toBe(id);
        expect(Array.isArray(data.allowedActions), label).toBe(true);
        expect(Array.isArray(data.timeline), label).toBe(true);
        expect(data, label).toHaveProperty('activeAttempt');
        expect(data.activeAttempt === null || typeof data.activeAttempt === 'object', label).toBe(true);

        const keys = data.allowedActions.map((entry) => entry.action);
        expect(new Set(keys).size, `${label}: one entry per action`).toBe(keys.length);
        for (const entry of data.allowedActions) {
          expect(Object.keys(entry).sort(), `${label} ${entry.action}`).toEqual(['action', 'minLength', 'requires']);
          // Bulk keys never appear in a record's allowedActions (Allowed Actions and Deadlines in the UI).
          expect(RECORD_ACTIONS, `${label}: record action name`).toContain(entry.action);
          expect(BULK_ACTIONS, `${label}: no bulk key`).not.toContain(entry.action);
          expect(Object.keys(entry.requires).sort(), `${label} ${entry.action}`).toEqual(REQUIRES_KEYS);
          for (const key of REQUIRES_KEYS) expect(typeof entry.requires[key], `${label} ${entry.action}.requires.${key}`).toBe('boolean');
          expect(entry.minLength === null || (Number.isInteger(entry.minLength) && entry.minLength > 0), `${label} ${entry.action}.minLength`).toBe(true);
          expect(entry.minLength, `${label} ${entry.action}.minLength from actionRequirements`).toBe(
            actionRequirements(storedEvaluation(h, id), entry.action, actor, now, directory).minLength,
          );
        }
        expect(keys, `${label}: the restore key is restoreDraft`).not.toContain('restore');
      }
    }
    expect(visibleReads).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-003, SLA-READ-007
  it('carries as activeAttempt the attemptView of the open attempt at server time with the user directory, or null when none is open', async () => {
    const now = h.clock.nowIso();
    const directory = directoryOf(h);
    let open = 0;
    let none = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        const record = storedEvaluation(h, id);
        const attempt = openAttemptOf(record);
        const label = `${role} reading ${id}`;
        if (attempt) {
          open += 1;
          expect(res.body.data.activeAttempt, label).toEqual(json(attemptView(attempt, now, directory)));
          expect(Object.keys(res.body.data.activeAttempt).sort(), label).toEqual(
            [
              'attemptId',
              'stageType',
              'liveState',
              'startedAtIso',
              'deadlineIso',
              'dueSoonAtIso',
              'followUpAtIso',
              'allowanceBusinessHours',
              'calendarSnapshot',
              'currentOwner',
              'missingOwnerReason',
            ].sort(),
          );
        } else {
          none += 1;
          expect(res.body.data.activeAttempt, label).toBeNull();
        }
      }
    }
    expect(open).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-003
  it('carries the same server-computed activeAttempt on every EvaluationSummary row of GET /api/evaluations?ids=, including the QA Lead draft summaries', async () => {
    const now = h.clock.nowIso();
    const directory = directoryOf(h);
    const ids = sampleIds();
    let open = 0;
    let none = 0;
    let qaLeadDrafts = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      for (let i = 0; i < ids.length; i += 50) {
        const res = await sessions[role].client.get('/api/evaluations', { query: { ids: ids.slice(i, i + 50) } });
        const { data } = expectReadEnvelope(res, { list: true });
        for (const row of data) {
          const record = storedEvaluation(h, row.id);
          const attempt = openAttemptOf(record);
          const label = `${role} listing ${row.id}`;
          expect(row, label).toHaveProperty('activeAttempt');
          if (attempt) {
            open += 1;
            expect(row.activeAttempt, label).toEqual(json(attemptView(attempt, now, directory)));
          } else {
            none += 1;
            expect(row.activeAttempt, label).toBeNull();
          }
          if (role === 'qa_lead' && record.status === 'draft') qaLeadDrafts += 1;
        }
      }
    }
    expect(open).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
    expect(qaLeadDrafts, 'the QA Lead lists draft summaries').toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-API-008, EVAL-ACTIONS-004, SLA-READ-008
  it('includes breachRequirement with the program active categories exactly while breach documentation is required now, and null otherwise', async () => {
    const now = h.clock.nowIso();
    let required = 0;
    let notRequired = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        const record = storedEvaluation(h, id);
        const requirement = breachRequirement(record, now);
        const label = `${role} reading ${id}`;
        if (requirement) {
          required += 1;
          expect(res.body.data.breachRequirement, label).toEqual({
            attemptId: requirement.attemptId,
            stageType: requirement.stageType,
            deadlineIso: requirement.deadlineIso,
            categories: activeCategories(h, record.programCode),
          });
          expect(res.body.data.breachRequirement.categories.length, label).toBeGreaterThan(0);
        } else {
          notRequired += 1;
          expect(res.body.data.breachRequirement, label).toBeNull();
        }
      }
    }
    // The seed leaves overdue and on-time open attempts at the anchor.
    expect(required).toBeGreaterThan(0);
    expect(notRequired).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-010, SLA-CLOCK-008
  it('builds every allowedActions requires.breach, comment and nextStageOwner, and every minLength, from actionRequirements at server time', async () => {
    const now = h.clock.nowIso();
    const directory = directoryOf(h);
    let entries = 0;
    let breachEntries = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      const actor = actorOf(h, role);
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        const record = storedEvaluation(h, id);
        for (const entry of res.body.data.allowedActions) {
          entries += 1;
          // adminReopen is computed without a destination (EVAL-ACTIONS-016).
          const expected = actionRequirements(record, entry.action, actor, now, directory);
          const label = `${role} reading ${id}: ${entry.action}`;
          expect(
            { breach: entry.requires.breach, comment: entry.requires.comment, nextStageOwner: entry.requires.nextStageOwner },
            label,
          ).toEqual({ breach: expected.breach, comment: expected.comment, nextStageOwner: expected.nextStageOwner });
          expect(entry.minLength, label).toBe(expected.minLength);
          if (expected.breach) breachEntries += 1;
        }
      }
    }
    expect(entries).toBeGreaterThan(0);
    expect(breachEntries).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-011, SLA-REASSIGN-023
  it('lists reassignSlaOwner exactly when canReassign allows the reader on an evaluation with an open attempt', async () => {
    let listed = 0;
    let withheld = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      const actor = actorOf(h, role);
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        const record = storedEvaluation(h, id);
        const has = res.body.data.allowedActions.some((entry) => entry.action === 'reassignSlaOwner');
        const expected = !record.deleted && canReassign(record, actor);
        expect(has, `${role} reading ${id} (${record.status})`).toBe(expected);
        if (has) listed += 1;
        else withheld += 1;
      }
    }
    expect(listed).toBeGreaterThan(0);
    expect(withheld).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Visibility, MRN and active time

describe('GET /api/evaluations/:id: visibility and what the projection never carries', () => {
  // @spec EVAL-VIS-002
  it('answers 404 NOT_FOUND exactly when IAM project gives the reader nothing, and otherwise returns IAM project as the record part', async () => {
    let hidden = 0;
    let shown = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      const actor = actorOf(h, role);
      for (const id of sampleIds()) {
        const record = storedEvaluation(h, id);
        const expected = project('evaluations', record, actor);
        const res = await getEvaluation(sessions[role].client, id);
        const label = `${role} reading ${id} (${record.status}${record.deleted ? ', deleted' : ''})`;
        if (expected === null) {
          hidden += 1;
          expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
        } else {
          shown += 1;
          expect(res.status, label).toBe(200);
          expect(withoutComputed(res.body.data), label).toEqual(withoutComputed(json(expected)));
        }
      }
    }
    expect(hidden).toBeGreaterThan(0);
    expect(shown).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-VIS-017
  it('shows the full MRN with its mask on a content projection, none on the QA Lead draft summary, and no full MRN in the timeline', async () => {
    const fullReaders = [
      ['qas', 'liveDraft'],
      ['qas', 'returned'],
      ['qa_lead', 'submitted'],
      ['ops_personnel', 'assignedOps'],
      ['ops_lead', 'closedNotEscalated'],
      ['program_director', 'closedCoachingAccepted'],
    ];
    for (const [role, bucket] of fullReaders) {
      const id = bucketIds(bucket)[0];
      const record = storedEvaluation(h, id);
      const { data } = expectReadEnvelope(await getEvaluation(sessions[role].client, id), { list: false });
      const label = `${role} reading the ${bucket} evaluation ${id}`;
      const expected = json(project('evaluations', record, actorOf(h, role)));
      expect(typeof expected.content?.mrn, label).toBe('string');
      expect(data.content.mrn, label).toBe(expected.content.mrn);
      expect(storedMrns(record), label).toContain(data.content.mrn);
      expect(data.content.mrnMasked, label).toBe(maskMrn(data.content.mrn));
    }

    const draftId = bucketIds('liveDraft')[0];
    const summary = await getEvaluation(sessions.qa_lead.client, draftId);
    expect(summary.status).toBe(200);
    expect(summary.body.data.content).toBeUndefined();
    const summaryText = JSON.stringify(summary.body);
    for (const mrn of storedMrns(storedEvaluation(h, draftId))) expect(summaryText.includes(mrn), 'QA Lead draft summary').toBe(false);

    let timelines = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        timelines += 1;
        const text = JSON.stringify(res.body.data.timeline);
        for (const mrn of storedMrns(storedEvaluation(h, id))) expect(text.includes(mrn), `${role} timeline of ${id}`).toBe(false);
      }
    }
    expect(timelines).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIVE-010
  it('omits activeTime from the read projection and its timeline although the stored records hold it', async () => {
    let withActiveTime = 0;
    for (const role of SEEDED_ROLE_KEYS) {
      for (const id of sampleIds()) {
        const res = await getEvaluation(sessions[role].client, id);
        if (res.status === 404) continue;
        if ((storedEvaluation(h, id).activeTime ?? []).length > 0) withActiveTime += 1;
        expect(keysDeep(res.body).has('activeTime'), `${role} reading ${id}`).toBe(false);
      }
    }
    expect(withActiveTime).toBeGreaterThan(0);
  }, READ_TEST_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// allowedActions against what the server lets each role do

/**
 * Reads one evaluation as the role, probes every unlisted record action
 * (each must be refused) and sends at most one listed action still to be
 * shown passing. Resolves to `{ visible, performed }`.
 */
async function checkEvaluation(server, session, id, todo, { probeHidden }) {
  const record = storedEvaluation(server, id);
  const res = await getEvaluation(session.client, id);
  const label = `${session.account.role} on ${id} (${record.status}${record.deleted ? ', deleted' : ''})`;
  if (res.status === 404) {
    if (probeHidden) {
      for (const action of RECORD_ACTIONS) {
        const body = bodyFor(action, { record, data: null, entry: null, server });
        const answer = await sendProbe(session.client, id, action, body);
        expect({ action, status: answer.status, code: errorCode(answer) }, `${label}: hidden record`).toEqual({ action, status: 404, code: 'NOT_FOUND' });
      }
    }
    return { visible: false, performed: null };
  }
  expect(res.status, label).toBe(200);
  const data = res.body.data;
  const listed = new Map(data.allowedActions.filter((e) => RECORD_ACTIONS.includes(e.action)).map((e) => [e.action, e]));
  if (todo.value === null) todo.value = new Set(listed.keys());

  for (const action of RECORD_ACTIONS) {
    if (listed.has(action)) continue;
    const body = bodyFor(action, { record, data, entry: null, server });
    const answer = await sendProbe(session.client, id, action, body);
    expect(
      { action, refused: isRefusal(answer), status: answer.status, code: errorCode(answer) },
      `${label}: ${action} is not in allowedActions, so a check must refuse it`,
    ).toMatchObject({ action, refused: true });
  }

  const next = [...listed.keys()].find((action) => todo.value.has(action));
  if (!next) return { visible: true, performed: null };
  const configRevision = next === 'submit' ? await configRevisionFor(session, record.programCode) : undefined;
  const body = bodyFor(next, { record, data, entry: listed.get(next), server, configRevision });
  const answer = await sendProbe(session.client, id, next, body);
  expect(
    { action: next, passed: passedChecks(answer), status: answer.status, code: errorCode(answer) },
    `${label}: ${next} is in allowedActions, so it must pass every check`,
  ).toMatchObject({ action: next, passed: true });
  todo.value.delete(next);
  return { visible: true, performed: next };
}

describe('allowedActions uses the same checks the server runs for each action', () => {
  // @spec EVAL-ACTIONS-002
  it.each(SEEDED_ROLE_KEYS)(
    'for %s, lists exactly the record actions that pass the visibility, permission, responsibility and status checks',
    async (role) => {
      const pending = new Map(Object.keys(BUCKETS).map((bucket) => [bucket, { value: null }]));
      const finished = new Set();
      let visible = 0;
      for (let round = 0; round < MAX_ROUNDS && finished.size < pending.size; round += 1) {
        // A fresh server per round: listed actions commit, and the shared read server stays untouched.
        const server = await startSeededAppServer({ run: seed });
        try {
          const session = await server.signInAs(role);
          for (const [bucket, todo] of pending) {
            if (finished.has(bucket)) continue;
            let sawVisible = false;
            let progressed = false;
            let hiddenProbed = false;
            for (const id of bucketIds(bucket)) {
              const result = await checkEvaluation(server, session, id, todo, { probeHidden: !hiddenProbed });
              if (!result.visible) {
                hiddenProbed = true;
                continue;
              }
              sawVisible = true;
              visible += 1;
              if (result.performed) progressed = true;
              if (todo.value && todo.value.size === 0) break;
            }
            if (!sawVisible || (todo.value && todo.value.size === 0)) finished.add(bucket);
            else if (!progressed) throw new Error(`${role}: no seeded ${bucket} evaluation lets the listed actions ${[...todo.value].join(', ')} be sent.`);
          }
        } finally {
          await server.close();
        }
      }
      const left = [...pending].filter(([bucket]) => !finished.has(bucket)).map(([bucket, todo]) => `${bucket}: ${[...(todo.value ?? [])].join(', ')}`);
      expect(left, `${role}: listed actions never sent`).toEqual([]);
      expect(visible, `${role} sees seeded evaluations`).toBeGreaterThan(0);
    },
    ROLE_TEST_TIMEOUT_MS,
  );
});
