// @vitest-environment node
//
// API tests for the records search read model (sub-slice 3a, area A8):
// POST /api/search/queries/records with the body `{ q, types?, limit? }`,
// served by `searchRecords(ctx, actor, body)` in server/readmodels/search.js
// and registered by server/components/work.js.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Global Search and Command Palette: Search read model),
// docs/intent/identity-access/identity-access-design.md (MRN rules: search
// results carry `mrnMasked` only, matching is exact on the normalized value,
// each result says whether it matched by ID or by MRN; `normalizeMrn` and
// `maskMrn` in src/domain/masking.js),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// the reader matrix, the summary projection of a draft for a QA Lead, the
// latest version view of a returned evaluation for every reader but the
// assigned QAS, and "Every content-derived ... search match ... is computed
// from the reader's projection"), docs/intent/data-platform/
// data-platform-design.md (query endpoints: read-only, no Idempotency-Key,
// `200 { data, meta }`; the request pipeline: session, Origin, X-Request-Id;
// error envelope with body field paths) and decision G9 of
// docs/research/slice3/decisions-3.md (`limit` defaults to 5, maximum 50).
//
// The server is the whole production assembly (startSeededAppServer) on a
// copy of the default full seed (seed-runner.js fullSeed), plus the `work`
// component when the seeded assembly does not list it yet. Every record a
// test uses is selected from the store by query, never by a fixed ID. One
// store edit is made through the real API in beforeAll: the assigned QAS
// saves a rework of a `returned` evaluation that names another Care
// Navigator, so its working copy and its latest version differ.
//
// Assumptions where no design fixes the detail:
//   - result `type` and `entity.type` are the shared entity keys
//     (`evaluation`, `care_navigator`, `recurrence_case`, `program`, `user`)
//     and `flag` for MDATA flags; `entity.id` is the record ID (the program
//     code for a program, as in `routeFor`);
//   - the limit applies to each group's items, and `total` counts every
//     match of the group before the limit;
//   - a Care Navigator name is searched with the whole name, which every
//     matching rule (equality or containment, any case) finds; the chosen
//     Care Navigators have names that no other Care Navigator name contains;
//   - a match on a recurrence case's Care Navigator is `matchedBy: name`
//     and one on its flag code `matchedBy: code`;
//   - `secondary` is text or null.
// Not asserted: the order of groups and items, the label wording, whether a
// permitted type with no match is returned as an empty group, and whether
// deleted drafts are searchable (the Care Navigators used for counts have no
// deleted evaluation).
//
// Test data only: the seeded store, its names and MRNs are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { register as registerWork } from '../../../server/components/work.js';
import { searchRecords } from '../../../server/readmodels/search.js';
import { CAPABILITY_MATRIX } from '../../../src/domain/capabilities.js';
import { maskMrn, normalizeMrn } from '../../../src/domain/masking.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { keysDeep } from '../../helpers/server/eval-pipeline-server.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, seededAppComponents, startSeededAppServer } from '../../helpers/server/seeded-server.js';

const SEARCH_PATH = '/api/search/queries/records';
const MATCHED_BY = Object.freeze(['id', 'mrn', 'name', 'code', 'email']);
const ITEM_KEYS = Object.freeze(['entity', 'label', 'secondary', 'matchedBy', 'mrnMasked']);

/** Each result type and the capability its record route needs (UI-NAV route table). */
const TYPE_CAPABILITY = Object.freeze({
  evaluation: 'evaluation.read',
  care_navigator: 'careNavigator.profile.read',
  recurrence_case: 'recurrence.read',
  program: 'masterdata.manage',
  flag: 'masterdata.manage',
  user: 'users.manage',
});

let server;
const sessions = {};
/** Records chosen in beforeAll (see pick functions below). */
const pick = {};

// --- store reads ------------------------------------------------------------------------------

function records(collection) {
  return server.records(collection);
}

function evaluations() {
  return records('evaluations');
}

function storedEvaluation(id) {
  return evaluations().find((e) => e.id === id);
}

function latestContent(evaluation) {
  return evaluation.versions.at(-1)?.content ?? null;
}

/** A Care Navigator whose name no other Care Navigator name contains, and which contains none. */
function hasDistinctName(cn) {
  const name = cn.name.toLowerCase();
  return records('careNavigators').every((other) => other.id === cn.id || (!other.name.toLowerCase().includes(name) && !name.includes(other.name.toLowerCase())));
}

