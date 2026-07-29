// @vitest-environment node
// Server tests for the master-data parts of the sub-slice 2c addendum (built
// before EVAL's 2e) and the organization defaults: the in-transaction
// functions isEligibleReturnReason, activeReturnReasons, snippetById and
// organizationSettings from server/services/master-data.js, run inside
// repo.transact on stores seeded with master-data records; the frozen
// ORGANIZATION_DEFAULTS of src/domain/schemas/master-data.js; the `snippets`
// collection, its SNP prefix and its create action as the MDATA component
// registers them; and the absence of any endpoint for the functions.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Return reason list: each program carries `returnReasons: [{ code,
//     label, status }]`; only Active entries are offered;
//   - Reads and Visibility, Server-side functions for other components:
//     isEligibleReturnReason(tx, programCode, code) is the entry `{ code,
//     label }` when it is listed in the program and Active, otherwise null;
//     activeReturnReasons(tx, programCode) is the program's Active entries
//     `[{ code, label }]` in list order; snippetById(tx, id) is the snippet,
//     Inactive and soft-deleted included; organizationSettings(tx) is the
//     saved `settings.organization`, or a copy of ORGANIZATION_DEFAULTS while
//     the section has never been saved (provided as mdata.organizationSettings);
//     the functions run inside the caller's transaction and are never exposed
//     as endpoints;
//   - Organization settings, Defaults: ORGANIZATION_DEFAULTS is defined once,
//     frozen, in src/domain/schemas/master-data.js: name CARE NETWORK,
//     endorsementLine "CARE NETWORK · CALL QUALITY", supportContact empty,
//     timezone America/New_York;
//   - Configuration revision: its hash input holds the program code, rubrics,
//     bands and offered flags only, so a return reason list never changes it;
//   - Snippet: collection `snippets`, `SNP-<ULID>`, soft-deletable;
//     Permission declarations: `snippets.create` in the 2c addendum;
// and docs/intent/data-platform/data-platform-design.md: the registered
// prefix table (SNP, MDATA) and the collection catalogue (`snippets`, MDATA).
//
// Read where no design names more: the registry entries carry `owner` (as
// the data-platform registry tests read them), and an unknown program code
// gives isEligibleReturnReason null and activeReturnReasons an empty list.
//
// Test data only: every name below is fictional and no record holds PHI.

import { afterEach, describe, expect, it } from 'vitest';

import { register as registerMdataComponent } from '../../../server/components/mdata.js';
import { register as registerSlaComponent } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';
import {
  activeReturnReasons,
  computeConfigRevision,
  isEligibleReturnReason,
  organizationSettings,
  snippetById,
} from '../../../server/services/master-data.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  buildHavenFixture,
  deletedMarker,
  HAVEN,
  MDATA_ADMIN_ID,
  nextMdataId,
  OTHER,
  openMasterDataRepo,
  runRead,
} from '../../helpers/server/mdata-record-builders.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { createProgram, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

afterEach(async () => {
  await closeAllTestServers();
});

const HAVEN_REASONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high', status: 'active' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low', status: 'inactive' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing', status: 'active' }),
  Object.freeze({ code: 'na_misapplied', label: 'N/A misapplied', status: 'active' }),
]);

const OTHER_REASONS = Object.freeze([Object.freeze({ code: 'script_not_followed', label: 'Script not followed', status: 'active' })]);

function snippetRecord(overrides = {}) {
  return {
    id: nextMdataId('SNP'),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: MDATA_ADMIN_ID,
    updatedAtIso: START_ISO,
    updatedByUserId: MDATA_ADMIN_ID,
    deleted: null,
    programCode: HAVEN,
    fieldKind: 'rubric_comment',
    title: 'Callback not confirmed',
    body: 'Under {rubric} the navigator did not confirm the callback.',
    rubricCode: null,
    ratingBand: 'low',
    flagCode: null,
    status: 'active',
    ...overrides,
  };
}

