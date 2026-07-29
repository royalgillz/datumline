// @vitest-environment node
//
// API tests for program scope on reads with the real IAM component
// (sub-slice 2b): lists filtered by scopeFilter and canSee before pagination,
// reads by ID that answer 404 for invisible records, `ids=` reads that list
// absent and invisible IDs alike in meta.missing, the no-program state, and a
// request log that records paths without query strings.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Program scope, Visibility by collection, How scope is applied, Patient
// Identifier Display Policy) and the data-platform design (Module contracts,
// Standard reads: a list applies iam.scopeFilter(actor, collection) as the
// repository query, keeps only records iam.canSee admits, keeps stored order,
// and only then paginates; a read by ids returns the visible records in the
// order named and lists the rest in meta.missing).
//
// The `iamfix` component's `snippets` collection follows IAM's snippets row:
// Administrators see every record, program-scoped roles the non-deleted
// records whose programCode is in their programCodes (IAM-VIS-045,
// IAM-VIS-046). Every request signs in through POST /api/auth/login.
//
// Test data only: every user, record and identifier-like value below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { buildSnippet, IAM_USER, OTHER_PROGRAM_CODE, startIamServer } from '../../helpers/server/iam-authz-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const { qas: QAS, noPrograms: NO_PROGRAMS } = IAM_USER;
const MISSING_ID = 'SNP-01JA4M2Q7X9K3T5V8B0C6D1E2F';

afterEach(async () => {
  await closeAllTestServers();
});

/**
 * Nine stored records in this order: L1, O1, L2, L3, O2, L4, O3, O4, L5,
 * where L is program HAVEN (visible to the QAS) and O is program OTHER.
 */
function nineSnippets() {
  const plan = ['L', 'O', 'L', 'L', 'O', 'L', 'O', 'O', 'L'];
  let l = 0;
  let o = 0;
  const records = plan.map((kind) => {
    if (kind === 'L') {
      l += 1;
      return buildSnippet({ name: `Haven ${l}`, programCode: 'HAVEN' });
    }
    o += 1;
    return buildSnippet({ name: `Other ${o}`, programCode: OTHER_PROGRAM_CODE });
  });
  const haven = records.filter((r) => r.programCode === 'HAVEN');
  const other = records.filter((r) => r.programCode === OTHER_PROGRAM_CODE);
  return { records, haven, other };
}

async function readAllPages(client, limit) {
  const pages = [];
  let cursor;
  for (let i = 0; i < 20; i += 1) {
    const res = await client.get('/api/snippets', { query: { limit, cursor } });
    expectReadEnvelope(res, { status: 200, list: true });
    pages.push(res.body.data.map((r) => r.id));
    cursor = res.body.meta.nextCursor;
    if (cursor === null) return pages;
  }
  throw new Error('The list did not end within 20 pages.');
}

