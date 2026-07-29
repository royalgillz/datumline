// @vitest-environment node
//
// Server tests for EVAL's shared function programOpenWork(tx, programCode)
// (sub-slice 2e, area A9): a program's open drafts (live, not soft-deleted)
// and in-flight evaluations (`submitted`, `returned`, `assigned_ops`,
// `coaching_delivered`), grouped by stage with counts and evaluation IDs,
// for MDATA's deactivation preview and `details.openWork`.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Programs
// Deactivated with Open Work: the open-work list) and the result shape MDATA
// reads from it, docs/intent/master-data/master-data-design.md (Deactivation
// with open work: one `{ stage, count, evaluationIds }` entry per stage that
// has any, drafts first with stage `draft`, then the in-flight stages in
// EVAL's workflow order; an empty list means no open work). The in-flight
// order is the order of EVAL's status keys: submitted, returned,
// assigned_ops, coaching_delivered. The order of `evaluationIds` inside an
// entry is not fixed by the designs, so it is compared as a set.
//
// Module contract: server/services/evaluations.js exports programOpenWork
// (data-platform design, Module Map (slice 2), Server modules). The function
// is called inside a repository transaction of an in-process server whose
// evaluations were built through the real actions (eval-pipeline-server.js).
//
// Test data only: every name, MRN and comment below is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { programOpenWork } from '../../../server/services/evaluations.js';

import {
  driveTo,
  expectOk,
  MINUTE_MS,
  PIPELINE_SYSTEM_TX,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

let h;
let fixture;
const ids = {};

async function openWork(programCode) {
  const before = h.storeRev();
  const { value } = await h.repo.transact(async (tx) => programOpenWork(tx, programCode), PIPELINE_SYSTEM_TX);
  expect(h.storeRev()).toBe(before);
  return value;
}

/** The result with each entry's evaluationIds sorted. */
function normalized(result) {
  return result.map((entry) => ({ ...entry, evaluationIds: [...entry.evaluationIds].sort() }));
}

beforeAll(async () => {
  const prepared = await preparePipelineStore();
  fixture = prepared.fixture;
  h = await startPipelineServer({ document: prepared.document });
}, 180000);

afterAll(async () => {
  if (h) await h.close();
});

describe('programOpenWork', () => {
  // @spec EVAL-IFACE-012
  it('returns an empty list for a program with no evaluations', async () => {
    expect(await openWork('OTHER')).toEqual([]);
  }, 30000);

  // @spec EVAL-IFACE-012
  it('groups live drafts first, then submitted, returned, assigned_ops and coaching_delivered, leaving out deleted drafts, closed evaluations and other programs', async () => {
    ids.draftA = (await driveTo(h, fixture, 'draft')).id;
    ids.draftB = (await driveTo(h, fixture, 'draft_no_encounter')).id;
    ids.deleted = (await driveTo(h, fixture, 'draft')).id;
    h.advance(MINUTE_MS);
    expectOk(await h.act('qas', ids.deleted, 'deleteDraft', {}), 'Deleting a draft');
    ids.submittedA = (await driveTo(h, fixture, 'submitted')).id;
    ids.submittedB = (await driveTo(h, fixture, 'submitted')).id;
    ids.returned = (await driveTo(h, fixture, 'returned')).id;
    ids.assigned = (await driveTo(h, fixture, 'assigned_ops')).id;
    ids.delivered = (await driveTo(h, fixture, 'coaching_delivered')).id;
    ids.closedA = (await driveTo(h, fixture, 'closed_not_escalated')).id;
    ids.closedB = (await driveTo(h, fixture, 'closed_coaching_accepted')).id;
    ids.other = (await driveTo(h, fixture, 'draft', { programCode: 'OTHER', authorKey: 'outsider' })).id;

    const result = await openWork('HAVEN');

    expect(result.map((entry) => Object.keys(entry).sort())).toEqual(Array(5).fill(['count', 'evaluationIds', 'stage']));
    expect(normalized(result)).toEqual([
      { stage: 'draft', count: 2, evaluationIds: [ids.draftA, ids.draftB].sort() },
      { stage: 'submitted', count: 2, evaluationIds: [ids.submittedA, ids.submittedB].sort() },
      { stage: 'returned', count: 1, evaluationIds: [ids.returned] },
      { stage: 'assigned_ops', count: 1, evaluationIds: [ids.assigned] },
      { stage: 'coaching_delivered', count: 1, evaluationIds: [ids.delivered] },
    ]);
    expect(normalized(await openWork('OTHER'))).toEqual([{ stage: 'draft', count: 1, evaluationIds: [ids.other] }]);
  }, 90000);

  // @spec EVAL-IFACE-012
  it('follows each evaluation as it moves: a restored draft returns, closed work leaves, and empty stages are omitted', async () => {
    h.advance(MINUTE_MS);
    expectOk(await h.act('qas', ids.deleted, 'restoreDraft', {}), 'Restoring the draft');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', ids.submittedA, 'closeNotEscalated', { comment: TEXTS.closeComment }), 'Closing a submitted evaluation');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', ids.submittedB, 'closeNotEscalated', { comment: TEXTS.closeComment }), 'Closing a submitted evaluation');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', ids.delivered, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting coaching');

    expect(normalized(await openWork('HAVEN'))).toEqual([
      { stage: 'draft', count: 3, evaluationIds: [ids.draftA, ids.draftB, ids.deleted].sort() },
      { stage: 'returned', count: 1, evaluationIds: [ids.returned] },
      { stage: 'assigned_ops', count: 1, evaluationIds: [ids.assigned] },
    ]);
  }, 60000);
});
