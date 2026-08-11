// @vitest-environment node
// HTTP tests for the user CSV import (sub-slice 10b, area B6;
// identity-access design: User CSV Import; master-data design: Shared CSV
// Import Mechanism).
//
// Expected behavior:
//   - POST /api/users/queries/importPreview and
//     POST /api/users/actions/importCommit {fileName, contentBase64,
//     previewToken} run IAM's `users` kind through MDATA's shared mechanism
//     (mdata.importMechanism, program tokens through
//     mdata.resolveProgramTokens); both are Administrator-only
//     (`users.manage`);
//   - columns `name`, `email`, `role`, `programs` and optional `status`; a
//     missing required column rejects the file (MDATA: 422 VALIDATION_FAILED
//     on fields.contentBase64);
//   - `role` is a role key or a role label (UI's ROLE_LABELS), any case;
//   - the row table: missing name or email, invalid email, duplicate email
//     (trimmed, lower-cased), unknown role, role `administrator`, a matched
//     user with another role and a program-scoped role with no resolvable
//     program skip; a matched user with the same role merges (add programs
//     only; name, role and status never change; an inactive user is noted);
//     otherwise the row creates an active user with an empty credentials
//     entry;
//   - a token naming an Inactive program is shown with reason `inactive` and
//     never assigned;
//   - the commit re-evaluates and writes only when the recomputed
//     previewToken matches (409 IMPORT_STALE with details.preview otherwise);
//     a merge bumps `version`, writes `user.updated` with `changes` and
//     `details.import` and sends `session` { reason: "programs_changed" } to
//     the user, with no access-change confirmation; a create writes
//     `user.created` with `details.import`; every event carries the request
//     ID of the importCommit call.
//
// The preview row follows the kind contract of import-fixtures.js:
// { line, outcome, reason, matchedId, matchedVersion, values, notes,
// unresolvedProgramTokens }, the header on line 1 and the first data row on
// line 2. `details.import` is { fileName, fileSha256, encoding, line }
// (MDATA). Outcomes are checked in the preview; stored results through the
// commit.
//
// IAM-IMPORT-022 (the result screen's "Create setup links for the N new
// users") is a screen behavior, tested with the user administration screens
// (B9).
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js):
// the real IAM, MDATA, SLA and EVAL components, the programs HAVEN ("Haven")
// and OTHER ("Other Program"), every IAM_TEST_ACCOUNTS account and the
// Administrator signed in. Final location: tests/api/iam/user-import.test.js
// (Vitest project "api").
// Test data only: every name and email below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { csvBase64, fileSha256 } from '../../helpers/server/import-fixtures.js';
import { createProgram } from '../../helpers/server/mdata-store-setup.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { startUserAdminServer } from '../../helpers/server/user-admin-server.js';
import { createDraft, draftContent } from '../../helpers/server/eval-scenarios.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 120_000;
const EVENT_WAIT_MS = 3000;
const FILE_NAME = 'users-october.csv';
const HEADER = Object.freeze(['name', 'email', 'role', 'programs']);
const ADMIN_SKIP = 'Administrators are created individually.';
const ROLE_DIFFERS = 'Role differs; change it in User Management.';
const INACTIVE_NOTE = 'User is inactive; programs are added but the user cannot sign in.';

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function fileOf(rows, { header = HEADER, fileName = FILE_NAME } = {}) {
  return { fileName, contentBase64: csvBase64([header, ...rows]) };
}

/** Sends the preview as the Administrator and returns its data. */
async function preview(server, rows, opts) {
  const res = await server.client.query('users', 'importPreview', fileOf(rows, opts));
  expect(res.status, res.text).toBe(200);
  return res.body.data;
}

function rowAt(data, line) {
  const row = data.rows.find((r) => r.line === line);
  expect(row, `No preview row for line ${line}`).toBeDefined();
  return row;
}

/** Previews the rows, commits with the returned token and returns { res, body, file }. */
async function previewAndCommit(server, rows, opts) {
  const file = fileOf(rows, opts);
  const pre = await server.client.query('users', 'importPreview', file);
  expect(pre.status, pre.text).toBe(200);
  const res = await server.client.bulk('users', 'importCommit', { ...file, previewToken: pre.body.data.previewToken });
  const body = expectActionEnvelope(res, { status: 200 });
  return { res, body, file };
}

function userByEmail(server, email) {
  return server.repo.list('users', {}).find((u) => u.email === email);
}