/** The HAVEN fixture with return reason lists and three snippets; `edit` runs last. */
function addendumFixture(edit) {
  const fx = buildHavenFixture();
  fx.document.programs.find((p) => p.id === HAVEN).returnReasons = structuredClone(HAVEN_REASONS);
  fx.document.programs.find((p) => p.id === OTHER).returnReasons = structuredClone(OTHER_REASONS);
  const snippets = {
    active: snippetRecord(),
    inactive: snippetRecord({ title: 'Hold explained', fieldKind: 'flag_comment', ratingBand: null, flagCode: 'RF-07', status: 'inactive' }),
    deleted: snippetRecord({ title: 'Retired wording', deleted: deletedMarker('Superseded by a clearer snippet.') }),
  };
  fx.document.snippets = Object.values(snippets).map((s) => structuredClone(s));
  fx.snippets = snippets;
  if (edit) edit(fx.document, fx);
  return fx;
}

async function inTx(fx, work) {
  const repo = await openMasterDataRepo(fx.document);
  const { value, commit } = await runRead(repo, (tx) => work(tx, fx));
  expect(commit).toBeNull();
  return value;
}

function registered() {
  const registry = createRegistry();
  registerMdataComponent(registry);
  return registry;
}

describe('isEligibleReturnReason(tx, programCode, code) (MDATA-RTN-021)', () => {
  // @spec MDATA-RTN-021
  it.each([
    { label: 'an Active entry of HAVEN', programCode: HAVEN, code: 'rating_too_high', expected: { code: 'rating_too_high', label: 'Rating too high' } },
    { label: 'a later Active entry of HAVEN', programCode: HAVEN, code: 'na_misapplied', expected: { code: 'na_misapplied', label: 'N/A misapplied' } },
    { label: 'an Inactive entry of HAVEN', programCode: HAVEN, code: 'rating_too_low', expected: null },
    { label: 'a code listed only in OTHER, for HAVEN', programCode: HAVEN, code: 'script_not_followed', expected: null },
    { label: 'the same code for OTHER', programCode: OTHER, code: 'script_not_followed', expected: { code: 'script_not_followed', label: 'Script not followed' } },
    { label: 'a HAVEN code for OTHER', programCode: OTHER, code: 'rating_too_high', expected: null },
    { label: 'a code listed nowhere', programCode: HAVEN, code: 'not_a_reason', expected: null },
    { label: 'a program that does not exist', programCode: 'NOPROG', code: 'rating_too_high', expected: null },
  ])('returns $expected for $label', async ({ programCode, code, expected }) => {
    const result = await inTx(addendumFixture(), (tx) => isEligibleReturnReason(tx, programCode, code));
    expect(result).toEqual(expected);
  });

  // @spec MDATA-RTN-021
  it('returns only { code, label }, never the status', async () => {
    const result = await inTx(addendumFixture(), (tx) => isEligibleReturnReason(tx, HAVEN, 'evidence_missing'));
    expect(Object.keys(result).sort()).toEqual(['code', 'label']);
  });

});

describe('activeReturnReasons(tx, programCode) (MDATA-RTN-024)', () => {
  // @spec MDATA-RTN-024
  it('returns the Active entries as { code, label } in list order, without the Inactive one', async () => {
    const result = await inTx(addendumFixture(), (tx) => activeReturnReasons(tx, HAVEN));
    expect(result).toEqual([
      { code: 'rating_too_high', label: 'Rating too high' },
      { code: 'evidence_missing', label: 'Evidence missing' },
      { code: 'na_misapplied', label: 'N/A misapplied' },
    ]);
  });

  // @spec MDATA-RTN-024
  it('follows the stored order, not alphabetical order', async () => {
    const fx = addendumFixture((doc) => {
      doc.programs.find((p) => p.id === HAVEN).returnReasons = [
        { code: 'na_misapplied', label: 'N/A misapplied', status: 'active' },
        { code: 'evidence_missing', label: 'Evidence missing', status: 'active' },
        { code: 'rating_too_high', label: 'Rating too high', status: 'active' },
      ];
    });
    const result = await inTx(fx, (tx) => activeReturnReasons(tx, HAVEN));
    expect(result.map((r) => r.code)).toEqual(['na_misapplied', 'evidence_missing', 'rating_too_high']);
  });

  // @spec MDATA-RTN-024
  it('returns an empty list when no entry is Active, and each program its own list', async () => {
    const fx = addendumFixture((doc) => {
      for (const r of doc.programs.find((p) => p.id === HAVEN).returnReasons) r.status = 'inactive';
    });
    const result = await inTx(fx, async (tx) => ({ haven: await activeReturnReasons(tx, HAVEN), other: await activeReturnReasons(tx, OTHER) }));
    expect(result.haven).toEqual([]);
    expect(result.other).toEqual([{ code: 'script_not_followed', label: 'Script not followed' }]);
  });
});

