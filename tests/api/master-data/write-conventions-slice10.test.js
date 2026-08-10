// @vitest-environment node
//
// API tests for MDATA's write conventions on the slice-10 writes (sub-slice
// 10a, area A2): Administrator-only access to every slice-10 action, query
// and import endpoint (403 FORBIDDEN, or 404 NOT_FOUND for a record the
// caller cannot see), the permission declaration of every slice-10 action,
// and where `baseVersion` goes: top-level on every single-record action,
// per item on `setProgramAssignment` and the bulk Care Navigator status
// actions, and nowhere on `importCommit`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Write Actions and Errors: Permission declarations with the slice-10 row,
// the action table, the check order sentence; Flag-to-program association:
// the `setProgramAssignment` body; Shared CSV Import Mechanism: preview and
// commit endpoints, `previewToken`), and
// docs/intent/data-platform/data-platform-design.md (Endpoint style,
// Optimistic concurrency: a missing or invalid `baseVersion` is `422` on
// `baseVersion`, Check order: visibility before permission). The sub-slice
// 2c writes keep their tests in write-conventions.test.js.
//
// The server is the in-process Groundline server with the real IAM, MDATA and
// SLA components (tests/helpers/server/mdata-test-server.js), started once for
// the file with every account signed in once. Non-Administrator accounts are
// scoped to HAVEN, which the file creates first through the API as the
// Administrator (the baseline: the Active program HAVEN, the unassigned
// rubric "Empathy", flag RF-31 in HAVEN, Care Navigator Jordan Rivers in
// HAVEN and one HAVEN snippet).
//
// Assumptions fixed by these tests where the designs leave a detail open:
//   - an Operational Personnel user cannot see a Care Navigator before any
//     evaluation was assigned to them, so their Care Navigator record actions
//     stop at the visibility step with 404 NOT_FOUND; their bulk Care
//     Navigator actions are collection actions that name no record for the
//     visibility step, so they get 403 FORBIDDEN like every other write;
//   - a per-item `baseVersion` refusal names the item path
//     `items.<n>.baseVersion`.
//
// Test data only: every name, code and employee ID is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MASTERDATA_MANAGE_CAPABILITY, MDATA_PERMISSIONS } from '../../../server/components/mdata.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { createActiveProgram, createCareNavigator, createFlag, createProgram, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 60_000;
const REASON = 'Tidying the library before the pilot.';

const SCOPED_ACCOUNTS = Object.freeze([
  IAM_TEST_ACCOUNTS.admin,
  IAM_TEST_ACCOUNTS.qas,
  IAM_TEST_ACCOUNTS.qaLead,
  IAM_TEST_ACCOUNTS.opsPersonnel,
  IAM_TEST_ACCOUNTS.opsLead,
  IAM_TEST_ACCOUNTS.director,
]);

/** Every create and action MDATA declares in slice 10 (master-data design, Permission declarations). */
const SLICE10_ACTIONS = Object.freeze([
  'programs.update',
  'programs.deactivate',
  'programs.addEncounterType',
  'programs.updateEncounterType',
  'programs.removeEncounterType',
  'programs.addReturnReason',
  'programs.updateReturnReason',
  'programs.removeReturnReason',
  ...['rubrics', 'flags', 'snippets'].flatMap((c) => ['update', 'activate', 'deactivate', 'delete', 'restore'].map((n) => `${c}.${n}`)),
  'careNavigators.update',
  'careNavigators.activate',
  'careNavigators.delete',
  'careNavigators.restore',
  'careNavigators.bulkActivate',
  'careNavigators.bulkDeactivate',
  'flags.setProgramAssignment',
  'careNavigators.importCommit',
  'flags.importCommit',
]);

const CARE_NAVIGATOR_CSV = 'name,programs,employeeId\r\nMorgan Ellis,HAVEN,E-9001\r\n';

function base64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

let server;
let client;
let baseline;
const clients = {};

beforeAll(async () => {
  server = await startMasterDataServer({ accounts: SCOPED_ACCOUNTS });
  client = server.client;
  const { program } = await createActiveProgram(client, { programCode: 'HAVEN', name: 'Haven' });
  const rubric = await createRubric(client, { name: 'Empathy' });
  const flag = await createFlag(client, {
    code: 'RF-31',
    kind: 'red_flag',
    name: 'Missed callback',
    description: 'The navigator did not schedule the promised callback.',
    severity: 'high',
    programCodes: ['HAVEN'],
  });
  const careNavigator = await createCareNavigator(client, { name: 'Jordan Rivers', employeeId: 'E-9000', programCodes: ['HAVEN'] });
  const snippetRes = await client.create('snippets', {
    programCode: 'HAVEN',
    fieldKind: 'rubric_comment',
    title: 'Callback not confirmed',
    body: 'The navigator did not confirm the callback time.',
  });
  if (snippetRes.status !== 201) throw new Error(`Creating the snippet answered ${snippetRes.status}: ${snippetRes.text}`);
  baseline = { program, rubric, flag, careNavigator, snippet: snippetRes.body.data };
  for (const key of ['qas', 'qaLead', 'opsLead', 'director', 'opsPersonnel']) {
    clients[key] = (await server.signInAs(key)).client;
  }
}, SETUP_MS);

