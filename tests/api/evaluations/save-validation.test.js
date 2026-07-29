// @vitest-environment node
// HTTP tests for save-time validation of evaluation creates and `update`
// saves (sub-slice 2e, area A4): a half-finished draft always saves; patch
// shape and enum values; the encounter date-time bounds (a real wall-clock
// time in the evaluation timezone, not after now, not before
// `settings.evaluation.minEncounterDate`, default 2020-01-01); eligibility of
// a newly set Care Navigator and encounter type; stored references that were
// valid when stored and were deactivated since; a draft in a program made
// Inactive; every failing path in one response; and the frozen evaluation
// timezone against the program calendar's current zone.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Content,
// Evaluation timezone; Save-time validation, Evaluation settings and
// References; Configuration drift on drafts: a draft whose program has
// become Inactive can be saved; Programs Deactivated with Open Work),
// docs/intent/master-data/master-data-design.md (Program lifecycle; Care
// Navigator and encounter type eligibility) and
// docs/research/slice2-decisions-2b-2c.md C5 (parseLocalWallTime returns
// null for input that is not a real wall-clock time).
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js) on a store prepared through the MDATA
// API, the stub RECUR and NOTIF siblings and the manual clock at
// EVAL_START_ISO, Tuesday 2026-10-06T14:00Z (10:00 in New York, 09:00 in
// Chicago). The HAVEN QAS acts. Store edits (eval-store-edits.js) make the
// states slice 2 has no action for: an Inactive encounter type, an Inactive
// program, a saved `settings.evaluation` section and a program calendar
// moved to America/Chicago.
//
// Test data only: every name, MRN and identifier below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createBody,
  createDraft,
  draftContent,
  failingPaths,
  MRN,
  MRN_2,
  postCreate,
  postUpdate,
  rated,
  saveDraft,
} from '../../helpers/server/eval-scenarios.js';
import { setCalendarTimezone, setEncounterTypeStatus, setEvaluationSettings, setProgramStatus } from '../../helpers/server/eval-store-edits.js';
import { prepareEvalStore, reloadEvalServer, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const UNKNOWN_CN_ID = `CN-${testUlid(991, Date.parse('2026-09-01T00:00:00.000Z'))}`;
const UNKNOWN_ENT_ID = `ENT-${testUlid(992, Date.parse('2026-09-01T00:00:00.000Z'))}`;

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
});

afterEach(async () => {
  await closeAllTestServers();
});

function start(opts = {}) {
  return startEvalServer({ document: prepared.document, ...opts });
}

/** Starts a server on a copy of the prepared document after `edit(document)`. */
function startEdited(edit, opts = {}) {
  const document = structuredClone(prepared.document);
  edit(document);
  return startEvalServer({ document, ...opts });
}

describe('a half-finished draft always saves', () => {
  // @spec EVAL-SAVE-001
  it('saves content that fails the submission rules: no Care Navigator, a 1 without evidence or comment, N/A without justification, a flag without evidence', async () => {
    const server = await start();
    const created = await createDraft(server.client, {});
    expect(created.status).toBe('draft');

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      results: { L1: { rating: 1 }, L2: { rating: 'na' } },
      flags: { 'CF-01': {} },
    });

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const { content } = server.evaluation('EV-1001');
    expect(content.results.L1.rating).toBe(1);
    expect(content.results.L2.rating).toBe('na');
    expect(Object.keys(content.flags)).toEqual(['CF-01']);
    expect(content.careNavigatorId ?? null).toBeNull();
    expect(server.evaluation('EV-1001').status).toBe('draft');
  });
});

