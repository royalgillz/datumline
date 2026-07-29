// A store of recurrence cases in every status, built through the real
// evaluation and recurrence case actions, for the recurrence read API tests
// of sub-slice 2f, area A5 (tests/api/recurrence/case-reads.test.js,
// allowed-actions.test.js, context-strip-read.test.js and policy-reads.test.js).
//
// prepareRecurReadsStore starts from prepareRecurStore (recur-store-setup.js:
// EVAL_MASTER's master data, the organization default policy with
// thresholds 2, 3 and 4 and the Critical override at 2, no lookback) and adds
// two accounts the API of slice 2 cannot create: `qaLeadOther`, a QA Lead in
// OTHER, and `directorOther`, a Program Director in OTHER. It then runs
// SCENARIO on a startRecurServer server (the real EVAL and RECUR components,
// so every case is opened by inline reconciliation and moved only by the
// recurrence case actions), checks that every case reached the state listed
// below, and returns the committed store document with the case IDs.
//
// Every counted evaluation is created with `submit: true` by the program's
// QAS (`qas` in HAVEN, `outsider` in OTHER) under the program's current
// `configRevision`, with exactly one flag, a unique fictional MRN and a
// unique encounter date in September 2026, and is then validated by the
// program's QA Lead (`qaLead` in HAVEN, `qaLeadOther` in OTHER) with
// `closeNotEscalated` and a comment. The manual clock moves one second
// before every action, so each history entry has its own instant and
// completion evidence is dated after the routing it answers.
//
// Cases, in the order they open (the stored order of `recurrenceCases`), with
// the state each reaches under the default policy (recurrence design,
// requiredActionFor; Case Lifecycle):
//   A1 HAVEN avery   RF-03 (medium)   2 occurrences  open, targeted_coaching, never routed
//   A2 HAVEN avery   RF-02 (high)     3 occurrences  routed, formal_retraining, no completion evidence
//   A3 HAVEN avery   CF-01 (critical) 2 occurrences  resolved after routing and evidence, immediate_leadership
//   J1 HAVEN jordanA RF-03            2 occurrences  action_logged, targeted_coaching, never routed
//   J2 HAVEN jordanA RF-02            2 occurrences  resolved without routing, targeted_coaching
//   J3 HAVEN jordanA CF-01            3 occurrences  routed, evidenced and resolved in episode 1, then
//                                                    reopened by a third occurrence: open, episode 2,
//                                                    immediate_leadership
//   B1 HAVEN blake   RF-03            2 occurrences  open, targeted_coaching, never routed
//   H  HAVEN blake   RF-02            3 then 2       routed at formal_retraining, then a QA Lead Care
//                                                    Navigator correction moves its newest evaluation
//                                                    to jordanB: count 2, computed targeted_coaching,
//                                                    required formal_retraining held, still routed
//   R  HAVEN jordanB CF-01            2 occurrences  action_logged, immediate_leadership, never routed
//   V  HAVEN jordanB RF-03            3 occurrences  routed, formal_retraining, completion evidence
//                                                    logged after the routing
//   E1 OTHER emery   RF-09 (high)     3 occurrences  routed, formal_retraining, no completion evidence
//
// The corrected evaluation leaves jordanB one RF-02 occurrence, below the
// first threshold, so no case exists for that key. Blake Both is a Care
// Navigator of HAVEN and OTHER whose cases all belong to HAVEN.
//
// Test data only: every name, email, MRN and note below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { EVAL_ACCOUNTS } from './eval-test-server.js';
import { fullContent, rated } from './eval-scenarios.js';
import { storedUserRecord } from './iam-test-server.js';
import { prepareRecurStore } from './recur-store-setup.js';
import { identityKey, startRecurServer } from './recur-test-server.js';
import { testUlid } from './seeded-random.js';

/** Clock of every read server started on the prepared document: two hours after the scenario began. */
export const READS_ISO = '2026-10-06T16:00:00.000Z';

