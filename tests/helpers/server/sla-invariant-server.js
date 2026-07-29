// Assemblies for the SLA invariant tests (sub-slice 2d, area A5): a stand-in
// EVAL sibling that writes evaluation records as given, a stub IAM that also
// accepts permission declarations, a repository without HTTP, and the
// in-process server with the real IAM, MDATA and SLA components.
//
// Why a stand-in EVAL sibling. EVAL's actions arrive in sub-slice 2e, so
// these tests register the `evaluations` collection themselves
// (createSlaEvalFixture) and write whole evaluation records through one
// collection action, `evaluations.fixtureWrite`
// (POST /api/evaluations/actions/fixtureWrite, body `{ evaluation,
// baseVersion? }`):
//   - when `evaluation.id` names a stored evaluation, the record is replaced
//     by the given one (the stored envelope kept; the unit of work stamps the
//     new version), checked against `baseVersion` when one is given;
//   - otherwise a new evaluation is inserted under the next `EV-<n>` ID;
//   - either way the transaction appends `evaluation.fixture_written` and the
//     action answers with the evaluation as primary.
// The collection is declared without `immutableElements`, so a change to a
// closed attempt can only be refused by SLA's own invariant check
// (SLA-INV-013), whatever DATA's immutable-element check would report.
// SLA's invariant check reaches the collection through DATA's commit
// validation (SLA-INV-001), which is the platform's concern, not this
// fixture's.
//
// The action is declared to IAM with the `evaluation.administer` capability,
// which the capability matrix gives Administrators only
// (src/domain/capabilities.js).
//
// Test data only: no record holds PHI.
// @spec DATA-SEAM-001, DATA-SEAM-003, DATA-SEAM-007

import { z } from 'zod';

import { createManualClock } from '../../../server/clock.js';
import { register as registerMdata } from '../../../server/components/mdata.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';

import { buildStubActor, createStubIam, createStubNotify } from './fixture-component.js';
import { startMasterDataServer } from './mdata-test-server.js';
import { buildDocument, TEST_USER } from './record-builders.js';
import { buildRepoOnly, dataComponent } from './test-server.js';
import { START_ISO } from './timings.js';

/** The real MDATA component as an assembly entry. */
export const realMdataComponent = Object.freeze({ key: 'mdata', register: registerMdata });

/** The real SLA component as an assembly entry. */
export const realSlaComponent = Object.freeze({ key: 'sla', register: registerSla });

const ENVELOPE_KEYS = Object.freeze(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);

const envelopeShape = {
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: z.string(),
  createdByUserId: z.string().nullable(),
  updatedAtIso: z.string(),
  updatedByUserId: z.string().nullable(),
};

/**
 * The stand-in EVAL sibling: the `evaluations` collection (soft-deletable,
 * `EV-<n>` IDs, standard reads) and the `fixtureWrite` collection action.
 * @returns {{ key: 'eval', register: Function, writes: string[] }}
 */
export function createSlaEvalFixture() {
  const writes = [];

  async function fixtureWrite(tx, { input }) {
    const { baseVersion } = input;
    const given = structuredClone(input.evaluation);
    const existing = typeof given.id === 'string' ? await tx.get('evaluations', given.id) : null;
    let id;
    if (existing) {
      id = existing.id;
      const next = { ...given };
      for (const key of ENVELOPE_KEYS) next[key] = existing[key];
      if (!Object.hasOwn(next, 'deleted')) next.deleted = existing.deleted ?? null;
      await tx.update('evaluations', id, next, { baseVersion });
    } else {
      id = await tx.allocateId('evaluation');
      const record = { ...given, id };
      for (const key of ENVELOPE_KEYS) if (key !== 'id') delete record[key];
      if (!Object.hasOwn(record, 'deleted')) record.deleted = null;
      await tx.insert('evaluations', record);
    }
    await tx.appendAudit({
      action: 'evaluation.fixture_written',
      entityType: 'evaluation',
      entityId: id,
      programCode: given.programCode ?? null,
      details: {},
    });
    writes.push(id);
    return { primary: { collection: 'evaluations', id } };
  }

  return {
    key: 'eval',
    writes,
    register(platform) {
      platform.collection('evaluations', {
        owner: 'EVAL',
        schema: z.looseObject({ ...envelopeShape, deleted: z.unknown(), status: z.string(), programCode: z.string() }),
        idKind: 'evaluation',
        softDelete: true,
        appendOnly: false,
        appendOnlyArrays: [],
        immutableElements: {},
        naturalKeys: [],
        references: {},
        reads: true,
      });
      platform.action({
        collection: 'evaluations',
        name: 'fixtureWrite',
        kind: 'collection',
        schema: z.strictObject({ evaluation: z.looseObject({ id: z.string().optional() }), baseVersion: z.number().int().optional() }),
        handler: fixtureWrite,
      });
      platform.use('iam.declarePermissions')([{ action: 'evaluations.fixtureWrite', capability: 'evaluation.administer' }]);
    },
  };
}

/**
 * The fixture's stub IAM sibling, plus `iam.declarePermissions`, which the
 * real MDATA and SLA components and the stand-in EVAL sibling call at
 * registration. Declarations are recorded in `declared`.
 */
export function createStubIamWithPermissions(options = {}) {
  const stub = createStubIam(options);
  const declared = [];
  return {
    ...stub,
    declared,
    component: {
      key: 'iam',
      register(platform) {
        stub.component.register(platform);
        platform.provide('iam.declarePermissions', (declarations) => {
          declared.push(...declarations);
        });
      },
    },
  };
}

/**
 * The repository-level assembly, in production order: `data`, the stub IAM,
 * the real MDATA and SLA components, the stub NOTIF and the stand-in EVAL
 * sibling. Fresh instances on every call.
 */