function sortedCodes(user) {
  return [...user.programCodes].sort();
}

describe('user import: endpoints', () => {
  // @spec IAM-IMPORT-001, MDATA-CSV-001
  it('previews at /api/users/queries/importPreview without writing and commits at /api/users/actions/importCommit', async () => {
    const server = await startUserAdminServer();
    const rows = [['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN']];
    const revBefore = server.repo.storeRev();

    const data = await preview(server, rows);
    expect(typeof data.previewToken).toBe('string');
    expect(data.counts).toEqual({ create: 1, merge: 0, unchanged: 0, skip: 0 });
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'create', matchedId: null });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(userByEmail(server, 'riley.stone@test.local')).toBeUndefined();

    const { body } = await previewAndCommit(server, rows);
    const created = userByEmail(server, 'riley.stone@test.local');
    expect(created).toBeDefined();
    expect(body.effects.created).toEqual([expect.objectContaining({ collection: 'users', id: created.id })]);
  }, LONG);

  // @spec IAM-IMPORT-001
  it('refuses both endpoints to a role without users.manage', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qaLead'] });
    const file = fileOf([['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN']]);
    const { previewToken } = (await server.client.query('users', 'importPreview', file)).body.data;
    const lead = await server.as('qaLead');

    expectErrorEnvelope(await lead.query('users', 'importPreview', file), { status: 403, code: 'FORBIDDEN' });
    expectErrorEnvelope(await lead.bulk('users', 'importCommit', { ...file, previewToken }), { status: 403, code: 'FORBIDDEN' });
    expect(userByEmail(server, 'riley.stone@test.local')).toBeUndefined();
  }, LONG);
});

describe('user import: columns and cells', () => {
  // @spec IAM-IMPORT-002
  it('reads name, email, role and programs, with status optional', async () => {
    const server = await startUserAdminServer();
    const without = await preview(server, [['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN']]);
    expect(rowAt(without, 2).outcome).toBe('create');

    const withStatus = await preview(server, [['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN', 'active']], {
      header: [...HEADER, 'status'],
    });
    expect(rowAt(withStatus, 2).outcome).toBe('create');
    expect(withStatus.ignoredColumns ?? []).not.toContain('status');
  }, LONG);

  // @spec IAM-IMPORT-002
  it('rejects a file missing any of the name, email, role or programs columns', async () => {
    const server = await startUserAdminServer();
    for (const missing of HEADER) {
      const header = HEADER.filter((column) => column !== missing);
      const res = await server.client.query('users', 'importPreview', fileOf([['Riley Stone', 'riley.stone@test.local', 'qas']], { header }));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['contentBase64'] });
    }
  }, LONG);

  // @spec IAM-IMPORT-003
  it('accepts a role key or a role label in any case', async () => {
    const server = await startUserAdminServer();
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'QAS', 'HAVEN'],
      ['Jamie Cole', 'jamie.cole@test.local', 'qa lead', 'HAVEN'],
      ['Kendall Shore', 'kendall.shore@test.local', 'OPERATIONAL PERSONNEL', 'HAVEN'],
      ['Parker Wynn', 'parker.wynn@test.local', 'Ops_Lead', 'HAVEN'],
      ['Reese Hollis', 'reese.hollis@test.local', 'program director', 'HAVEN'],
      ['Sasha Bright', 'sasha.bright@test.local', 'PROGRAM_DIRECTOR', 'HAVEN'],
    ];
    const data = await preview(server, rows);
    expect(data.rows.map((r) => r.outcome)).toEqual(['create', 'create', 'create', 'create', 'create', 'create']);

    await previewAndCommit(server, rows);
    expect(userByEmail(server, 'riley.stone@test.local').role).toBe('qas');
    expect(userByEmail(server, 'jamie.cole@test.local').role).toBe('qa_lead');
    expect(userByEmail(server, 'kendall.shore@test.local').role).toBe('ops_personnel');
    expect(userByEmail(server, 'parker.wynn@test.local').role).toBe('ops_lead');
    expect(userByEmail(server, 'reese.hollis@test.local').role).toBe('program_director');
    expect(userByEmail(server, 'sasha.bright@test.local').role).toBe('program_director');
  }, LONG);

  // @spec IAM-IMPORT-004
  it('resolves the programs cell to program codes by code or name, split on ; or |', async () => {
    const server = await startUserAdminServer();
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'haven; Other Program'],
      ['Jamie Cole', 'jamie.cole@test.local', 'qa_lead', 'other|HAVEN'],
      ['Kendall Shore', 'kendall.shore@test.local', 'ops_lead', 'Haven;Nowhere'],
    ];
    const data = await preview(server, rows);
    expect(rowAt(data, 4).unresolvedProgramTokens).toEqual([expect.objectContaining({ token: 'Nowhere', reason: 'unknown' })]);

    await previewAndCommit(server, rows);
    expect(sortedCodes(userByEmail(server, 'riley.stone@test.local'))).toEqual(['HAVEN', 'OTHER']);
    expect(sortedCodes(userByEmail(server, 'jamie.cole@test.local'))).toEqual(['HAVEN', 'OTHER']);
    expect(sortedCodes(userByEmail(server, 'kendall.shore@test.local'))).toEqual(['HAVEN']);
  }, LONG);
});