describe('patch shape and enum values', () => {
  // @spec EVAL-SAVE-003
  it('answers 422 on the exact path of a rating outside 1 to 5, "na" or null, and of a value of the wrong shape', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));
    const cases = {
      'rating 6': [{ results: { L1: { rating: 6 } } }, ['content.results.L1.rating']],
      'rating 0': [{ results: { L1: { rating: 0 } } }, ['content.results.L1.rating']],
      'rating 2.5': [{ results: { L1: { rating: 2.5 } } }, ['content.results.L1.rating']],
      'rating "5" as text': [{ results: { L1: { rating: '5' } } }, ['content.results.L1.rating']],
      'rating "NA" in capitals': [{ results: { L1: { rating: 'NA' } } }, ['content.results.L1.rating']],
      'a result that is not an object': [{ results: { L1: 5 } }, ['content.results.L1']],
      'results as an array': [{ results: [] }, ['content.results']],
      'a flag selection that is not an object or null': [{ flags: { 'CF-01': true } }, ['content.flags.CF-01']],
      'an MRN that is not text': [{ mrn: 12345 }, ['content.mrn']],
      'a commentSnippet that is not an object or null': [{ results: { L1: { commentSnippet: 'Greeting snippet' } } }, ['content.results.L1.commentSnippet']],
    };

    const outcomes = {};
    for (const [name, [patch]] of Object.entries(cases)) {
      const res = await postUpdate(server.client, 'EV-1001', 1, patch);
      outcomes[name] = { status: res.status, code: res.body?.error?.code, paths: failingPaths(res) };
    }
    const bodyNotObject = await server.client.action('evaluations', 'EV-1001', 'update', { baseVersion: 1, content: 'L1 rated 5' });
    outcomes['content that is not an object'] = { status: bodyNotObject.status, code: bodyNotObject.body?.error?.code, paths: failingPaths(bodyNotObject) };

    expect(outcomes).toEqual({
      ...Object.fromEntries(Object.entries(cases).map(([name, [, paths]]) => [name, { status: 422, code: 'VALIDATION_FAILED', paths }])),
      'content that is not an object': { status: 422, code: 'VALIDATION_FAILED', paths: ['content'] },
    });
    expect(server.evaluation('EV-1001').version).toBe(1);
  });

  // @spec EVAL-SAVE-003
  it('accepts every rating in range: 1 to 5, "na" and null', async () => {
    const server = await start();
    await createDraft(server.client, {});
    let version = 1;
    const stored = [];
    for (const rating of [1, 2, 3, 4, 5, 'na', null]) {
      const saved = await saveDraft(server.client, 'EV-1001', version, { results: { L1: { rating } } });
      version = saved.version;
      stored.push(server.evaluation('EV-1001').content.results.L1.rating);
    }
    expect(stored).toEqual([1, 2, 3, 4, 5, 'na', null]);
    expect(version).toBe(8);
  });
});

describe('encounter date-time bounds', () => {
  // @spec EVAL-SAVE-008
  it('answers 422 on content.encounterLocal for text that is not a real wall-clock time in America/New_York', async () => {
    const server = await start();
    await createDraft(server.client, { mrn: MRN });
    const values = [
      '2026-03-08T02:30', // the spring-forward gap in New York
      '2026-02-30T10:00',
      '2026-13-01T09:00',
      '2026-10-02T24:00',
      '2026-10-02T09:60',
      '2026-10-02 09:30',
      '2026-10-02T09:30:00',
      '2026-10-02T9:30',
      '02/10/2026 09:30',
      '',
      '1899-12-31T10:00', // years outside 1900 to 2200 do not parse
      '2201-01-01T10:00',
    ];

    const outcomes = {};
    const messages = {};
    for (const value of values) {
      const res = await postUpdate(server.client, 'EV-1001', 1, { encounterLocal: value });
      outcomes[value] = { status: res.status, paths: failingPaths(res) };
      messages[value] = res.body?.error?.fields?.['content.encounterLocal'];
    }

    expect(outcomes).toEqual(Object.fromEntries(values.map((v) => [v, { status: 422, paths: ['content.encounterLocal'] }])));
    // A parse failure, not the earliest-date or future rule, answers these.
    for (const value of ['2026-03-08T02:30', '1899-12-31T10:00', '2201-01-01T10:00']) {
      expect(messages[value], value).toBe('Enter a real date and time for the encounter.');
    }
    expect(server.evaluation('EV-1001').version).toBe(1);
    expect(server.evaluation('EV-1001').slaAttempts).toEqual([]);
  });

  // @spec EVAL-SAVE-008
  it('rejects the spring-forward gap on create too and creates nothing', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody(draftContent(fixture, { encounterLocal: '2026-03-08T02:30' })));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    expect(server.evaluations()).toEqual([]);
  });

  // @spec EVAL-SAVE-009
  it('rejects an encounter one minute after the current time and accepts the current minute', async () => {
    const server = await start();
    await createDraft(server.client, { mrn: MRN });

    const future = await postUpdate(server.client, 'EV-1001', 1, { encounterLocal: '2026-10-06T10:01' });
    expectErrorEnvelope(future, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    const tomorrow = await postUpdate(server.client, 'EV-1001', 1, { encounterLocal: '2026-10-07T09:00' });
    expectErrorEnvelope(tomorrow, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });

    const now = await saveDraft(server.client, 'EV-1001', 1, { encounterLocal: '2026-10-06T10:00' });
    expect(now.version).toBe(2);
    expect(server.evaluation('EV-1001').content.encounterAtIso).toBe('2026-10-06T14:00:00.000Z');
  });

  // @spec EVAL-SAVE-010, EVAL-SETTING-001
  it('applies the default minEncounterDate 2020-01-01 when no settings.evaluation section is saved', async () => {
    const server = await start();

    const before = await postCreate(server.client, createBody({ encounterLocal: '2019-12-31T23:59' }));
    expectErrorEnvelope(before, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });

    const onTheDate = await postCreate(server.client, createBody({ encounterLocal: '2020-01-01T00:00' }));
    expectActionEnvelope(onTheDate, { status: 201, primary: { id: 'EV-1001' } });

    const earlier = await postUpdate(server.client, 'EV-1001', 1, { encounterLocal: '2018-06-15T10:00' });
    expectErrorEnvelope(earlier, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    expect(server.evaluation('EV-1001').content.encounterLocal).toBe('2020-01-01T00:00');
  });

  // @spec EVAL-SETTING-001, EVAL-SAVE-010
  it('reads minEncounterDate from the saved settings.evaluation section', async () => {
    const server = await startEdited((document) => setEvaluationSettings(document, { minEncounterDate: '2024-01-01' }));

    const before = await postCreate(server.client, createBody({ encounterLocal: '2023-12-31T23:59' }));
    expectErrorEnvelope(before, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    const oldDefault = await postCreate(server.client, createBody({ encounterLocal: '2020-06-01T09:00' }));
    expectErrorEnvelope(oldDefault, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });

    const onTheDate = await postCreate(server.client, createBody({ encounterLocal: '2024-01-01T00:00' }));
    expectActionEnvelope(onTheDate, { status: 201, primary: { id: 'EV-1001' } });
    expect(server.evaluation('EV-1001').content.encounterAtIso).toBe('2024-01-01T05:00:00.000Z');
  });
});