export function slaInvariantComponents() {
  const iam = createStubIamWithPermissions();
  const notify = createStubNotify();
  const evalFixture = createSlaEvalFixture();
  return {
    iam,
    notify,
    evalFixture,
    components: [dataComponent, iam.component, realMdataComponent, realSlaComponent, notify.component, evalFixture],
  };
}

/** A registry with the repository-level assembly registered (for runValidation). */
export function slaInvariantRegistry() {
  const { components, ...rest } = slaInvariantComponents();
  const registry = createRegistry();
  for (const component of components) component.register(registry);
  return { registry, ...rest };
}

function evaluationSequence(evaluations) {
  const numbers = evaluations.map((e) => Number(String(e.id).replace(/^EV-/, ''))).filter(Number.isInteger);
  return { evaluation: { lastNumber: Math.max(1000, ...numbers) } };
}

/**
 * A store document holding an empty array for every collection the
 * repository-level assembly registers, the given evaluations, and an
 * evaluation sequence past the highest stored `EV-<n>`.
 * @param {{ evaluations?: object[] }} [opts]
 */
export function slaInvariantDocument({ evaluations = [] } = {}) {
  const { registry } = slaInvariantRegistry();
  const base = buildDocument({}, { fixtureCollections: false });
  const arrays = Object.fromEntries(
    registry
      .collections()
      .map((entry) => entry.name)
      .filter((name) => !Array.isArray(base[name]))
      .map((name) => [name, []]),
  );
  return buildDocument(
    { ...arrays, evaluations: structuredClone(evaluations), sequences: evaluationSequence(evaluations) },
    { fixtureCollections: false },
  );
}

/** The Administrator stub actor the repository-level writes run as. */
export const ADMIN_ACTOR = Object.freeze(buildStubActor(TEST_USER.admin, { sessionId: 'test-session-admin', provider: 'test' }));

/**
 * A repository on the memory store with the repository-level assembly and
 * the given evaluations stored (version 1).
 * @param {{ evaluations?: object[], clockIso?: string }} [opts]
 */
export async function buildSlaInvariantRepo({ evaluations = [], clockIso = START_ISO } = {}) {
  const { components, iam, notify, evalFixture } = slaInvariantComponents();
  const built = await buildRepoOnly({
    document: slaInvariantDocument({ evaluations }),
    registryComponents: components,
    clock: createManualClock(clockIso),
    notifyHook: notify.notify,
  });
  return { ...built, iam, notify, evalFixture };
}

let requestSeq = 0;

function txOptions() {
  requestSeq += 1;
  return { actor: ADMIN_ACTOR, source: 'user', requestId: `req-sla-inv-${requestSeq}` };
}

/**
 * Inserts an evaluation under the next `EV-<n>` ID in its own transaction
 * (envelope fields of `record` are ignored). Resolves to `{ id, commit }`.
 */
export async function insertEvaluation(repo, record) {
  const { value, commit } = await repo.transact(async (tx) => {
    const id = await tx.allocateId('evaluation');
    const next = { ...structuredClone(record), id };
    for (const key of ENVELOPE_KEYS) if (key !== 'id') delete next[key];
    if (!Object.hasOwn(next, 'deleted')) next.deleted = null;
    await tx.insert('evaluations', next);
    return id;
  }, txOptions());
  return { id: value, commit };
}

/**
 * Replaces a stored evaluation with `edit(copy)` of it in its own
 * transaction, checking `baseVersion` against the stored version. Resolves
 * to `{ value, commit }` as repo.transact does.
 */
export function updateEvaluation(repo, id, edit) {
  return repo.transact(async (tx) => {
    const current = await tx.get('evaluations', id);
    if (!current) throw new Error(`No evaluation ${id} to update.`);
    const next = structuredClone(current);
    edit(next);
    await tx.update('evaluations', id, next, { baseVersion: current.version });
    return id;
  }, txOptions());
}

/** Resolves to the error a promise rejects with, or fails the test when it resolves. */
export async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the transaction to be rejected, but it committed.');
}

/**
 * The in-process server with the real IAM, MDATA and SLA components, the
 * stub NOTIF and the stand-in EVAL sibling, signed in as the Administrator
 * (startMasterDataServer). `evaluations` are stored before the server starts,
 * with the evaluation sequence past the highest stored `EV-<n>`.
 * @param {{ evaluations?: object[], clockIso?: string }} [opts]
 */
export async function startSlaInvariantServer({ evaluations = [], clockIso = START_ISO } = {}) {
  const evalFixture = createSlaEvalFixture();
  const server = await startMasterDataServer({
    extraComponents: [evalFixture],
    clock: createManualClock(clockIso),
    collections: { evaluations: structuredClone(evaluations), sequences: evaluationSequence(evaluations) },
  });
  return Object.assign(server, {
    evalFixture,
    /** POST /api/evaluations/actions/fixtureWrite as the signed-in Administrator, with an optional baseVersion. */
    fixtureWrite(evaluation, baseVersion) {
      return server.client.bulk('evaluations', 'fixtureWrite', baseVersion === undefined ? { evaluation } : { evaluation, baseVersion });
    },
    /** GET /api/admin/health as the signed-in Administrator: the panel object. */
    async adminHealth() {
      const res = await server.client.get('/api/admin/health');
      if (res.status !== 200) throw new Error(`GET /api/admin/health answered ${res.status}: ${res.text}`);
      return res.body?.data ?? res.body;
    },
    /** GET /api/health (public): `{ status, appVersion, reason }`. */
    async publicHealth() {
      return (await server.anonymous().get('/api/health')).body;
    },
  });
}
