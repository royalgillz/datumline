// A registry and a repository without HTTP for the recurrence server tests of
// sub-slice 2f, area A7 (tests/server/recur/component-registration.test.js
// and default-policy.test.js), and the registry the startup-validation API
// tests hand to runValidation.
//
// recurRegistry() assembles, in DATA's production order, the `data`
// component, a stub IAM sibling and the real RECUR component
// (server/components/recur.js exports `register(platform)`; data-platform
// design, Component registration). Each component registers through
// `registry.forComponent(key)`, so every registration entry carries its
// component key. The stub IAM provides only `iam.declarePermissions`, the one
// IAM function a component calls while it registers (data-platform design,
// Permission declarations); every declaration list it receives is kept in
// `declarations`. The other IAM functions the `data` component uses are
// resolved lazily by `platform.use` and are never called by a repository
// without HTTP.
//
// buildRecurRepo() opens the repository of Module contracts > Repository on
// the memory store (server/repo/memory-store.js) with that registry, a manual
// clock, seeded ULID randomness and a recording notify hook. The document is
// DATA's emptyDocument plus the two RECUR collections (`recurrenceCases` and
// `recurrencePolicies`), empty unless given. Every commit published through
// `repo.onCommit` is kept in `published`, in commit order, so a test can read
// the change refs the live hub would deliver (Live Updates).
//
// SYSTEM_TX is the transaction option of a system write (Module contracts >
// Actors: `{ system: true, jobName: null }` with source `system`), the kind
// of transaction in which the seed and the tests call insertDefaultPolicy.
//
// Test data only: no record holds PHI.
// @spec DATA-SEAM-002, DATA-SEAM-006, DATA-SEAM-007

import { createManualClock } from '../../../server/clock.js';
import { register as registerRecur } from '../../../server/components/recur.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { createRepository } from '../../../server/repo/repository.js';
import { runValidation } from '../../../server/repo/validate-store.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';

import { buildDocument } from './record-builders.js';
import { seededUlidRandom } from './seeded-random.js';
import { dataComponent } from './test-server.js';
import { TEST_TIMINGS } from './timings.js';

/** The instant of the recurrence repository's manual clock unless a test gives one. */
export const RECUR_REPO_ISO = '2026-10-05T15:00:00.000Z';

/** A system transaction (no user actor). */
export const RECUR_SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** The two collections RECUR owns. */
export const RECUR_COLLECTIONS = Object.freeze(['recurrenceCases', 'recurrencePolicies']);

/** `RCP-<ULID>`, `RCR-<ULID>`, `RC-<ULID>` and `RCE-<ULID>` (Crockford base32, 26 characters). */
export const RCP_ID_RE = /^RCP-[0-9A-HJKMNP-TV-Z]{26}$/;
export const RCR_ID_RE = /^RCR-[0-9A-HJKMNP-TV-Z]{26}$/;
export const RC_ID_RE = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;
export const RCE_ID_RE = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;

/** The real RECUR component as an assembly entry. */
export const recurRepoComponent = Object.freeze({ key: 'recur', register: registerRecur });

/**
 * A stub IAM sibling that provides `iam.declarePermissions` and keeps every
 * declaration it receives.
 * @returns {{ component: { key: string, register: Function }, declarations: object[] }}
 */
export function createDeclaringIam() {
  const declarations = [];
  const component = {
    key: 'iam',
    register(platform) {
      platform.provide('iam.declarePermissions', (list) => {
        for (const entry of Array.isArray(list) ? list : [list]) declarations.push(entry);
      });
    },
  };
  return { component, declarations };
}

/**
 * A registry with the data component, the declaring stub IAM and the real
 * RECUR component, each registered under its own component key.
 * @returns {{ registry: object, declarations: object[] }}
 */
export function recurRegistry() {
  const iam = createDeclaringIam();
  const registry = createRegistry();
  for (const component of [dataComponent, iam.component, recurRepoComponent]) {
    component.register(registry.forComponent(component.key));
  }
  return { registry, declarations: iam.declarations };
}

/**
 * DATA's empty store document with the RECUR collections.
 * @param {{ policies?: object[], cases?: object[], extra?: object }} [opts]
 *   extra: further top-level collections to set (such as `evaluations`)
 */
export function recurDocument({ policies = [], cases = [], extra = {} } = {}) {
  return buildDocument(
    { recurrencePolicies: policies, recurrenceCases: cases, ...extra },
    { fixtureCollections: false },
  );
}

/**
 * Opens a repository on the memory store with recurRegistry().
 * @param {{ document?: object, clockIso?: string, ulidSeed?: number }} [opts]
 * @returns {Promise<{
 *   repo: object, registry: object, declarations: object[], store: object, clock: object,
 *   published: object[], notifyCalls: object[],
 *   records: (collection: string) => object[],
 *   auditEvents: () => object[],
 *   recurFindings: (document?: object, mode?: 'startup' | 'strict') => Promise<{ blocking: object[], warnings: object[] }>,
 * }>}
 */
export async function buildRecurRepo({ document = recurDocument(), clockIso = RECUR_REPO_ISO, ulidSeed = 41 } = {}) {
  const { registry, declarations } = recurRegistry();
  const clock = createManualClock(clockIso);
  const store = createMemoryStore(structuredClone(document));
  const notifyCalls = [];
  const repo = await createRepository({
    store,
    registry,
    clock,
    ulid: createUlid({ random: seededUlidRandom(ulidSeed) }),
    writer: createWriterQueue({ waitLimitMs: TEST_TIMINGS.writerWaitLimitMs }),
    notifyHook: (tx, requests) => {
      notifyCalls.push({ requests: structuredClone(requests ?? []) });
    },
    logger: createLogger({ sink: () => {}, clock }),
  });
  const published = [];
  repo.onCommit((commit) => {
    published.push(structuredClone(commit));
  });

  return {
    repo,
    registry,
    declarations,
    store,
    clock,
    published,
    notifyCalls,
    /** The committed records of a collection (deep copies), in stored order. */
    records(collection) {
      return repo.list(collection, {}).map((record) => structuredClone(record));
    },
    /** The committed audit events (deep copies), in stored order. */
    auditEvents() {
      return repo.list('auditEvents', {}).map((event) => structuredClone(event));
    },
    /** RECUR's findings when the registry validates a document (the store's last written one by default). */
    async recurFindings(doc, mode = 'startup') {
      return recurValidation(doc ?? (await store.load()), registry, mode);
    },
  };
}

/**
 * Runs the validation severity table of a registry (recurRegistry()'s by
 * default) over a document and keeps only RECUR's findings.
 * @param {object} document
 * @param {object} [registry]
 * @param {'startup' | 'strict'} [mode]
 * @returns {Promise<{ blocking: object[], warnings: object[] }>}
 */
export async function recurValidation(document, registry = recurRegistry().registry, mode = 'startup') {
  const { blocking, warnings } = await runValidation(document, registry, { mode, readSiblingFile: async () => null });
  return {
    blocking: blocking.filter((finding) => finding.owner === 'RECUR'),
    warnings: warnings.filter((finding) => finding.owner === 'RECUR'),
  };
}
