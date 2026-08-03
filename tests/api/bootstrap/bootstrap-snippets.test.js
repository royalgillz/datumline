// @vitest-environment node
//
// API tests for the snippets GET /api/bootstrap carries from build slice 4,
// and for the master-data bootstrap rules the slice-2h tests left unchecked
// (a soft-deleted rubric and a soft-deleted Care Navigator left out, an
// Inactive Care Navigator kept, the organization defaults while that section
// has never been saved).
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Endpoint Catalogue,
//     Bootstrap row: the reference data in the caller's scope includes the
//     non-deleted snippets of the caller's programs (every snippet for an
//     Administrator, from build slice 4); every list leaves out soft-deleted
//     records and passes through IAM's scopeFilter, canSee and project for
//     the caller, as standard reads do; `settings.organization` comes from
//     MDATA's `organizationSettings` (defaults applied while unsaved);
//   - docs/intent/master-data/master-data-design.md, Reads and Visibility
//     (the bootstrap includes the same master data as the endpoints, filtered
//     by the same rules: programs in scope, the non-deleted rubric library,
//     flags in scope, Care Navigators visible to the caller (Active and
//     Inactive, not deleted), the non-deleted snippets of the caller's
//     programs, and `settings.organization`), and Starting Data (the seed
//     creates a small synthetic snippet set for HAVEN, `scripts/seed/
//     phrases.js` SNIPPETS);
//   - the identity-access design, Visibility (IAM-VIS-045, IAM-VIS-046).
//
// Two stores:
//   1. the default master-only seed (seeded-server.js): every seeded role
//      holds HAVEN, so each bootstrap carries the six seeded HAVEN snippets;
//   2. a master-data store (mdata-store-setup.js) built through the real API
//      as the Administrator, then edited: programs HAVEN (Active) and OTHER
//      (Inactive); rubrics: the HAVEN program rubric, `greeting` and
//      `retired` (soft-deleted); Care Navigators cnHaven, cnHavenInactive
//      (set to Inactive), cnHavenDeleted (soft-deleted) and cnOther [OTHER];
//      snippets sHaven, sHavenInactive (set to Inactive), sHavenDeleted
//      (soft-deleted), sOther and sOtherDeleted (soft-deleted); the
//      organization section never saved. The IAM test accounts: admin, qas,
//      qaLead, opsPersonnel, opsLead and director in HAVEN, outsider (QAS) in
//      OTHER, multi (Operational Lead) in HAVEN and OTHER.
//
// "Every snippet for an Administrator" is read with the Bootstrap row's rule
// that every list leaves out soft-deleted records: every non-deleted snippet
// in every program. The order of `data.snippets` is not asserted.
//
// Final location: tests/api/bootstrap/bootstrap-snippets.test.js (imports are
// relative to that location).
//
// Test data only: the seeded store, its accounts and every name below are
// synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SNIPPETS } from '../../../scripts/seed/phrases.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';

