// @vitest-environment node
//
// API tests for the organization settings (master-data design: Organization
// settings, Write Actions and Errors; data-platform design: Store Model,
// Document layout, Collection catalogue "settings ... unknown keys
// preserved"). The action is
// POST /api/settings/settings/actions/updateOrganization with the body
// { baseVersion, organization: { name, endorsementLine, supportContact, timezone } }.
//
// The server is the in-process Groundline server with the real IAM, MDATA and
// SLA components (tests/helpers/server/mdata-test-server.js), a temporary
// store, the manual clock at 2026-10-05T14:00:00.000Z and the Administrator
// test account signed in.
//
// Assumptions fixed by these tests where the designs leave a detail open:
//   - the `field` of an audit `changes` entry names the organization field
//     either as `name` or as `organization.name` (both accepted here). The
//     first save of a never-saved section lists every field with `from` null,
//     and a later save that changes nothing is 422 "Nothing to change." on
//     `organization` (Organization settings, Saving: MDATA-ORG-020, 021);
//   - Write Actions and Errors lists no `reason` in the updateOrganization
//     body, so whether it accepts one is left open here; MDATA-AUDIT-008 is
//     exercised on the program `activate` and Care Navigator `deactivate`
//     actions in write-conventions.test.js.
//
// Test data only: every organization name and contact is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { MDATA_START_ISO, startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;

const ACME = Object.freeze({
  name: 'ACME',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: '',
  timezone: 'America/Chicago',
});

const EVALUATION_SECTION = Object.freeze({ minEncounterDate: '2021-03-01' });
const FUTURE_SECTION = Object.freeze({ enabled: true, note: 'Kept for a later Groundline version.' });

function settingsWithOtherSections() {
  return {
    id: 'settings',
    version: 1,
    createdAtIso: MDATA_START_ISO,
    createdByUserId: null,
    updatedAtIso: MDATA_START_ISO,
    updatedByUserId: null,
    evaluation: { ...EVALUATION_SECTION },
    futureSection: { ...FUTURE_SECTION },
  };
}

function updateOrganization(client, organization, baseVersion = 1) {
  return client.action('settings', 'settings', 'updateOrganization', { baseVersion, organization });
}

function changeFor(changes, leaf) {
  return changes.find((c) => c.field === leaf || c.field === `organization.${leaf}`);
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('the settings singleton at store creation', () => {
  // @spec MDATA-ORG-017
  it('holds the settings singleton at version 1 with no organization section, and the first update uses that version', async () => {
    const server = await startMasterDataServer();
    const fresh = server.repo.get('settings', 'settings');
    expect(fresh.id).toBe('settings');
    expect(fresh.version).toBe(1);
    expect('organization' in fresh).toBe(false);
    expect(server.repo.list('settings', {})).toHaveLength(1);

    const res = await updateOrganization(server.client, { ...ACME }, 1);
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 }, changed: [{ collection: 'settings', id: 'settings', version: 2 }] });
    expect(server.repo.get('settings', 'settings').version).toBe(2);
  });
});

describe('updateOrganization', () => {
  // @spec MDATA-ORG-001, MDATA-ORG-008, MDATA-WRITE-017
  it('stores the organization section exactly as saved, with the endorsement line as given', async () => {
    const server = await startMasterDataServer();
    const res = await updateOrganization(server.client, { ...ACME });
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });
    expect(res.body.data.organization).toEqual({
      name: 'ACME',
      endorsementLine: 'CARE NETWORK · CALL QUALITY',
      supportContact: '',
      timezone: 'America/Chicago',
    });
    // Not derived from the name ("ACME · CALL QUALITY").
    expect(server.repo.get('settings', 'settings').organization).toEqual({ ...ACME });
    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.settings).toHaveLength(1);
    expect(onDisk.settings[0].id).toBe('settings');
    expect(onDisk.settings[0].organization).toEqual({ ...ACME });
  });

  // @spec MDATA-ORG-008
  it('keeps a saved endorsement line when a later save changes only the name', async () => {
    const server = await startMasterDataServer();
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME }), { primary: { version: 2 } });
    const res = await updateOrganization(server.client, { ...ACME, name: 'Northwind Health' }, 2);
    expectActionEnvelope(res, { primary: { id: 'settings', version: 3 } });
    expect(server.repo.get('settings', 'settings').organization).toEqual({
      name: 'Northwind Health',
      endorsementLine: 'CARE NETWORK · CALL QUALITY',
      supportContact: '',
      timezone: 'America/Chicago',
    });
  });

  // @spec MDATA-ORG-002, DATA-STORE-007
  it('changes only settings.organization and preserves settings.evaluation and an unknown section', async () => {
    const server = await startMasterDataServer({ collections: { settings: [settingsWithOtherSections()] } });
    const res = await updateOrganization(server.client, { ...ACME });
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });

    const stored = server.repo.get('settings', 'settings');
    expect(stored.organization).toEqual({ ...ACME });
    expect(stored.evaluation).toEqual({ ...EVALUATION_SECTION });
    expect(stored.futureSection).toEqual({ ...FUTURE_SECTION });

    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.settings[0].evaluation).toEqual({ ...EVALUATION_SECTION });
    expect(onDisk.settings[0].futureSection).toEqual({ ...FUTURE_SECTION });
    expect(onDisk.settings[0].organization).toEqual({ ...ACME });
  });

  // @spec DATA-STORE-007
  it('keeps the unknown section through two consecutive saves', async () => {
    const server = await startMasterDataServer({ collections: { settings: [settingsWithOtherSections()] } });
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME }), { primary: { version: 2 } });
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME, supportContact: 'help@acme.test' }, 2), { primary: { version: 3 } });
    const stored = server.repo.get('settings', 'settings');
    expect(stored.futureSection).toEqual({ ...FUTURE_SECTION });
    expect(stored.evaluation).toEqual({ ...EVALUATION_SECTION });
  });
});

