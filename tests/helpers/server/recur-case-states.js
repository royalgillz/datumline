// Case-state builders for the recurrence case action API tests (sub-slice 2f,
// area A4: tests/api/recurrence/case-actions.test.js,
// case-action-errors.test.js and case-action-effects.test.js), on A3's
// recurrence server (recur-test-server.js: the data component, the real IAM,
// MDATA, SLA, EVAL and RECUR components, the stub NOTIF sibling, the manual
// clock and scheduling off) and A3's store (recur-store-setup.js: the
// EVAL_MASTER master data and the organization default recurrence policy).
//
// Every recurrence case state is reached through real actions only: QAS
// creates with `submit: true`, QA Lead validations (`closeNotEscalated`),
// Administrator reopenings to QAS Rework (`adminReopen`), and recurrence case
// actions, each POSTed through a signed-in session client with an
// `Idempotency-Key` (api-client.js sends a new UUID v4 per call). No case
// record is ever built by hand (recurrence design, Starting Data).
//
// prepareCaseStore (once per test file) runs A3's prepareRecurStore and adds
// two stored users to its document: qaLead2, a second HAVEN QA Lead, and
// qaLeadOther, the QA Lead of OTHER (RECUR_ACCOUNTS). startCaseServer starts
// A3's server on it with every RECUR_ACCOUNTS account (each signed in on
// first use) and adds the evaluation steps, case reads and actions below.
//
// Time: every evaluation step and every case action first advances the
// manual clock by one second (`tick`), so each transaction has its own
// instant and an entry's `atIso` equals `clock.nowIso()` right after the
// request. Completion evidence is therefore always strictly later than a
// routing or an escalation made before it.
//
// Occurrences: each created evaluation is a distinct call (its own MRN and
// encounter minute on Thursday 2026-10-01 in New York, in increasing order,
// so later evaluations are newer occurrences), unless `duplicateOf` names an
// earlier evaluation, whose MRN and encounter minute it then reuses with a
// duplicate acknowledgement (EVAL Duplicate key), forming one occurrence.
//
// Default policy (RECUR-SEED-002): 2 occurrences give targeted_coaching,
// 3 formal_retraining, 4 escalation_corrective, and 2 or more whose newest
// occurrence is Critical give immediate_leadership. Flags (EVAL_MASTER):
// RF-03 (red_flag, medium) and CF-01 (critical_failure, critical) in HAVEN,
// RF-09 (red_flag, high) in OTHER. The identity key includes the flag code,
// so an Immediate Leadership Review case needs two occurrences of one
// Critical flag: openImmediateLeadership validates an evaluation carrying
// RF-03 and CF-01, then one carrying CF-01 (RF-03 stays a single, caseless
// occurrence).
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { EVAL_ACCOUNTS, EVAL_START_ISO } from './eval-test-server.js';
import { storedUserRecord } from './iam-test-server.js';
import { prepareRecurStore } from './recur-store-setup.js';
import { startRecurServer } from './recur-test-server.js';
import { testUlid } from './seeded-random.js';

/** The clock of every case server at start: Tuesday 2026-10-06, 10:00 in New York. */
export const CASE_START_ISO = EVAL_START_ISO;

/** The QA Lead comment sent with every validation (closeNotEscalated). */
export const VALIDATION_COMMENT = 'Validated after listening to the whole call.';

/** The reason sent with every Administrator reopening to QAS Rework. */
export const REOPEN_REASON = 'The flag evidence needs to be checked again by the QAS.';

/** Notes and reasons the state builders send (each at least 10 characters). */
export const ACTION_NOTE = 'Targeted coaching session held with the Care Navigator.';
export const EVIDENCE_NOTE = 'Corrective plan delivered and signed by the Care Navigator.';
export const RESOLVE_NOTE = 'Verified that the required action was completed.';

/** A note of exactly 9 characters (one short of the minimum). */
export const NINE_CHARS = 'Too short';

/** A note with surrounding whitespace and a CRLF line break, and its stored form. */
export const RAW_MULTILINE = '  line one\r\nline two  ';
export const STORED_MULTILINE = 'line one\nline two';

/** RECUR's `RCE-<ULID>` history entry IDs and `RC-<ULID>` case IDs. */
export const RCE_RE = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
export const RC_RE = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;

/** A well-formed case ID that no case carries. */
export const UNKNOWN_CASE_ID = 'RC-01K0000000000000000000ZZZZ';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, email, role, programCodes }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name,
    email,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

