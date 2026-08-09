// Fresh recurrence cases for the slice-8 browser scenarios against the seeded
// store on port 5174 (build slice 8, sub-slice 8, area A9; decision G197 in
// docs/research/slice8/decisions-8.md). Case actions consume case states and
// the seeded cases (Care Navigators 0 to 7) feed earlier specs, so the slice-8
// scenarios open their own cases through the API.
//
//   freeCasePair(request, { flagCode, nth })
//       a Care Navigator and flag pair of the caller's first program with no
//       recurrence case, read through GET /api/recurrence-cases?careNavigatorId=
//       &flagCode= as the QA Lead whose cookies `request` carries. Care
//       Navigators are tried newest first among the active ones of the
//       program's draft configuration (read by the seeded QAS through its own
//       API context, the draft configuration being a QAS and Administrator
//       read), so at the frozen anchor the seed's
//       Care Navigator 8 comes first (Care Navigator 9 is deactivated by the
//       seed and offers no new evaluation). `flagCode` names the flag; without
//       it the first offered flag with no case is taken. Scenarios that run
//       at the same time name distinct flag codes, so two workers never build
//       on the same pair. The seed offers three flags (RF-04, RF-07, CF-03), so a
//       fourth scenario running at the same time names a flag another one
//       uses and `nth` 1: it takes the second free Care Navigator for that
//       flag, never the one the other scenario takes (the seed's Care
//       Navigators 7 and 6 carry no CF-03 occurrence). Resolves to
//       `{ careNavigatorId, careNavigatorName, flagCode, programCode }`.
//   openCaseWith(request, { careNavigator, flagCode, count })
//       creates `count` submitted evaluations of `careNavigator` (an ID or a
//       name) carrying `flagCode`, as the seeded QAS signed in through its own
//       API context, and closes each through the QA Lead close action
//       (`closeNotEscalated`, with a comment, which a High or Critical review
//       needs) as the QA Lead of `request`, which validates it,
//       so EVAL's inline reconciliation opens the case. Asserts that the case
//       exists with exactly `count` occurrences (a pair with earlier counted
//       occurrences fails loudly). Resolves to the case as the QA Lead reads
//       it (with `allowedActions`), plus `careNavigatorName` and
//       `evaluationIds` in creation order.
//   heldCaseWith(request, pair, { routed })
//       opens a Formal Retraining case of `pair` (three medium occurrences);
//       with `routed` the QA Lead of `request` logs an action and routes it
//       through the case action API; then the seeded Administrator, signed in
//       through its own API context, reopens the first occurrence's
//       evaluation to QAS Rework (`adminReopen`), so the count drops to two:
//       the required action holds at Formal Retraining while the count
//       supports Targeted Coaching. Resolves to the case as the QA Lead reads
//       it, plus `careNavigatorName` and `evaluationIds`.
//
// `request` is a signed-in QA Lead's APIRequestContext (a page's
// `page.request` from tests/e2e/helpers/sessions.js signInAs). The QAS and the
// Administrator act through API contexts the helper signs in and disposes, so
// a browser session open in the test is never signed out. Every write sends
// the Origin header, an Idempotency-Key and `X-Groundline-Expected-User` with
// the caller's own user ID, as the client does.
//
// The evaluations are built here rather than through review-fixtures.js
// createSubmittedEvaluation because that helper always takes the first flag
// of a severity, and the slice-8 scenarios need more than one medium flag on
// one Care Navigator. The request shape is the same.
//
// Final location: tests/e2e/helpers/recurrence-fixtures.js.
//
// Test data only: every MRN, note and reason here is synthetic.
import crypto from 'node:crypto';

import { expect, request as playwrightRequest } from '@playwright/test';

import { ROLE_ACCOUNTS } from './sessions.js';

const BASE_URL = 'http://localhost:5174';
const ENCOUNTER_DAY = '2026-10-07';
const OVERALL_COMMENT = 'A clear call with a gap the recurrence scenario counts.';
const FLAG_COMMENT = 'Raised for the recurrence scenario; the same gap as the earlier calls.';
const CASE_NOTE = 'Discussed the repeated gap with the navigator and set a follow-up check.';
const ROUTE_NOTE = 'The pattern meets the routing tier; leadership to arrange retraining.';
// A High or Critical review closes only with a comment (SLA-CLOCK-012), so every close sends one.
const CLOSE_COMMENT = 'Validated for the recurrence scenario; the gap is coached through the case.';
const REOPEN_REASON = 'Reopened for the recurrence scenario: the flag needs another look.';