afterAll(async () => {
  await closeAllTestServers();
});

/** The stored version of a record now. */
function versionOf(collection, id) {
  return server.repo.list(collection, { includeDeleted: true }).find((r) => r.id === id).version;
}

/**
 * Every slice-10 single-record action as { action, collection, id, body },
 * each body otherwise valid for its action, with the stored version as
 * baseVersion.
 */
function recordActions() {
  const haven = server.repo.get('programs', 'HAVEN');
  const encounterTypeId = haven.encounterTypes[0].id;
  const returnReasonCode = haven.returnReasons[0].code;
  const programActions = [
    ['update', { description: 'Fictional care-navigation program.' }],
    ['deactivate', { reason: REASON }],
    ['addEncounterType', { label: 'Warm transfer' }],
    ['updateEncounterType', { encounterTypeId, label: 'Inbound phone call' }],
    ['removeEncounterType', { encounterTypeId }],
    ['addReturnReason', { code: 'missing_detail', label: 'Missing detail' }],
    ['updateReturnReason', { code: returnReasonCode, label: 'Rating set too high' }],
    ['removeReturnReason', { code: returnReasonCode }],
  ].map(([name, body]) => ({ collection: 'programs', id: 'HAVEN', name, body }));

  const lifecycle = (collection, id, update, names = ['update', 'activate', 'deactivate', 'delete', 'restore']) =>
    names.map((name) => ({
      collection,
      id,
      name,
      body: name === 'update' ? { ...update } : name === 'delete' ? { reason: REASON } : {},
    }));

  return [
    ...programActions,
    ...lifecycle('rubrics', baseline.rubric.id, { name: 'Empathy and tone' }),
    ...lifecycle('flags', baseline.flag.id, { name: 'Callback never scheduled' }),
    ...lifecycle('snippets', baseline.snippet.id, { title: 'Callback not confirmed today' }),
    ...lifecycle('careNavigators', baseline.careNavigator.id, { name: 'Jordan Rivers-Hale' }, ['update', 'activate', 'delete', 'restore']),
  ].map((entry) => ({ ...entry, action: `${entry.collection}.${entry.name}` }));
}

/** The slice-10 collection actions and import queries as { action, send(client) }. */
function collectionWrites() {
  const cn = baseline.careNavigator;
  const items = () => [{ careNavigatorId: cn.id, baseVersion: versionOf('careNavigators', cn.id) }];
  const file = { fileName: 'care-navigators.csv', contentBase64: base64(CARE_NAVIGATOR_CSV) };
  const flagFile = {
    fileName: 'flags.csv',
    contentBase64: base64('code,kind,name,description,severity,programs\r\nRF-32,red_flag,Late transfer,Transfer took too long.,medium,HAVEN\r\n'),
  };
  return [
    { action: 'careNavigators.bulkActivate', send: (c) => c.bulk('careNavigators', 'bulkActivate', { items: items() }) },
    { action: 'careNavigators.bulkDeactivate', send: (c) => c.bulk('careNavigators', 'bulkDeactivate', { items: items() }) },
    {
      action: 'flags.setProgramAssignment',
      send: (c) =>
        c.bulk('flags', 'setProgramAssignment', {
          programCode: 'HAVEN',
          kind: 'red_flag',
          items: [{ flagId: baseline.flag.id, baseVersion: versionOf('flags', baseline.flag.id), assigned: false }],
        }),
    },
    { action: 'careNavigators.importPreview', send: (c) => c.query('careNavigators', 'importPreview', file) },
    { action: 'careNavigators.importCommit', send: (c) => c.bulk('careNavigators', 'importCommit', { ...file, previewToken: 'f'.repeat(64) }) },
    { action: 'flags.importPreview', send: (c) => c.query('flags', 'importPreview', flagFile) },
    { action: 'flags.importCommit', send: (c) => c.bulk('flags', 'importCommit', { ...flagFile, previewToken: 'f'.repeat(64) }) },
  ];
}

/** The records a refused write must leave as they were. */
function guardedState() {
  return {
    programs: server.repo.list('programs', {}),
    rubrics: server.repo.list('rubrics', { includeDeleted: true }),
    flags: server.repo.list('flags', { includeDeleted: true }),
    careNavigators: server.repo.list('careNavigators', { includeDeleted: true }),
    snippets: server.repo.list('snippets', { includeDeleted: true }),
  };
}