import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import {
  createActiveProgram,
  createCareNavigator,
  createProgram,
  createRubric,
  EDIT_ISO,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

afterAll(async () => {
  await closeAllTestServers();
});

function idsOf(list) {
  return list.map((record) => record.id).sort();
}

function sorted(...values) {
  return [...values].sort();
}

// ---------------------------------------------------------------------------
// The seeded HAVEN library

describe('GET /api/bootstrap on the master-only seed carries the seeded snippet library', () => {
  let seeded;
  /** Bootstrap `data` keyed by seeded role key. */
  const bootstraps = {};

  beforeAll(async () => {
    seeded = await startSeededAppServer();
    for (const roleKey of SEEDED_ROLE_KEYS) {
      const session = await seeded.signInAs(roleKey);
      const res = await seeded.bootstrap(session);
      if (res.status !== 200) throw new Error(`Bootstrap as ${roleKey} answered ${res.status}: ${res.text}`);
      bootstraps[roleKey] = res.body.data;
    }
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('gives every seeded role a snippets list holding the six seeded HAVEN snippets, as stored', () => {
    const stored = seeded.records('snippets');
    expect(stored).toHaveLength(SNIPPETS.length);
    for (const roleKey of SEEDED_ROLE_KEYS) {
      const { snippets } = bootstraps[roleKey];
      expect(Array.isArray(snippets), roleKey).toBe(true);
      expect(idsOf(snippets), roleKey).toEqual(idsOf(stored));
      expect(snippets.map((s) => s.title).sort(), roleKey).toEqual(SNIPPETS.map((s) => s.title).sort());
      for (const seededSnippet of SNIPPETS) {
        expect(snippets.find((s) => s.title === seededSnippet.title), `${roleKey} ${seededSnippet.title}`).toMatchObject({
          programCode: 'HAVEN',
          fieldKind: seededSnippet.fieldKind,
          body: seededSnippet.body,
          ratingBand: seededSnippet.ratingBand,
          status: 'active',
          deleted: null,
        });
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Scope, soft delete and the 2h gaps on a master-data store

describe('GET /api/bootstrap master data and snippets by caller scope', () => {
  const ACCOUNTS = Object.freeze(['admin', 'qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'outsider', 'multi'].map((key) => IAM_TEST_ACCOUNTS[key]));
  const HAVEN_ONLY = Object.freeze(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director']);

  let ids;
  let server;
  /** Bootstrap `data` keyed by account key. */
  const bootstraps = {};

  /** Sets a stored record to Inactive as an Administrator change would leave it. */
  function makeInactive(document, collection, id) {
    const record = storedRecord(document, collection, id);
    record.status = 'inactive';
    record.version += 1;
    record.updatedAtIso = EDIT_ISO;
    record.updatedByUserId = IAM_TEST_ACCOUNTS.admin.id;
  }

  async function createSnippet(client, programCode, fieldKind, title) {
    const res = await client.create('snippets', { programCode, fieldKind, title, body: `Synthetic wording for ${title}.` });
    if (res.status !== 201) throw new Error(`Creating snippet ${JSON.stringify(title)} answered ${res.status}: ${res.text}`);
    return res.body.data.id;
  }

  beforeAll(async () => {
    const prepared = await prepareMasterDataStore({
      setup: async (first) => {
        const client = first.client;
        const { rubric: havenRubric } = await createActiveProgram(client, { programCode: 'HAVEN', name: 'Haven' });
        const greeting = await createRubric(client, { name: 'Greeting and verification' });
        const retired = await createRubric(client, { name: 'Retired criterion' });
        await createProgram(client, { programCode: 'OTHER', name: 'Other Program', rubrics: [{ rubricCode: greeting.code, weight: 100 }] });
        const cn = {};
        for (const [key, name, programCodes] of [
          ['cnHaven', 'Avery Bootline', ['HAVEN']],
          ['cnHavenInactive', 'Blake Bootline', ['HAVEN']],
          ['cnHavenDeleted', 'Casey Bootline', ['HAVEN']],
          ['cnOther', 'Drew Bootline', ['OTHER']],
        ]) {
          cn[key] = (await createCareNavigator(client, { name, programCodes })).id;
        }
        return {
          rubrics: { haven: havenRubric.id, greeting: greeting.id, retired: retired.id },
          cn,
          sHaven: await createSnippet(client, 'HAVEN', 'rubric_comment', 'Next step unclear'),
          sHavenInactive: await createSnippet(client, 'HAVEN', 'flag_comment', 'Old callback wording'),
          sHavenDeleted: await createSnippet(client, 'HAVEN', 'rubric_comment', 'Retired wording'),
          sOther: await createSnippet(client, 'OTHER', 'coaching_notes', 'Coaching follow-up'),
          sOtherDeleted: await createSnippet(client, 'OTHER', 'rubric_comment', 'Retired other wording'),
        };
      },
      edit: (document, context) => {
        softDeleteStored(document, 'rubrics', context.rubrics.retired);
        makeInactive(document, 'careNavigators', context.cn.cnHavenInactive);
        softDeleteStored(document, 'careNavigators', context.cn.cnHavenDeleted);
        makeInactive(document, 'snippets', context.sHavenInactive);
        softDeleteStored(document, 'snippets', context.sHavenDeleted);
        softDeleteStored(document, 'snippets', context.sOtherDeleted);
        document.users = ACCOUNTS.map(storedUserRecord);
      },
    });
    ids = prepared.context;
    server = await startFromDocument(prepared.document, { accounts: [...ACCOUNTS], signInAs: 'admin' });
    for (const account of ACCOUNTS) {
      const client = account.key === 'admin' ? server.client : (await server.signInAs(account.key)).client;
      const res = await client.get('/api/bootstrap');
      if (res.status !== 200) throw new Error(`Bootstrap as ${account.key} answered ${res.status}: ${res.text}`);
      bootstraps[account.key] = res.body.data;
    }
  }, 60000);

  function havenSnippets() {
    return sorted(ids.sHaven, ids.sHavenInactive);
  }

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it("carries the non-deleted snippets of the caller's programs, Active and Inactive, for every non-Administrator", () => {
    for (const key of HAVEN_ONLY) {
      expect(idsOf(bootstraps[key].snippets), key).toEqual(havenSnippets());
      expect(bootstraps[key].snippets.find((s) => s.id === ids.sHavenInactive), key).toMatchObject({ status: 'inactive', programCode: 'HAVEN' });
    }
    expect(idsOf(bootstraps.outsider.snippets)).toEqual([ids.sOther]);
    expect(idsOf(bootstraps.multi.snippets)).toEqual(sorted(...havenSnippets(), ids.sOther));
  });

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('carries every non-deleted snippet in every program for the Administrator', () => {
    expect(idsOf(bootstraps.admin.snippets)).toEqual(sorted(...havenSnippets(), ids.sOther));
  });

  // @spec DATA-ROUTE-001, MDATA-READ-027
  it('never carries a soft-deleted snippet, for any role', () => {
    for (const account of ACCOUNTS) {
      const carried = idsOf(bootstraps[account.key].snippets);
      expect(carried, account.key).not.toContain(ids.sHavenDeleted);
      expect(carried, account.key).not.toContain(ids.sOtherDeleted);
    }
  });

  // @spec MDATA-READ-027
  it('carries the snippets each caller reads from GET /api/snippets', async () => {
    for (const key of ['admin', 'qas', 'outsider', 'multi']) {
      const client = key === 'admin' ? server.client : (await server.signInAs(key)).client;
      const res = await client.get('/api/snippets');
      expect(res.status, key).toBe(200);
      expect(idsOf(bootstraps[key].snippets), key).toEqual(idsOf(res.body.data));
    }
  });

  // @spec MDATA-READ-027
  it('leaves out the soft-deleted rubric and keeps the rest of the library, for every role', () => {
    const live = sorted(ids.rubrics.haven, ids.rubrics.greeting);
    for (const account of ACCOUNTS) {
      expect(idsOf(bootstraps[account.key].rubrics), account.key).toEqual(live);
    }
  });

  // @spec MDATA-READ-027
  it('leaves out the soft-deleted Care Navigator and keeps the Inactive one', () => {
    const { cnHaven, cnHavenInactive, cnHavenDeleted, cnOther } = ids.cn;
    expect(idsOf(bootstraps.admin.careNavigators)).toEqual(sorted(cnHaven, cnHavenInactive, cnOther));
    expect(bootstraps.admin.careNavigators.find((c) => c.id === cnHavenInactive).status).toBe('inactive');
    for (const key of ['qas', 'qaLead', 'opsLead', 'director']) {
      expect(idsOf(bootstraps[key].careNavigators), key).toEqual(sorted(cnHaven, cnHavenInactive));
    }
    expect(idsOf(bootstraps.multi.careNavigators)).toEqual(sorted(cnHaven, cnHavenInactive, cnOther));
    for (const account of ACCOUNTS) {
      expect(idsOf(bootstraps[account.key].careNavigators), account.key).not.toContain(cnHavenDeleted);
    }
  });

  // @spec MDATA-READ-027
  it('carries settings.organization as ORGANIZATION_DEFAULTS while the section has never been saved, without storing them', () => {
    expect(server.repo.get('settings', 'settings').organization).toBeUndefined();
    for (const account of ACCOUNTS) {
      expect(bootstraps[account.key].settings.organization, account.key).toEqual({ ...ORGANIZATION_DEFAULTS });
    }
    expect(server.repo.get('settings', 'settings').organization).toBeUndefined();
  });
});