describe('lists: scope applied before pagination', () => {
  // @spec IAM-VIS-003, IAM-APPLY-003
  it('pages a QAS through only the 5 HAVEN records of 9, two at a time, in stored order', async () => {
    const { records, haven } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');

    const first = await qas.get('/api/snippets', { query: { limit: 2 } });
    expectReadEnvelope(first, { status: 200, list: true });
    expect(first.body.data.map((r) => r.id)).toEqual([haven[0].id, haven[1].id]);
    expect(typeof first.body.meta.nextCursor).toBe('string');

    const pages = await readAllPages(qas, 2);
    expect(pages).toEqual([
      [haven[0].id, haven[1].id],
      [haven[2].id, haven[3].id],
      [haven[4].id],
    ]);
    expect(pages.flat().every((id) => server.repo.get('snippets', id).programCode === 'HAVEN')).toBe(true);
  });

  // @spec IAM-VIS-003
  it('pages an Administrator through all 9 records, two at a time', async () => {
    const { records } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const admin = await server.signIn('admin');

    const pages = await readAllPages(admin, 2);
    expect(pages.map((p) => p.length)).toEqual([2, 2, 2, 2, 1]);
    expect(pages.flat()).toEqual(records.map((r) => r.id));
  });

  // @spec IAM-APPLY-001
  it('passes scopeFilter(actor, "snippets") for the signed-in QAS to the list query', async () => {
    const { records } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');

    const res = await qas.get('/api/snippets', { query: { limit: 50 } });
    expectReadEnvelope(res, { status: 200, list: true });
    expect(res.body.data).toHaveLength(5);
    const scoped = server.callsOf('scopeFilter').filter((c) => c.collection === 'snippets');
    expect(scoped.length).toBeGreaterThanOrEqual(1);
    expect(scoped.at(-1).actor).toEqual({ system: false, userId: QAS.id, role: 'qas' });
  });

  // @spec IAM-APPLY-001
  it('hands the scopeFilter result to the repository list query itself, so program scope narrows the records the repository returns', async () => {
    const { records } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');
    const listed = [];
    const originalList = server.repo.list;
    server.repo.list = (collection, query = {}) => {
      const result = originalList.call(server.repo, collection, query);
      if (collection === 'snippets') listed.push({ query: structuredClone(query), ids: result.map((r) => r.id) });
      return result;
    };
    server.iamCalls.length = 0;
    let res;
    try {
      res = await qas.get('/api/snippets', { query: { limit: 50 } });
    } finally {
      server.repo.list = originalList;
    }
    expectReadEnvelope(res, { status: 200, list: true });

    const scoped = server.callsOf('scopeFilter').filter((c) => c.collection === 'snippets');
    expect(scoped).toHaveLength(1);
    expect(scoped[0].result).toEqual({ programCode: ['HAVEN'] });
    expect(listed).toHaveLength(1);
    // Every constraint scopeFilter returned is in the repository query.
    expect(listed[0].query).toMatchObject(scoped[0].result);
    // The repository itself returned only in-scope records (soft-deleted ones included for the later filter).
    const byId = new Map(records.map((r) => [r.id, r]));
    expect(listed[0].ids.length).toBeGreaterThan(0);
    expect(listed[0].ids.every((id) => byId.get(id).programCode === 'HAVEN')).toBe(true);
    expect(records.some((r) => r.programCode !== 'HAVEN')).toBe(true);
  });

  // @spec IAM-APPLY-003
  it('omits records outside the caller scope that a filter matches, without an error', async () => {
    const { records, other } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');
    const admin = await server.signIn('admin');

    const asQas = await qas.get('/api/snippets', { query: { programCode: OTHER_PROGRAM_CODE } });
    expectReadEnvelope(asQas, { status: 200, list: true });
    expect(asQas.body.data).toEqual([]);
    expect(asQas.body.meta.nextCursor).toBeNull();

    const asAdmin = await admin.get('/api/snippets', { query: { programCode: OTHER_PROGRAM_CODE } });
    expect(asAdmin.body.data.map((r) => r.id)).toEqual(other.map((r) => r.id));
  });
});