describe('Administrator-only slice-10 writes', () => {
  // @spec MDATA-WRITE-001
  it.each(['qas', 'qaLead', 'opsLead', 'director'])('answers 403 FORBIDDEN with details.action to %s on every slice-10 action, collection action and import endpoint', async (key) => {
    const revBefore = server.repo.storeRev();
    const before = guardedState();
    for (const entry of recordActions()) {
      const res = await clients[key].action(entry.collection, entry.id, entry.name, { baseVersion: versionOf(entry.collection, entry.id), ...entry.body });
      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: entry.action } });
    }
    for (const write of collectionWrites()) {
      expectErrorEnvelope(await write.send(clients[key]), { status: 403, code: 'FORBIDDEN', details: { action: write.action } });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(guardedState()).toEqual(before);
  });

  // @spec MDATA-WRITE-001
  it('answers Operational Personnel 404 NOT_FOUND on a Care Navigator they cannot see and 403 FORBIDDEN on every other slice-10 write', async () => {
    const revBefore = server.repo.storeRev();
    const before = guardedState();
    for (const entry of recordActions()) {
      const res = await clients.opsPersonnel.action(entry.collection, entry.id, entry.name, { baseVersion: versionOf(entry.collection, entry.id), ...entry.body });
      if (entry.collection === 'careNavigators') expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
      else expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: entry.action } });
    }
    for (const write of collectionWrites()) {
      expectErrorEnvelope(await write.send(clients.opsPersonnel), { status: 403, code: 'FORBIDDEN', details: { action: write.action } });
    }
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(guardedState()).toEqual(before);
  });

  // @spec DATA-SEAM-014, MDATA-WRITE-001
  it('declares every slice-10 action with the masterdata.manage capability and no responsibility predicate', () => {
    expect(MASTERDATA_MANAGE_CAPABILITY).toBe('masterdata.manage');
    for (const action of SLICE10_ACTIONS) {
      const entries = MDATA_PERMISSIONS.filter((entry) => entry.action === action);
      expect(entries, action).toHaveLength(1);
      expect(entries[0].capability, action).toBe('masterdata.manage');
      expect(entries[0].responsibility ?? null, action).toBeNull();
    }
  });
});

describe('baseVersion placement', () => {
  // @spec MDATA-WRITE-003
  it('answers 422 at baseVersion when a slice-10 single-record action or updateOrganization has no baseVersion or a non-integer one', async () => {
    const revBefore = server.repo.storeRev();
    const before = guardedState();
    for (const entry of recordActions()) {
      for (const baseVersion of [undefined, '1', 1.5, null]) {
        const body = baseVersion === undefined ? { ...entry.body } : { ...entry.body, baseVersion };
        const res = await client.action(entry.collection, entry.id, entry.name, body);
        expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
      }
    }
    const organization = { name: 'ACME', endorsementLine: 'Call quality', supportContact: '', timezone: 'America/Chicago' };
    expectErrorEnvelope(await client.action('settings', 'settings', 'updateOrganization', { organization }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['baseVersion'],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(guardedState()).toEqual(before);
  });

  // @spec MDATA-WRITE-003
  it('answers 422 at the item path when a bulkActivate, bulkDeactivate or setProgramAssignment item has no baseVersion', async () => {
    const revBefore = server.repo.storeRev();
    const before = guardedState();
    for (const name of ['bulkActivate', 'bulkDeactivate']) {
      const res = await client.bulk('careNavigators', name, { items: [{ careNavigatorId: baseline.careNavigator.id }] });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.baseVersion'] });
    }
    const assignment = await client.bulk('flags', 'setProgramAssignment', {
      programCode: 'HAVEN',
      kind: 'red_flag',
      items: [{ flagId: baseline.flag.id, assigned: false }],
    });
    expectErrorEnvelope(assignment, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.baseVersion'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(guardedState()).toEqual(before);
  });

  // @spec MDATA-WRITE-003
  it('accepts a per-item baseVersion on bulkDeactivate and setProgramAssignment without a top-level one', async () => {
    const extra = await createCareNavigator(client, { name: 'Avery Stone', employeeId: 'E-9002', programCodes: ['HAVEN'] });
    const deactivated = await client.bulk('careNavigators', 'bulkDeactivate', { items: [{ careNavigatorId: extra.id, baseVersion: extra.version }] });
    expect(deactivated.status, deactivated.text).toBe(200);
    expect(server.repo.get('careNavigators', extra.id).status).toBe('inactive');

    // An Inactive program may be assigned through setProgramAssignment.
    await createProgram(client, { programCode: 'SPARE', name: 'Spare Program' });
    const flagId = baseline.flag.id;
    const assigned = await client.bulk('flags', 'setProgramAssignment', {
      programCode: 'SPARE',
      kind: 'red_flag',
      items: [{ flagId, baseVersion: versionOf('flags', flagId), assigned: true }],
    });
    expect(assigned.status, assigned.text).toBe(200);
    expect(server.repo.get('flags', flagId).programCodes).toContain('SPARE');
  });

  // @spec MDATA-WRITE-003
  it('commits a Care Navigator import guarded by its previewToken with no baseVersion', async () => {
    const file = { fileName: 'care-navigators.csv', contentBase64: base64(CARE_NAVIGATOR_CSV) };
    const preview = await client.query('careNavigators', 'importPreview', file);
    expect(preview.status, preview.text).toBe(200);
    const { previewToken } = preview.body.data;
    expect(typeof previewToken).toBe('string');

    const revBefore = server.repo.storeRev();
    const res = await client.bulk('careNavigators', 'importCommit', { ...file, previewToken });
    expect(res.status, res.text).toBe(200);
    expect(res.body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.list('careNavigators', {}).map((r) => r.employeeId)).toContain('E-9001');
  });
});
