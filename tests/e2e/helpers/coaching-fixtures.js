// Fresh coaching records for the slice-6 browser scenarios against the
// seeded store on port 5174 (build slice 6, sub-slice 6a, area A2; decision
// G146 in docs/research/slice6/decisions-6.md). At the frozen seed anchor the
// seeded `assigned_ops` and `coaching_delivered` records are few and probably
// overdue, so coaching and verification scenarios drive their own records
// through the API, on top of review-fixtures.js `createSubmittedEvaluation`.
//
//   assignedToOps(request, id, { opsUserId, instructions })
//       assigns a submitted evaluation to Operations as the QA Lead whose
//       cookies `request` carries (a signed-in page's `page.request`), the
//       Ops coaching stage going to `opsUserId`. Resolves to the record as
//       the action returns it (`assigned_ops`).
//   coachingSubmitted(request, id, fields)
//       submits the coaching of an `assigned_ops` evaluation as the assigned
//       Operational Personnel user whose cookies `request` carries. `fields`
//       override the coaching fields; by default the notes and corrective
//       action are synthetic text, the Care Navigator response is
//       Acknowledged and the coaching delivered date is the local date (in
//       the evaluation's `content.timezone`) of the latest assignToOperations
//       decision, which is never in the future and never before the
//       assignment at the frozen clock. Resolves to the record as the action
//       returns it (`coaching_delivered`).
//
// Both read the record first for its `baseVersion`, and send the Origin
// header, an Idempotency-Key and `X-Groundline-Expected-User` with the
// caller's own user ID, read from GET /api/auth/me, as the client does.
//
// Final location: tests/e2e/helpers/coaching-fixtures.js.
//
// Test data only: every note here is synthetic.
import crypto from 'node:crypto';

import { expect } from '@playwright/test';

const BASE_URL = 'http://localhost:5174';
const INSTRUCTIONS = 'Coach on confirming the follow-up appointment before closing the call.';
const COACHING = Object.freeze({
  notes: 'Walked through the follow-up confirmation with the navigator on a sample call.',
  correctiveAction: 'Confirm the follow-up appointment on every outbound call.',
});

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

async function readOf(request, user, id) {
  return dataOf(await request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: headers(user) }), 200, `Reading ${id}`);
}

async function act(request, user, id, action, body, what) {
  return dataOf(
    await request.post(`${BASE_URL}/api/evaluations/${id}/actions/${action}`, {
      headers: headers(user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: body,
    }),
    200,
    what,
  );
}

/** The calendar date of `iso` in `timeZone`, as YYYY-MM-DD. */
function localDate(iso, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/**
 * Assign a submitted evaluation to Operations as the QA Lead of `request`.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} id
 * @param {{ opsUserId: string, instructions?: string }} options
 */
export async function assignedToOps(request, id, { opsUserId, instructions = INSTRUCTIONS }) {
  expect(opsUserId, 'an Operational Personnel user to assign').toBeTruthy();
  const user = await userOf(request);
  const current = await readOf(request, user, id);
  const record = await act(request, user, id, 'assignToOperations', { baseVersion: current.version, assignedOpsUserId: opsUserId, instructions }, `Assigning ${id} to Operations`);
  expect(record.status, `${id} is with Operations`).toBe('assigned_ops');
  return record;
}

/**
 * Submit the coaching of an `assigned_ops` evaluation as the assigned Operational Personnel user of `request`.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} id
 * @param {Record<string, unknown>} [fields]
 */
export async function coachingSubmitted(request, id, fields = {}) {
  const user = await userOf(request);
  const current = await readOf(request, user, id);
  const assignedAt = (current.reviewDecisions ?? []).filter((d) => d.decision === 'assigned_to_operations').at(-1)?.decidedAtIso;
  expect(assignedAt, `${id} carries its assignToOperations decision`).toBeTruthy();
  const body = {
    baseVersion: current.version,
    ...COACHING,
    coachingDeliveredDate: localDate(assignedAt, current.content?.timezone),
    careNavigatorResponse: { kind: 'acknowledged', comment: null },
    ...fields,
  };
  const record = await act(request, user, id, 'submitCoaching', body, `Submitting the coaching of ${id}`);
  expect(record.status, `${id} has its coaching delivered`).toBe('coaching_delivered');
  return record;
}