describe('reads by ID and by ids=', () => {
  // @spec IAM-APPLY-004, IAM-VIS-002
  it('answers 404 NOT_FOUND for an out-of-scope record, the same response as for a nonexistent ID', async () => {
    const { records, other } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');
    const admin = await server.signIn('admin');

    const hidden = await qas.get(`/api/snippets/${other[0].id}`);
    const missing = await qas.get(`/api/snippets/${MISSING_ID}`);
    const a = expectErrorEnvelope(hidden, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
    expect(a.message).toBe(b.message);
    expect(Object.keys(a.details)).toEqual(['requestId']);

    const refused = server.callsOf('canSee').filter((c) => c.recordId === other[0].id && c.actor.userId === QAS.id);
    expect(refused.length).toBeGreaterThanOrEqual(1);
    expect(refused.every((c) => c.result === false)).toBe(true);

    const asAdmin = await admin.get(`/api/snippets/${other[0].id}`);
    expectReadEnvelope(asAdmin, { status: 200, list: false });
    expect(asAdmin.body.data.programCode).toBe(OTHER_PROGRAM_CODE);
  });

  // @spec IAM-APPLY-005
  it('puts absent and invisible IDs both in meta.missing and returns the visible ones in the order named', async () => {
    const { records, haven, other } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');

    const res = await qas.get('/api/snippets', { query: { ids: [haven[2].id, other[0].id, MISSING_ID, haven[0].id] } });
    expectReadEnvelope(res, { status: 200, list: true });
    expect(res.body.data.map((r) => r.id)).toEqual([haven[2].id, haven[0].id]);
    expect([...res.body.meta.missing].sort()).toEqual([other[0].id, MISSING_ID].sort());
  });
});

describe('the no-program state', () => {
  // @spec IAM-SCOPE-007
  it('gives a QAS with no programs an empty list, an empty ids= read and 404 on a read by ID', async () => {
    const { records, haven } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const unassigned = await server.signIn('noPrograms');
    expect(NO_PROGRAMS.programCodes).toEqual([]);

    const list = await unassigned.get('/api/snippets');
    expectReadEnvelope(list, { status: 200, list: true });
    expect(list.body.data).toEqual([]);
    expect(list.body.meta.nextCursor).toBeNull();

    const byIds = await unassigned.get('/api/snippets', { query: { ids: [haven[0].id] } });
    expect(byIds.body.data).toEqual([]);
    expect(byIds.body.meta.missing).toEqual([haven[0].id]);

    expectErrorEnvelope(await unassigned.get(`/api/snippets/${haven[0].id}`), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec IAM-SCOPE-008
  it('answers 403 FORBIDDEN to a create by a QAS with no programs and writes nothing', async () => {
    const { records } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const unassigned = await server.signIn('noPrograms');
    const before = server.repo.storeRev();

    const res = await unassigned.create('snippets', { name: 'New snippet', programCode: 'HAVEN' });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.create' } });
    expect(server.repo.storeRev()).toBe(before);
    expect(server.repo.list('snippets', {})).toHaveLength(9);
  });

  // @spec IAM-SCOPE-008
  it('lets the same create through for a QAS with the HAVEN program', async () => {
    const server = await startIamServer({ snippets: [] });
    const qas = await server.signIn('qas');

    const res = await qas.create('snippets', { name: 'New snippet', programCode: 'HAVEN' });
    expectActionEnvelope(res, { status: 201, primary: { version: 1 } });
    expect(res.body.data.ownerUserId).toBe(QAS.id);
    expect(server.repo.list('snippets', {})).toHaveLength(1);
  });

  // @spec IAM-SCOPE-008, IAM-SCOPE-007
  it('rejects an action by a QAS with no programs on a scoped record without changing it', async () => {
    const { records, haven } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const unassigned = await server.signIn('noPrograms');

    const res = await unassigned.action('snippets', haven[0].id, 'rename', { baseVersion: 1, name: 'Renamed' });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(server.repo.get('snippets', haven[0].id).name).toBe(haven[0].name);
    expect(server.repo.get('snippets', haven[0].id).version).toBe(1);
  });
});

describe('request log', () => {
  // @spec IAM-MRN-026
  it('records request paths without their query strings', async () => {
    const { records } = nineSnippets();
    const server = await startIamServer({ snippets: records });
    const qas = await server.signIn('qas');
    const linesBefore = server.logs.length;

    const listed = await qas.get('/api/snippets', { query: { name: 'MRN 00042-7731', programCode: 'HAVEN' } });
    expectReadEnvelope(listed, { status: 200, list: true });
    expect(listed.body.data).toEqual([]);
    const refused = await qas.get('/api/snippets', { query: { searchTerm: 'QX-55821-TEST' } });
    expectErrorEnvelope(refused, { status: 422, code: 'VALIDATION_FAILED', fields: ['query.searchTerm'] });

    const lines = server.logs.slice(linesBefore);
    const text = JSON.stringify(lines);
    expect(text).toContain('/api/snippets');
    expect(text).not.toContain('/api/snippets?');
    expect(text).not.toContain('00042-7731');
    expect(text).not.toContain('00042');
    expect(text).not.toContain('QX-55821-TEST');
    expect(text).not.toContain('searchTerm=');
    expect(text).not.toContain('programCode=');
  });
});
