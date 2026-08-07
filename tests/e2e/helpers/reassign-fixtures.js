// Stage owner reassignments for the slice-7 browser scenarios against the
// seeded store on port 5174 (build slice 7, sub-slice 7a, area A3; decision
// G175 in docs/research/slice7/decisions-7.md). Scenarios drive fresh
// qa_lead_review records from review-fixtures.js `createSubmittedEvaluation`
// and move their owner through the API, so no seeded record's owner changes.
//
//   reassignedTo(request, id, newOwner, { reason })
//       reassigns the open SLA attempt of evaluation `id` as the
//       Administrator whose cookies `request` carries (a signed-in page's
//       `page.request`). `newOwner` is `{ ownerKind, ownerUserId }`: a user
//       (`{ ownerKind: 'user', ownerUserId }`) or the QA Lead pool
//       (`{ ownerKind: 'role_pool', ownerUserId: null }`). Reads the record
//       first for its `baseVersion` and the open attempt's `attemptId`, then
//       posts `{ baseVersion, attemptId, newOwner, reason }` to
//       POST /api/evaluations/:id/actions/reassignSlaOwner (SLA-REASSIGN-001).
//       Resolves to the record as the action returns it, after checking that
//       its open attempt is the same attempt, now owned by `newOwner`, with
//       its deadline unchanged.
//
// It sends the Origin header, an Idempotency-Key and
// `X-Groundline-Expected-User` with the caller's own user ID, read from
// GET /api/auth/me, as the client does.
//
// Final location: tests/e2e/helpers/reassign-fixtures.js.
//
// Test data only: every reason here is synthetic.
import crypto from 'node:crypto';

import { expect } from '@playwright/test';

const BASE_URL = 'http://localhost:5174';
const REASON = 'Reassigned for the slice-7 scenario: moving the stage to cover the review backlog.';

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
 * Reassign the open attempt of `id` to `newOwner` as the Administrator of `request`.
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} id
 * @param {{ ownerKind: 'user' | 'role_pool', ownerUserId: string | null }} newOwner
 * @param {{ reason?: string }} [options]
 */
export async function reassignedTo(request, id, newOwner, { reason = REASON } = {}) {
  const user = await userOf(request);
  expect(user.role, 'reassignedTo runs as the Administrator').toBe('administrator');
  const current = await dataOf(await request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: headers(user) }), 200, `Reading ${id}`);
  const open = current.activeAttempt;
  expect(open, `${id} has an open SLA attempt`).toBeTruthy();

  const owner = { ownerKind: newOwner.ownerKind, ownerUserId: newOwner.ownerKind === 'role_pool' ? null : newOwner.ownerUserId };
  const record = await dataOf(
    await request.post(`${BASE_URL}/api/evaluations/${id}/actions/reassignSlaOwner`, {
      headers: headers(user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: { baseVersion: current.version, attemptId: open.attemptId, newOwner: owner, reason },
    }),
    200,
    `Reassigning the ${open.stageType} stage of ${id}`,
  );
  expect(record.activeAttempt?.attemptId, `${id} keeps the same open attempt`).toBe(open.attemptId);
  expect(record.activeAttempt.currentOwner.ownerKind).toBe(owner.ownerKind);
  expect(record.activeAttempt.currentOwner.ownerUserId ?? null).toBe(owner.ownerUserId);
  expect(record.activeAttempt.deadlineIso, 'the deadline stays').toBe(open.deadlineIso);
  return record;
}
