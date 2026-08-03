// @vitest-environment node
//
// API tests for the deleted-only evaluation list behind Recently deleted
// (sub-slice 4a, area A2; decision G69): RPT's EvaluationFilter codec value
// `includeDeleted=only`, `GET /api/evaluations?includeDeleted=only` listing
// soft-deleted drafts only, readable by their assigned QAS and
// Administrators, and `deleted: { atIso, byUserId, reason }` on the
// EvaluationSummary rows of readers allowed to see deleted drafts.
//
// Expected behavior comes from decision G69 (docs/research/slice4/
// decisions-4.md) and the designs it amends:
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// a deleted draft is visible in full to its assigned QAS and Administrators,
// Recently Deleted; Lists exclude deleted drafts unless the reader may see
// them; Deleting and restoring drafts: the stored `deleted` envelope field
// and the fixed reason "Deleted by the assigned QAS.") and
// docs/intent/reporting/reporting-specs.md (RPT-LIST-023: deleted drafts only
// for readers allowed to see them). The screen itself (EVAL-DELETE-004)
// closes in sub-slice 4c.
//
// The store is the evaluation list scenario
// (tests/helpers/server/eval-list-scenario.js): `draftDeleted` was deleted by
// its assigned QAS (qas) without a reason. This file adds one deletion in
// beforeAll: an Administrator deletes `draftQas2` (assigned to qas2) with a
// reason. The last describe restores `draftDeleted`, so it runs last.
//
// Assumptions where no design fixes the detail: a reader who may not see
// deleted drafts and sends includeDeleted=only gets 200 with no rows (as
// includeDeleted=true does); a cursor binds to the includeDeleted value
// like any other filter. Every other row carries `deleted: null`
// (EVAL-API-015).
//
// G69: the EVAL and RPT specs of the contract are RPT-LIST-049 (the codec
// value), EVAL-VIS-031 (the deleted-only list) and EVAL-API-015 (the summary
// `deleted` field); EVAL-DELETE-004 closes with the screen in sub-slice 4c.
//
// Test data only: every name and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeEvaluationFilter, encodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { expectOk, MINUTE_MS, TEXTS } from '../../helpers/server/eval-pipeline-server.js';
import { idsOf, startEvalListScenario } from '../../helpers/server/eval-list-scenario.js';

/** The fixed reason stored when the assigned QAS deletes without one (EVAL design, Deletion reason). */
const QAS_DELETE_REASON = 'Deleted by the assigned QAS.';

/** Readers who may not see any deleted draft of the scenario. */
const NO_DELETED_READERS = Object.freeze(['qaLead', 'opsLead', 'director', 'opsPersonnel', 'ops2', 'multi', 'outsider']);

let s;
let ids;

beforeAll(async () => {
  s = await startEvalListScenario();
  ids = s.ids;
  s.h.advance(MINUTE_MS);
  expectOk(await s.h.act('admin', ids.draftQas2, 'deleteDraft', { reason: TEXTS.deleteReason }), 'Deleting the qas2 draft as the Administrator');
}, 240000);

afterAll(async () => {
  await s?.close();
});

function sorted(list) {
  return [...list].sort();
}

async function listAs(key, query = {}) {
  const res = await s.listAs(key, { limit: 200, ...query });
  return expectReadEnvelope(res, { list: true });
}

async function idsAs(key, query = {}) {
  return (await listAs(key, query)).data.map((row) => row.id);
}

describe('the EvaluationFilter codec', () => {
  // @spec EVAL-DELETE-004, RPT-LIST-049
  it('decodes includeDeleted=only as the deleted-only value and encodes it back, keeping true and false as booleans', () => {
    const only = decodeEvaluationFilter({ includeDeleted: 'only', status: 'draft' });
    expect(only.errors).toEqual({});
    expect(only.filter).toEqual({ includeDeleted: 'only', status: ['draft'] });
    expect(encodeEvaluationFilter(only.filter)).toEqual({ includeDeleted: 'only', status: 'draft' });

    for (const [text, value] of [['true', true], ['false', false]]) {
      const decoded = decodeEvaluationFilter({ includeDeleted: text });
      expect(decoded.filter).toEqual({ includeDeleted: value });
      expect(encodeEvaluationFilter(decoded.filter)).toEqual({ includeDeleted: text });
    }
    for (const value of ['', 'ONLY', 'yes', 'only,true']) {
      const { filter, errors } = decodeEvaluationFilter({ includeDeleted: value });
      expect(errors, value).toEqual({ includeDeleted: 'Use true, false or only.' });
      expect(filter, value).toEqual({});
    }
  });

  // @spec EVAL-DELETE-004, RPT-LIST-049
  it('answers 422 at query.includeDeleted on the list for a value other than true, false or only', async () => {
    const res = await s.listAs('admin', { includeDeleted: 'deleted' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: { 'query.includeDeleted': 'Use true, false or only.' } });
  });
});

