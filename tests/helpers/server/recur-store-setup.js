// Store preparation for the recurrence API tests that drive inline
// reconciliation through real evaluation actions (sub-slice 2f, area A3:
// tests/api/recurrence/inline-*.test.js).
//
// prepareRecurStore runs prepareEvalStore (eval-test-server.js: the master
// data of EVAL_MASTER created through the real MDATA API, the users of
// EVAL_ACCOUNTS) and then edits the prepared document where the slice-2 API
// has no action for the state these tests need:
//   - `recurrenceCases` is added as an empty collection (the first server
//     assembled the stub RECUR, which registers no collection);
//   - `recurrencePolicies` is added holding the organization default policy,
//     built to RECUR-POLICY-028's values: `programCode` null and revision 1
//     with thresholds `targeted_coaching: 2`, `formal_retraining: 3`,
//     `escalation_corrective: 4`, `criticalOverride: { severity: "critical",
//     minCount: 2, tierKey: "immediate_leadership" }`, `lookbackDays: null`,
//     the given reason and creator, and `createdAtIso` the edit instant. Area
//     A7 cross-checks this record against what `insertDefaultPolicy` writes.
//
// The record follows DATA's record envelope (version 1, created and updated
// stamps at EDIT_ISO by the Administrator); recurrence policies are not
// soft-deletable, so the record carries no `deleted` field (data-platform
// design, Record envelope and Collection catalogue). IDs use the registered
// prefixes `RCP` and `RCR` with fixed test ULIDs.
//
// Test data only: every value below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { EVAL_ACCOUNTS, prepareEvalStore } from './eval-test-server.js';
import { EDIT_ISO } from './eval-store-edits.js';
import { testUlid } from './seeded-random.js';

const EDIT_MS = Date.parse(EDIT_ISO);

/** The ID of the organization default recurrence policy the prepared store holds. */
export const DEFAULT_POLICY_ID = `RCP-${testUlid(901, EDIT_MS)}`;

/** The ID of that policy's revision 1. */
export const DEFAULT_POLICY_REVISION_ID = `RCR-${testUlid(902, EDIT_MS)}`;

/** The reason stored on revision 1. */
export const DEFAULT_POLICY_REASON = 'Organization default recurrence policy for the pilot.';

/** RECUR-POLICY-028's revision values. */
export const DEFAULT_POLICY_VALUES = Object.freeze({
  thresholds: Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 }),
  criticalOverride: Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' }),
  lookbackDays: null,
});

/**
 * The organization default recurrence policy record, as the store holds it.
 * @param {{ createdByUserId?: string, reason?: string, atIso?: string }} [opts]
 */
export function defaultPolicyRecord({ createdByUserId = EVAL_ACCOUNTS.admin.id, reason = DEFAULT_POLICY_REASON, atIso = EDIT_ISO } = {}) {
  return {
    id: DEFAULT_POLICY_ID,
    version: 1,
    createdAtIso: atIso,
    createdByUserId,
    updatedAtIso: atIso,
    updatedByUserId: createdByUserId,
    programCode: null,
    revisions: [
      {
        id: DEFAULT_POLICY_REVISION_ID,
        revisionNumber: 1,
        thresholds: { ...DEFAULT_POLICY_VALUES.thresholds },
        criticalOverride: { ...DEFAULT_POLICY_VALUES.criticalOverride },
        lookbackDays: DEFAULT_POLICY_VALUES.lookbackDays,
        reason,
        createdAtIso: atIso,
        createdByUserId,
      },
    ],
  };
}

/**
 * Adds the recurrence collections to a prepared store document: an empty
 * `recurrenceCases` and `recurrencePolicies` holding the default policy.
 * Existing entries of either collection are replaced.
 */
export function addRecurrenceCollections(document) {
  document.recurrenceCases = [];
  document.recurrencePolicies = [defaultPolicyRecord()];
  return document;
}

/**
 * Prepares the store document of a recurrence API test file.
 * @param {{ setup?: Function, edit?: (document: object, fixture: object) => void | Promise<void> }} [opts]
 *   setup: passed to prepareEvalStore (more API calls on its first server);
 *   edit: a further document edit, run after the recurrence collections are added
 * @returns {Promise<{ document: object, fixture: object, policy: object }>}
 *   fixture: prepareEvalStore's fixture; policy: the default policy record
 */
export async function prepareRecurStore({ setup, edit } = {}) {
  const { document, fixture } = await prepareEvalStore({
    ...(setup ? { setup } : {}),
    edit: async (doc, context) => {
      addRecurrenceCollections(doc);
      if (edit) await edit(doc, context);
    },
  });
  return { document, fixture, policy: structuredClone(document.recurrencePolicies[0]) };
}