describe('every failing path in one response', () => {
  // @spec EVAL-SAVE-002
  it('rejects the whole save with every failing business rule path and keeps the stored draft unchanged', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      mrn: MRN_2,
      encounterLocal: '2026-10-06T10:05',
      careNavigatorId: fixture.careNavigators.casey.id,
      encounterTypeId: fixture.encounterTypes.otherIntake.id,
      results: { L2: rated(3), L4: rated(4) },
    });

    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['content.encounterLocal', 'content.careNavigatorId', 'content.encounterTypeId', 'content.results.L4'],
    });
    const stored = server.evaluation('EV-1001');
    expect(stored.version).toBe(1);
    expect(stored.content.mrn).toBe(MRN);
    expect(Object.keys(stored.content.results)).toEqual(['L1']);
  });

  // @spec EVAL-SAVE-002, EVAL-SAVE-003
  it('lists every failing shape path in one response', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      colour: 'blue',
      results: { L1: { rating: 7 }, L2: { rating: 'NA' } },
    });

    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['content.colour', 'content.results.L1.rating', 'content.results.L2.rating'],
    });
    expect(server.evaluation('EV-1001').version).toBe(1);
  });
});

describe('eligibility of newly set references', () => {
  // @spec EVAL-SAVE-011
  it('answers 422 on content.careNavigatorId for an Inactive, another program\'s or a nonexistent Care Navigator, and accepts an Active one assigned to the program', async () => {
    const server = await start();
    await createDraft(server.client, { mrn: MRN });
    const { casey, emery, blake } = fixture.careNavigators;

    const outcomes = {};
    for (const [name, id] of [
      ['inactive', casey.id],
      ['other program only', emery.id],
      ['nonexistent', UNKNOWN_CN_ID],
    ]) {
      const res = await postUpdate(server.client, 'EV-1001', 1, { careNavigatorId: id });
      outcomes[name] = { status: res.status, code: res.body?.error?.code, paths: failingPaths(res) };
    }
    expect(outcomes).toEqual({
      inactive: { status: 422, code: 'VALIDATION_FAILED', paths: ['content.careNavigatorId'] },
      'other program only': { status: 422, code: 'VALIDATION_FAILED', paths: ['content.careNavigatorId'] },
      nonexistent: { status: 422, code: 'VALIDATION_FAILED', paths: ['content.careNavigatorId'] },
    });

    const ok = await saveDraft(server.client, 'EV-1001', 1, { careNavigatorId: blake.id });
    expect(ok.version).toBe(2);
    expect(server.evaluation('EV-1001').content).toMatchObject({ careNavigatorId: blake.id, careNavigatorNameSnapshot: 'Blake Both' });
  });

  // @spec EVAL-SAVE-011
  it('checks the Care Navigator of a create the same way', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody({ careNavigatorId: fixture.careNavigators.casey.id }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.careNavigatorId'] });
    expect(server.evaluations()).toEqual([]);
  });

  // @spec EVAL-SAVE-012
  it('answers 422 on content.encounterTypeId for an Inactive entry, another program\'s entry or a nonexistent ID, and accepts an Active entry', async () => {
    const { outbound, otherIntake, transfer } = fixture.encounterTypes;
    const server = await startEdited((document) => setEncounterTypeStatus(document, 'HAVEN', outbound.id, 'inactive'));
    await createDraft(server.client, { mrn: MRN });

    const outcomes = {};
    for (const [name, id] of [
      ['inactive entry', outbound.id],
      ['other program entry', otherIntake.id],
      ['nonexistent', UNKNOWN_ENT_ID],
    ]) {
      const res = await postUpdate(server.client, 'EV-1001', 1, { encounterTypeId: id });
      outcomes[name] = { status: res.status, code: res.body?.error?.code, paths: failingPaths(res) };
    }
    expect(outcomes).toEqual({
      'inactive entry': { status: 422, code: 'VALIDATION_FAILED', paths: ['content.encounterTypeId'] },
      'other program entry': { status: 422, code: 'VALIDATION_FAILED', paths: ['content.encounterTypeId'] },
      nonexistent: { status: 422, code: 'VALIDATION_FAILED', paths: ['content.encounterTypeId'] },
    });

    const ok = await saveDraft(server.client, 'EV-1001', 1, { encounterTypeId: transfer.id });
    expect(ok.version).toBe(2);
    expect(server.evaluation('EV-1001').content).toMatchObject({ encounterTypeId: transfer.id, encounterTypeNameSnapshot: 'Warm transfer' });
  });
});