describe('GET /api/evaluations?includeDeleted=only', () => {
  // @spec EVAL-DELETE-004, EVAL-VIS-031
  it('lists only soft-deleted drafts: the assigned QAS sees their own, an Administrator sees every one', async () => {
    expect(await idsAs('qas', { includeDeleted: 'only' })).toEqual([ids.draftDeleted]);
    expect(await idsAs('qas2', { includeDeleted: 'only' })).toEqual([ids.draftQas2]);
    const admin = await listAs('admin', { includeDeleted: 'only' });
    expect(sorted(admin.data.map((row) => row.id))).toEqual(sorted([ids.draftDeleted, ids.draftQas2]));
    expect(admin.meta.total).toBe(2);
    for (const row of admin.data) expect(row.status).toBe('draft');
  });

  // @spec EVAL-DELETE-004, EVAL-VIS-031
  it('answers 200 with no rows to every reader who may not see deleted drafts', async () => {
    for (const key of NO_DELETED_READERS) {
      const body = await listAs(key, { includeDeleted: 'only' });
      expect(body.data, key).toEqual([]);
      expect(body.meta.total, key).toBe(0);
    }
  });

  // @spec EVAL-DELETE-004, EVAL-VIS-031
  it('applies the other filters after the deleted-only rule', async () => {
    expect(sorted(await idsAs('admin', { includeDeleted: 'only', status: 'draft' }))).toEqual(sorted([ids.draftDeleted, ids.draftQas2]));
    expect(await idsAs('admin', { includeDeleted: 'only', status: 'submitted' })).toEqual([]);
    expect(await idsAs('admin', { includeDeleted: 'only', programCode: 'OTHER' })).toEqual([]);
    expect(await idsAs('admin', { includeDeleted: 'only', assignedQasUserId: s.ACC.qas2.id })).toEqual([ids.draftQas2]);
  });

  // @spec EVAL-DELETE-004, EVAL-VIS-031, RPT-LIST-049
  it('pages the deleted-only list and refuses its cursor on a list with another includeDeleted value', async () => {
    const { rows, pages } = await s.listAllAs('admin', { includeDeleted: 'only' }, { limit: 1 });
    expect(sorted(rows.map((row) => row.id))).toEqual(sorted([ids.draftDeleted, ids.draftQas2]));
    expect(pages).toHaveLength(2);

    const cursor = pages[0].body.meta.nextCursor;
    expect(typeof cursor).toBe('string');
    for (const query of [{}, { includeDeleted: 'true' }, { includeDeleted: 'false' }]) {
      const res = await s.listAs('admin', { ...query, limit: 1, cursor });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.cursor'] });
    }
  });
});

describe('the deleted field on EvaluationSummary rows', () => {
  // @spec EVAL-DELETE-004, EVAL-API-015
  it('carries { atIso, byUserId, reason } as stored, for a QAS deletion without a reason and an Administrator deletion with one', async () => {
    const [qasRow] = (await listAs('qas', { includeDeleted: 'only' })).data;
    expect(qasRow.deleted).toEqual({ atIso: s.stored('draftDeleted').deleted.atIso, byUserId: s.ACC.qas.id, reason: QAS_DELETE_REASON });

    const [qas2Row] = (await listAs('qas2', { includeDeleted: 'only' })).data;
    const expected = { atIso: s.stored('draftQas2').deleted.atIso, byUserId: s.ACC.admin.id, reason: TEXTS.deleteReason };
    expect(qas2Row.deleted).toEqual(expected);

    const adminRows = (await listAs('admin', { includeDeleted: 'only' })).data;
    expect(adminRows.find((row) => row.id === ids.draftQas2).deleted).toEqual(expected);
    expect(adminRows.find((row) => row.id === ids.draftDeleted).deleted).toEqual(qasRow.deleted);
    for (const row of adminRows) expect(Object.keys(row.deleted).sort()).toEqual(['atIso', 'byUserId', 'reason']);
  });

  // @spec EVAL-DELETE-004, EVAL-API-015
  it('leaves deleted null on live rows, with includeDeleted=true mixing live and deleted drafts', async () => {
    const body = await listAs('admin', { includeDeleted: 'true' });
    const listed = body.data.map((row) => row.id);
    expect(listed).toEqual(expect.arrayContaining([ids.draftDeleted, ids.draftQas2, ids.draftLive, ids.submittedTop]));
    for (const row of body.data) {
      if (row.id === ids.draftDeleted || row.id === ids.draftQas2) expect(row.deleted, row.id).toMatchObject({ byUserId: expect.any(String) });
      else expect(row, row.id).toHaveProperty('deleted', null);
    }
  });

  // @spec EVAL-DELETE-004, EVAL-API-015
  it('never sends a deletion on the default list of any reader', async () => {
    for (const key of ['admin', 'qas', 'qas2', ...NO_DELETED_READERS]) {
      const body = await listAs(key);
      expect(idsOf({ body }), key).not.toContain(ids.draftDeleted);
      expect(idsOf({ body }), key).not.toContain(ids.draftQas2);
      for (const row of body.data) expect(row, `${key} ${row.id}`).toHaveProperty('deleted', null);
    }
  });
});

describe('after a restore', () => {
  // @spec EVAL-DELETE-004, EVAL-VIS-031, EVAL-API-015
  it('drops the restored draft from the deleted-only list and returns it to the default list with deleted null', async () => {
    s.h.advance(MINUTE_MS);
    expectOk(await s.h.act('qas', ids.draftDeleted, 'restoreDraft', {}), 'Restoring the draft as its QAS');

    expect(await idsAs('qas', { includeDeleted: 'only' })).toEqual([]);
    expect(await idsAs('admin', { includeDeleted: 'only' })).toEqual([ids.draftQas2]);
    const row = (await listAs('qas')).data.find((r) => r.id === ids.draftDeleted);
    expect(row).toBeDefined();
    expect(row).toHaveProperty('deleted', null);
  });
});