const EXTRA_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount({ key, n, name, email, role, programCodes }) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, EXTRA_MS)}`,
    name,
    email,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

/**
 * EVAL_ACCOUNTS (admin, qas, qaLead, opsPersonnel, opsLead and director in
 * HAVEN; outsider, a QAS in OTHER; multi, an Operational Lead in HAVEN and
 * OTHER; qas2) plus qaLeadOther and directorOther in OTHER.
 */
export const RECUR_READ_ACCOUNTS = Object.freeze({
  ...EVAL_ACCOUNTS,
  qaLeadOther: extraAccount({
    key: 'qaLeadOther',
    n: 951,
    name: 'Test Other Program QA Lead',
    email: 'qa.lead.other@test.local',
    role: 'qa_lead',
    programCodes: ['OTHER'],
  }),
  directorOther: extraAccount({
    key: 'directorOther',
    n: 952,
    name: 'Test Other Program Director',
    email: 'director.other@test.local',
    role: 'program_director',
    programCodes: ['OTHER'],
  }),
});

/** The case keys in the order the cases open, which is their stored order. */
export const CASE_ORDER = Object.freeze(['A1', 'A2', 'A3', 'J1', 'J2', 'J3', 'B1', 'H', 'R', 'V', 'E1']);

/** Where each case belongs: program, Care Navigator key (EVAL_MASTER) and flag code. */
export const CASE_KEYS = Object.freeze({
  A1: Object.freeze({ programCode: 'HAVEN', cn: 'avery', flagCode: 'RF-03' }),
  A2: Object.freeze({ programCode: 'HAVEN', cn: 'avery', flagCode: 'RF-02' }),
  A3: Object.freeze({ programCode: 'HAVEN', cn: 'avery', flagCode: 'CF-01' }),
  J1: Object.freeze({ programCode: 'HAVEN', cn: 'jordanA', flagCode: 'RF-03' }),
  J2: Object.freeze({ programCode: 'HAVEN', cn: 'jordanA', flagCode: 'RF-02' }),
  J3: Object.freeze({ programCode: 'HAVEN', cn: 'jordanA', flagCode: 'CF-01' }),
  B1: Object.freeze({ programCode: 'HAVEN', cn: 'blake', flagCode: 'RF-03' }),
  H: Object.freeze({ programCode: 'HAVEN', cn: 'blake', flagCode: 'RF-02' }),
  R: Object.freeze({ programCode: 'HAVEN', cn: 'jordanB', flagCode: 'CF-01' }),
  V: Object.freeze({ programCode: 'HAVEN', cn: 'jordanB', flagCode: 'RF-03' }),
  E1: Object.freeze({ programCode: 'OTHER', cn: 'emery', flagCode: 'RF-09' }),
});

/** The state every case reaches (checked before the document is returned). */
export const EXPECTED_STATES = Object.freeze({
  A1: Object.freeze({ status: 'open', episode: 1, count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', routings: 0 }),
  A2: Object.freeze({ status: 'routed', episode: 1, count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', routings: 1 }),
  A3: Object.freeze({ status: 'resolved', episode: 1, count: 2, requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership', routings: 1 }),
  J1: Object.freeze({ status: 'action_logged', episode: 1, count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', routings: 0 }),
  J2: Object.freeze({ status: 'resolved', episode: 1, count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', routings: 0 }),
  J3: Object.freeze({ status: 'open', episode: 2, count: 3, requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership', routings: 1 }),
  B1: Object.freeze({ status: 'open', episode: 1, count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', routings: 0 }),
  H: Object.freeze({ status: 'routed', episode: 1, count: 2, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching', routings: 1 }),
  R: Object.freeze({ status: 'action_logged', episode: 1, count: 2, requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership', routings: 0 }),
  V: Object.freeze({ status: 'routed', episode: 1, count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', routings: 1 }),
  E1: Object.freeze({ status: 'routed', episode: 1, count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', routings: 1 }),
});

/** Notes used by the scenario's case actions (fictional, at least 10 characters). */
export const SCENARIO_NOTES = Object.freeze({
  action: 'Coaching session held on the flagged behavior.',
  route: 'Pattern needs Operations leadership attention.',
  evidence: 'Retraining completed and signed off by Operations.',
  resolve: 'Required action verified as complete.',
  correction: 'The call was handled by Jordan Lee (E-406).',
  close: 'Flag confirmed after listening to the recording.',
});

const FLAG_COMMENTS = Object.freeze({
  'CF-01': 'Account details were shared before verification.',
  'RF-02': 'The referral went to the wrong service line.',
  'RF-03': 'The promised callback was not scheduled.',
  'RF-09': 'The intake checklist step was skipped.',
});

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Runs SCENARIO on a running startRecurServer handle.
 * @returns {Promise<{ ids: Record<string, string>, evaluations: Record<string, string[]> }>}
 *   ids: case key to case ID; evaluations: case key to the IDs of the
 *   evaluations created for it, in creation order
 */
async function runScenario(server, fixture) {
  const configRevisions = {};
  const evaluations = Object.fromEntries(CASE_ORDER.map((key) => [key, []]));
  let n = 0;

  function tick() {
    server.advance(1000);
  }

  async function configRevision(programCode, qasKey) {
    if (!configRevisions[programCode]) {
      const client = await server.as(qasKey);
      const config = dataOf(await client.query('programs', 'draftConfig', { programCode }), 200, `Draft configuration of ${programCode}`);
      configRevisions[programCode] = config.configRevision;
    }
    return configRevisions[programCode];
  }

  function contentFor(programCode, careNavigatorId, flagCode) {
    n += 1;
    const mrn = `TEST-MRN-9${String(n).padStart(5, '0')}`;
    const encounterLocal = `2026-09-${String(n).padStart(2, '0')}T10:15`;
    const flags = { [flagCode]: { evidenceTimestamp: '02:10', comment: FLAG_COMMENTS[flagCode] } };
    if (programCode === 'HAVEN') return fullContent(fixture, { careNavigatorId, mrn, encounterLocal, flags });
    return {
      careNavigatorId,
      mrn,
      encounterTypeId: fixture.encounterTypes.otherIntake.id,
      encounterLocal,
      sourceReference: 'REC-TEST-2026-0099',
      overallComment: 'Intake call with one missed checklist step.',
      results: { L4: rated(5, 'Benefits explained accurately and completely.') },
      flags,
    };
  }

  /** Creates, submits and validates one evaluation carrying the case's flag. */
  async function countedEvaluation(caseKey) {
    const { programCode, cn, flagCode } = CASE_KEYS[caseKey];
    const qasKey = programCode === 'HAVEN' ? 'qas' : 'outsider';
    const leadKey = programCode === 'HAVEN' ? 'qaLead' : 'qaLeadOther';
    const revision = await configRevision(programCode, qasKey);
    const content = contentFor(programCode, fixture.careNavigators[cn].id, flagCode);
    tick();
    const qas = await server.as(qasKey);
    const created = dataOf(
      await qas.create('evaluations', { programCode, submit: true, configRevision: revision, content }),
      201,
      `Submitting an evaluation for case ${caseKey}`,
    );
    tick();
    const lead = await server.as(leadKey);
    dataOf(
      await lead.action('evaluations', created.id, 'closeNotEscalated', { baseVersion: created.version, comment: SCENARIO_NOTES.close }),
      200,
      `Validating ${created.id} for case ${caseKey}`,
    );
    evaluations[caseKey].push(created.id);
    return created.id;
  }

  function caseIdOf(caseKey) {
    const { programCode, cn, flagCode } = CASE_KEYS[caseKey];
    const found = server.casesFor(identityKey(fixture.careNavigators[cn].id, flagCode, programCode));
    if (found.length !== 1) throw new Error(`Expected one recurrence case for ${caseKey}, found ${found.length}.`);
    return found[0].id;
  }

  async function caseAction(key, caseKey, name, inputs) {
    tick();
    const id = caseIdOf(caseKey);
    dataOf(await server.caseAction(key, id, name, inputs), 200, `${name} by ${key} on case ${caseKey}`);
  }

  async function occurrences(caseKey, count) {
    for (let i = 0; i < count; i += 1) await countedEvaluation(caseKey);
  }

  const logAction = (key, caseKey, note = SCENARIO_NOTES.action) => caseAction(key, caseKey, 'logAction', { note });
  const route = (caseKey, key = 'qaLead') => caseAction(key, caseKey, 'route', { note: SCENARIO_NOTES.route });
  const resolve = (caseKey) => caseAction('qaLead', caseKey, 'resolve', { note: SCENARIO_NOTES.resolve });

  // A1: open.
  await occurrences('A1', 2);
  // A2: routed without evidence.
  await occurrences('A2', 3);
  await logAction('qaLead', 'A2');
  await route('A2');
  // A3: routed, evidenced, resolved.
  await occurrences('A3', 2);
  await logAction('qaLead', 'A3');
  await route('A3');
  await logAction('opsLead', 'A3', SCENARIO_NOTES.evidence);
  await resolve('A3');
  // J1: action logged.
  await occurrences('J1', 2);
  await logAction('qaLead', 'J1');
  // J2: resolved on a non-routing tier.
  await occurrences('J2', 2);
  await logAction('qaLead', 'J2');
  await resolve('J2');
  // J3: routed, evidenced, resolved, then reopened by a third occurrence.
  await occurrences('J3', 2);
  await logAction('qaLead', 'J3');
  await route('J3');
  await logAction('opsLead', 'J3', SCENARIO_NOTES.evidence);
  await resolve('J3');
  await occurrences('J3', 1);
  // B1: open.
  await occurrences('B1', 2);
  // H: routed, then held after a Care Navigator correction.
  await occurrences('H', 3);
  await logAction('qaLead', 'H');
  await route('H');
  tick();
  const moved = evaluations.H[evaluations.H.length - 1];
  dataOf(
    await server.act('qaLead', moved, 'correctCareNavigator', {
      careNavigatorId: fixture.careNavigators.jordanB.id,
      reason: SCENARIO_NOTES.correction,
    }),
    200,
    `Correcting the Care Navigator of ${moved}`,
  );
  // R: action logged on a routing tier.
  await occurrences('R', 2);
  await logAction('qaLead', 'R');
  // V: routed with completion evidence.
  await occurrences('V', 3);
  await logAction('qaLead', 'V');
  await route('V');
  await logAction('opsLead', 'V', SCENARIO_NOTES.evidence);
  // E1: routed in OTHER.
  await occurrences('E1', 3);
  await logAction('qaLeadOther', 'E1');
  await route('E1', 'qaLeadOther');

  const ids = Object.fromEntries(CASE_ORDER.map((key) => [key, caseIdOf(key)]));
  return { ids, evaluations };
}

function checkStates(server, ids) {
  const problems = [];
  for (const key of CASE_ORDER) {
    const record = server.caseById(ids[key]);
    const expected = EXPECTED_STATES[key];
    const actual = {
      status: record.status,
      episode: record.episode,
      count: record.count,
      requiredActionKey: record.requiredActionKey,
      computedActionKey: record.computedActionKey,
      routings: record.routings.length,
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) problems.push(`${key}: ${JSON.stringify(actual)}`);
  }
  const order = server.cases().map((c) => c.id);
  const expectedOrder = CASE_ORDER.map((key) => ids[key]);
  if (JSON.stringify(order) !== JSON.stringify(expectedOrder)) problems.push(`stored order ${JSON.stringify(order)}`);
  if (problems.length > 0) throw new Error(`The recurrence read scenario did not reach its declared states: ${problems.join('; ')}`);
}

let prepared = null;

/**
 * Prepares (once per test file) the store document described above.
 * @returns {Promise<{ document: object, fixture: object, policy: object, cases: Record<string, string>, evaluations: Record<string, string[]>, accounts: object[] }>}
 *   cases: case key to case ID; callers never change `document`
 *   (startRecurReadsServer copies it)
 */
export async function prepareRecurReadsStore() {
  if (prepared) return prepared;
  const accounts = Object.values(RECUR_READ_ACCOUNTS);
  const base = await prepareRecurStore({
    edit: (document) => {
      document.users.push(storedUserRecord(RECUR_READ_ACCOUNTS.qaLeadOther), storedUserRecord(RECUR_READ_ACCOUNTS.directorOther));
    },
  });
  const server = await startRecurServer({ document: base.document, fixture: base.fixture, policy: base.policy, accounts, signIn: [] });
  let result;
  try {
    result = await runScenario(server, base.fixture);
    checkStates(server, result.ids);
    const document = await server.readDocument();
    prepared = { document, fixture: base.fixture, policy: base.policy, cases: result.ids, evaluations: result.evaluations, accounts };
  } finally {
    await server.close();
  }
  return prepared;
}

/**
 * Starts a read server on a copy of the prepared document (or of `document`),
 * after an optional `edit(document)`, at READS_ISO unless a clock is given.
 * Nobody is signed in at start; `server.as(key)` signs in on first use.
 * @param {{ document?: object, edit?: (document: object) => void, clockIso?: string, extraComponents?: object[] }} [opts]
 */
export async function startRecurReadsServer({ document, edit, clockIso = READS_ISO, extraComponents = [] } = {}) {
  const store = await prepareRecurReadsStore();
  const copy = structuredClone(document ?? store.document);
  if (edit) edit(copy);
  return startRecurServer({
    document: copy,
    fixture: store.fixture,
    policy: store.policy,
    accounts: store.accounts,
    clockIso,
    signIn: [],
    extraComponents,
  });
}

/**
 * Store edit: sets a Care Navigator's `programCodes` as an Administrator
 * change at `atIso` would leave the record (version + 1, update stamps).
 */
export function setCareNavigatorPrograms(document, careNavigatorId, programCodes, { atIso = '2026-10-06T15:00:00.000Z' } = {}) {
  const record = (document.careNavigators ?? []).find((r) => r.id === careNavigatorId);
  if (!record) throw new Error(`No Care Navigator ${careNavigatorId} in the store document.`);
  record.programCodes = [...programCodes];
  record.version += 1;
  record.updatedAtIso = atIso;
  record.updatedByUserId = RECUR_READ_ACCOUNTS.admin.id;
  return record;
}

/**
 * A program recurrence policy record (one revision) as the store would hold
 * it, for the policy read tests. IDs use the registered RCP and RCR prefixes
 * with fixed test ULIDs.
 * @param {{ n: number, programCode: string, thresholds: object, lookbackDays: number | null, reason: string, atIso?: string }} opts
 */
export function programPolicyRecord({ n, programCode, thresholds, lookbackDays, reason, atIso = '2026-10-06T15:00:00.000Z' }) {
  const ms = Date.parse(atIso);
  const adminId = RECUR_READ_ACCOUNTS.admin.id;
  return {
    id: `RCP-${testUlid(n, ms)}`,
    version: 1,
    createdAtIso: atIso,
    createdByUserId: adminId,
    updatedAtIso: atIso,
    updatedByUserId: adminId,
    programCode,
    revisions: [
      {
        id: `RCR-${testUlid(n + 1, ms)}`,
        revisionNumber: 1,
        thresholds: { ...thresholds },
        criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
        lookbackDays,
        reason,
        createdAtIso: atIso,
        createdByUserId: adminId,
      },
    ],
  };
}