/** How many evaluations carry an MRN with the same normalized value. */
function mrnCount(mrn) {
  const key = normalizeMrn(mrn);
  return evaluations().filter((e) => e.content?.mrn && normalizeMrn(e.content.mrn) === key).length;
}

/** The roles whose capabilities include `capability`. */
function holds(role, capability) {
  return CAPABILITY_MATRIX[capability].includes(role);
}

/**
 * Evaluation visibility for Operational Personnel (EVAL Visibility matrix):
 * in the program, and assigned to them in assigned_ops or coaching_delivered,
 * or closed as coaching_accepted on their response.
 */
function opsCanSee(evaluation, user) {
  if (evaluation.deleted) return false;
  if (!user.programCodes.includes(evaluation.programCode)) return false;
  if (['assigned_ops', 'coaching_delivered'].includes(evaluation.status)) return evaluation.assignedOpsUserId === user.id;
  return evaluation.status === 'closed' && evaluation.closure?.kind === 'coaching_accepted' && evaluation.coachingResponse?.submittedByUserId === user.id;
}

/**
 * The Care Navigators Operational Personnel may see (identity-access design,
 * IAM-VIS-007 to 009): those named on an evaluation of their programs that
 * lists them among its Operations assignees, in the view they receive (the
 * latest version for a returned evaluation), its versions and its Care
 * Navigator corrections.
 */
function opsCareNavigatorIds(user) {
  const ids = new Set();
  for (const e of evaluations()) {
    if (!user.programCodes.includes(e.programCode) || !(e.opsAssigneeUserIds ?? []).includes(user.id)) continue;
    const view = e.status === 'returned' ? latestContent(e) : e.content;
    const named = [
      view?.careNavigatorId,
      ...(e.versions ?? []).map((v) => v.content?.careNavigatorId),
      ...(e.careNavigatorCorrectionHistory ?? []).flatMap((h) => [h.fromCareNavigatorId, h.toCareNavigatorId]),
    ];
    for (const id of named) if (id) ids.add(id);
  }
  return ids;
}

// --- requests ---------------------------------------------------------------------------------

function searchRaw(role, body, opts) {
  return sessions[role].client.query('search', 'records', body, opts);
}

/**
 * Searches as a role, checks the response shape every search result must
 * have, and returns `data`.
 */
async function search(role, body) {
  const res = await searchRaw(role, body);
  return expectSearchBody(res, body).data;
}

// @spec UI-NAV-SEARCH-004, UI-NAV-SEARCH-005, UI-NAV-SEARCH-006, IAM-MRN-005
function expectSearchBody(res, body = {}) {
  expect(res.status, res.text).toBe(200);
  expect(Object.keys(res.body).sort()).toEqual(['data', 'meta']);
  expect(Object.keys(res.body.data)).toEqual(['groups']);
  expect(Array.isArray(res.body.data.groups)).toBe(true);
  const limit = body.limit ?? 5;
  const seen = new Set();
  for (const group of res.body.data.groups) {
    expect(Object.keys(group).sort()).toEqual(['items', 'total', 'type']);
    expect(Object.keys(TYPE_CAPABILITY)).toContain(group.type);
    expect(seen.has(group.type), `group ${group.type} appears twice`).toBe(false);
    seen.add(group.type);
    if (body.types) expect(body.types).toContain(group.type);
    expect(Number.isInteger(group.total)).toBe(true);
    expect(group.total).toBeGreaterThanOrEqual(group.items.length);
    expect(group.items.length).toBeLessThanOrEqual(limit);
    for (const item of group.items) {
      for (const key of Object.keys(item)) expect(ITEM_KEYS).toContain(key);
      // A flag reference carries extra.programCode for routeFor, or no extra when the flag offers no program (UI-NAV-SEARCH-022).
      if (group.type === 'flag' && Object.hasOwn(item.entity, 'extra')) {
        expect(Object.keys(item.entity).sort()).toEqual(['extra', 'id', 'type']);
        expect(Object.keys(item.entity.extra)).toEqual(['programCode']);
        expect(typeof item.entity.extra.programCode).toBe('string');
      } else {
        expect(Object.keys(item.entity).sort()).toEqual(['id', 'type']);
      }
      expect(item.entity.type).toBe(group.type);
      expect(typeof item.entity.id).toBe('string');
      expect(typeof item.label).toBe('string');
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.secondary === null || typeof item.secondary === 'string').toBe(true);
      expect(MATCHED_BY).toContain(item.matchedBy);
      if (Object.hasOwn(item, 'mrnMasked')) {
        expect(group.type).toBe('evaluation');
        // IAM's maskMrn: four bullets, then a space and the last 4 normalized characters for an MRN of 8 or more.
        expect(item.mrnMasked).toMatch(/^••••( \S{4})?$/u);
      }
    }
  }
  // No full MRN under any key (masked values only).
  expect(keysDeep(res.body).has('mrn')).toBe(false);
  return res.body;
}