describe('user import: skipped rows', () => {
  // @spec IAM-IMPORT-005
  it('skips a row missing a name or an email, with a reason', async () => {
    const server = await startUserAdminServer();
    const data = await preview(server, [
      ['', 'no.name@test.local', 'qas', 'HAVEN'],
      ['No Email', '', 'qas', 'HAVEN'],
    ]);
    for (const line of [2, 3]) {
      const row = rowAt(data, line);
      expect(row.outcome).toBe('skip');
      expect(typeof row.reason).toBe('string');
      expect(row.reason.length).toBeGreaterThan(0);
    }
  }, LONG);

  // @spec IAM-IMPORT-006
  it('skips a row with an invalid email, with a reason', async () => {
    const server = await startUserAdminServer();
    const data = await preview(server, [
      ['Riley Stone', 'not-an-email', 'qas', 'HAVEN'],
      ['Jamie Cole', 'jamie@@test.local', 'qas', 'HAVEN'],
    ]);
    for (const line of [2, 3]) {
      const row = rowAt(data, line);
      expect(row.outcome).toBe('skip');
      expect(typeof row.reason).toBe('string');
      expect(row.reason.length).toBeGreaterThan(0);
    }
  }, LONG);

  // @spec IAM-IMPORT-007
  it('skips every row after the first with the same email, compared trimmed and lower-cased', async () => {
    const server = await startUserAdminServer();
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
      ['Riley Stone Again', '  RILEY.Stone@Test.Local  ', 'qas', 'OTHER'],
      ['Riley Third', 'riley.stone@test.local', 'qas', 'OTHER'],
    ];
    const data = await preview(server, rows);
    expect(rowAt(data, 2).outcome).toBe('create');
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'skip', reason: 'Duplicate of line 2' });
    expect(rowAt(data, 4)).toMatchObject({ outcome: 'skip', reason: 'Duplicate of line 2' });

    await previewAndCommit(server, rows);
    const matches = server.repo.list('users', {}).filter((u) => u.email === 'riley.stone@test.local');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ name: 'Riley Stone', programCodes: ['HAVEN'] });
  }, LONG);

  // @spec IAM-IMPORT-008
  it('skips a row with an unknown role', async () => {
    const server = await startUserAdminServer();
    const data = await preview(server, [
      ['Riley Stone', 'riley.stone@test.local', 'supervisor', 'HAVEN'],
      ['Jamie Cole', 'jamie.cole@test.local', '', 'HAVEN'],
    ]);
    expect(rowAt(data, 2).outcome).toBe('skip');
    expect(rowAt(data, 3).outcome).toBe('skip');
  }, LONG);

  // @spec IAM-IMPORT-009
  it('skips a row with the role administrator, by key or label, with "Administrators are created individually."', async () => {
    const server = await startUserAdminServer();
    const data = await preview(server, [
      ['Riley Stone', 'riley.stone@test.local', 'administrator', ''],
      ['Jamie Cole', 'jamie.cole@test.local', 'ADMINISTRATOR', 'HAVEN'],
      ['Test Administrator', A.admin.email, 'Administrator', ''],
    ]);
    for (const line of [2, 3, 4]) expect(rowAt(data, line)).toMatchObject({ outcome: 'skip', reason: ADMIN_SKIP });
  }, LONG);

  // @spec IAM-IMPORT-013
  it('skips a row whose email matches an existing user with a different role, with "Role differs; change it in User Management."', async () => {
    const server = await startUserAdminServer();
    const before = structuredClone(server.user(A.qas.id));
    const data = await preview(server, [
      [A.qas.name, A.qas.email, 'qa_lead', 'OTHER'],
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
    ]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: ROLE_DIFFERS });

    await previewAndCommit(server, [
      [A.qas.name, A.qas.email, 'qa_lead', 'OTHER'],
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
    ]);
    expect(server.user(A.qas.id)).toEqual(before);
  }, LONG);

  // @spec IAM-IMPORT-014
  it('skips a program-scoped row with no resolvable program, listing the unmatched tokens', async () => {
    const server = await startUserAdminServer();
    const data = await preview(server, [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'Nowhere;Elsewhere'],
      ['Jamie Cole', 'jamie.cole@test.local', 'ops_personnel', ''],
      [A.qas.name, A.qas.email, 'qas', 'Nowhere'],
    ]);
    const unresolved = rowAt(data, 2);
    expect(unresolved.outcome).toBe('skip');
    expect(unresolved.unresolvedProgramTokens.map((t) => t.token).sort()).toEqual(['Elsewhere', 'Nowhere']);
    expect(rowAt(data, 3).outcome).toBe('skip');
    const matched = rowAt(data, 4);
    expect(matched.outcome).toBe('skip');
    expect(matched.unresolvedProgramTokens.map((t) => t.token)).toEqual(['Nowhere']);
  }, LONG);
});