let sequence = 0;

/** The signed-in user that `request` carries. */
async function userOf(request) {
  const res = await request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.user;
}

function headers(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function dataOf(res, status, what) {
  const text = await res.text();
  expect(res.status(), `${what}: ${text}`).toBe(status);
  return JSON.parse(text).data;
}

async function post(request, user, path, body, what, status = 200) {
  return dataOf(
    await request.post(`${BASE_URL}${path}`, { headers: headers(user, { 'Idempotency-Key': crypto.randomUUID() }), data: body }),
    status,
    what,
  );
}

/** An API context of its own (own cookie jar) signed in as the seeded account of `roleKey`. */
async function apiSessionAs(roleKey) {
  const account = ROLE_ACCOUNTS[roleKey];
  const context = await playwrightRequest.newContext({ baseURL: BASE_URL });
  const res = await context.post(`${BASE_URL}/api/auth/login`, {
    headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
    data: { email: account.email, password: account.password },
  });
  expect(res.status(), `Signing in as ${account.label}: ${await res.text()}`).toBe(200);
  return { context, user: (await res.json()).data.user };
}

async function draftConfig(request, user, programCode) {
  return post(request, user, '/api/programs/queries/draftConfig', { programCode }, `Draft configuration of ${programCode}`);
}

/** Every case of `query` the caller sees, following nextCursor. */
async function casesOf(request, user, query) {
  const rows = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ ...query, limit: '200', ...(cursor ? { cursor } : {}) });
    const body = await request.get(`${BASE_URL}/api/recurrence-cases?${params}`, { headers: headers(user) });
    expect(body.status(), await body.text()).toBe(200);
    const json = await body.json();
    rows.push(...json.data);
    cursor = json.meta.nextCursor;
  } while (cursor);
  return rows;
}

async function readCase(request, user, id) {
  return dataOf(await request.get(`${BASE_URL}/api/recurrence-cases/${id}`, { headers: headers(user) }), 200, `Reading ${id}`);
}

async function caseAction(request, user, id, action, body) {
  const current = await readCase(request, user, id);
  return post(request, user, `/api/recurrence-cases/${id}/actions/${action}`, { baseVersion: current.version, ...body }, `${action} on ${id}`);
}

/** One evaluation of `careNavigatorId` carrying `flagCode`, created and submitted in one request by the QAS of `qas`. */
async function createFlagged(qas, config, { careNavigatorId, flagCode }) {
  sequence += 1;
  const minute = String(sequence % 60).padStart(2, '0');
  const content = {
    careNavigatorId,
    mrn: `TST-RCR-${Date.now()}-${sequence}`,
    encounterTypeId: config.encounterTypes[0].encounterTypeId,
    encounterLocal: `${ENCOUNTER_DAY}T11:${minute}`,
    results: Object.fromEntries(config.rubrics.map((rubric) => [rubric.code, { rating: 5 }])),
    flags: { [flagCode]: { evidenceTimestamp: '04:10', comment: FLAG_COMMENT } },
    overallComment: OVERALL_COMMENT,
  };
  const record = await post(
    qas.context,
    qas.user,
    '/api/evaluations',
    { programCode: config.programCode, submit: true, configRevision: config.configRevision, content },
    `Submitting a ${flagCode} evaluation`,
    201,
  );
  expect(record.status, `${record.id} is submitted`).toBe('submitted');
  return record;
}

/**
 * A Care Navigator and flag pair with no recurrence case, as the QA Lead of `request` reads them.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {{ flagCode?: string }} [options]
 */
export async function freeCasePair(request, { flagCode, nth = 0 } = {}) {
  const user = await userOf(request);
  const programCode = user.programCodes?.[0];
  expect(programCode, 'the QA Lead holds a program').toBeTruthy();
  // The draft configuration is a QAS and Administrator read (MDATA-READ-016), so the seeded QAS reads it.
  const qas = await apiSessionAs('qas');
  let config;
  try {
    config = await draftConfig(qas.context, qas.user, programCode);
  } finally {
    await qas.context.dispose();
  }
  const flags = (config.offeredFlags ?? []).filter((flag) => !flagCode || flag.code === flagCode);
  expect(flags.length, `${programCode} offers ${flagCode ?? 'a flag'}`).toBeGreaterThan(0);

  let skip = nth;
  for (const navigator of [...(config.careNavigators ?? [])].reverse()) {
    for (const flag of flags) {
      const cases = await casesOf(request, user, { careNavigatorId: navigator.careNavigatorId, flagCode: flag.code });
      if (cases.length === 0 && skip-- === 0) {
        return { careNavigatorId: navigator.careNavigatorId, careNavigatorName: navigator.name, flagCode: flag.code, programCode };
      }
    }
  }
  throw new Error(`No active Care Navigator of ${programCode} is free of a ${flagCode ?? 'recurrence'} case; reseed the e2e store.`);
}