describe('stored references deactivated since', () => {
  // @spec EVAL-SAVE-013, EVAL-SAVE-014
  it('saves a draft whose stored Care Navigator and encounter type were deactivated after they were stored, and still checks a newly set one', async () => {
    const first = await start({ signIn: ['qas', 'admin'] });
    const { blake, casey } = fixture.careNavigators;
    const { outbound } = fixture.encounterTypes;
    await createDraft(first.client, draftContent(fixture, { careNavigatorId: blake.id, encounterTypeId: outbound.id }));

    // The Administrator deactivates the stored Care Navigator through MDATA's action.
    const admin = await first.as('admin');
    const deactivated = await admin.action('careNavigators', blake.id, 'deactivate', { baseVersion: blake.version });
    expect(deactivated.status).toBe(200);
    expect(first.repo.get('careNavigators', blake.id).status).toBe('inactive');

    // The stored encounter type entry is deactivated by a store edit.
    const { server } = await reloadEvalServer(first, {
      edit: (document, { atIso }) => setEncounterTypeStatus(document, 'HAVEN', outbound.id, 'inactive', { atIso }),
    });
    expect(server.repo.get('careNavigators', blake.id).status).toBe('inactive');

    const saved = await saveDraft(server.client, 'EV-1001', 1, { mrn: MRN_2, overallComment: 'Draft notes kept for later.' });
    expect(saved.version).toBe(2);
    expect(server.evaluation('EV-1001').content).toMatchObject({
      careNavigatorId: blake.id,
      careNavigatorNameSnapshot: 'Blake Both',
      encounterTypeId: outbound.id,
      encounterTypeNameSnapshot: 'Outbound follow-up',
      mrn: MRN_2,
    });

    // Re-sending the same stored, now inactive, references is not setting them anew.
    const resent = await saveDraft(server.client, 'EV-1001', 2, { careNavigatorId: blake.id, encounterTypeId: outbound.id });
    expect(resent.version).toBe(3);
    expect(server.evaluation('EV-1001').content).toMatchObject({ careNavigatorId: blake.id, encounterTypeId: outbound.id });

    const newlyInactive = await postUpdate(server.client, 'EV-1001', 3, { careNavigatorId: casey.id });
    expectErrorEnvelope(newlyInactive, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.careNavigatorId'] });
    expect(server.evaluation('EV-1001').content.careNavigatorId).toBe(blake.id);
  });
});

describe('a draft in an Inactive program', () => {
  // @spec EVAL-SAVE-015
  it('saves a draft after its program was made Inactive, while a new create in that program is refused', async () => {
    const first = await start();
    await createDraft(first.client, draftContent(fixture));
    const { server } = await reloadEvalServer(first, {
      edit: (document, { atIso }) => setProgramStatus(document, 'HAVEN', 'inactive', { atIso }),
    });
    expect(server.repo.get('programs', 'HAVEN').status).toBe('inactive');

    const res = await postUpdate(server.client, 'EV-1001', 1, { mrn: MRN_2, results: { L2: rated(3) } });

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    expect(server.evaluation('EV-1001')).toMatchObject({ status: 'draft', programCode: 'HAVEN' });
    expect(server.evaluation('EV-1001').content.mrn).toBe(MRN_2);

    const create = await postCreate(server.client, createBody(draftContent(fixture)));
    expectErrorEnvelope(create, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
    expect(server.evaluations().map((e) => e.id)).toEqual(['EV-1001']);
  });
});

describe('the evaluation timezone', () => {
  // @spec EVAL-REC-050, EVAL-REC-017
  it('parses and bounds an existing draft in its frozen America/New_York zone, and an uncreated form in the calendar\'s current zone', async () => {
    const first = await start();
    await createDraft(first.client, { mrn: MRN });
    expect(first.evaluation('EV-1001').content.timezone).toBe('America/New_York');

    // 14:45Z is 10:45 in New York and 09:45 in Chicago.
    const { server } = await reloadEvalServer(first, {
      clockIso: '2026-10-06T14:45:00.000Z',
      edit: (document, { atIso }) => setCalendarTimezone(document, 'HAVEN', 'America/Chicago', { atIso }),
    });

    // Existing draft: 10:30 is in the past in New York (14:30Z), so it saves.
    const saved = await saveDraft(server.client, 'EV-1001', 1, { encounterLocal: '2026-10-06T10:30' });
    expect(saved.version).toBe(2);
    expect(server.evaluation('EV-1001').content).toMatchObject({
      timezone: 'America/New_York',
      encounterLocal: '2026-10-06T10:30',
      encounterAtIso: '2026-10-06T14:30:00.000Z',
    });

    // Uncreated form: 10:30 in Chicago is 15:30Z, after now.
    const futureInChicago = await postCreate(server.client, createBody({ encounterLocal: '2026-10-06T10:30' }));
    expectErrorEnvelope(futureInChicago, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });

    const created = await postCreate(server.client, createBody({ encounterLocal: '2026-10-06T09:30' }));
    expectActionEnvelope(created, { status: 201, primary: { id: 'EV-1002' } });
    expect(server.evaluation('EV-1002').content).toMatchObject({
      timezone: 'America/Chicago',
      encounterLocal: '2026-10-06T09:30',
      encounterAtIso: '2026-10-06T14:30:00.000Z',
    });
    expect(server.evaluation('EV-1001').content.timezone).toBe('America/New_York');
  });

  // The duplicate key of an existing draft is computed in its frozen zone, not the calendar's current one.
  // @spec EVAL-REC-050, EVAL-DUP-003
  it('keeps the duplicate key of an existing America/New_York draft in its frozen zone after the calendar moves to America/Chicago', async () => {
    const first = await start();
    await createDraft(first.client, draftContent(fixture, { encounterLocal: '2026-10-02T09:30' }));
    await createDraft(first.client, draftContent(fixture, { encounterLocal: '2026-10-02T09:45' }));
    expect(first.evaluation('EV-1002').content.timezone).toBe('America/New_York');

    const { server } = await reloadEvalServer(first, {
      edit: (document, { atIso }) => setCalendarTimezone(document, 'HAVEN', 'America/Chicago', { atIso }),
    });

    // EV-1002's encounter moved to 09:30 is EV-1001's minute in New York (13:30Z); read in Chicago it would be 14:30Z.
    const res = await server.client.query('evaluations', 'submitPreview', { evaluationId: 'EV-1002', contentPatch: { encounterLocal: '2026-10-02T09:30' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.duplicateMatches.map((match) => match.id)).toEqual(['EV-1001']);

    // Without the patch the two minutes differ, so nothing matches.
    const apart = await server.client.query('evaluations', 'submitPreview', { evaluationId: 'EV-1002' });
    expect(apart.status, JSON.stringify(apart.body)).toBe(200);
    expect(apart.body.data.duplicateMatches).toEqual([]);
  });
});
