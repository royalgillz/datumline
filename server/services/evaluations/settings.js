// EVAL's evaluation settings action (evaluation-workflow design: Save-time
// validation, Evaluation settings; Routes): `settings.updateEvaluation`,
// `POST /api/settings/settings/actions/updateEvaluation`, registered by
// server/components/eval.js on MDATA's `settings` singleton and declared with
// `evaluation.administer` (Administrators only).
//
// The handler runs inside the action's transaction after DATA's checks and
// the body schema (`evaluationSettingsUpdateSchema`). It changes only
// `settings.evaluation`, keeping every other section of the singleton, and
// writes `settings.evaluation_updated` with the changed fields. Saves and
// corrections read the section when they run, so a new `minEncounterDate`
// applies from then on and no stored evaluation is touched.
// Test data only: this module holds no record and no PHI.

import { AppError } from '../../http/errors.js';

const SETTINGS_FIELDS = Object.freeze(['minEncounterDate']);

/**
 * The `settings.updateEvaluation` handler.
 * @param {object} tx
 * @param {{ input: { baseVersion: number, evaluation: { minEncounterDate: string } }, record: object }} ctx
 * @spec EVAL-SETTING-002, EVAL-SETTING-004, EVAL-SETTING-005, EVAL-SETTING-007
 */
export async function updateEvaluationSettings(tx, { input, record }) {
  const next = Object.fromEntries(SETTINGS_FIELDS.map((field) => [field, input.evaluation[field]]));
  const saved = record.evaluation && typeof record.evaluation === 'object' ? record.evaluation : null;
  // The first save of a never-saved section is always a change, as for the organization section.
  const changes = SETTINGS_FIELDS.filter((field) => !saved || saved[field] !== next[field]).map((field) => ({
    field: `evaluation.${field}`,
    from: saved ? (saved[field] ?? null) : null,
    to: next[field],
  }));
  if (changes.length === 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Nothing to change.', fields: { evaluation: 'Nothing to change.' } });
  }

  await tx.update('settings', record.id, { ...record, evaluation: next }, { baseVersion: input.baseVersion });
  await tx.appendAudit({
    action: 'settings.evaluation_updated',
    entityType: 'settings',
    entityId: record.id,
    programCode: null,
    changes,
  });
  return { primary: { collection: 'settings', id: record.id } };
}