describe('user import: merges', () => {
  // @spec IAM-IMPORT-010
  it('merges a row into the existing user with the same email and role by adding the resolved programs', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.qas.id);
    const rows = [[A.qas.name, A.qas.email, 'QAS', 'OTHER']];
    const data = await preview(server, rows);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'merge', matchedId: A.qas.id, matchedVersion: before.version });

    const { body } = await previewAndCommit(server, rows);
    expect(sortedCodes(server.user(A.qas.id))).toEqual(['HAVEN', 'OTHER']);
    expect(body.data.map((r) => r.id)).toEqual([A.qas.id]);
  }, LONG);

  // @spec IAM-IMPORT-011
  it('never removes programs and never changes the name, role or status on a merge', async () => {
    const server = await startUserAdminServer();
    const rows = [['Renamed QA Lead', A.qaLead.email, 'qa_lead', 'OTHER', 'inactive']];
    const data = await preview(server, rows, { header: [...HEADER, 'status'] });
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'merge', matchedId: A.qaLead.id });

    await previewAndCommit(server, rows, { header: [...HEADER, 'status'] });
    const after = server.user(A.qaLead.id);
    expect(sortedCodes(after)).toEqual(['HAVEN', 'OTHER']);
    expect(after).toMatchObject({ name: A.qaLead.name, role: 'qa_lead', status: 'active' });
  }, LONG);

  // @spec IAM-IMPORT-012
  it('merges into an inactive user with the note "User is inactive; programs are added but the user cannot sign in."', async () => {
    const server = await startUserAdminServer();
    const rows = [[A.inactive.name, A.inactive.email, 'qas', 'OTHER']];
    const row = rowAt(await preview(server, rows), 2);
    expect(row).toMatchObject({ outcome: 'merge', matchedId: A.inactive.id });
    expect(row.notes).toContain(INACTIVE_NOTE);

    await previewAndCommit(server, rows);
    const after = server.user(A.inactive.id);
    expect(after.status).toBe('inactive');
    expect(sortedCodes(after)).toEqual(['HAVEN', 'OTHER']);
  }, LONG);

  // @spec IAM-IMPORT-018, IAM-AUDIT-004
  it('increments the merged user version and writes user.updated with changes and details.import', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.qas.id);
    const auditBefore = server.auditEvents().length;
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
      [A.qas.name, A.qas.email, 'qas', 'OTHER'],
    ];
    const { body, file } = await previewAndCommit(server, rows);

    const after = server.user(A.qas.id);
    expect(after.version).toBe(before.version + 1);
    expect(body.effects.changed).toEqual([{ collection: 'users', id: A.qas.id, version: before.version + 1 }]);

    const updated = server.auditEvents().slice(auditBefore).filter((e) => e.action === 'user.updated' && e.entityId === A.qas.id);
    expect(updated).toHaveLength(1);
    expect(updated[0].changes).toEqual([{ field: 'programCodes', from: ['HAVEN'], to: after.programCodes }]);
    expect(updated[0].details.import).toEqual({ fileName: FILE_NAME, fileSha256: fileSha256(file.contentBase64), encoding: 'utf-8', line: 3 });
  }, LONG);

  // @spec IAM-IMPORT-019
  it('sends session { reason: "programs_changed" } to the merged user only', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const qas = await server.signInAs('qas');
    const admin = await server.signInAs('admin');
    const open = async (signedIn) => {
      const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(signedIn.user.id)}`;
      const stream = await openEventStream(url, { headers: { Cookie: signedIn.cookie } });
      openStreams.push(stream);
      expect(stream.response.status).toBe(200);
      return stream;
    };
    const qasStream = await open(qas);
    const adminStream = await open(admin);

    await previewAndCommit(server, [[A.qas.name, A.qas.email, 'qas', 'OTHER']]);

    const event = await qasStream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'programs_changed' });
    await adminStream.waitFor((e) => e.event === 'change' && e.data?.changes?.some((c) => c.id === A.qas.id), EVENT_WAIT_MS);
    expect(adminStream.events.filter((e) => e.event === 'session')).toEqual([]);
  }, LONG);

  // @spec IAM-IMPORT-020
  it('commits a merge for a user with open work without confirmedOpenWorkIds', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const draft = await createDraft(await server.as('qas'), draftContent(server.fixture));
    const rows = [[A.qas.name, A.qas.email, 'qas', 'OTHER']];
    const file = fileOf(rows);
    const { previewToken } = (await server.client.query('users', 'importPreview', file)).body.data;

    const res = await server.client.bulk('users', 'importCommit', { ...file, previewToken });
    expectActionEnvelope(res, { status: 200 });
    expect(sortedCodes(server.user(A.qas.id))).toEqual(['HAVEN', 'OTHER']);
    expect(server.repo.get('evaluations', draft.id)).toMatchObject({ assignedQasUserId: A.qas.id, version: draft.version });
  }, LONG);
});

describe('user import: creates', () => {
  // @spec IAM-IMPORT-015
  it('creates an active user with an empty credentials entry for a row that passes every rule and matches no user', async () => {
    const server = await startUserAdminServer();
    const { body } = await previewAndCommit(server, [['Riley Stone', 'riley.stone@test.local', 'ops_personnel', 'OTHER']]);

    const created = userByEmail(server, 'riley.stone@test.local');
    expect(created.id).toMatch(/^USR-/);
    expect(created).toMatchObject({ name: 'Riley Stone', role: 'ops_personnel', programCodes: ['OTHER'], status: 'active' });
    expect(created.credentialState).toMatchObject({ hasPassword: false });
    expect(body.data.map((r) => r.id)).toEqual([created.id]);

    const credentials = await server.readCredentials();
    expect(credentials.credentials.filter((c) => c.userId === created.id)).toEqual([
      { userId: created.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ]);
  }, LONG);

  // @spec IAM-IMPORT-021, IAM-AUDIT-004
  it('writes user.created with details.import for each created user', async () => {
    const server = await startUserAdminServer();
    const auditBefore = server.auditEvents().length;
    const { file } = await previewAndCommit(server, [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
      ['Jamie Cole', 'jamie.cole@test.local', 'qa_lead', 'OTHER'],
    ]);
    const sha = fileSha256(file.contentBase64);
    const created = server.auditEvents().slice(auditBefore).filter((e) => e.action === 'user.created');
    const riley = userByEmail(server, 'riley.stone@test.local');
    const jamie = userByEmail(server, 'jamie.cole@test.local');
    expect(created.map((e) => e.entityId).sort()).toEqual([riley.id, jamie.id].sort());
    expect(created.find((e) => e.entityId === riley.id).details.import).toEqual({ fileName: FILE_NAME, fileSha256: sha, encoding: 'utf-8', line: 2 });
    expect(created.find((e) => e.entityId === jamie.id).details.import).toEqual({ fileName: FILE_NAME, fileSha256: sha, encoding: 'utf-8', line: 3 });
  }, LONG);
});

describe('user import: commit checks', () => {
  // @spec IAM-IMPORT-016, IAM-IMPORT-017
  it('writes nothing for a token the store has outdated and answers 409 IMPORT_STALE with the fresh preview', async () => {
    const server = await startUserAdminServer();
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
      [A.qas.name, A.qas.email, 'qas', 'OTHER'],
    ];
    const file = fileOf(rows);
    const before = (await server.client.query('users', 'importPreview', file)).body.data;

    // Another import merges OTHER into the QAS first: line 3 becomes unchanged.
    await previewAndCommit(server, [[A.qas.name, A.qas.email, 'qas', 'OTHER']], { fileName: 'other.csv' });

    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;
    const res = await server.client.bulk('users', 'importCommit', { ...file, previewToken: before.previewToken });
    const error = expectErrorEnvelope(res, { status: 409, code: 'IMPORT_STALE' });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEvents()).toHaveLength(auditBefore);
    expect(userByEmail(server, 'riley.stone@test.local')).toBeUndefined();

    const fresh = (await server.client.query('users', 'importPreview', file)).body.data;
    expect(error.details.preview).toEqual(fresh);
    expect(fresh.previewToken).not.toBe(before.previewToken);
    expect(rowAt(fresh, 3).outcome).toBe('unchanged');

    // The fresh token commits.
    expectActionEnvelope(await server.client.bulk('users', 'importCommit', { ...file, previewToken: fresh.previewToken }));
    expect(userByEmail(server, 'riley.stone@test.local')).toBeDefined();
  }, LONG);

  // @spec IAM-IMPORT-016
  it('re-evaluates the submitted file: a token previewed for other bytes writes nothing', async () => {
    const server = await startUserAdminServer();
    const previewed = fileOf([['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN']]);
    const submitted = fileOf([['Jamie Cole', 'jamie.cole@test.local', 'qas', 'HAVEN']]);
    const { previewToken } = (await server.client.query('users', 'importPreview', previewed)).body.data;
    const revBefore = server.repo.storeRev();

    const res = await server.client.bulk('users', 'importCommit', { ...submitted, previewToken });
    expectErrorEnvelope(res, { status: 409, code: 'IMPORT_STALE' });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(userByEmail(server, 'riley.stone@test.local')).toBeUndefined();
    expect(userByEmail(server, 'jamie.cole@test.local')).toBeUndefined();
  }, LONG);

  // @spec IAM-IMPORT-023
  it('writes every user.created and user.updated event with the request ID of the importCommit call', async () => {
    const server = await startUserAdminServer();
    const auditBefore = server.auditEvents().length;
    const { res } = await previewAndCommit(server, [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN'],
      [A.qas.name, A.qas.email, 'qas', 'OTHER'],
      [A.opsLead.name, A.opsLead.email, 'ops_lead', 'OTHER'],
    ]);
    const requestId = typeof res.headers.get === 'function' ? res.headers.get('x-request-id') : res.headers['x-request-id'];
    expect(requestId).toBeTruthy();

    const events = server.auditEvents().slice(auditBefore).filter((e) => e.action === 'user.created' || e.action === 'user.updated');
    expect(events.map((e) => e.action).sort()).toEqual(['user.created', 'user.updated', 'user.updated']);
    for (const event of events) expect(event.requestId).toBe(requestId);
  }, LONG);
});

describe('user import: Inactive programs', () => {
  // @spec IAM-IMPORT-024
  it('shows a token naming an Inactive program with reason inactive and never assigns it on a create, a merge or a skip', async () => {
    const server = await startUserAdminServer({
      setup: async (first) => {
        await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      },
    });
    const rows = [
      ['Riley Stone', 'riley.stone@test.local', 'qas', 'HAVEN;DORMANT'],
      [A.qas.name, A.qas.email, 'qas', 'OTHER|Dormant Program'],
      ['Jamie Cole', 'jamie.cole@test.local', 'qa_lead', 'dormant'],
    ];
    const data = await preview(server, rows);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'create', unresolvedProgramTokens: [expect.objectContaining({ token: 'DORMANT', reason: 'inactive' })] });
    expect(rowAt(data, 3)).toMatchObject({
      outcome: 'merge',
      matchedId: A.qas.id,
      unresolvedProgramTokens: [expect.objectContaining({ token: 'Dormant Program', reason: 'inactive' })],
    });
    expect(rowAt(data, 4)).toMatchObject({ outcome: 'skip', unresolvedProgramTokens: [expect.objectContaining({ token: 'dormant', reason: 'inactive' })] });

    await previewAndCommit(server, rows);
    expect(userByEmail(server, 'riley.stone@test.local').programCodes).toEqual(['HAVEN']);
    expect(sortedCodes(server.user(A.qas.id))).toEqual(['HAVEN', 'OTHER']);
    expect(userByEmail(server, 'jamie.cole@test.local')).toBeUndefined();
  }, LONG);
});