describe('return reasons and the configuration revision (MDATA-RTN-019)', () => {
  // @spec MDATA-RTN-019, MDATA-CFG-001
  it('gives the same configRevision whatever the program return reason list holds', async () => {
    const base = await inTx(buildHavenFixture(), (tx) => computeConfigRevision(tx, HAVEN));
    const withList = await inTx(addendumFixture(), (tx) => computeConfigRevision(tx, HAVEN));
    const emptied = await inTx(
      addendumFixture((doc) => {
        doc.programs.find((p) => p.id === HAVEN).returnReasons = [];
      }),
      (tx) => computeConfigRevision(tx, HAVEN),
    );
    expect(withList).toBe(base);
    expect(emptied).toBe(base);
  });
});

describe('snippetById(tx, id) (MDATA-SNIP-024)', () => {
  // @spec MDATA-SNIP-024
  it('returns Active, Inactive and soft-deleted snippets as stored', async () => {
    const fx = addendumFixture();
    const result = await inTx(fx, async (tx) => ({
      active: await snippetById(tx, fx.snippets.active.id),
      inactive: await snippetById(tx, fx.snippets.inactive.id),
      deleted: await snippetById(tx, fx.snippets.deleted.id),
    }));
    expect(result.active).toEqual(fx.snippets.active);
    expect(result.inactive).toEqual(fx.snippets.inactive);
    expect(result.inactive.status).toBe('inactive');
    expect(result.deleted).toEqual(fx.snippets.deleted);
    expect(result.deleted.deleted).toEqual(deletedMarker('Superseded by a clearer snippet.'));
  });
});

describe('ORGANIZATION_DEFAULTS and organizationSettings(tx) (MDATA-ORG-018, MDATA-ORG-019)', () => {
  const DEFAULTS = Object.freeze({
    name: 'CARE NETWORK',
    endorsementLine: 'CARE NETWORK · CALL QUALITY',
    supportContact: '',
    timezone: 'America/New_York',
  });

  // @spec MDATA-ORG-018, MDATA-ORG-007
  it('exports the frozen ORGANIZATION_DEFAULTS from src/domain/schemas/master-data.js with the four defaults', () => {
    expect(ORGANIZATION_DEFAULTS).toEqual(DEFAULTS);
    expect(Object.isFrozen(ORGANIZATION_DEFAULTS)).toBe(true);
  });

  // The four defaults the server returns while the section has never been
  // saved, the timezone America/New_York included.
  // @spec MDATA-ORG-019, MDATA-ORG-018, MDATA-ORG-017, MDATA-ORG-007
  it('returns a copy of ORGANIZATION_DEFAULTS while settings.organization has never been saved', async () => {
    const fx = buildHavenFixture();
    expect(fx.document.settings[0].organization).toBeUndefined();
    const result = await inTx(fx, (tx) => organizationSettings(tx));
    expect(result).toEqual(DEFAULTS);
    expect(result.timezone).toBe('America/New_York');
    expect(result).not.toBe(ORGANIZATION_DEFAULTS);
  });

  // @spec MDATA-ORG-019
  it('returns the saved section once it has been saved', async () => {
    const saved = { name: 'ACME', endorsementLine: 'ACME · CALL QUALITY', supportContact: 'help@acme.test', timezone: 'America/Chicago' };
    const fx = buildHavenFixture();
    fx.document.settings[0] = { ...fx.document.settings[0], version: 2, organization: saved };
    const result = await inTx(fx, (tx) => organizationSettings(tx));
    expect(result).toEqual(saved);
  });

  // @spec MDATA-ORG-019
  it('is provided to sibling components as mdata.organizationSettings', () => {
    expect(typeof registered().provided('mdata.organizationSettings')).toBe('function');
  });
});

