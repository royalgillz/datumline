// @vitest-environment node
// Server tests for MDATA's in-transaction functions for other components
// (sub-slice 2c), from server/services/master-data.js, run inside
// repo.transact on stores seeded with master-data records:
// programByCode, careNavigatorById, flagByCode, rubricByCode,
// isEligibleCareNavigator and isEligibleEncounterType; and the absence of
// any endpoint for them.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Reads and Visibility, Server-side functions for other components:
//   - the functions run inside the caller's transaction and are never
//     exposed as endpoints;
//   - programByCode(tx, code), careNavigatorById(tx, id), flagByCode(tx,
//     code) and rubricByCode(tx, code) return the record, including Inactive
//     and soft-deleted records, for display-name resolution;
//   - isEligibleCareNavigator(tx, programCode, careNavigatorId) and
//     isEligibleEncounterType(tx, programCode, encounterTypeId) say whether a
//     newly set reference is Active, not deleted, and assigned to or listed
//     in the program;
// and docs/intent/data-platform/data-platform-design.md, Module contracts
// (a request that matches no route answers 404 NOT_FOUND) and Endpoint style
// (actions at .../actions/<name>, queries at .../queries/<name>).
//
// The endpoint check covers the 2c functions only (the Module Map's
// in-transaction functions of server/services/master-data.js). It starts
// the in-process server with the real IAM, MDATA and SLA components
// (mdata-test-server.js) and a signed-in Administrator.
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import {
  careNavigatorById,
  flagByCode,
  isEligibleCareNavigator,
  isEligibleEncounterType,
  programByCode,
  rubricByCode,
} from '../../../server/services/master-data.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { buildHavenFixture, HAVEN, nextMdataId, OTHER, openMasterDataRepo, runRead } from '../../helpers/server/mdata-record-builders.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { createProgram, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

afterEach(async () => {
  await closeAllTestServers();
});

/** Opens a repository over the fixture document and runs `work(tx, fixture)` inside one transaction. */
async function withFixtureTx(work, edit) {
  const fx = buildHavenFixture();
  if (edit) edit(fx.document, fx);
  const repo = await openMasterDataRepo(fx.document);
  const { value, commit } = await runRead(repo, (tx) => work(tx, fx));
  expect(commit).toBeNull();
  return value;
}

describe('record lookups return Inactive and soft-deleted records', () => {
  // @spec MDATA-FN-002
  it('programByCode returns an Inactive program and an Active one as stored', async () => {
    const result = await withFixtureTx(
      async (tx) => ({ other: await programByCode(tx, OTHER), haven: await programByCode(tx, HAVEN) }),
      (doc) => {
        doc.programs.find((p) => p.id === OTHER).status = 'inactive';
      },
    );
    expect(result.other).toMatchObject({ id: OTHER, name: 'Other Program', status: 'inactive', version: 1, revision: 1 });
    expect(result.haven).toMatchObject({ id: HAVEN, name: 'Haven', status: 'active', revision: 4 });
    expect(result.haven.rubrics).toEqual([
      { rubricCode: 'L3', weight: 50 },
      { rubricCode: 'L1', weight: 30 },
      { rubricCode: 'L2', weight: 20 },
    ]);
  });

  // @spec MDATA-FN-002
  it('careNavigatorById returns Active, Inactive and soft-deleted Care Navigators as stored', async () => {
    const fx = buildHavenFixture();
    const repo = await openMasterDataRepo(fx.document);
    const { avery, casey, drew } = fx.careNavigators;
    const { value } = await runRead(repo, async (tx) => ({
      avery: await careNavigatorById(tx, avery.id),
      casey: await careNavigatorById(tx, casey.id),
      drew: await careNavigatorById(tx, drew.id),
    }));

    expect(value.avery).toEqual(avery);
    expect(value.casey).toEqual(casey);
    expect(value.casey.status).toBe('inactive');
    expect(value.drew).toEqual(drew);
    expect(value.drew.deleted).toEqual({ atIso: '2026-10-05T14:00:00.000Z', byUserId: drew.deleted.byUserId, reason: 'Retired in a master-data test.' });
  });

  // @spec MDATA-FN-002
  it('flagByCode returns an Inactive flag and a soft-deleted flag as stored', async () => {
    const fx = buildHavenFixture();
    const repo = await openMasterDataRepo(fx.document);
    const { value } = await runRead(repo, async (tx) => ({
      inactive: await flagByCode(tx, 'RF-05'),
      deleted: await flagByCode(tx, 'RF-06'),
      active: await flagByCode(tx, 'CF-03'),
    }));

    expect(value.inactive).toEqual(fx.flags.rf05Inactive);
    expect(value.inactive.status).toBe('inactive');
    expect(value.deleted).toEqual(fx.flags.rf06Deleted);
    expect(value.deleted.deleted).not.toBeNull();
    expect(value.active).toEqual(fx.flags.cf03);
  });

  // @spec MDATA-FN-002
  it('rubricByCode returns an Inactive rubric and a soft-deleted rubric as stored', async () => {
    const fx = buildHavenFixture();
    const repo = await openMasterDataRepo(fx.document);
    const { value } = await runRead(repo, async (tx) => ({
      inactive: await rubricByCode(tx, 'L8'),
      deleted: await rubricByCode(tx, 'L9'),
      active: await rubricByCode(tx, 'L3'),
    }));

    expect(value.inactive).toEqual(fx.rubrics.l8Inactive);
    expect(value.inactive).toMatchObject({ code: 'L8', name: 'Retired script check', status: 'inactive' });
    expect(value.deleted).toEqual(fx.rubrics.l9Deleted);
    expect(value.deleted).toMatchObject({ code: 'L9', name: 'Deleted hold etiquette', status: 'active' });
    expect(value.deleted.deleted).not.toBeNull();
    expect(value.active).toEqual(fx.rubrics.l3);
  });
});

describe('isEligibleCareNavigator(tx, programCode, careNavigatorId)', () => {
  // @spec MDATA-FN-004
  it.each([
    { label: 'an Active Care Navigator assigned to HAVEN only', key: 'avery', programCode: HAVEN, expected: true },
    { label: 'an Active Care Navigator assigned to OTHER and HAVEN', key: 'blake', programCode: HAVEN, expected: true },
    { label: 'the same multi-program Care Navigator for OTHER', key: 'blake', programCode: OTHER, expected: true },
    { label: 'an Inactive Care Navigator assigned to HAVEN', key: 'casey', programCode: HAVEN, expected: false },
    { label: 'a soft-deleted Care Navigator assigned to HAVEN', key: 'drew', programCode: HAVEN, expected: false },
    { label: 'an Active Care Navigator assigned to OTHER only, for HAVEN', key: 'emery', programCode: HAVEN, expected: false },
    { label: 'an Active Care Navigator assigned to HAVEN only, for OTHER', key: 'avery', programCode: OTHER, expected: false },
  ])('is $expected for $label', async ({ key, programCode, expected }) => {
    const result = await withFixtureTx((tx, fx) => isEligibleCareNavigator(tx, programCode, fx.careNavigators[key].id));
    expect(result).toBe(expected);
  });

  // @spec MDATA-FN-004
  it('is false for an ID that names no Care Navigator', async () => {
    const result = await withFixtureTx((tx) => isEligibleCareNavigator(tx, HAVEN, nextMdataId('CN')));
    expect(result).toBe(false);
  });
});

describe('isEligibleEncounterType(tx, programCode, encounterTypeId)', () => {
  // @spec MDATA-FN-005
  it.each([
    { label: 'an Active entry listed in HAVEN', pick: (fx) => fx.encounterTypes.inbound.id, programCode: HAVEN, expected: true },
    { label: 'a second Active entry listed in HAVEN', pick: (fx) => fx.encounterTypes.transfer.id, programCode: HAVEN, expected: true },
    { label: 'an Inactive entry listed in HAVEN', pick: (fx) => fx.encounterTypes.outbound.id, programCode: HAVEN, expected: false },
    { label: 'an Active entry of OTHER, for HAVEN', pick: (fx) => fx.otherEncounter.id, programCode: HAVEN, expected: false },
    { label: 'an Active entry of OTHER, for OTHER', pick: (fx) => fx.otherEncounter.id, programCode: OTHER, expected: true },
    { label: 'an Active entry of HAVEN, for OTHER', pick: (fx) => fx.encounterTypes.inbound.id, programCode: OTHER, expected: false },
    { label: 'an ID listed in no program', pick: () => nextMdataId('ENT'), programCode: HAVEN, expected: false },
  ])('is $expected for $label', async ({ pick, programCode, expected }) => {
    const result = await withFixtureTx((tx, fx) => isEligibleEncounterType(tx, programCode, pick(fx)));
    expect(result).toBe(expected);
  });
});

describe('the functions are never exposed as endpoints', () => {
  const FUNCTION_NAMES = Object.freeze([
    'programByCode',
    'careNavigatorById',
    'flagByCode',
    'rubricByCode',
    'draftConfigFor',
    'computeConfigRevision',
    'isEligibleCareNavigator',
    'isEligibleEncounterType',
  ]);
  const COLLECTION_PATHS = Object.freeze(['programs', 'rubrics', 'flags', 'care-navigators']);

  // @spec MDATA-FN-001
  it('answers 404 NOT_FOUND for every query, collection action and record action path named after a 2c function', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Greeting and verification' });
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
    const storeRevBefore = server.repo.storeRev();
    const auditCountBefore = server.auditEvents().length;

    const body = { programCode: HAVEN, code: 'L1', careNavigatorId: nextMdataId('CN'), encounterTypeId: nextMdataId('ENT') };
    for (const name of FUNCTION_NAMES) {
      for (const collection of COLLECTION_PATHS) {
        const query = await server.client.raw('POST', `/api/${collection}/queries/${name}`, { body });
        expectErrorEnvelope(query, { status: 404, code: 'NOT_FOUND' });

        const collectionAction = await server.client.post(`/api/${collection}/actions/${name}`, body);
        expectErrorEnvelope(collectionAction, { status: 404, code: 'NOT_FOUND' });
      }
      const recordAction = await server.client.post(`/api/programs/${HAVEN}/actions/${name}`, { ...body, baseVersion: 1 });
      expectErrorEnvelope(recordAction, { status: 404, code: 'NOT_FOUND' });

      const topLevel = await server.client.get(`/api/${name}`);
      expectErrorEnvelope(topLevel, { status: 404, code: 'NOT_FOUND' });
    }

    expect(server.repo.storeRev()).toBe(storeRevBefore);
    expect(server.auditEvents()).toHaveLength(auditCountBefore);
  }, 20000);
});