/**
 * Open a recurrence case of `count` validated occurrences.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {{ careNavigator: string, flagCode: string, count: number }} options
 */
export async function openCaseWith(request, { careNavigator, flagCode, count }) {
  const lead = await userOf(request);
  const programCode = lead.programCodes?.[0];
  const qas = await apiSessionAs('qas');
  try {
    const config = await draftConfig(qas.context, qas.user, programCode);
    const navigator = (config.careNavigators ?? []).find((cn) => cn.careNavigatorId === careNavigator || cn.name === careNavigator);
    expect(navigator, `an active Care Navigator ${careNavigator} in ${programCode}`).toBeTruthy();
    expect((config.offeredFlags ?? []).some((flag) => flag.code === flagCode), `${programCode} offers ${flagCode}`).toBe(true);

    const evaluationIds = [];
    for (let i = 0; i < count; i += 1) {
      const created = await createFlagged(qas, config, { careNavigatorId: navigator.careNavigatorId, flagCode });
      const current = await dataOf(await request.get(`${BASE_URL}/api/evaluations/${created.id}`, { headers: headers(lead) }), 200, `Reading ${created.id}`);
      const closed = await post(request, lead, `/api/evaluations/${created.id}/actions/closeNotEscalated`, { baseVersion: current.version, comment: CLOSE_COMMENT }, `Closing ${created.id}`);
      expect(closed.status, `${created.id} is closed`).toBe('closed');
      evaluationIds.push(created.id);
    }

    const cases = await casesOf(request, lead, { careNavigatorId: navigator.careNavigatorId, flagCode });
    expect(cases, `one case for ${navigator.name} and ${flagCode}`).toHaveLength(1);
    const opened = await readCase(request, lead, cases[0].id);
    expect(opened.count, `${opened.id} counts exactly the ${count} new occurrences`).toBe(count);
    return { ...opened, careNavigatorName: navigator.name, evaluationIds };
  } finally {
    await qas.context.dispose();
  }
}

/**
 * A Formal Retraining case whose count dropped to two after an Administrator reopening: the requirement is held.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {{ careNavigatorId: string, flagCode: string }} pair
 * @param {{ routed?: boolean }} [options]
 */
export async function heldCaseWith(request, pair, { routed = false } = {}) {
  const lead = await userOf(request);
  const opened = await openCaseWith(request, { careNavigator: pair.careNavigatorId, flagCode: pair.flagCode, count: 3 });
  expect(opened.requiredActionKey, `${opened.id} opens at Formal Retraining`).toBe('formal_retraining');

  if (routed) {
    const logged = await caseAction(request, lead, opened.id, 'logAction', { note: CASE_NOTE });
    expect(logged.status).toBe('action_logged');
    const sent = await caseAction(request, lead, opened.id, 'route', { note: ROUTE_NOTE });
    expect(sent.status).toBe('routed');
  }

  const admin = await apiSessionAs('administrator');
  try {
    const target = opened.evaluationIds[0];
    const current = await dataOf(await admin.context.get(`${BASE_URL}/api/evaluations/${target}`, { headers: headers(admin.user) }), 200, `Reading ${target}`);
    await post(admin.context, admin.user, `/api/evaluations/${target}/actions/adminReopen`, { baseVersion: current.version, destination: 'qas_rework', reason: REOPEN_REASON }, `Reopening ${target}`);
  } finally {
    await admin.context.dispose();
  }

  const held = await readCase(request, lead, opened.id);
  expect(held.count, `${held.id} counts two occurrences after the reopening`).toBe(2);
  expect(held.requiredActionKey, `${held.id} holds Formal Retraining`).toBe('formal_retraining');
  expect(held.computedActionKey, `${held.id} supports Targeted Coaching`).toBe('targeted_coaching');
  expect(held.status).toBe(routed ? 'routed' : 'open');
  return { ...held, careNavigatorName: opened.careNavigatorName, evaluationIds: opened.evaluationIds };
}