describe('snippets registration (DATA-ID-018, DATA-STORE-026, MDATA-WRITE-021)', () => {
  // @spec DATA-ID-018
  it('registers the SNP prefix owned by MDATA', () => {
    expect(registered().prefixFor('SNP')).toMatchObject({ prefix: 'SNP', owner: 'MDATA' });
  });

  /** A registry assembled from the real mdata and sla components, each under its own key. */
  function mdataAndSla() {
    const registry = createRegistry();
    registerMdataComponent(registry.forComponent('mdata'));
    registerSlaComponent(registry.forComponent('sla'));
    return registry;
  }

  // @spec DATA-ID-018
  it('registers the SOE prefix owned by SLA beside the SNP prefix owned by MDATA, each once', () => {
    const registry = mdataAndSla();
    expect(registry.prefixFor('SOE')).toMatchObject({ prefix: 'SOE', owner: 'SLA', component: 'sla' });
    expect(registry.prefixFor('SNP')).toMatchObject({ prefix: 'SNP', owner: 'MDATA', component: 'mdata' });
    const values = registry.prefixes().map((entry) => entry.prefix);
    expect(values.filter((value) => value === 'SOE')).toHaveLength(1);
    expect(values.filter((value) => value === 'SNP')).toHaveLength(1);
    expect(new Set(values).size).toBe(values.length);
  });

  // "Each unique across the system": a second registration of either prefix,
  // by another component, fails assembly.
  // @spec DATA-ID-018
  it.each([
    ['SOE', 'SLA', 'notif', 'NOTIF'],
    ['SNP', 'MDATA', 'eval', 'EVAL'],
  ])('refuses a second registration of %s (owned by %s) from the %s component', (value, owner, otherKey, otherOwner) => {
    const registry = mdataAndSla();
    expect(() => registry.forComponent(otherKey).prefix(value, { owner: otherOwner, record: 'Another record' })).toThrow(
      new RegExp(`cannot register ID prefix ${value}: it is already registered by ${owner}`),
    );
    expect(registry.prefixFor(value)).toMatchObject({ prefix: value, owner });
  });

  // @spec DATA-STORE-026
  it('registers the snippets collection owned by MDATA', () => {
    expect(registered().collectionFor('snippets')).toMatchObject({ name: 'snippets', owner: 'MDATA' });
  });

  // @spec MDATA-WRITE-020, MDATA-WRITE-021
  it('registers snippets.create as a create action and, from slice 10, exactly the snippet actions MDATA-WRITE-020 names', () => {
    const registry = registered();
    expect(registry.actionFor('snippets', 'create')).toMatchObject({ kind: 'create' });
    const snippetActions = registry.actions().filter((a) => a.collection === 'snippets').map((a) => a.name);
    expect([...snippetActions].sort()).toEqual(['activate', 'create', 'deactivate', 'delete', 'restore', 'update']);
  });

});

describe('the addendum functions are never exposed as endpoints (MDATA-FN-001)', () => {
  const FUNCTION_NAMES = Object.freeze(['isEligibleReturnReason', 'activeReturnReasons', 'snippetById', 'organizationSettings']);
  const COLLECTION_PATHS = Object.freeze(['programs', 'snippets', 'settings']);

  // @spec MDATA-FN-001
  it('answers 404 NOT_FOUND for every query, collection action and record action path named after them', async () => {
    const server = await startMasterDataServer();
    const rubric = await createRubric(server.client, { name: 'Greeting and verification' });
    await createProgram(server.client, { programCode: HAVEN, name: 'Haven', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
    const storeRevBefore = server.repo.storeRev();
    const auditCountBefore = server.auditEvents().length;

    const body = { programCode: HAVEN, code: 'rating_too_high', id: nextMdataId('SNP') };
    for (const name of FUNCTION_NAMES) {
      for (const collection of COLLECTION_PATHS) {
        expectErrorEnvelope(await server.client.raw('POST', `/api/${collection}/queries/${name}`, { body }), { status: 404, code: 'NOT_FOUND' });
        expectErrorEnvelope(await server.client.post(`/api/${collection}/actions/${name}`, body), { status: 404, code: 'NOT_FOUND' });
      }
      expectErrorEnvelope(await server.client.post(`/api/programs/${HAVEN}/actions/${name}`, { ...body, baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
      expectErrorEnvelope(await server.client.get(`/api/${name}`), { status: 404, code: 'NOT_FOUND' });
    }

    expect(server.repo.storeRev()).toBe(storeRevBefore);
    expect(server.auditEvents()).toHaveLength(auditCountBefore);
  }, 20000);
});
