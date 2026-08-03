// @vitest-environment node
//
// API tests for who sees what in the evaluation list, GET /api/evaluations
// (sub-slice 3a, area A4): the visibility matrix applied before pagination,
// drafts and deleted drafts, program scope on programCode, the
// opsAssigneeUserId history filter, My coaching's two groups, every filter,
// search match and cell computed from the reader's projection (the QA Lead's
// draft summary, the latest version view of a returned evaluation), counts
// after scope and the masked MRN.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// the matrix, the list rules, the two Operational Personnel rules, My
// coaching), docs/intent/reporting/reporting-design.md (All Evaluations List
// and Filters) and docs/intent/identity-access/identity-access-design.md
// (scope before counts; mrnMasked only in lists, none for a draft summary).
//
// Readers (eval-list-scenario.js, PIPELINE_ACCOUNTS): qas (author of every
// HAVEN record except draftQas2), qas2, qaLead, opsLead, director,
// opsPersonnel (coach of assignedOps, coachingDelivered, closedAccepted and,
// before the move, movedToOps2), ops2 (coach of movedToOps2 now), outsider
// (QAS in OTHER, author of otherSubmitted), multi (Operational Lead in HAVEN
// and OTHER) and admin.
//
// Assumptions where no design fixes the detail: a reader who may not see
// deleted drafts and sends includeDeleted=true gets 200 without them; a
// well-formed program code that does not exist answers like a program outside
// the caller's scope; a summary-projection row leaves every content field out
// or null and carries createdAtIso.
//
// Test data only: every name and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskMrn, normalizeMrn } from '../../../src/domain/masking.js';
import { attemptLiveState } from '../../../src/domain/sla.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { keysDeep } from '../../helpers/server/eval-pipeline-server.js';
import { idsOf, REWORK_CARE_NAVIGATOR, startEvalListScenario } from '../../helpers/server/eval-list-scenario.js';

const LIVE_DRAFTS = Object.freeze(['draftLive', 'draftNoEncounter', 'draftTwin', 'draftQas2']);
const HAVEN_NON_DRAFTS = Object.freeze([
  'submittedTop',
  'submittedRedFlag',
  'submittedCritical',
  'returned',
  'returnedToQas2',
  'assignedOps',
  'coachingDelivered',
  'closedAccepted',
  'closedNotEscalated',
  'movedToOps2',
]);

/** The scenario keys each reader sees in the list (no includeDeleted). */
const VISIBLE = Object.freeze({
  admin: [...LIVE_DRAFTS, ...HAVEN_NON_DRAFTS, 'otherSubmitted'],
  qas: ['draftLive', 'draftNoEncounter', 'draftTwin', ...HAVEN_NON_DRAFTS],
  qas2: ['draftQas2', 'returnedToQas2'],
  qaLead: [...LIVE_DRAFTS, ...HAVEN_NON_DRAFTS],
  opsLead: [...HAVEN_NON_DRAFTS],
  director: [...HAVEN_NON_DRAFTS],
  multi: [...HAVEN_NON_DRAFTS, 'otherSubmitted'],
  opsPersonnel: ['assignedOps', 'coachingDelivered', 'closedAccepted'],
  ops2: ['movedToOps2'],
  outsider: ['otherSubmitted'],
});

/** Fields a summary-projection draft row must leave out (or null). */
const CONTENT_FIELDS = Object.freeze([
  'careNavigatorId',
  'careNavigatorNameSnapshot',
  'score',
  'scoreClassification',
  'effectiveSeverity',
  'mrnMasked',
  'encounterTypeId',
  'encounterLocal',
  'encounterAtIso',
]);

let s;
let ids;

beforeAll(async () => {
  s = await startEvalListScenario();
  ids = s.ids;
}, 240000);

afterAll(async () => {
  await s?.close();
});

function idSet(...keys) {
  return keys.map((key) => ids[key]).sort();
}

function sorted(list) {
  return [...list].sort();
}

/** The row IDs as a reader, one page of up to 200, checked to answer 200. */
async function idsAs(key, query = {}) {
  const res = await s.listAs(key, { limit: 200, ...query });
  expect(res.status, `${key}: ${res.text}`).toBe(200);
  return idsOf(res);
}

