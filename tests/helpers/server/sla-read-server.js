// In-process server for the SLA read and endpoint API tests (sub-slice 2d,
// area A10: tests/api/sla/reads-configuration.test.js, reads-attempts.test.js
// and endpoints.test.js).
//
// startSlaServer builds on the scan helpers (sla-scan-store.js):
//   1. prepareSlaScanStore creates the programs HAVEN and OTHER through the
//      real MDATA API on a first server, so SLA's initializeProgramSla gives
//      each its calendar, SLA configuration and default breach categories
//      (Workload, Awaiting information, System issue, Other), and stores the
//      accounts below;
//   2. its build step adds seven evaluation records shaped as the EVAL
//      fixtures of iam-fixtures.js (evalDraft, evalSubmitted, evalAssignedOps,
//      evalClosedCoachingAccepted, evalReopenedFromAccepted), each under the
//      next EV-<n> ID of the store sequence, whose SLA attempts are made by
//      the real lifecycle functions of src/domain/sla.js with the stored
//      calendar and SLA configuration;
//   3. startSlaScanServer starts the server (data, real IAM, MDATA and SLA,
//      stub NOTIF, stub EVAL with standard reads of `evaluations`) with the
//      manual clock at SLA_READ_CLOCK_ISO and scheduling off, and every
//      account that can sign in is signed in through signInAs;
//   4. unless `governance: false`, the governance records the read tests
//      need are made through the real SLA endpoints (seedGovernance).
//
// Accounts: every IAM_TEST_ACCOUNTS account (admin, qas, qaLead,
// opsPersonnel, opsLead, director and multi in HAVEN; outsider in OTHER;
// multi also in OTHER; inactive and unset stored but not signed in) plus two
// fictional accounts: director2 (a second HAVEN Program Director) and
// opsOther (a second HAVEN Operational Personnel user).
//
// Evaluations (every HAVEN one assigned to the qas account, OTHER's to
// outsider). Times are UTC; New York is UTC-4 in October 2026, and the
// default calendar is 09:00 to 18:00, Monday to Friday:
//   - draft (D): live draft, qas_submission opened Monday 2026-10-05T14:00Z;
//     deadline 2026-10-06T14:00Z, follow-up 2026-10-07T14:00Z;
//   - submitted (S): qas_submission opened and completed Tuesday
//     2026-10-06T13:00Z (direct submit), qa_lead_review `high` open since
//     13:00Z (Due Soon 17:30Z, deadline 22:00Z, follow-up 2026-10-07T22:00Z);
//   - assignedOps (A): assigned_ops to opsPersonnel; qas_submission at 13:00Z,
//     qa_lead_review 13:00Z to 17:00Z, ops_coaching open since 17:00Z (Due
//     Soon 21:30Z, deadline 2026-10-07T17:00Z);
//   - reassigned (R): as A but assigned to opsOther, with opsAssigneeUserIds
//     [opsPersonnel, opsOther] (opsPersonnel only in the history);
//   - closedAccepted (C): closed coaching_accepted, coaching submitted by
//     opsPersonnel; four closed attempts (13:00Z to 16:00Z on Tuesday);
//   - reopened (P): C's history, then an Administrator reopen from closed to
//     QA Lead Review at 18:00Z (qa_lead_review `high` open, Due Soon
//     2026-10-07T13:30Z); opsAssigneeUserIds [opsPersonnel];
//   - otherSubmitted (O): as S in OTHER, assigned to outsider.
// Every closed attempt closes before its deadline, so its outcome is
// `compliant`. At SLA_READ_CLOCK_ISO (Tuesday 15:00 in New York) the open
// attempts are: D overdue, S due_soon, O due_soon, A on_track, R on_track,
// P on_track. At LATER_CLOCK_ISO (Wednesday 11:00 in New York): D
// overdue_follow_up, S and O overdue, A, R and P due_soon.
//
// Governance records (seedGovernance, at SLA_READ_CLOCK_ISO):
//   - havenSlaConfigRequest: an Administrator direct `sla_config` change for
//     HAVEN (qas_submission allowance 9 to 10), activated at once;
//   - otherSlaConfigRequest: the same for OTHER (9 to 12);
//   - directChangeSet: an Administrator direct breach category change set for
//     HAVEN deactivating "System issue", activated at once;
//   - otherChangeSet: an Administrator direct breach category change set for
//     OTHER creating "Vendor delay", scheduled for 2026-12-01T09:00 New York
//     (it changes no category while the tests run);
//   - directorCalendarRequest: the HAVEN Program Director's calendar proposal
//     (business end 18:00 to 17:00), pending approval;
//   - directorDraft: the HAVEN Program Director's draft change set.
// Each create is recorded with its Idempotency-Key, body and response, so a
// test can replay it.
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-003