function groupOf(data, type) {
  return data.groups.find((g) => g.type === type) ?? null;
}

function itemOf(data, type, id) {
  return groupOf(data, type)?.items.find((item) => item.entity.id === id) ?? null;
}

function evaluationIds(data) {
  return (groupOf(data, 'evaluation')?.items ?? []).map((item) => item.entity.id);
}

/** An evaluation-only search with room for every match of the chosen Care Navigators. */
async function evaluationSearch(role, q) {
  const data = await search(role, { q, types: ['evaluation'], limit: 50 });
  const group = groupOf(data, 'evaluation');
  // Precondition: every match fits in one page, so an absent ID was not cut by the limit.
  if (group) expect(group.total, `matches of ${q} for ${role}`).toBeLessThanOrEqual(50);
  return data;
}

// --- setup ------------------------------------------------------------------------------------

beforeAll(async () => {
  const hasWork = seededAppComponents().some((component) => component.key === 'work');
  server = await startSeededAppServer({ run: await fullSeed(), extra: hasWork ? [] : [{ key: 'work', register: registerWork }] });
  for (const role of SEEDED_ROLE_KEYS) sessions[role] = await server.signInAs(role);

  const qas = sessions.qas.user;
  const all = evaluations();

  // A submitted, full-projection evaluation with an MRN no other evaluation shares.
  pick.submitted = all.find((e) => e.status === 'submitted' && !e.deleted && e.content?.mrn && normalizeMrn(e.content.mrn).length >= 8 && mrnCount(e.content.mrn) === 1);
  // A live draft of the seeded QAS with an MRN and a Care Navigator: a summary projection for the QA Lead.
  pick.draft = all.find(
    (e) => e.status === 'draft' && !e.deleted && e.assignedQasUserId === qas.id && e.content?.mrn && e.content?.careNavigatorId && mrnCount(e.content.mrn) === 1,
  );
  // A returned evaluation assigned to the seeded QAS.
  pick.returned = all.find((e) => e.status === 'returned' && !e.deleted && e.assignedQasUserId === qas.id && e.versions.length > 0);
  expect(pick.submitted, 'a submitted evaluation with a unique MRN in the seed').toBeTruthy();
  expect(pick.draft, 'a live draft with an MRN and a Care Navigator in the seed').toBeTruthy();
  expect(pick.returned, 'a returned evaluation of the seeded QAS in the seed').toBeTruthy();

  const cns = records('careNavigators');
  const deletedCnIds = new Set(all.filter((e) => e.deleted).map((e) => e.content?.careNavigatorId));
  pick.oldCn = cns.find((cn) => cn.id === latestContent(pick.returned).careNavigatorId);
  pick.newCn = cns.find(
    (cn) => cn.status === 'active' && !cn.deleted && cn.id !== pick.oldCn.id && cn.programCodes.includes(pick.returned.programCode) && hasDistinctName(cn) && !deletedCnIds.has(cn.id),
  );
  expect(hasDistinctName(pick.oldCn), `${pick.oldCn.name} is a distinct name`).toBe(true);
  expect(pick.newCn, 'another active Care Navigator for the rework').toBeTruthy();

  // The rework save: the working copy names newCn, the latest version keeps oldCn.
  const saved = await sessions.qas.client.action('evaluations', pick.returned.id, 'update', {
    baseVersion: pick.returned.version,
    content: { careNavigatorId: pick.newCn.id },
  });
  expect(saved.status, saved.text).toBe(200);
  const reworked = storedEvaluation(pick.returned.id);
  expect(reworked.status).toBe('returned');
  expect(reworked.content.careNavigatorId).toBe(pick.newCn.id);
  expect(latestContent(reworked).careNavigatorId).toBe(pick.oldCn.id);

  // A Care Navigator for exact counts: distinct name, no deleted evaluation, every evaluation full for the Administrator.
  pick.countCn = cns.find((cn) => {
    if (!hasDistinctName(cn) || deletedCnIds.has(cn.id) || cn.id === pick.oldCn.id || cn.id === pick.newCn.id) return false;
    const mine = evaluations().filter((e) => e.content?.careNavigatorId === cn.id || latestContent(e)?.careNavigatorId === cn.id);
    return mine.length > 5 && mine.length <= 50 && mine.every((e) => e.status !== 'returned' && e.status !== 'draft');
  });
  expect(pick.countCn, 'a Care Navigator with 6 to 50 evaluations, none draft or returned').toBeTruthy();

  // A Care Navigator of an evaluation in Operations for the seeded Operational Personnel user.
  const ops = sessions.ops_personnel.user;
  const inOps = all.find((e) => opsCanSee(e, ops) && e.status !== 'closed');
  expect(inOps, 'an evaluation assigned to the seeded Operational Personnel user').toBeTruthy();
  pick.opsCn = cns.find((cn) => cn.id === inOps.content.careNavigatorId);
  expect(hasDistinctName(pick.opsCn)).toBe(true);

  pick.case = records('recurrenceCases')[0];
  pick.flag = records('flags').find((f) => !f.deleted);
  pick.program = records('programs')[0];
  pick.qaLeadUser = records('users').find((u) => u.id === sessions.qa_lead.user.id);
  expect(pick.case && pick.flag && pick.program && pick.qaLeadUser).toBeTruthy();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

// --- endpoint ---------------------------------------------------------------------------------

describe('POST /api/search/queries/records', () => {
  // @spec UI-NAV-SEARCH-001, UI-NAV-SEARCH-002, UI-NAV-SEARCH-005
  it('answers a { q, types, limit } body with the groups envelope and writes nothing, with no Idempotency-Key', async () => {
    const rev = server.repo.storeRev();
    const idempotency = records('idempotencyRecords').length;
    const audit = records('auditEvents').length;

    const res = await searchRaw('administrator', { q: pick.countCn.name, types: ['evaluation', 'care_navigator'], limit: 10 });
    const body = expectSearchBody(res, { types: ['evaluation', 'care_navigator'], limit: 10 });
    expect(groupOf(body.data, 'evaluation').items.length).toBeGreaterThan(5);
    expect(itemOf(body.data, 'care_navigator', pick.countCn.id)).toBeTruthy();

    // A body with q alone is a complete request.
    expectSearchBody(await searchRaw('administrator', { q: pick.countCn.name }));

    expect(server.repo.storeRev()).toBe(rev);
    expect(records('idempotencyRecords')).toHaveLength(idempotency);
    expect(records('auditEvents')).toHaveLength(audit);
  });

  // @spec UI-NAV-SEARCH-001, UI-NAV-SEARCH-021
  it('limits each group to 5 items by default and to the limit sent, with total counting every match', async () => {
    const byDefault = await search('administrator', { q: pick.countCn.name });
    const group = groupOf(byDefault, 'evaluation');
    expect(group.total).toBeGreaterThan(5);
    expect(group.items).toHaveLength(5);

    const two = groupOf(await search('administrator', { q: pick.countCn.name, limit: 2 }), 'evaluation');
    expect(two.items).toHaveLength(2);
    expect(two.total).toBe(group.total);

    const wide = groupOf(await search('administrator', { q: pick.countCn.name, limit: 50 }), 'evaluation');
    expect(wide.items).toHaveLength(group.total);
  });

  // @spec UI-NAV-SEARCH-001
  it('returns only the requested types', async () => {
    const data = await search('administrator', { q: pick.countCn.name, types: ['care_navigator'] });
    expect(data.groups.map((g) => g.type)).toEqual(['care_navigator']);
    expect(itemOf(data, 'care_navigator', pick.countCn.id)).toBeTruthy();
  });

  // @spec UI-NAV-SEARCH-015, UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('refuses a q shorter than 2 characters after trimming with 422 VALIDATION_FAILED at fields.q', async () => {
    for (const q of ['', 'a', '  b  ', '    ']) {
      expectErrorEnvelope(await searchRaw('administrator', { q }), { status: 422, code: 'VALIDATION_FAILED', fields: ['q'] });
    }
    expectErrorEnvelope(await searchRaw('administrator', {}), { status: 422, code: 'VALIDATION_FAILED', fields: ['q'] });
    expectErrorEnvelope(await searchRaw('administrator', { q: 'ab', limit: 51 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['limit'] });
    expectErrorEnvelope(await searchRaw('administrator', { q: 'ab', types: ['widget'] }), { status: 422, code: 'VALIDATION_FAILED', fields: ['types.0'] });
    expectErrorEnvelope(await searchRaw('administrator', { q: 'ab', mrn: 'x' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['mrn'] });
  });

  // @spec UI-NAV-SEARCH-015, UI-NAV-SEARCH-007
  it('accepts a whole record ID with surrounding spaces and matches it by ID', async () => {
    const data = await search('administrator', { q: `  ${pick.submitted.id}  ` });
    expect(itemOf(data, 'evaluation', pick.submitted.id)?.matchedBy).toBe('id');
  });

  // @spec UI-NAV-SEARCH-017
  it('runs in the request pipeline: a session, an allowed Origin and a request ID', async () => {
    expect(typeof searchRecords).toBe('function');

    const anonymous = server.anonymous();
    expectErrorEnvelope(await anonymous.query('search', 'records', { q: pick.countCn.name }), { status: 401, code: 'UNAUTHENTICATED' });

    const noOrigin = await sessions.administrator.client.raw('POST', SEARCH_PATH, { body: { q: pick.countCn.name }, omitOrigin: true });
    expectErrorEnvelope(noOrigin, { status: 403, code: 'ORIGIN_REJECTED' });

    const ok = await searchRaw('administrator', { q: pick.countCn.name });
    expect(ok.status).toBe(200);
    expect(ok.headers['x-request-id']).toEqual(expect.any(String));
  });

  // @spec UI-NAV-SEARCH-018
  it('never writes the search text to a log line, for an answered or a refused search', async () => {
    const mrn = pick.submitted.content.mrn;
    const spaced = ` ${mrn.toLowerCase()} `;
    const refusedText = 'Quolloway Zephrine';
    const before = server.logs.length;

    expect((await searchRaw('administrator', { q: mrn })).status).toBe(200);
    expect((await searchRaw('qa_lead', { q: spaced })).status).toBe(200);
    expect((await searchRaw('qas', { q: pick.countCn.name })).status).toBe(200);
    expectErrorEnvelope(await searchRaw('administrator', { q: refusedText, limit: 51 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['limit'] });

    const text = JSON.stringify(server.logs.slice(before));
    expect(text).toContain(SEARCH_PATH);
    for (const secret of [mrn, mrn.toLowerCase(), normalizeMrn(mrn), pick.countCn.name, refusedText]) {
      expect(text, secret).not.toContain(secret);
    }
  });
});

// --- evaluations ------------------------------------------------------------------------------

describe('evaluation matches', () => {
  // @spec UI-NAV-SEARCH-007, UI-NAV-SEARCH-006, IAM-MRN-007
  it('matches an evaluation by its ID and states matchedBy id', async () => {
    const data = await search('qa_lead', { q: pick.submitted.id });
    const item = itemOf(data, 'evaluation', pick.submitted.id);
    expect(item).toBeTruthy();
    expect(item.matchedBy).toBe('id');
  });

  // @spec UI-NAV-SEARCH-007, UI-NAV-SEARCH-006, UI-NAV-SEARCH-004, IAM-MRN-005, IAM-MRN-006, IAM-MRN-007
  it('matches an exact normalized MRN, states matchedBy mrn and sends only the masked MRN', async () => {
    const mrn = pick.submitted.content.mrn;
    const normalized = normalizeMrn(mrn);
    const variants = [mrn, ` ${mrn.toLowerCase()} `, normalized, normalized.split('').join(' '), `${normalized.slice(0, 3)}-${normalized.slice(3)}`];

    for (const q of variants) {
      const res = await searchRaw('qa_lead', { q });
      const data = expectSearchBody(res, { q }).data;
      const item = itemOf(data, 'evaluation', pick.submitted.id);
      expect(item, `MRN variant ${JSON.stringify(q)}`).toBeTruthy();
      expect(item.matchedBy).toBe('mrn');
      expect(item.mrnMasked).toBe(maskMrn(mrn));
      // The full MRN appears nowhere in the response, in any form.
      expect(res.text).not.toContain(mrn);
      expect(res.text).not.toContain(normalized);
    }
  });

  // @spec UI-NAV-SEARCH-008, IAM-MRN-006
  it('matches no evaluation on a partial MRN', async () => {
    const mrn = pick.submitted.content.mrn;
    const normalized = normalizeMrn(mrn);
    const fragments = [mrn.slice(0, -1), normalized.slice(0, -1), normalized.slice(1), normalized.slice(-4), normalized.slice(-6), `${normalized}0`];

    for (const q of fragments) {
      for (const role of ['administrator', 'qa_lead', 'qas']) {
        const data = await search(role, { q, limit: 50 });
        expect(evaluationIds(data), `${role} fragment ${q}`).not.toContain(pick.submitted.id);
        expect((groupOf(data, 'evaluation')?.items ?? []).filter((item) => item.matchedBy === 'mrn'), `${role} fragment ${q}`).toEqual([]);
      }
    }
  });

  // @spec UI-NAV-SEARCH-007
  it('matches every evaluation of a Care Navigator by name from the reader projection', async () => {
    const expected = evaluations()
      .filter((e) => !e.deleted && e.content?.careNavigatorId === pick.countCn.id)
      .map((e) => e.id)
      .sort();
    const data = await evaluationSearch('administrator', pick.countCn.name);
    const group = groupOf(data, 'evaluation');
    expect(group.total).toBe(expected.length);
    expect(evaluationIds(data).sort()).toEqual(expected);
    for (const item of group.items) expect(item.matchedBy).toBe('name');
  });

  // @spec UI-NAV-SEARCH-007, UI-NAV-SEARCH-020, UI-NAV-SEARCH-004
  it('matches a summary-projection draft on its ID only and sends it with no mrnMasked', async () => {
    const draft = pick.draft;
    const cn = records('careNavigators').find((c) => c.id === draft.content.careNavigatorId);

    const byId = itemOf(await search('qa_lead', { q: draft.id }), 'evaluation', draft.id);
    expect(byId).toBeTruthy();
    expect(byId.matchedBy).toBe('id');
    expect(Object.hasOwn(byId, 'mrnMasked')).toBe(false);

    // No content in the summary projection: neither the MRN nor the Care Navigator matches it.
    expect(evaluationIds(await search('qa_lead', { q: draft.content.mrn, limit: 50 }))).not.toContain(draft.id);
    expect(evaluationIds(await evaluationSearch('qa_lead', cn.name))).not.toContain(draft.id);

    // The assigned QAS and the Administrator read the full working copy, so both match.
    const forAdmin = itemOf(await search('administrator', { q: draft.content.mrn }), 'evaluation', draft.id);
    expect(forAdmin?.matchedBy).toBe('mrn');
    expect(forAdmin.mrnMasked).toBe(maskMrn(draft.content.mrn));
    expect(itemOf(await search('qas', { q: draft.content.mrn }), 'evaluation', draft.id)?.matchedBy).toBe('mrn');
    expect(itemOf(await evaluationSearch('qas', cn.name), 'evaluation', draft.id)?.matchedBy).toBe('name');
  });

  // @spec UI-NAV-SEARCH-007
  it('matches a returned evaluation on its working copy for the assigned QAS and on its latest version for every other reader', async () => {
    const { id } = pick.returned;

    // Assigned QAS: the working copy names newCn.
    expect(evaluationIds(await evaluationSearch('qas', pick.newCn.name))).toContain(id);
    expect(evaluationIds(await evaluationSearch('qas', pick.oldCn.name))).not.toContain(id);

    // Every other reader of a returned evaluation: the latest version names oldCn.
    for (const role of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      expect(evaluationIds(await evaluationSearch(role, pick.oldCn.name)), role).toContain(id);
      expect(evaluationIds(await evaluationSearch(role, pick.newCn.name)), role).not.toContain(id);
    }
  });
});

// --- visibility -------------------------------------------------------------------------------

describe('IAM scoping', () => {
  // @spec UI-NAV-SEARCH-003
  it('scopes evaluation results by visibility before counting and before limiting', async () => {
    const ops = sessions.ops_personnel.user;
    const visible = evaluations()
      .filter((e) => opsCanSee(e, ops) && e.content?.careNavigatorId === pick.opsCn.id)
      .map((e) => e.id)
      .sort();
    const adminTotal = groupOf(await search('administrator', { q: pick.opsCn.name, types: ['evaluation'], limit: 1 }), 'evaluation').total;
    expect(visible.length).toBeGreaterThan(0);
    expect(adminTotal).toBeGreaterThan(visible.length);

    const all = groupOf(await search('ops_personnel', { q: pick.opsCn.name, types: ['evaluation'], limit: 50 }), 'evaluation');
    expect(all.total).toBe(visible.length);
    expect(all.items.map((item) => item.entity.id).sort()).toEqual(visible);

    // With limit 1 the one item is a visible one and the total still counts only visible matches.
    const one = groupOf(await search('ops_personnel', { q: pick.opsCn.name, types: ['evaluation'], limit: 1 }), 'evaluation');
    expect(one.total).toBe(visible.length);
    expect(one.items).toHaveLength(1);
    expect(visible).toContain(one.items[0].entity.id);
  });

  // @spec UI-NAV-SEARCH-003
  it('scopes Care Navigator results by visibility before counting and before limiting', async () => {
    const ops = sessions.ops_personnel.user;
    // The seeded Operational Personnel user sees every seeded Care Navigator, so the Administrator adds one in HAVEN
    // that no evaluation names, sharing two letters with a visible name.
    const q = pick.opsCn.name.slice(0, 2).toLowerCase();
    expect(q).toMatch(/^[a-z]{2}$/);
    const created = await sessions.administrator.client.create('careNavigators', { name: `Testcase ${q}rrowfield`, programCodes: ['HAVEN'] });
    expect(created.status, created.text).toBe(201);
    const outside = created.body.data;
    const seen = opsCareNavigatorIds(ops);
    const live = records('careNavigators').filter((cn) => !cn.deleted);
    expect(seen.has(outside.id)).toBe(false);

    // A Care Navigator ops cannot see is never returned, even by its exact name.
    const hidden = await search('ops_personnel', { q: outside.name, types: ['care_navigator'], limit: 50 });
    expect(itemOf(hidden, 'care_navigator', outside.id)).toBeFalsy();
    expect(itemOf(await search('administrator', { q: outside.name, types: ['care_navigator'], limit: 50 }), 'care_navigator', outside.id)).toBeTruthy();

    // The two-letter query matches Care Navigators on both sides of the rule: total counts the visible ones only.
    const matching = live.filter((cn) => cn.name.toLowerCase().includes(q));
    expect(matching.map((cn) => cn.id)).toEqual(expect.arrayContaining([pick.opsCn.id, outside.id]));
    const expected = matching
      .filter((cn) => seen.has(cn.id))
      .map((cn) => cn.id)
      .sort();
    const one = groupOf(await search('ops_personnel', { q, types: ['care_navigator'], limit: 1 }), 'care_navigator');
    expect(one.total).toBe(expected.length);
    expect(one.items).toHaveLength(1);
    expect(expected).toContain(one.items[0].entity.id);
    const wide = groupOf(await search('ops_personnel', { q, types: ['care_navigator'], limit: 50 }), 'care_navigator');
    expect(wide.items.map((item) => item.entity.id).sort()).toEqual(expected);
  });

  // @spec UI-NAV-SEARCH-003
  it('returns no result for an evaluation the reader cannot see, even by its exact ID', async () => {
    const ops = sessions.ops_personnel.user;
    expect(opsCanSee(pick.submitted, ops)).toBe(false);
    expect(evaluationIds(await search('ops_personnel', { q: pick.submitted.id }))).not.toContain(pick.submitted.id);
    expect(evaluationIds(await search('ops_personnel', { q: pick.submitted.content.mrn }))).not.toContain(pick.submitted.id);
  });
});

// --- other record types -----------------------------------------------------------------------

describe('Care Navigators, recurrence cases, programs, flags and users', () => {
  // @spec UI-NAV-SEARCH-010
  it('matches Care Navigators by name for holders of careNavigator.profile.read and returns none to others', async () => {
    for (const role of SEEDED_ROLE_KEYS) {
      const data = await search(role, { q: pick.countCn.name });
      // Operational Personnel hold the capability but see only the Care Navigators of their evaluations (MDATA), so only the group rule is checked for them.
      if (holds(role, 'careNavigator.profile.read') && role !== 'ops_personnel') {
        const item = itemOf(data, 'care_navigator', pick.countCn.id);
        expect(item, role).toBeTruthy();
        expect(item.matchedBy).toBe('name');
      } else if (!holds(role, 'careNavigator.profile.read')) {
        expect(groupOf(data, 'care_navigator'), role).toBeNull();
      }
    }
  });

  // @spec UI-NAV-SEARCH-011, UI-NAV-SEARCH-006
  it('matches recurrence cases by case ID, Care Navigator name and flag code', async () => {
    const theCase = pick.case;
    const cn = records('careNavigators').find((c) => c.id === theCase.careNavigatorId);

    const byId = itemOf(await search('administrator', { q: theCase.id }), 'recurrence_case', theCase.id);
    expect(byId?.matchedBy).toBe('id');

    const byCode = itemOf(await search('administrator', { q: theCase.flagCode, types: ['recurrence_case'], limit: 50 }), 'recurrence_case', theCase.id);
    expect(byCode?.matchedBy).toBe('code');

    const byName = itemOf(await search('administrator', { q: cn.name, types: ['recurrence_case'], limit: 50 }), 'recurrence_case', theCase.id);
    expect(byName?.matchedBy).toBe('name');
  });

  // @spec UI-NAV-SEARCH-012
  it('matches programs and flags by code or name for masterdata.manage holders only', async () => {
    const { program, flag } = pick;
    const programByCode = itemOf(await search('administrator', { q: program.id }), 'program', program.id);
    expect(programByCode?.matchedBy).toBe('code');
    const programByName = itemOf(await search('administrator', { q: program.name }), 'program', program.id);
    // A name that equals the code but for case may be reported as a code match.
    expect(program.name.toUpperCase() === program.id ? ['code', 'name'] : ['name']).toContain(programByName?.matchedBy);
    const flagByCode = itemOf(await search('administrator', { q: flag.code }), 'flag', flag.id);
    expect(flagByCode?.matchedBy).toBe('code');
    const flagByName = itemOf(await search('administrator', { q: flag.name }), 'flag', flag.id);
    expect(flagByName?.matchedBy).toBe('name');

    for (const role of SEEDED_ROLE_KEYS.filter((r) => !holds(r, 'masterdata.manage'))) {
      for (const q of [program.id, program.name, flag.code, flag.name]) {
        const data = await search(role, { q });
        expect(groupOf(data, 'program'), `${role} ${q}`).toBeNull();
        expect(groupOf(data, 'flag'), `${role} ${q}`).toBeNull();
      }
    }
  });

  // @spec UI-NAV-SEARCH-013, UI-NAV-SEARCH-006
  it('matches users by name or email for an Administrator', async () => {
    const user = pick.qaLeadUser;
    const byEmail = itemOf(await search('administrator', { q: user.email }), 'user', user.id);
    expect(byEmail?.matchedBy).toBe('email');
    const byName = itemOf(await search('administrator', { q: user.name }), 'user', user.id);
    expect(byName?.matchedBy).toBe('name');
  });

  // @spec UI-NAV-SEARCH-014
  it('returns no user results to a caller without users.manage', async () => {
    const user = pick.qaLeadUser;
    for (const role of SEEDED_ROLE_KEYS.filter((r) => !holds(r, 'users.manage'))) {
      for (const q of [user.email, user.name]) {
        expect(groupOf(await search(role, { q }), 'user'), `${role} ${q}`).toBeNull();
      }
    }
  });

  // @spec UI-NAV-SEARCH-019
  it('returns, for every role, only groups whose record route the role may open', async () => {
    const probes = [pick.countCn.name, pick.opsCn.name, pick.case.id, pick.case.flagCode, pick.program.id, pick.flag.name, pick.qaLeadUser.email, pick.submitted.id];
    for (const role of SEEDED_ROLE_KEYS) {
      const allowed = Object.keys(TYPE_CAPABILITY).filter((type) => holds(role, TYPE_CAPABILITY[type]));
      for (const q of probes) {
        const data = await search(role, { q, limit: 50 });
        for (const group of data.groups) expect(allowed, `${role} searching ${q}`).toContain(group.type);
      }
    }
  });
});
