// GET /api/evaluations over a record that holds two open SLA attempts
// (sub-slice 3a, area A4). Schema invariant 4 forbids that state in a valid
// store, so no seeded or booted store can hold it; this test mounts EVAL's
// read routes (server/routes/evaluations.js `routes(router, services)`) on
// a stub repository and a pass-through IAM, so the route's own matching and
// sorting meet the defective record.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (All Evaluations List and Filters: `slaLiveState` includes
// `multiple_open_attempts`; Columns and sorting: `slaUrgency` orders by the
// earliest open deadline when there are several).
//
// Test data only: every identifier below is made up.
//
// Vitest project 'server' (node environment).
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { routes } from '../../../server/routes/evaluations.js';
import { buildEvaluation } from '../../helpers/server/eval-domain-fixtures.js';
import { buildAttempt, poolOwner } from '../../helpers/server/sla-owner-fixtures.js';

const NOW = '2026-10-05T14:00:00.000Z';
const START = '2026-10-05T13:00:00.000Z';
const ADMIN = Object.freeze({ userId: 'USR-TEST-ADMIN', role: 'administrator', isAdministrator: true, programCodes: [] });

/** An open qa_lead_review attempt with its deadline on `deadlineDay` of October 2026. */
function openAttempt(id, deadlineDay) {
  const deadlineIso = `2026-10-${String(deadlineDay).padStart(2, '0')}T14:00:00.000Z`;
  return buildAttempt({
    id,
    stageType: 'qa_lead_review',
    ownership: [poolOwner({ assignedAtIso: START })],
    timing: {
      startedAtIso: START,
      dueSoonAtIso: `2026-10-${String(deadlineDay - 1).padStart(2, '0')}T14:00:00.000Z`,
      deadlineIso,
      followUpAtIso: `2026-10-${String(deadlineDay + 1).padStart(2, '0')}T14:00:00.000Z`,
    },
  });
}

const submitted = (id, slaAttempts) => buildEvaluation({ id, status: 'submitted', slaAttempts, updatedAtIso: START });

const RECORDS = Object.freeze([
  // Two open attempts; the first listed has the latest deadline, the second the earliest of every row.
  submitted('EV-3001', [openAttempt('ATT-TEST-1A', 20), openAttempt('ATT-TEST-1B', 8)]),
  submitted('EV-3002', [openAttempt('ATT-TEST-2', 10)]),
  submitted('EV-3003', [openAttempt('ATT-TEST-3', 12)]),
]);

let server;
let baseUrl;

beforeAll(async () => {
  const repo = {
    list: (collection) => (collection === 'evaluations' ? RECORDS.map((r) => structuredClone(r)) : []),
    get: (collection, id) => (collection === 'evaluations' ? structuredClone(RECORDS.find((r) => r.id === id) ?? null) : null),
    storeEpoch: () => 'epoch-test',
    storeRev: () => 1,
  };
  const seams = {
    'iam.canSee': () => true,
    'iam.canPerform': () => 'FORBIDDEN',
    'iam.project': (_collection, record) => structuredClone(record),
    'iam.directory': () => [],
    'iam.scopeFilter': () => null,
    'mdata.activeReturnReasons': () => [],
  };
  const router = express.Router();
  routes(router, { repo, clock: { nowIso: () => NOW }, use: (name) => seams[name] });
  const app = express();
  app.use((req, _res, next) => {
    req.actor = ADMIN;
    next();
  });
  app.use(router);
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ error: { code: error.code, message: error.message } }));
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

async function listIds(query) {
  const res = await fetch(`${baseUrl}/api/evaluations?${new URLSearchParams(query)}`);
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.data.map((row) => row.id);
}

describe('a record with two open SLA attempts', () => {
  // @spec RPT-LIST-021
  it('matches slaLiveState=multiple_open_attempts exactly, and no single-attempt state', async () => {
    expect(await listIds({ slaLiveState: 'multiple_open_attempts' })).toEqual(['EV-3001']);
    const onTrack = await listIds({ slaLiveState: 'on_track' });
    expect(onTrack.sort()).toEqual(['EV-3002', 'EV-3003']);
  });

  // @spec RPT-LIST-036
  it('sorts it by slaUrgency at its earliest open deadline', async () => {
    expect(await listIds({ sort: 'slaUrgency' })).toEqual(['EV-3001', 'EV-3002', 'EV-3003']);
    expect(await listIds({ sort: '-slaUrgency' })).toEqual(['EV-3003', 'EV-3002', 'EV-3001']);
  });
});
