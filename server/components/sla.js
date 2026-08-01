// The `sla` component: SLA's part of the assembly, contributed through
// register(platform) like every other component (SLA design: Store
// Collections, Code modules and Registration; data-platform design: Module
// Map, Component registration, Commit checks).
//
// register(platform):
//   - registers SLA's ID prefixes: CAL, SLC, BRC, SOE, SCR, BCS, SCH, and the
//     embedded attempt and ownership entry prefixes ATT and OWN;
//   - registers the collections initializeProgramSla writes
//     (`programCalendars` with standard reads, `programSlaConfigs` and
//     `breachCategories` without; natural key `programCode` on the first two)
//     and the server-internal `slaOwnerEpisodes` (no reads, natural key
//     (attemptId, ownershipEntryId, missingOwnerSinceIso), `evaluationId`
//     referencing `evaluations`); the governance collections, actions, the
//     preview query and SLA's read routes are registered by
//     registerSlaGovernance (server/services/sla/governance.js), with this
//     component's `decorate` setting the reader's `allowedActions`;
//   - registers SLA's component error codes, the `sla.scan` and
//     `sla.activations` jobs, one warning validation entry per invariant
//     code `sla_inv_1` to `sla_inv_10` plus the episode reference entry, and
//     the commit checks `sla_invariants` (on `evaluations`) and
//     `sla_owner_episode` (on `slaOwnerEpisodes`), resolved by collection
//     name at commit so EVAL may register `evaluations` later;
//   - declares every SLA create and action to IAM, none with a
//     responsibility predicate (at register when IAM has provided
//     declarePermissions, otherwise when the routes are built);
//   - provides `sla.initializeProgramSla`, `sla.onAttemptOpened`,
//     `sla.ownerEpisodeFor`, `sla.ownerEpisodeByMarker`, `sla.recordBreach`
//     and `sla.reassignSlaOwner` (the reassignment handler EVAL registers on
//     `evaluations`, declared as `evaluations.reassignSlaOwner` with
//     `sla.reassign`) to its siblings.
// Test data only: this module holds no record and no PHI.
// @spec SLA-INIT-001, SLA-INIT-003, SLA-INIT-004, SLA-INIT-006, SLA-CAL-001, SLA-ALLOW-001

import {
  breachCategoryRecordSchema,
  programCalendarRecordSchema,
  programSlaConfigRecordSchema,
  slaOwnerEpisodeRecordSchema,
} from '../../src/domain/schemas/sla.js';
import { checkSlaInvariants, governanceActionsFor } from '../../src/domain/sla.js';
import { runActivations } from '../services/sla/activation.js';
import { recordBreach } from '../services/sla/breach-record.js';
import { registerSlaGovernance } from '../services/sla/governance.js';
import { initializeProgramSla } from '../services/sla/initialize.js';
import { checkOwnerEpisode, episodeReferenceProblem, onAttemptOpened, ownerEpisodeByMarker, ownerEpisodeFor } from '../services/sla/owner-episodes.js';
import { reassignSlaOwner } from '../services/sla/reassignment.js';
import { runScan } from '../services/sla/scan.js';

/** The owner name SLA registers under. */
export const SLA_OWNER = 'SLA';

/** SLA's ID prefixes (SLA design, Store Collections and Registration; src/domain/ids.js). */
export const SLA_PREFIXES = Object.freeze(
  [
    ['CAL', 'Program business calendar'],
    ['SLC', 'Program SLA configuration'],
    ['BRC', 'Breach category'],
    ['SOE', 'SLA missing-owner episode record'],
    ['SCR', 'SLA configuration request'],
    ['BCS', 'Breach category change set'],
    ['SCH', 'SLA configuration history entry'],
    ['ATT', 'SLA attempt'],
    ['OWN', 'SLA attempt ownership entry'],
  ].map(([prefix, record]) => Object.freeze({ prefix, record })),
);

/** SLA's component error codes (SLA design, Interfaces, component error code table). */
export const SLA_ERROR_CODES = Object.freeze(
  [
    ['BREACH_DOCUMENTATION_REQUIRED', 422],
    ['DEFAULT_OWNER_INELIGIBLE', 422],
    ['ATTEMPT_NOT_ACTIVE', 409],
    ['GOVERNANCE_ITEM_OPEN', 409],
    ['BASE_REVISION_CHANGED', 409],
  ].map(([code, status]) => Object.freeze({ code, status })),
);

const PROPOSE = 'governance.propose';
const APPROVE = 'governance.approve';