describe('first save and unchanged saves (MDATA-ORG-020, MDATA-ORG-021)', () => {
  const DEFAULT_VALUES = Object.freeze({
    name: 'CARE NETWORK',
    endorsementLine: 'CARE NETWORK · CALL QUALITY',
    supportContact: '',
    timezone: 'America/New_York',
  });

  function eventsOf(server, res) {
    return server.auditEvents().filter((e) => res.body.meta.auditEventIds.includes(e.id));
  }

  // @spec MDATA-ORG-021
  it('accepts a first save whose every value equals the defaults, and lists every field with from null', async () => {
    const server = await startMasterDataServer();
    const res = await updateOrganization(server.client, { ...DEFAULT_VALUES }, 1);
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });
    expect(server.repo.get('settings', 'settings').organization).toEqual({ ...DEFAULT_VALUES });

    const [event] = eventsOf(server, res);
    expect(event.action).toBe('settings.organization_updated');
    expect(event.changes).toHaveLength(4);
    for (const leaf of ['name', 'endorsementLine', 'supportContact', 'timezone']) {
      expect(changeFor(event.changes, leaf), leaf).toMatchObject({ from: null, to: DEFAULT_VALUES[leaf] });
    }
  });

  // @spec MDATA-ORG-021
  it('lists every field with from null on the first save of other values too', async () => {
    const server = await startMasterDataServer();
    const res = await updateOrganization(server.client, { ...ACME }, 1);
    const [event] = eventsOf(server, res);
    expect(event.changes).toHaveLength(4);
    for (const leaf of ['name', 'endorsementLine', 'supportContact', 'timezone']) {
      expect(changeFor(event.changes, leaf), leaf).toMatchObject({ from: null, to: ACME[leaf] });
    }
  });

  // @spec MDATA-ORG-020
  it('rejects a later save whose values, after trimming, equal the saved ones with 422 Nothing to change. on organization', async () => {
    const server = await startMasterDataServer();
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME }, 1), { primary: { version: 2 } });
    const revBefore = server.repo.storeRev();
    const auditsBefore = server.auditEvents().length;

    const same = await updateOrganization(server.client, { ...ACME }, 2);
    expectErrorEnvelope(same, { status: 422, code: 'VALIDATION_FAILED', fields: { organization: 'Nothing to change.' } });
    const padded = await updateOrganization(server.client, { ...ACME, name: '  ACME ', timezone: ' America/Chicago' }, 2);
    expectErrorEnvelope(padded, { status: 422, code: 'VALIDATION_FAILED', fields: { organization: 'Nothing to change.' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEvents()).toHaveLength(auditsBefore);
    expect(server.repo.get('settings', 'settings').version).toBe(2);
  });

  // @spec MDATA-ORG-020
  it('accepts a later save that changes one value', async () => {
    const server = await startMasterDataServer();
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME }, 1), { primary: { version: 2 } });
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME, supportContact: 'help@acme.test' }, 2), { primary: { version: 3 } });
  });
});