import { randomUUID } from 'node:crypto';

import {
  evalAssignedOps,
  evalClosedCoachingAccepted,
  evalDraft,
  evalReopenedFromAccepted,
  evalSubmitted,
} from './iam-fixtures.js';
import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';
import { prepareSlaScanStore, QA_LEAD_POOL, startSlaScanServer, userOwner } from './sla-scan-store.js';
import { testUlid } from './seeded-random.js';

/** The server clock of the read tests: Tuesday 2026-10-06, 15:00 in New York. */
export const SLA_READ_CLOCK_ISO = '2026-10-06T19:00:00.000Z';

/** A later instant for the live-state test: Wednesday 2026-10-07, 11:00 in New York. */
export const LATER_CLOCK_ISO = '2026-10-07T15:00:00.000Z';

/** When the Monday draft's qas_submission opened (10:00 in New York). */
export const MONDAY_OPEN_ISO = '2026-10-05T14:00:00.000Z';

/** Tuesday instants of the built histories. */
export const TUESDAY = Object.freeze({
  submitIso: '2026-10-06T13:00:00.000Z',
  reviewClosedIso: '2026-10-06T14:00:00.000Z',
  coachingSubmittedIso: '2026-10-06T15:00:00.000Z',
  acceptedIso: '2026-10-06T16:00:00.000Z',
  assignedIso: '2026-10-06T17:00:00.000Z',
  reopenIso: '2026-10-06T18:00:00.000Z',
});