/**
 * Every SLA create and action with its capability, none with a
 * responsibility predicate (SLA-GOV-054), and the reassignment action EVAL
 * registers on `evaluations` (sub-slice 2e), whose stage rule the handler
 * checks with `canReassign`.
 */
// @spec SLA-GOV-054, SLA-GOV-023, SLA-REASSIGN-027
export const SLA_PERMISSIONS = Object.freeze(
  [
    ['slaConfigurationRequests.create', [PROPOSE, APPROVE]],
    ['breachCategoryChangeSets.create', [PROPOSE, APPROVE]],
    ['breachCategoryChangeSets.discard', [PROPOSE, APPROVE]],
    ['slaConfigurationRequests.withdraw', PROPOSE],
    ['breachCategoryChangeSets.update', PROPOSE],
    ['breachCategoryChangeSets.submit', PROPOSE],
    ['breachCategoryChangeSets.withdraw', PROPOSE],
    ['slaConfigurationRequests.approve', APPROVE],
    ['slaConfigurationRequests.reject', APPROVE],
    ['slaConfigurationRequests.cancel', APPROVE],
    ['breachCategoryChangeSets.approve', APPROVE],
    ['breachCategoryChangeSets.reject', APPROVE],
    ['breachCategoryChangeSets.cancel', APPROVE],
    ['evaluations.reassignSlaOwner', 'sla.reassign'],
  ].map(([action, capability]) => Object.freeze({ action, capability })),
);

/** The invariant codes checkSlaInvariants reports (SLA design, Invariants). */
export const SLA_INVARIANT_CODES = Object.freeze(Array.from({ length: 10 }, (_, i) => `sla_inv_${i + 1}`));

/** The registration options of SLA's own collections (SLA design, Registration). */
function collectionOptions() {
  const base = {
    owner: SLA_OWNER,
    softDelete: false,
    appendOnly: false,
    appendOnlyArrays: [],
    immutableElements: {},
    embeddedArrays: [],
    references: {},
  };
  return [
    ['programCalendars', { ...base, schema: programCalendarRecordSchema, idKind: 'CAL', naturalKeys: ['programCode'], reads: true }],
    ['programSlaConfigs', { ...base, schema: programSlaConfigRecordSchema, idKind: 'SLC', naturalKeys: ['programCode'], reads: false }],
    ['breachCategories', { ...base, schema: breachCategoryRecordSchema, idKind: 'BRC', naturalKeys: [], reads: false }],
    [
      'slaOwnerEpisodes',
      {
        ...base,
        schema: slaOwnerEpisodeRecordSchema,
        idKind: 'SOE',
        naturalKeys: [['attemptId', 'ownershipEntryId', 'missingOwnerSinceIso']],
        references: { evaluationId: 'evaluations' },
        reads: false,
      },
    ],
  ];
}

/** The reason a decision asks for: approve, reject and cancel take one of at least 10 characters. */
const REASON_ACTIONS = new Set(['approve', 'reject', 'cancel']);

/**
 * The `decorate` of `slaConfigurationRequests` and `breachCategoryChangeSets`:
 * the projected record plus the reader's `allowedActions` from
 * `governanceActionsFor`, each `{ action, requires, minLength }`. DATA
 * applies it to reads, list items, 2xx `data` and replays, never to
 * `details.latest` (DATA-API-041).
 * @param {(view: object) => Array<object>} directoryOf IAM's `iam.directory`
 */
// @spec SLA-API-012, SLA-API-010, DATA-API-041
export function governanceDecorate(directoryOf) {
  return function decorateGovernanceItem(projected, { stored, actor, view }) {
    const allowedActions = governanceActionsFor(actor, stored, directoryOf(view)).map((action) =>
      REASON_ACTIONS.has(action) ? { action, requires: { reason: true }, minLength: 10 } : { action, requires: {}, minLength: null },
    );
    return { ...projected, allowedActions };
  };
}

/** The `sla.*` functions SLA provides to its siblings; `reassignSlaOwner` is the handler EVAL registers. */
// @spec SLA-REASSIGN-028
export const SLA_PROVIDED = Object.freeze({ initializeProgramSla, onAttemptOpened, ownerEpisodeFor, ownerEpisodeByMarker, recordBreach, reassignSlaOwner });

const asFindings = (list) => list.map(({ invariant, message }) => ({ code: invariant, message }));

/**
 * SLA's commit check on `evaluations`: an update of an evaluation that
 * already breaks an invariant fails with those findings, even a repair
 * (SLA-INV-027); otherwise the invariants of the record as committed, with
 * INV-5 and INV-6 against the record it replaces.
 */