const EXTRA_ACCOUNTS = Object.freeze({
  qaLead2: extraAccount({ key: 'qaLead2', n: 131, name: 'Test Second QA Lead', email: 'qa.lead.two@test.local', role: 'qa_lead', programCodes: ['HAVEN'] }),
  qaLeadOther: extraAccount({ key: 'qaLeadOther', n: 132, name: 'Test Other Program QA Lead', email: 'qa.lead.other@test.local', role: 'qa_lead', programCodes: ['OTHER'] }),
});

/**
 * Every stored account, keyed by `key`: the EVAL accounts (admin, qas,
 * qaLead, opsPersonnel, opsLead, director in HAVEN; outsider, a QAS in
 * OTHER; multi, an Operational Lead in HAVEN and OTHER; qas2; inactive and
 * unset), plus qaLead2 (a second HAVEN QA Lead) and qaLeadOther (the QA Lead
 * of OTHER).
 */
export const RECUR_ACCOUNTS = Object.freeze({ ...EVAL_ACCOUNTS, ...EXTRA_ACCOUNTS });

/** The flag each program offers for the state builders' default occurrences. */
const DEFAULT_FLAG = Object.freeze({ HAVEN: 'RF-03', OTHER: 'RF-09' });

/** The QAS and QA Lead who create and validate evaluations per program. */
const PROGRAM_STAFF = Object.freeze({
  HAVEN: Object.freeze({ qas: 'qas', qaLead: 'qaLead' }),
  OTHER: Object.freeze({ qas: 'outsider', qaLead: 'qaLeadOther' }),
});

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

let prepared = null;

/**
 * Prepares (once per test file) A3's recurrence store with the two extra users.
 * @returns {Promise<{ document: object, fixture: object, policy: object }>} callers never change `document`
 */
export async function prepareCaseStore() {
  if (prepared) return prepared;
  prepared = await prepareRecurStore({
    edit: (document) => {
      document.users = [...document.users, ...Object.values(EXTRA_ACCOUNTS).map(storedUserRecord)];
    },
  });
  return prepared;
}

/**
 * Starts A3's recurrence server on a copy of the prepared document and adds
 * the case-state steps.
 * @param {{ clockIso?: string }} [opts]
 */