describe('organization field rules', () => {
  async function expectRejected(server, organization, path) {
    const revBefore = server.repo.storeRev();
    const res = await updateOrganization(server.client, organization);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [path] });
    expect(server.repo.storeRev()).toBe(revBefore);
    const stored = server.repo.get('settings', 'settings');
    expect(stored.version).toBe(1);
    expect('organization' in stored).toBe(false);
  }

  // @spec MDATA-ORG-003
  it('rejects a name of 0 or 61 characters at organization.name and accepts 60', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { ...ACME, name: '' }, 'organization.name');
    await expectRejected(server, { ...ACME, name: 'N'.repeat(61) }, 'organization.name');
    const res = await updateOrganization(server.client, { ...ACME, name: 'N'.repeat(60) });
    expectActionEnvelope(res, { primary: { version: 2 } });
    expect(server.repo.get('settings', 'settings').organization.name).toBe('N'.repeat(60));
  });

  // @spec MDATA-ORG-004
  it('rejects an endorsement line that is empty, blank or 81 characters at organization.endorsementLine and accepts 1 and 80', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { ...ACME, endorsementLine: '' }, 'organization.endorsementLine');
    await expectRejected(server, { ...ACME, endorsementLine: '   ' }, 'organization.endorsementLine');
    await expectRejected(server, { ...ACME, endorsementLine: 'E'.repeat(81) }, 'organization.endorsementLine');
    const one = await updateOrganization(server.client, { ...ACME, endorsementLine: 'E' });
    expectActionEnvelope(one, { primary: { version: 2 } });
    expect(server.repo.get('settings', 'settings').organization.endorsementLine).toBe('E');
    const res = await updateOrganization(server.client, { ...ACME, endorsementLine: 'E'.repeat(80) }, 2);
    expectActionEnvelope(res, { primary: { version: 3 } });
    expect(server.repo.get('settings', 'settings').organization.endorsementLine).toBe('E'.repeat(80));
  });

  // @spec MDATA-ORG-005
  it('rejects a support contact of 201 characters or with a line break at organization.supportContact and accepts 200', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { ...ACME, supportContact: 'S'.repeat(201) }, 'organization.supportContact');
    await expectRejected(server, { ...ACME, supportContact: 'Call the QA desk\nor write to help@acme.test' }, 'organization.supportContact');
    await expectRejected(server, { ...ACME, supportContact: 'Call the QA desk\r\nor write to help@acme.test' }, 'organization.supportContact');
    const res = await updateOrganization(server.client, { ...ACME, supportContact: 'S'.repeat(200) });
    expectActionEnvelope(res, { primary: { version: 2 } });
    expect(server.repo.get('settings', 'settings').organization.supportContact).toBe('S'.repeat(200));
  });

  // @spec MDATA-ORG-006
  it("rejects the timezone 'Mars/Base' at organization.timezone", async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { ...ACME, timezone: 'Mars/Base' }, 'organization.timezone');
    await expectRejected(server, { ...ACME, timezone: '' }, 'organization.timezone');
    const res = await updateOrganization(server.client, { ...ACME, timezone: 'America/Los_Angeles' });
    expectActionEnvelope(res, { primary: { version: 2 } });
    expect(server.repo.get('settings', 'settings').organization.timezone).toBe('America/Los_Angeles');
  });
});

describe('organization audit event', () => {
  function eventsOf(server, res) {
    return server.auditEvents().filter((e) => res.body.meta.auditEventIds.includes(e.id));
  }

  // @spec MDATA-AUDIT-006
  it('writes settings.organization_updated for the settings record, not scoped to a program', async () => {
    const server = await startMasterDataServer();
    const res = await updateOrganization(server.client, { ...ACME });
    expectActionEnvelope(res, { primary: { id: 'settings', version: 2 } });
    const events = eventsOf(server, res);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'settings.organization_updated',
      entityType: 'settings',
      entityId: 'settings',
      programCode: null,
      actorUserId: ADMIN_ID,
      source: 'user',
      atIso: MDATA_START_ISO,
    });
    const nameChange = changeFor(events[0].changes, 'name');
    expect(nameChange).toBeDefined();
    expect(nameChange.to).toBe('ACME');
  });

  // @spec MDATA-AUDIT-007
  it('lists before and after values for exactly the fields a save changed', async () => {
    const server = await startMasterDataServer();
    expectActionEnvelope(await updateOrganization(server.client, { ...ACME }), { primary: { version: 2 } });
    server.clock.advance(60_000);
    const res = await updateOrganization(server.client, { ...ACME, name: 'Northwind Health', supportContact: 'help@northwind.test' }, 2);
    expectActionEnvelope(res, { primary: { id: 'settings', version: 3 } });
    const [event] = eventsOf(server, res);
    expect(event.action).toBe('settings.organization_updated');
    expect(event.atIso).toBe('2026-10-05T14:01:00.000Z');
    expect(event.changes).toHaveLength(2);
    expect(changeFor(event.changes, 'name')).toMatchObject({ from: 'ACME', to: 'Northwind Health' });
    expect(changeFor(event.changes, 'supportContact')).toMatchObject({ from: '', to: 'help@northwind.test' });
    expect(changeFor(event.changes, 'endorsementLine')).toBeUndefined();
    expect(changeFor(event.changes, 'timezone')).toBeUndefined();
  });
});