// @spec SLA-INV-001, SLA-INV-013, SLA-INV-014, SLA-INV-015, SLA-INV-024, SLA-INV-027, SLA-INV-025, SLA-INV-028
export function checkEvaluationInvariants(before, after) {
  if (before) {
    const broken = checkSlaInvariants(before);
    if (broken.length > 0) return asFindings(broken);
  }
  return asFindings(checkSlaInvariants(after, before));
}

/** The startup findings of one invariant code over every stored evaluation, soft-deleted included. */
// @spec SLA-INV-003, SLA-INV-026, SLA-INV-030
function invariantFindings(document, code) {
  const findings = [];
  for (const evaluation of document?.evaluations ?? []) {
    for (const finding of checkSlaInvariants(evaluation)) {
      if (finding.invariant === code) findings.push({ message: finding.message, collection: 'evaluations', id: evaluation.id });
    }
  }
  return findings;
}

/** The startup findings of the episode reference rule (SLA-EPISODE-005). */
// @spec SLA-EPISODE-005
function episodeReferenceFindings(document) {
  const byId = new Map((document?.evaluations ?? []).map((evaluation) => [evaluation.id, evaluation]));
  const findings = [];
  for (const episode of document?.slaOwnerEpisodes ?? []) {
    const message = episodeReferenceProblem(episode, (id) => byId.get(id) ?? null);
    if (message) findings.push({ message, collection: 'slaOwnerEpisodes', id: episode.id });
  }
  return findings;
}

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec SLA-INIT-001, SLA-INIT-006, SLA-CAL-001, SLA-ALLOW-001, DATA-ID-018, DATA-STORE-026, SLA-EPISODE-001, SLA-EPISODE-006, SLA-API-002
// @spec SLA-SCAN-001, SLA-SCAN-003, SLA-GOV-039, SLA-GOV-054, SLA-INV-001, SLA-INV-026, SLA-INV-029, SLA-SCAN-002, DATA-JOB-018, DATA-JOB-019, SLA-SEED-005, SLA-API-012
export function register(platform) {
  for (const { prefix, record } of SLA_PREFIXES) platform.prefix(prefix, { owner: SLA_OWNER, record });
  for (const [name, options] of collectionOptions()) platform.collection(name, options);
  platform.errorCodes(SLA_OWNER, SLA_ERROR_CODES.map((entry) => ({ ...entry })));

  // One memory of reported health entries per server instance (SLA scan job, step 1 and the guard).
  const reported = new Set();
  const directory = platform.use('iam.directory');
  // The scan (with its missing-owner checks) and the activations run only as these server jobs; no client module imports them.
  // @spec SLA-SCAN-004
  platform.job({ name: 'sla.scan', owner: SLA_OWNER, everyMs: 60_000, triggers: ['evaluations', 'users'], run: (ctx) => runScan(ctx, reported, directory) });
  platform.job({ name: 'sla.activations', owner: SLA_OWNER, everyMs: 60_000, triggers: [], run: runActivations });

  for (const code of SLA_INVARIANT_CODES) {
    platform.validation({ code, owner: SLA_OWNER, startupSeverity: 'warning', check: (document) => invariantFindings(document, code) });
  }
  platform.validation({ code: 'sla_episode_reference', owner: SLA_OWNER, startupSeverity: 'warning', check: episodeReferenceFindings });

  platform.commitCheck({ code: 'sla_invariants', owner: SLA_OWNER, collection: 'evaluations', check: checkEvaluationInvariants });
  platform.commitCheck({ code: 'sla_owner_episode', owner: SLA_OWNER, collection: 'slaOwnerEpisodes', check: checkOwnerEpisode });

  // IAM registers before SLA in every assembly, so declarePermissions is
  // normally there now; a registry built without it declares when the routes
  // are built (the MDATA pattern).
  const declarePermissions = platform.use('iam.declarePermissions');
  let declared = false;
  const declare = () => {
    if (declared) return;
    if (typeof platform.provided === 'function' && !platform.provided('iam.declarePermissions')) return;
    declarePermissions(SLA_PERMISSIONS.map((entry) => ({ ...entry })));
    declared = true;
  };
  declare();
  platform.routes(() => declare());

  registerSlaGovernance(platform, { decorate: governanceDecorate(directory) });

  for (const [name, fn] of Object.entries(SLA_PROVIDED)) platform.provide(`sla.${name}`, fn);
}