async function rowsAs(key, query = {}) {
  const res = await s.listAs(key, { limit: 200, ...query });
  expect(res.status, `${key}: ${res.text}`).toBe(200);
  return res.body.data;
}

function blank(value) {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/** Every full MRN the scenario stored, raw and normalized. */
function storedMrns() {
  return Object.keys(ids).flatMap((key) => {
    const mrn = s.mrnOf(key);
    return mrn ? [mrn, normalizeMrn(mrn)] : [];
  });
}

describe('who sees which evaluations', () => {
  // @spec RPT-LIST-041, RPT-LIST-024, EVAL-VIS-015, IAM-APPLY-002, EVAL-API-010, EVAL-VIS-002
  it('lists for each reader exactly the evaluations visible to them, with meta.total counted after scope', async () => {
    for (const [key, keys] of Object.entries(VISIBLE)) {
      const { rows, pages } = await s.listAllAs(key, {}, { limit: 4 });
      expect(sorted(rows.map((r) => r.id)), key).toEqual(idSet(...keys));
      for (const page of pages) expect(page.body.meta.total, key).toBe(keys.length);
    }
  });

  // @spec RPT-LIST-041
  it('refuses the list without a session', async () => {
    const res = await s.h.anonymous().get('/api/evaluations');
    expectErrorEnvelope(res, { status: 401 });
  });

  // @spec EVAL-VIS-015
  it('keeps drafts out for every reader but the assigned QAS, QA Leads of the program and Administrators', async () => {
    for (const key of ['opsLead', 'director', 'opsPersonnel', 'ops2', 'multi', 'outsider']) {
      expect(await idsAs(key, { status: 'draft' }), key).toEqual([]);
    }
    expect(sorted(await idsAs('qas', { status: 'draft' }))).toEqual(idSet('draftLive', 'draftNoEncounter', 'draftTwin'));
    expect(await idsAs('qas2', { status: 'draft' })).toEqual([ids.draftQas2]);
    expect(sorted(await idsAs('qaLead', { status: 'draft' }))).toEqual(idSet(...LIVE_DRAFTS));
    expect(sorted(await idsAs('admin', { status: 'draft' }))).toEqual(idSet(...LIVE_DRAFTS));
  });

  // @spec RPT-LIST-024
  it('applies filters after visibility', async () => {
    expect(await idsAs('opsPersonnel', { status: 'closed' })).toEqual([ids.closedAccepted]);
    expect(await idsAs('qas2', { status: 'returned' })).toEqual([ids.returnedToQas2]);
    expect(await idsAs('outsider', { status: 'submitted' })).toEqual([ids.otherSubmitted]);
  });
});

describe('deleted drafts', () => {
  // @spec EVAL-VIS-016, EVAL-DELETE-004, RPT-LIST-023
  it('leaves a deleted draft out of every list unless includeDeleted=true', async () => {
    for (const key of ['qas', 'admin', 'qaLead']) {
      expect(await idsAs(key), key).not.toContain(ids.draftDeleted);
      expect(await idsAs(key, { status: 'draft' }), key).not.toContain(ids.draftDeleted);
      expect(await idsAs(key, { q: ids.draftDeleted }), key).toEqual([]);
    }
  });

  // @spec EVAL-VIS-016, EVAL-DELETE-004, RPT-LIST-023
  it('includes the deleted draft for its assigned QAS and Administrators only', async () => {
    expect(await idsAs('qas', { includeDeleted: 'true' })).toContain(ids.draftDeleted);
    expect(await idsAs('admin', { includeDeleted: 'true' })).toContain(ids.draftDeleted);
    for (const key of ['qaLead', 'qas2', 'opsLead', 'director', 'opsPersonnel']) {
      expect(await idsAs(key, { includeDeleted: 'true' }), key).not.toContain(ids.draftDeleted);
    }
  });
});

describe('program scope', () => {
  // @spec RPT-LIST-009
  it('intersects programCode with the caller scope', async () => {
    const havenOnly = await idsAs('qaLead', { programCode: 'HAVEN' });
    expect(sorted(await idsAs('qaLead', { programCode: 'HAVEN,OTHER' }))).toEqual(sorted(havenOnly));
    for (const row of await rowsAs('qaLead', { programCode: 'HAVEN,OTHER' })) expect(row.programCode).toBe('HAVEN');
    expect(await idsAs('multi', { programCode: 'OTHER' })).toEqual([ids.otherSubmitted]);
  });

  // @spec RPT-LIST-010
  it('answers a program outside scope with no rows and no error, like a program that does not exist', async () => {
    const outside = await s.listAs('qaLead', { programCode: 'OTHER' });
    const body = expectReadEnvelope(outside, { list: true });
    expect(body.data).toEqual([]);
    expect(body.meta.total).toBe(0);

    const unknown = await s.listAs('qaLead', { programCode: 'ZZZ' });
    expect(unknown.status).toBe(outside.status);
    expect(unknown.body.data).toEqual(outside.body.data);
    expect(unknown.body.meta.total).toBe(outside.body.meta.total);
    expect(unknown.body.meta.excluded).toEqual(outside.body.meta.excluded);
  });
});

describe('opsAssigneeUserId and My coaching', () => {
  // @spec RPT-LIST-014
  it('matches the assignment history within the caller visibility, never widening it', async () => {
    const coach = s.ACC.opsPersonnel.id;
    expect(sorted(await idsAs('opsLead', { opsAssigneeUserId: coach }))).toEqual(
      idSet('assignedOps', 'coachingDelivered', 'closedAccepted', 'movedToOps2'),
    );
    expect(await idsAs('opsLead', { opsAssigneeUserId: s.ACC.ops2.id })).toEqual([ids.movedToOps2]);
    // movedToOps2 was assigned to opsPersonnel once, but they no longer see it.
    expect(sorted(await idsAs('opsPersonnel', { opsAssigneeUserId: coach }))).toEqual(
      idSet('assignedOps', 'coachingDelivered', 'closedAccepted'),
    );
    // ops2 sees movedToOps2, whose history holds opsPersonnel.
    expect(await idsAs('ops2', { opsAssigneeUserId: coach })).toEqual([ids.movedToOps2]);
    expect(await idsAs('qaLead', { opsAssigneeUserId: coach })).not.toContain(ids.closedNotEscalated);
  });

  // @spec EVAL-VIS-030, RPT-LIST-045
  it('backs the My coaching groups: Active is the current assignments, Completed the accepted closures', async () => {
    const active = await rowsAs('opsPersonnel', { status: 'assigned_ops,coaching_delivered' });
    expect(sorted(active.map((r) => r.id))).toEqual(idSet('assignedOps', 'coachingDelivered'));
    for (const row of active) expect(row.assignedOpsUserId).toBe(s.ACC.opsPersonnel.id);
    expect(await idsAs('opsPersonnel', { status: 'closed' })).toEqual([ids.closedAccepted]);

    expect(await idsAs('ops2', { status: 'assigned_ops,coaching_delivered' })).toEqual([ids.movedToOps2]);
    expect(await idsAs('ops2', { status: 'closed' })).toEqual([]);
  });
});

describe('the reader projection drives matches and cells', () => {
  // @spec EVAL-VIS-023, IAM-IFACE-008, RPT-LIST-030, RPT-LIST-011
  it('matches a returned evaluation on the latest version for every reader but the assigned QAS', async () => {
    const reworkCn = s.fixture.careNavigators[REWORK_CARE_NAVIGATOR].id;
    const latestCn = s.fixture.careNavigators.avery.id;
    for (const key of ['qaLead', 'opsLead', 'director', 'admin']) {
      expect(await idsAs(key, { careNavigatorId: reworkCn }), key).not.toContain(ids.returned);
      expect(await idsAs(key, { careNavigatorId: latestCn }), key).toContain(ids.returned);
      const row = (await rowsAs(key)).find((r) => r.id === ids.returned);
      expect(row.careNavigatorId, key).toBe(latestCn);
    }
    expect(await idsAs('qas', { careNavigatorId: reworkCn })).toContain(ids.returned);
    const own = (await rowsAs('qas')).find((r) => r.id === ids.returned);
    expect(own.careNavigatorId).toBe(reworkCn);
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008, RPT-LIST-030
  it('matches a summary-projection draft only on ID, status, assigned QAS, SLA state and createdAtIso', async () => {
    const avery = s.fixture.careNavigators.avery.id;
    const leadByCn = await idsAs('qaLead', { careNavigatorId: avery });
    for (const key of LIVE_DRAFTS) expect(leadByCn, key).not.toContain(ids[key]);
    expect(leadByCn).toContain(ids.submittedTop);
    expect(await idsAs('qas', { careNavigatorId: avery })).toContain(ids.draftLive);

    expect(await idsAs('qaLead', { encounterTypeId: s.fixture.encounterTypes.inbound.id })).not.toContain(ids.draftLive);
    expect(await idsAs('qaLead', { qasUserId: s.ACC.qas2.id })).not.toContain(ids.draftQas2);

    expect(await idsAs('qaLead', { q: ids.draftLive })).toEqual([ids.draftLive]);
    expect(await idsAs('qaLead', { assignedQasUserId: s.ACC.qas2.id })).toContain(ids.draftQas2);
    const state = attemptLiveState(
      s.stored('draftLive').slaAttempts.find((a) => a.closedAtIso === null),
      s.h.clock.nowIso(),
    );
    expect(await idsAs('qaLead', { slaLiveState: state })).toContain(ids.draftLive);
  });

  // @spec RPT-LIST-030, RPT-LIST-046, EVAL-VIS-023
  it('sorts updatedAtIso from the reader projection, so the QA Lead summary-projection drafts, which carry it, sort among the other rows in both directions', async () => {
    for (const desc of [false, true]) {
      const rows = await rowsAs('qaLead', { sort: desc ? '-updatedAtIso' : 'updatedAtIso' });
      for (const key of LIVE_DRAFTS) expect(rows.map((r) => r.id), `desc ${desc}`).toContain(ids[key]);
      const times = rows.map((r) => Date.parse(s.h.evaluation(r.id).updatedAtIso));
      expect(times, `desc ${desc}`).toEqual([...times].sort((a, b) => (desc ? b - a : a - b)));
      // The drafts do not all sit at one end: some other row was updated before or after one of them.
      const draftTimes = LIVE_DRAFTS.map((key) => Date.parse(s.stored(key).updatedAtIso));
      const others = rows.filter((r) => !LIVE_DRAFTS.some((key) => ids[key] === r.id)).map((r) => Date.parse(s.h.evaluation(r.id).updatedAtIso));
      expect(others.some((t) => t > Math.min(...draftTimes)), `desc ${desc}`).toBe(true);
    }
    // The Administrator's full projections carry updatedAtIso too, and sort the same way.
    const admin = (await rowsAs('admin', { sort: 'updatedAtIso' })).map((r) => Date.parse(s.h.evaluation(r.id).updatedAtIso));
    expect(admin).toEqual([...admin].sort((a, b) => a - b));
  });

  // @spec RPT-LIST-046
  it('sorts by the encounter date of the reader projection: the QA Lead summary-projection drafts, blank there though stored with an encounter, last in both directions', async () => {
    expect(s.stored('draftLive').content.encounterLocal, 'the stored draft has an encounter').toBeTruthy();
    const split = (rows) => {
      const valued = rows.filter((r) => !blank(r.encounterLocal)).map((r) => r.id);
      const empty = rows.filter((r) => blank(r.encounterLocal)).map((r) => r.id);
      // Every row with a value comes first.
      expect(rows.map((r) => r.id)).toEqual([...valued, ...empty]);
      return { valued, empty };
    };
    const ascending = split(await rowsAs('qaLead', { sort: 'encounterDate' }));
    const descending = split(await rowsAs('qaLead', { sort: '-encounterDate' }));
    for (const { empty } of [ascending, descending]) {
      for (const key of LIVE_DRAFTS) expect(empty, key).toContain(ids[key]);
    }
    expect(ascending.empty).toContain(ids.draftLive);
    expect(ascending.valued.length).toBeGreaterThan(1);
    expect(descending.valued).toEqual([...ascending.valued].reverse());
    expect(descending.empty).toEqual([...ascending.empty].reverse());
  });

  // @spec RPT-LIST-031, IAM-MRN-004, EVAL-VIS-015
  it('fills a summary-projection draft row only with ID, status, assigned QAS, SLA, created time and updated time', async () => {
    const rows = await rowsAs('qaLead');
    for (const key of LIVE_DRAFTS) {
      const row = rows.find((r) => r.id === ids[key]);
      expect(row, key).toMatchObject({ id: ids[key], status: 'draft', assignedQasUserId: s.stored(key).assignedQasUserId });
      expect(row.createdAtIso, key).toBe(s.stored(key).createdAtIso);
      expect(row.updatedAtIso, key).toBe(s.stored(key).updatedAtIso);
      for (const field of CONTENT_FIELDS) expect(blank(row[field]), `${key}.${field}`).toBe(true);
      expect(blank(row.flags), `${key}.flags`).toBe(true);
    }
    const live = rows.find((r) => r.id === ids.draftLive);
    expect(live.activeAttempt.stageType).toBe('qas_submission');
  });
});

describe('search', () => {
  // @spec RPT-LIST-022
  it('matches an exact evaluation ID, never a partial one', async () => {
    expect(await idsAs('admin', { q: ids.submittedTop })).toEqual([ids.submittedTop]);
    expect(await idsAs('admin', { q: ids.submittedTop.slice(0, -1) })).toEqual([]);
  });

  // @spec RPT-LIST-022
  it('matches an exact normalized MRN where the projection holds content, with no partial match', async () => {
    const mrn = s.mrnOf('submittedTop');
    expect(await idsAs('admin', { q: mrn })).toEqual([ids.submittedTop]);
    expect(await idsAs('admin', { q: ` ${mrn.toLowerCase().replace(/-/g, ' ')} ` })).toEqual([ids.submittedTop]);
    expect(await idsAs('admin', { q: normalizeMrn(mrn).slice(-6) })).toEqual([]);
    expect(await idsAs('opsLead', { q: mrn })).toEqual([ids.submittedTop]);
  });

  // @spec RPT-LIST-022, EVAL-VIS-023, IAM-IFACE-008
  it('matches a summary-projection draft by ID only', async () => {
    const draftMrn = s.mrnOf('draftLive');
    expect(await idsAs('qas', { q: draftMrn })).toEqual([ids.draftLive]);
    expect(await idsAs('admin', { q: draftMrn })).toEqual([ids.draftLive]);
    expect(await idsAs('qaLead', { q: draftMrn })).toEqual([]);
    expect(await idsAs('qaLead', { q: ids.draftLive })).toEqual([ids.draftLive]);
  });
});

describe('MRN in lists', () => {
  // @spec IAM-MRN-004
  it('sends mrnMasked only, never the full MRN, and none for a summary-projection draft', async () => {
    const mrns = storedMrns();
    for (const key of Object.keys(VISIBLE)) {
      const rows = await rowsAs(key, { includeDeleted: 'true' });
      const text = JSON.stringify(rows);
      for (const mrn of mrns) expect(text.includes(mrn), `${key} row text holds an MRN`).toBe(false);
      expect(keysDeep(rows).has('mrn'), key).toBe(false);
      for (const row of rows) {
        const view = key === 'qaLead' && row.status === 'draft' ? 'summary' : 'full';
        const stored = s.h.evaluation(row.id);
        if (view === 'summary') expect(blank(row.mrnMasked), `${key} ${row.id}`).toBe(true);
        else expect(row.mrnMasked, `${key} ${row.id}`).toBe(maskMrn(stored.content.mrn));
      }
    }
  });
});

describe('counts after scope', () => {
  // @spec IAM-APPLY-002, RPT-LIST-020
  it('counts meta.excluded only over the evaluations the reader sees', async () => {
    const bound = { encounterFromDate: '2020-01-01' };
    const excluded = async (key) => {
      const res = await s.listAs(key, { limit: 200, ...bound });
      expect(res.status, res.text).toBe(200);
      return res.body.meta.excluded.missing_encounter_date ?? 0;
    };
    expect(await excluded('qas')).toBe(2);
    expect(await excluded('opsLead')).toBe(0);
    expect(await excluded('qas2')).toBe(0);
    expect(await excluded('outsider')).toBe(0);
  });

  // @spec IAM-APPLY-002
  it('never counts an evaluation outside scope in meta.total', async () => {
    const res = await s.listAs('qaLead', { status: 'submitted', limit: 1 });
    expect(res.status, res.text).toBe(200);
    expect(res.body.meta.total).toBe(3);
    const multi = await s.listAs('multi', { status: 'submitted', limit: 1 });
    expect(multi.body.meta.total).toBe(4);
  });
});
