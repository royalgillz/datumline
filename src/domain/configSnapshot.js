// MDATA's configuration snapshot (master-data design, Configuration Snapshot;
// Reads and Visibility, Draft configuration):
//
//   - `buildConfigSnapshot(draftConfig, organizationName, takenAtIso)` copies
//     the scoring configuration of a draft configuration into the
//     self-contained snapshot EVAL stores at first submission:
//       { schemaVersion: 1, takenAtIso, configRevision,
//         program: { programCode, name, revision },
//         rubrics: [{ rubricId, code, revision, name, description, category,
//                     weight, ratingGuidance, naCriteria }],   // program order
//         classificationBands: [{ key, minScore }],
//         offeredFlags: [{ flagId, code, revision, kind, name, description,
//                          severity, relatedRubricCode }],
//         organizationName }
//     `program.name` and `program.revision` come from the draft
//     configuration's `programName` and `programRevision`; each rubric and
//     flag entry takes its ID and `revision` from the draft entry. Bands keep
//     only `key` and `minScore`. The draft-only parts (status, completeness,
//     Care Navigators, encounter types) are left out.
//   - `formConfigFromSnapshot(configSnapshot)` returns the form configuration
//     of an evaluation that has a snapshot, in the shape of the draft
//     configuration's rubric, band and offered-flag parts, with the
//     snapshot's `configRevision`.
//
// Both return fresh copies, so a later change to the input never reaches the
// result and a change to the result never reaches a stored snapshot. The time
// comes only from `takenAtIso`; nothing here reads a clock, draws randomness,
// generates an ID or reads storage.
// @spec MDATA-SNAP-001, MDATA-SNAP-003, MDATA-SNAP-004, MDATA-SNAP-005, MDATA-SNAP-006, MDATA-SNAP-007, MDATA-SNAP-014, MDATA-BAND-008

/** The snapshot format version. */
export const CONFIG_SNAPSHOT_SCHEMA_VERSION = 1;

/**
 * A deep copy of a JSON value (objects, arrays, strings, numbers, booleans, null).
 * @template T
 * @param {T} value
 * @returns {T}
 */
function copyJson(value) {
  if (Array.isArray(value)) return value.map(copyJson);
  if (value !== null && typeof value === 'object') {
    const copy = {};
    for (const [key, child] of Object.entries(value)) copy[key] = copyJson(child);
    return copy;
  }
  return value;
}

/** A classification band as stored: `{ key, minScore }` only. */
function bandOf(band) {
  return { key: band.key, minScore: band.minScore };
}

/**
 * The configuration snapshot of a draft configuration.
 * @param {object} draftConfig the draft configuration the submit was checked against
 * @param {string} organizationName `settings.organization.name`, read by the caller
 * @param {string} takenAtIso the submit transaction's time, stored verbatim
 * @returns {object} the snapshot
 * @spec MDATA-SNAP-001, MDATA-SNAP-003, MDATA-SNAP-004, MDATA-SNAP-005, MDATA-SNAP-006, MDATA-BAND-008
 */
export function buildConfigSnapshot(draftConfig, organizationName, takenAtIso) {
  return {
    schemaVersion: CONFIG_SNAPSHOT_SCHEMA_VERSION,
    takenAtIso,
    configRevision: draftConfig.configRevision,
    program: {
      programCode: draftConfig.programCode,
      name: draftConfig.programName,
      revision: draftConfig.programRevision,
    },
    rubrics: draftConfig.rubrics.map((rubric) => ({
      rubricId: rubric.rubricId,
      code: rubric.code,
      revision: rubric.revision,
      name: rubric.name,
      description: copyJson(rubric.description),
      category: copyJson(rubric.category),
      weight: rubric.weight,
      ratingGuidance: copyJson(rubric.ratingGuidance),
      naCriteria: copyJson(rubric.naCriteria),
    })),
    classificationBands: draftConfig.classificationBands.map(bandOf),
    offeredFlags: draftConfig.offeredFlags.map((flag) => ({
      flagId: flag.flagId,
      code: flag.code,
      revision: flag.revision,
      kind: flag.kind,
      name: flag.name,
      description: flag.description,
      severity: flag.severity,
      relatedRubricCode: flag.relatedRubricCode,
    })),
    organizationName,
  };
}

/**
 * The form configuration of an evaluation with a configuration snapshot.
 * @param {object} configSnapshot the stored snapshot
 * @returns {{ configRevision: string, rubrics: object[], classificationBands: object[], offeredFlags: object[] }}
 * @spec MDATA-SNAP-014, MDATA-SNAP-007
 */
// @spec EVAL-PREVIEW-019
export function formConfigFromSnapshot(configSnapshot) {
  return {
    configRevision: configSnapshot.configRevision,
    rubrics: configSnapshot.rubrics.map((rubric) => ({
      rubricId: rubric.rubricId,
      code: rubric.code,
      name: rubric.name,
      description: copyJson(rubric.description),
      category: copyJson(rubric.category),
      weight: rubric.weight,
      ratingGuidance: copyJson(rubric.ratingGuidance),
      naCriteria: copyJson(rubric.naCriteria),
      revision: rubric.revision,
    })),
    classificationBands: configSnapshot.classificationBands.map(bandOf),
    offeredFlags: configSnapshot.offeredFlags.map((flag) => ({
      flagId: flag.flagId,
      code: flag.code,
      kind: flag.kind,
      name: flag.name,
      description: flag.description,
      severity: flag.severity,
      relatedRubricCode: flag.relatedRubricCode,
      revision: flag.revision,
    })),
  };
}
