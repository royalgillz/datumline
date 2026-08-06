// Fresh review records for the slice-5 browser scenarios against the seeded
// store on port 5174 (build slice 5, sub-slice 5c, area A7; decision G130 in
// docs/research/slice5/decisions-5.md). At the frozen seed anchor the store
// holds only a handful of submitted evaluations, so scenarios that decide on
// one create their own through the API instead of consuming the seeded ones.
//
//   createSubmittedEvaluation(request, { careNavigator, severity, programCode })
//       creates and submits one evaluation in one request (`submit: true`) as
//       the QAS whose cookies `request` carries (a signed-in page's
//       `page.request`), with the Origin header and an Idempotency-Key.
//       Every rubric is rated 5 (no comment or evidence needed), the MRN is
//       unique (no duplicate matches, so no acknowledgement) and the encounter
//       is the day before the frozen anchor. `severity` is the effective
//       severity: `meets_standard` adds no flag, any other value adds the
//       first flag the program offers at that severity, with its evidence
//       (the seeded HAVEN program offers `medium` and `critical` flags).
//       `careNavigator` is a careNavigatorId or a name from the program's
//       draft configuration (default: the first active one). Resolves to the
//       created record as the create returns it (so `.id` is its ID), with
//       `careNavigatorName` added.
//   returnedFor(request, id, reasons, { reason })
//       returns a submitted evaluation for rework as the QA Lead whose cookies
//       `request` carries. `reasons` is the `returnReasonCodes` list,
//       `[{ code, target }]` (`target` null for the whole evaluation, else a
//       rubric code or header path) or plain codes for the whole evaluation;
//       `reworkTargets` is every non-null target in order. Resolves to the
//       returned record as the action returns it.
//
// Both send `X-Groundline-Expected-User` with the caller's own user ID, read
// from GET /api/auth/me, as the client does.
//
// Final location: tests/e2e/helpers/review-fixtures.js.
//
// Test data only: every MRN and comment here is synthetic.
import crypto from 'node:crypto';

import { expect } from '@playwright/test';

const BASE_URL = 'http://localhost:5174';
const ENCOUNTER_DAY = '2026-10-07';
const OVERALL_COMMENT = 'A clear call with a complete needs assessment.';
const FLAG_COMMENT = 'Raised for the review scenario; the call needs a QA Lead decision.';
const RETURN_REASON = 'Ratings need evidence from the call before this can be decided.';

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

/**
 * Create and submit one evaluation as the QAS of `request`.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {{ careNavigator?: string, severity?: string, programCode?: string }} [options]
 */
export async function createSubmittedEvaluation(request, { careNavigator, severity = 'meets_standard', programCode } = {}) {
  const user = await userOf(request);
  const program = programCode ?? user.programCodes?.[0];
  expect(program, 'the QAS holds a program').toBeTruthy();

  const config = await dataOf(
    await request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: headers(user), data: { programCode: program } }),
    200,
    `Draft configuration of ${program}`,
  );
  const navigators = config.careNavigators ?? [];
  const navigator = careNavigator ? navigators.find((cn) => cn.careNavigatorId === careNavigator || cn.name === careNavigator) : navigators[0];
  expect(navigator, `an active Care Navigator ${careNavigator ?? ''} in ${program}`.trim()).toBeTruthy();
  expect((config.encounterTypes ?? []).length, `an active encounter type in ${program}`).toBeGreaterThan(0);

  const flags = {};
  if (severity !== 'meets_standard') {
    const flag = (config.offeredFlags ?? []).find((f) => f.severity === severity);
    expect(flag, `${program} offers a flag of severity ${severity}`).toBeTruthy();
    flags[flag.code] = { evidenceTimestamp: '03:20', comment: FLAG_COMMENT };
  }

  sequence += 1;
  const minute = String(sequence % 60).padStart(2, '0');
  const content = {
    careNavigatorId: navigator.careNavigatorId,
    mrn: `TST-RVW-${Date.now()}-${sequence}`,
    encounterTypeId: config.encounterTypes[0].encounterTypeId,
    encounterLocal: `${ENCOUNTER_DAY}T10:${minute}`,
    results: Object.fromEntries(config.rubrics.map((rubric) => [rubric.code, { rating: 5 }])),
    flags,
    overallComment: OVERALL_COMMENT,
  };
  const record = await dataOf(
    await request.post(`${BASE_URL}/api/evaluations`, {
      headers: headers(user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: { programCode: program, submit: true, configRevision: config.configRevision, content },
    }),
    201,
    `Submitting a ${severity} evaluation in ${program}`,
  );
  expect(record.status, `${record.id} is submitted`).toBe('submitted');
  return { ...record, careNavigatorName: navigator.name };
}

/**
 * Return a submitted evaluation for rework as the QA Lead of `request`.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} id
 * @param {Array<string | { code: string, target?: string | null }>} reasons
 * @param {{ reason?: string }} [options]
 */
export async function returnedFor(request, id, reasons, { reason = RETURN_REASON } = {}) {
  const user = await userOf(request);
  const current = await dataOf(await request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: headers(user) }), 200, `Reading ${id}`);
  const returnReasonCodes = reasons.map((entry) => (typeof entry === 'string' ? { code: entry, target: null } : { code: entry.code, target: entry.target ?? null }));
  const reworkTargets = [...new Set(returnReasonCodes.map((entry) => entry.target).filter((target) => target !== null))];
  return dataOf(
    await request.post(`${BASE_URL}/api/evaluations/${id}/actions/returnForRework`, {
      headers: headers(user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: { baseVersion: current.version, reason, returnReasonCodes, reworkTargets },
    }),
    200,
    `Returning ${id} for rework`,
  );
}