const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, role, email }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, EXTRA_USERS_MS)}`,
    name,
    email,
    role,
    programCodes: Object.freeze(['HAVEN']),
    status: 'active',
    hasPassword: true,
  });
}

/** Every stored account, keyed by `key`. */
export const READ_ACCOUNTS = Object.freeze({
  ...IAM_TEST_ACCOUNTS,
  director2: extraAccount({ key: 'director2', n: 61, name: 'Test Second Program Director', role: 'program_director', email: 'director2@test.local' }),
  opsOther: extraAccount({ key: 'opsOther', n: 62, name: 'Test Second Ops Personnel', role: 'ops_personnel', email: 'ops.other@test.local' }),
});

/** The accounts signed in at start (active, with a password). */
export const SIGNED_IN_KEYS = Object.freeze(
  Object.values(READ_ACCOUNTS)
    .filter((a) => a.status === 'active' && a.hasPassword)
    .map((a) => a.key),
);

/** A request reason or decision reason of more than 10 characters. */
export const REASON = 'Reviewed with the program team this week.';

function shapeOverrides(programCode, qas) {
  return {
    programCode,
    programNameSnapshot: programCode === 'HAVEN' ? 'Haven' : 'Other Program',
    qasUserId: qas.id,
    qasNameSnapshot: qas.name,
    assignedQasUserId: qas.id,
  };
}

// The history every submitted HAVEN evaluation shares: a direct submit at
// 13:00Z (qas_submission opened and completed) and a `high` review opened.
function submitAt(ctx, evaluation, qasUserId, atIso = TUESDAY.submitIso) {
  let next = ctx.open(evaluation, { stageType: 'qas_submission', owner: userOwner(qasUserId), atIso, startBasis: 'submit' });
  next = ctx.close(next, { atIso, closureReason: 'submitted', actorUserId: qasUserId });
  return ctx.open(next, { stageType: 'qa_lead_review', owner: QA_LEAD_POOL, atIso, startBasis: 'transition', effectiveSeverity: 'high' });
}

// Review completed by Assign to Operations, coaching opened for `opsUserId`.
function assignAt(ctx, evaluation, opsUserId, atIso) {
  const qaLeadId = READ_ACCOUNTS.qaLead.id;
  const next = ctx.close(evaluation, { atIso, closureReason: 'assigned_to_operations', actorUserId: qaLeadId });
  return ctx.open(next, { stageType: 'ops_coaching', owner: userOwner(opsUserId), atIso, startBasis: 'transition' });
}

// Coaching submitted at 15:00Z, verification opened and accepted at 16:00Z.
function coachAndAccept(ctx, evaluation, opsUserId) {
  const qaLeadId = READ_ACCOUNTS.qaLead.id;
  let next = ctx.close(evaluation, { atIso: TUESDAY.coachingSubmittedIso, closureReason: 'coaching_submitted', actorUserId: opsUserId });
  next = ctx.open(next, {
    stageType: 'qa_lead_verification',
    owner: QA_LEAD_POOL,
    atIso: TUESDAY.coachingSubmittedIso,
    startBasis: 'transition',
    effectiveSeverity: 'high',
  });
  return ctx.close(next, { atIso: TUESDAY.acceptedIso, closureReason: 'coaching_accepted', actorUserId: qaLeadId });
}

function buildEvaluations(ctx) {
  const qas = READ_ACCOUNTS.qas;
  const ops = READ_ACCOUNTS.opsPersonnel;
  const opsOther = READ_ACCOUNTS.opsOther;
  const outsider = READ_ACCOUNTS.outsider;
  const nextId = (programCode) => ctx.newEvaluation({ programCode }).id;
  const haven = () => ({ id: nextId('HAVEN'), ...shapeOverrides('HAVEN', qas) });

  // D: a live draft whose first save opened qas_submission on Monday.
  let draft = evalDraft(haven());
  draft = ctx.open(draft, { stageType: 'qas_submission', owner: userOwner(qas.id), atIso: MONDAY_OPEN_ISO, startBasis: 'first_save' });

  // S: submitted, review open.
  const submitted = submitAt(ctx, evalSubmitted(haven()), qas.id);

  // A: assigned to opsPersonnel, coaching open since 17:00Z.
  let assignedOps = submitAt(ctx, evalAssignedOps(ops.id, haven()), qas.id);
  assignedOps = assignAt(ctx, assignedOps, ops.id, TUESDAY.assignedIso);

  // R: assigned to opsOther; opsPersonnel only in the assignment history.
  let reassigned = submitAt(ctx, evalAssignedOps(opsOther.id, { ...haven(), opsAssigneeUserIds: [ops.id, opsOther.id] }), qas.id);
  reassigned = assignAt(ctx, reassigned, opsOther.id, TUESDAY.assignedIso);

  // C: closed, coaching by opsPersonnel accepted.
  let closedAccepted = submitAt(ctx, evalClosedCoachingAccepted(ops.id, haven()), qas.id);
  closedAccepted = assignAt(ctx, closedAccepted, ops.id, TUESDAY.reviewClosedIso);
  closedAccepted = coachAndAccept(ctx, closedAccepted, ops.id);

  // P: C's history, then reopened by an Administrator to QA Lead Review.
  let reopened = submitAt(ctx, evalReopenedFromAccepted(ops.id, haven()), qas.id);
  reopened = assignAt(ctx, reopened, ops.id, TUESDAY.reviewClosedIso);
  reopened = coachAndAccept(ctx, reopened, ops.id);
  reopened = ctx.open(reopened, {
    stageType: 'qa_lead_review',
    owner: QA_LEAD_POOL,
    atIso: TUESDAY.reopenIso,
    startBasis: 'transition',
    effectiveSeverity: 'high',
  });

  // O: submitted in OTHER, assigned to outsider.
  const otherSubmitted = submitAt(ctx, evalSubmitted({ id: nextId('OTHER'), ...shapeOverrides('OTHER', outsider) }), outsider.id);

  const evaluations = { draft, submitted, assignedOps, reassigned, closedAccepted, reopened, otherSubmitted };
  for (const evaluation of Object.values(evaluations)) ctx.add(evaluation);
  return evaluations;
}

/** The attempt IDs of the given evaluations, sorted. */
export function attemptIdsOf(...evaluations) {
  return evaluations.flatMap((e) => e.slaAttempts.map((a) => a.id)).sort();
}

/** The open attempt of a built evaluation. */
export function openAttemptOfBuilt(evaluation) {
  const open = evaluation.slaAttempts.filter((a) => a.closedAtIso === null);
  if (open.length !== 1) throw new Error(`${evaluation.id} has ${open.length} open attempts.`);
  return open[0];
}

/** Every attempt ID of the built evaluations mapped to its evaluation ID. */
export function evaluationIdByAttempt(evaluations) {
  return Object.fromEntries(Object.values(evaluations).flatMap((e) => e.slaAttempts.map((a) => [a.id, e.id])));
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Makes the governance records through the real SLA endpoints and returns
 * them, each create as `{ record, key, body, res }`.
 * @param {Record<string, object>} clients signed-in session clients by account key
 */
export async function seedGovernance(clients) {
  const admin = clients.admin;
  const director = clients.director;

  async function directSlaConfig(programCode, qasSubmissionHours) {
    const [config] = dataOf(await admin.get('/api/program-sla-configs', { query: { programCode } }), 200, `Reading the ${programCode} SLA configuration`);
    const body = {
      programCode,
      subject: 'sla_config',
      baseRevision: config.revision,
      proposedValue: {
        allowancesBusinessHours: { ...config.allowancesBusinessHours, qas_submission: qasSubmissionHours },
        alertPolicy: config.alertPolicy,
      },
      requestReason: 'Align the submission allowance with the new intake volume.',
      activationLocal: null,
    };
    const key = randomUUID();
    const res = await admin.create('slaConfigurationRequests', body, { idempotencyKey: key });
    return { record: dataOf(res, 201, `The direct ${programCode} SLA configuration change`), key, body, res, prior: config };
  }

  const havenSlaConfigRequest = await directSlaConfig('HAVEN', 10);
  const otherSlaConfigRequest = await directSlaConfig('OTHER', 12);

  const categoriesBefore = dataOf(
    await admin.get('/api/breach-categories', { query: { programCode: 'HAVEN', includeInactive: 'true' } }),
    200,
    'Reading the HAVEN breach categories',
  );
  const systemIssue = categoriesBefore.find((c) => c.label === 'System issue');
  if (!systemIssue) throw new Error('HAVEN has no "System issue" breach category.');
  const changeSetBody = {
    programCode: 'HAVEN',
    baseCategoriesRevision: havenSlaConfigRequest.prior.breachCategoriesRevision,
    operations: [{ op: 'deactivate', breachCategoryId: systemIssue.id }],
    requestReason: 'System issue delays are now recorded under Other.',
    activationLocal: null,
  };
  const changeSetKey = randomUUID();
  const changeSetRes = await admin.create('breachCategoryChangeSets', changeSetBody, { idempotencyKey: changeSetKey });
  const directChangeSet = { record: dataOf(changeSetRes, 201, 'The direct HAVEN breach category change set'), key: changeSetKey, body: changeSetBody, res: changeSetRes };

  const otherChangeSetBody = {
    programCode: 'OTHER',
    baseCategoriesRevision: otherSlaConfigRequest.prior.breachCategoriesRevision,
    operations: [{ op: 'create', label: 'Vendor delay' }],
    requestReason: 'Vendor delays need their own category from December.',
    activationLocal: '2026-12-01T09:00',
  };
  const otherChangeSetKey = randomUUID();
  const otherChangeSetRes = await admin.create('breachCategoryChangeSets', otherChangeSetBody, { idempotencyKey: otherChangeSetKey });
  const otherChangeSet = {
    record: dataOf(otherChangeSetRes, 201, 'The direct OTHER breach category change set'),
    key: otherChangeSetKey,
    body: otherChangeSetBody,
    res: otherChangeSetRes,
  };

  const [calendar] = dataOf(await director.get('/api/program-calendars', { query: { programCode: 'HAVEN' } }), 200, 'Reading the HAVEN calendar');
  const calendarBody = {
    programCode: 'HAVEN',
    subject: 'calendar',
    baseRevision: calendar.revision,
    proposedValue: {
      timezone: calendar.timezone,
      businessStartLocal: calendar.businessStartLocal,
      businessEndLocal: '17:00',
      workingDays: calendar.workingDays,
      holidays: calendar.holidays,
      holidaysCoveredThroughDate: calendar.holidaysCoveredThroughDate,
    },
    requestReason: 'Close the program one hour earlier on weekdays.',
    activationLocal: null,
  };
  const calendarKey = randomUUID();
  const calendarRes = await director.create('slaConfigurationRequests', calendarBody, { idempotencyKey: calendarKey });
  const directorCalendarRequest = { record: dataOf(calendarRes, 201, 'The director calendar proposal'), key: calendarKey, body: calendarBody, res: calendarRes };

  const draftBody = { programCode: 'HAVEN' };
  const draftKey = randomUUID();
  const draftRes = await director.create('breachCategoryChangeSets', draftBody, { idempotencyKey: draftKey });
  const directorDraft = { record: dataOf(draftRes, 201, 'The director draft change set'), key: draftKey, body: draftBody, res: draftRes };

  return { havenSlaConfigRequest, otherSlaConfigRequest, directChangeSet, otherChangeSet, directorCalendarRequest, directorDraft, systemIssue, categoriesBefore, calendarBefore: calendar };
}

/**
 * Prepares the store, starts the server and signs every account in.
 * @param {{ governance?: boolean }} [opts]
 * @returns {Promise<{ server: object, clients: Record<string, object>, accounts: object, evaluations: object, governance: object | null, close: () => Promise<void> }>}
 */
export async function startSlaServer({ governance = true } = {}) {
  const accounts = Object.values(READ_ACCOUNTS);
  const { document, built } = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts,
    build: (ctx) => ({ evaluations: buildEvaluations(ctx) }),
  });

  const server = await startSlaScanServer({ document, accounts, clockIso: SLA_READ_CLOCK_ISO });
  const clients = {};
  try {
    for (const key of SIGNED_IN_KEYS) clients[key] = await server.signInAs(key);
    const seeded = governance ? await seedGovernance(clients) : null;
    return {
      server,
      clients,
      accounts: READ_ACCOUNTS,
      evaluations: built.evaluations,
      governance: seeded,
      close: () => server.close(),
    };
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}

/** The sorted `id` values of a list response's records. */
export function idsOf(res) {
  return (res.body?.data ?? []).map((r) => r.id).sort();
}