export async function startCaseServer({ clockIso = CASE_START_ISO } = {}) {
  const { document, fixture, policy } = await prepareCaseStore();
  const server = await startRecurServer({ document, fixture, policy, accounts: Object.values(RECUR_ACCOUNTS), clockIso, signIn: [] });

  const configs = new Map();
  const calls = new Map(); // evaluation ID -> { mrn, encounterLocal }
  let callNumber = 0;
  const as = server.as;
  const notify = server.notify;

  function tick(ms = 1000) {
    server.clock.advance(ms);
  }

  function careNavigatorId(key) {
    const careNavigator = fixture.careNavigators[key];
    if (!careNavigator) throw new Error(`No Care Navigator with key ${key} in the fixture.`);
    return careNavigator.id;
  }

  async function draftConfig(client, programCode) {
    if (!configs.has(programCode)) {
      configs.set(programCode, dataOf(await client.query('programs', 'draftConfig', { programCode }), 200, `Draft configuration of ${programCode}`));
    }
    return configs.get(programCode);
  }

  function nextCall() {
    callNumber += 1;
    const hour = 9 + Math.floor(callNumber / 60);
    const minute = callNumber % 60;
    return {
      mrn: `TEST-${String(810000 + callNumber)}`,
      encounterLocal: `2026-10-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    };
  }

  const handle = {
    ...server,
    accounts: RECUR_ACCOUNTS,
    tick,
    careNavigatorId,

    // ---- Store reads (committed snapshot) ----

    /** The stored evaluation record. */
    evaluation(id) {
      return server.repo.get('evaluations', id) ?? undefined;
    },
    /** The stored recurrence case record, or undefined. */
    stored(caseId) {
      return server.repo.get('recurrenceCases', caseId) ?? undefined;
    },
    /** Every stored recurrence case. */
    cases() {
      return server.repo.list('recurrenceCases', {});
    },
    /** `<programCode>|<careNavigatorId>|<flagCode>` for a fixture Care Navigator. */
    identityKey(careNavigator, flagCode, programCode = 'HAVEN') {
      return `${programCode}|${careNavigatorId(careNavigator)}|${flagCode}`;
    },
    /** The stored case of an identity key, or undefined. */
    caseFor(careNavigator, flagCode, programCode = 'HAVEN') {
      const key = handle.identityKey(careNavigator, flagCode, programCode);
      return server.repo.list('recurrenceCases', {}).find((c) => c.identityKey === key);
    },
    /** The organization default recurrence policy record. */
    defaultPolicy() {
      return server.repo.list('recurrencePolicies', {}).find((p) => p.programCode === null);
    },
    /** Every audit event of the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The audit event with the given ID, or undefined. */
    auditEventById(id) {
      return server.repo.list('auditEvents', {}).find((event) => event.id === id);
    },
    /** The audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },

    // ---- Notification requests (stub NOTIF) ----

    /** A mark for notifyCallsSince: the number of notify calls so far. */
    notifyMark() {
      return notify.calls.length;
    },
    /** The notify calls (one per transaction) made after a mark. */
    notifyCallsSince(mark) {
      return notify.calls.slice(mark);
    },
    /** The requests sent after a mark that name the case (`entity.entityId`). */
    caseRequestsSince(mark, caseId) {
      return notify.calls
        .slice(mark)
        .flatMap((call) => call.requests)
        .filter((request) => request?.entity?.entityType === 'recurrence_case' && request.entity.entityId === caseId);
    },

    // ---- Evaluation steps ----

    /**
     * Creates and submits an evaluation as the program's QAS; resolves to its ID.
     * @param {{ careNavigator?: string, flags?: string[], programCode?: string, duplicateOf?: string, encounterLocal?: string }} [opts]
     *   encounterLocal overrides the next call's local encounter time
     */
    async submitEvaluation({ careNavigator = 'avery', flags, programCode = 'HAVEN', duplicateOf, encounterLocal } = {}) {
      tick();
      const flagCodes = flags ?? [DEFAULT_FLAG[programCode]];
      const client = await as(PROGRAM_STAFF[programCode].qas);
      const config = await draftConfig(client, programCode);
      const call = duplicateOf ? calls.get(duplicateOf) : { ...nextCall(), ...(encounterLocal ? { encounterLocal } : {}) };
      if (!call) throw new Error(`No call recorded for ${duplicateOf}.`);
      const content = {
        careNavigatorId: careNavigatorId(careNavigator),
        mrn: call.mrn,
        encounterTypeId: config.encounterTypes[0].encounterTypeId,
        encounterLocal: call.encounterLocal,
        results: Object.fromEntries(config.rubrics.map((r) => [r.code, { rating: 5 }])),
        flags: Object.fromEntries(
          flagCodes.map((code) => [code, { evidenceTimestamp: '02:15', comment: `The recording shows ${code} at 02:15.` }]),
        ),
        overallComment: 'A clear call with one flagged behavior.',
      };
      const body = { programCode, submit: true, configRevision: config.configRevision, content };
      if (duplicateOf) {
        body.duplicateAcknowledgement = { matchedEvaluationIds: [duplicateOf], reason: 'A second audit of the same call for calibration.' };
      }
      const created = dataOf(await client.create('evaluations', body), 201, `Submitting an evaluation of ${careNavigator} with ${flagCodes.join(', ')}`);
      calls.set(created.id, call);
      return created.id;
    },

    /** Validates a submitted evaluation (closeNotEscalated as the program's QA Lead). */
    async validate(evaluationId) {
      tick();
      const record = handle.evaluation(evaluationId);
      const client = await as(PROGRAM_STAFF[record.programCode].qaLead);
      dataOf(
        await client.action('evaluations', evaluationId, 'closeNotEscalated', { baseVersion: record.version, comment: VALIDATION_COMMENT }),
        200,
        `Validating ${evaluationId}`,
      );
      return evaluationId;
    },

    /** Submits and validates one evaluation (one counted occurrence); resolves to its ID. */
    async countedEvaluation(opts = {}) {
      return handle.validate(await handle.submitEvaluation(opts));
    },

    /** Reopens a closed evaluation to QAS Rework as the Administrator (removes it from counts). */
    async reopenToRework(evaluationId) {
      tick();
      const record = handle.evaluation(evaluationId);
      const client = await as('admin');
      dataOf(
        await client.action('evaluations', evaluationId, 'adminReopen', { baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON }),
        200,
        `Reopening ${evaluationId} to QAS Rework`,
      );
      return evaluationId;
    },

    // ---- Recurrence case requests ----

    /** GET /api/recurrence-cases/:id as an account. */
    async readCase(key, caseId) {
      return (await as(key)).get(`/api/recurrence-cases/${encodeURIComponent(caseId)}`);
    },

    /**
     * POST /api/recurrence-cases/:id/actions/<name> as an account, after one
     * clock tick. The body is `{ baseVersion, ...fields }`, baseVersion the
     * stored version unless given.
     * @param {string} key account key
     * @param {string} caseId
     * @param {'logAction' | 'route' | 'resolve' | 'confirmLowerTier' | string} name
     * @param {object} [fields]
     * @param {{ baseVersion?: number, idempotencyKey?: string | null, headers?: object }} [opts]
     */
    async caseAction(key, caseId, name, fields = {}, { baseVersion, idempotencyKey, headers } = {}) {
      tick();
      const client = await as(key);
      const version = baseVersion ?? handle.stored(caseId)?.version ?? 1;
      const options = {};
      if (idempotencyKey !== undefined) options.idempotencyKey = idempotencyKey;
      if (headers !== undefined) options.headers = headers;
      return client.action('recurrenceCases', caseId, name, { baseVersion: version, ...fields }, options);
    },

    /** caseAction that must answer 200; resolves to the stored case after it. */
    async mustAct(key, caseId, name, fields = {}) {
      const res = await handle.caseAction(key, caseId, name, fields);
      if (res.status !== 200) throw new Error(`${name} on ${caseId} as ${key} answered ${res.status}: ${res.text}`);
      return handle.stored(caseId);
    },
  };
  return handle;
}

// ---- Case-state builders ----
//
// Each builder takes a startCaseServer handle and resolves to
// `{ caseId, careNavigator, flagCode, programCode, evaluationIds }` after
// checking that the stored case is in the promised state (a failed check is
// a setup error, not a test assertion).

function expectState(server, caseId, expected, what) {
  const record = server.stored(caseId);
  if (!record) throw new Error(`${what}: no case ${caseId}.`);
  for (const [key, value] of Object.entries(expected)) {
    if (record[key] !== value) {
      throw new Error(`${what}: expected ${key} ${JSON.stringify(value)}, found ${JSON.stringify(record[key])} on ${caseId}.`);
    }
  }
  return record;
}

async function openWithCount(server, count, { careNavigator = 'avery', flagCode, programCode = 'HAVEN' } = {}) {
  const flag = flagCode ?? DEFAULT_FLAG[programCode];
  const evaluationIds = [];
  for (let i = 0; i < count; i += 1) {
    evaluationIds.push(await server.countedEvaluation({ careNavigator, flags: [flag], programCode }));
  }
  const record = server.caseFor(careNavigator, flag, programCode);
  if (!record) throw new Error(`No case for ${careNavigator} ${flag} in ${programCode} after ${count} counted evaluations.`);
  return { caseId: record.id, careNavigator, flagCode: flag, programCode, evaluationIds };
}

/** An `open` targeted_coaching case: two counted RF-03 occurrences. */
export async function openTargetedCoaching(server, opts = {}) {
  const state = await openWithCount(server, 2, opts);
  expectState(server, state.caseId, { status: 'open', count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' }, 'openTargetedCoaching');
  return state;
}

/** An `open` formal_retraining case: three counted RF-03 occurrences. */
export async function openFormalRetraining(server, opts = {}) {
  const state = await openWithCount(server, 3, opts);
  expectState(server, state.caseId, { status: 'open', count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining' }, 'openFormalRetraining');
  return state;
}

/** An `open` escalation_corrective case: four counted RF-03 occurrences. */
export async function openEscalationCorrective(server, opts = {}) {
  const state = await openWithCount(server, 4, opts);
  expectState(server, state.caseId, { status: 'open', count: 4, requiredActionKey: 'escalation_corrective', computedActionKey: 'escalation_corrective' }, 'openEscalationCorrective');
  return state;
}

/**
 * An `open` immediate_leadership case: a counted evaluation carrying RF-03
 * and CF-01, then a counted evaluation carrying CF-01 (the CF-01 group's
 * newest occurrence is Critical at count 2).
 */
export async function openImmediateLeadership(server, { careNavigator = 'avery' } = {}) {
  const evaluationIds = [];
  evaluationIds.push(await server.countedEvaluation({ careNavigator, flags: ['RF-03', 'CF-01'] }));
  evaluationIds.push(await server.countedEvaluation({ careNavigator, flags: ['CF-01'] }));
  const record = server.caseFor(careNavigator, 'CF-01');
  if (!record) throw new Error('openImmediateLeadership: no CF-01 case.');
  expectState(server, record.id, { status: 'open', count: 2, severity: 'critical', requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership' }, 'openImmediateLeadership');
  return { caseId: record.id, careNavigator, flagCode: 'CF-01', programCode: 'HAVEN', evaluationIds };
}

/** Logs a QA Lead action (ACTION_NOTE) on an open case: the case is then `action_logged`. */
export async function logQaLeadAction(server, state, note = ACTION_NOTE) {
  await server.mustAct('qaLead', state.caseId, 'logAction', { note });
  expectState(server, state.caseId, { status: 'action_logged' }, 'logQaLeadAction');
  return state;
}

/** Routes an `action_logged` case on a routing tier as the QA Lead (no note). */
export async function routeCase(server, state) {
  await server.mustAct('qaLead', state.caseId, 'route', {});
  expectState(server, state.caseId, { status: 'routed' }, 'routeCase');
  return state;
}

/** Logs completion evidence (EVIDENCE_NOTE) as the Operational Lead on a routed case. */
export async function logEvidence(server, state, note = EVIDENCE_NOTE) {
  await server.mustAct('opsLead', state.caseId, 'logAction', { note });
  expectState(server, state.caseId, { status: 'routed' }, 'logEvidence');
  return state;
}

/**
 * A `routed` case: opened at `tier` ('formal_retraining' by default,
 * 'escalation_corrective' or 'immediate_leadership'), action logged, routed,
 * and with completion evidence when `evidence` is true.
 */
export async function routedCase(server, { tier = 'formal_retraining', evidence = false, ...opts } = {}) {
  const open = {
    formal_retraining: openFormalRetraining,
    escalation_corrective: openEscalationCorrective,
    immediate_leadership: openImmediateLeadership,
  }[tier];
  if (!open) throw new Error(`routedCase: no builder for tier ${tier}.`);
  const state = await open(server, opts);
  await logQaLeadAction(server, state);
  await routeCase(server, state);
  if (evidence) await logEvidence(server, state);
  return state;
}

/**
 * A `resolved` case: targeted_coaching logged and resolved by default, or,
 * with `routed: true`, formal_retraining logged, routed, evidenced and resolved.
 */
export async function resolvedCase(server, { routed = false, ...opts } = {}) {
  const state = routed ? await routedCase(server, { evidence: true, ...opts }) : await logQaLeadAction(server, await openTargetedCoaching(server, opts));
  await server.mustAct('qaLead', state.caseId, 'resolve', { note: RESOLVE_NOTE });
  expectState(server, state.caseId, { status: 'resolved' }, 'resolvedCase');
  return state;
}

/**
 * Removes one occurrence from a case by reopening one of its evaluations to
 * QAS Rework (index into `state.evaluationIds`, the oldest by default).
 */
export async function removeOccurrence(server, state, index = 0) {
  await server.reopenToRework(state.evaluationIds[index]);
  return state;
}

/** Adds one more counted occurrence to the case's group. */
export async function addOccurrence(server, state) {
  const id = await server.countedEvaluation({ careNavigator: state.careNavigator, flags: [state.flagCode], programCode: state.programCode });
  state.evaluationIds.push(id);
  return id;
}

/**
 * A held `open` case: three counted occurrences (formal_retraining), then one
 * reopened to QAS Rework, so `count` is 2, `computedActionKey`
 * targeted_coaching and `requiredActionKey` still formal_retraining.
 */
export async function heldCase(server, opts = {}) {
  const state = await openFormalRetraining(server, opts);
  await removeOccurrence(server, state, 0);
  expectState(server, state.caseId, { status: 'open', count: 2, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' }, 'heldCase');
  return state;
}

/** An `adjusted_below_threshold` case: targeted_coaching, then one occurrence reopened to QAS Rework. */
export async function adjustedCase(server, opts = {}) {
  const state = await openTargetedCoaching(server, opts);
  await removeOccurrence(server, state, 0);
  expectState(server, state.caseId, { status: 'adjusted_below_threshold', count: 1 }, 'adjustedCase');
  return state;
}

/** An `open` targeted_coaching case in OTHER: two counted RF-09 occurrences for Emery Other. */
export async function otherProgramCase(server) {
  const state = await openWithCount(server, 2, { careNavigator: 'emery', flagCode: 'RF-09', programCode: 'OTHER' });
  expectState(server, state.caseId, { status: 'open', programCode: 'OTHER', requiredActionKey: 'targeted_coaching' }, 'otherProgramCase');
  return state;
}

/** The latest tierChanges entry with the given direction, or undefined. */
export function latestTierChange(record, direction) {
  return [...record.tierChanges].reverse().find((entry) => entry.direction === direction);
}

/**
 * The before and after snapshots of a recurrence case audit event's details
 * (`details.before` and `details.after`, each holding `count`,
 * `requiredActionKey`, `computedActionKey` and `status`).
 */
export function auditSides(event) {
  const { before, after } = event?.details ?? {};
  if (!before || !after) throw new Error(`Audit event ${event?.id} has no details.before and details.after: ${JSON.stringify(event?.details)}`);
  return { before, after };
}
