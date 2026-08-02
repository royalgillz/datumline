// The recurrence schemas in the shared domain module
// (src/domain/schemas/recurrence.js, sub-slice 2f, area A7):
// `policyRevisionSchema`, the revision validation of the recurrence policy
// record, `recurrencePolicyRecordSchema` and `recurrenceCaseRecordSchema`,
// checked through DATA's `validate(schema, value) -> { ok, value, fields }`
// wrapper (src/domain/schemas/validate.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Policy record: the revision shape `{ id ("RCR-<ULID>"), revisionNumber,
//     thresholds, criticalOverride, lookbackDays, reason, createdAtIso,
//     createdByUserId }` and its validation (all three threshold keys
//     present; integer thresholds, `targeted_coaching >= 2`, strictly
//     increasing by rank; `criticalOverride.severity` a severity key;
//     `criticalOverride.minCount` an integer >= 2; `criticalOverride.tierKey`
//     a tier key; `lookbackDays` null or an integer from 1 to 3650; `reason`
//     multiline text of at least 10 characters after trimming);
//   - Recurrence Case Record: the field list, "cases are never soft-deleted",
//     every history entry ID with prefix `RCE`, the `adjustments` and
//     `tierChanges` entry shapes; no due date and no SLA attempt (Due dates
//     on cases decision; SLA interface row: "Recurrence cases carry no SLA
//     attempts in the pilot");
//   - Invariants 2 (count and order), 3, 4, 5 and 7 are per-record rules that
//     `recurrenceCaseInvariantFindings` reports as `recurrence_inv_<n>`; the
//     record schema checks the shape only, because DATA runs the schema before
//     commit checks and reports its failures as `schema` (Registration, Commit
//     checks; Decisions, "Case invariants outside the record schema");
//   - Code modules: `src/domain/schemas/recurrence.js` holds
//     `recurrenceCaseRecordSchema`, `recurrencePolicyRecordSchema`,
//     `policyRevisionSchema` and `recurrenceCaseInvariantFindings`;
// and docs/intent/data-platform/data-platform-design.md (Shared domain module
// files: schemas are strict `zod` schemas, an unknown key is a failing path;
// `fields` keys are dotted paths; Naming: multiline text is normalized and
// minimum lengths count the trimmed text).
//
// Assumptions where no design fixes the detail:
//   - a failing rule is reported at a path inside the field it concerns (the
//     field itself or one of its sub-paths), so the tests check the path
//     prefix and not the exact sub-path or the display message;
//   - the case schema enforces the `RCE-<ULID>` form of history entry IDs
//     (RECUR-CASE-004), since DATA's embedded element check accepts any
//     registered prefix.
//
// Test data only: every identifier below is fictional.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import {
  policyRevisionSchema,
  recurrenceCaseInvariantFindings,
  recurrenceCaseRecordSchema,
  recurrencePolicyRecordSchema,
  caseActionSchemas,
} from '../../../src/domain/schemas/recurrence.js';
import { validate } from '../../../src/domain/schemas/validate.js';

import { testUlid } from '../../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// Fixtures

const ADMIN_ID = `USR-${testUlid(701)}`;
const QA_LEAD_ID = `USR-${testUlid(702)}`;
const CN_ID = `CN-${testUlid(703)}`;
const POLICY_ID = `RCP-${testUlid(704)}`;
const REVISION_ID = `RCR-${testUlid(705)}`;
const CASE_ID = `RC-${testUlid(706)}`;
const OPENED_ISO = '2026-10-02T15:00:00.000Z';

/** A valid revision with RECUR-POLICY-028's default values. */
function defaultRevision() {
  return {
    id: REVISION_ID,
    revisionNumber: 1,
    thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
    criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
    lookbackDays: null,
    reason: 'Organization default recurrence policy for the pilot.',
    createdAtIso: '2026-10-01T12:00:00.000Z',
    createdByUserId: ADMIN_ID,
  };
}

/** A revision changed by `mutate`. */
function revisionWith(mutate) {
  const revision = defaultRevision();
  mutate(revision);
  return revision;
}

/** The organization default policy record. */
function defaultPolicy() {
  return {
    id: POLICY_ID,
    version: 1,
    createdAtIso: '2026-10-01T12:00:00.000Z',
    createdByUserId: null,
    updatedAtIso: '2026-10-01T12:00:00.000Z',
    updatedByUserId: null,
    programCode: null,
    revisions: [defaultRevision()],
  };
}

function occurrence(evaluationId, encounterLocal) {
  return {
    evaluationId,
    duplicateEvaluationIds: [],
    // EDT (UTC-4) in early October 2026.
    encounterAtIso: new Date(Date.parse(`${encounterLocal}:00.000Z`) + 4 * 3600 * 1000).toISOString(),
    encounterLocalDate: encounterLocal.slice(0, 10),
    severitySnapshot: 'medium',
    flagKind: 'red_flag',
    flagNameSnapshot: 'Hold without notice',
  };
}

const OPEN_CAUSE = Object.freeze({
  kind: 'evaluation_action',
  evaluationId: 'EV-1002',
  evaluationAction: 'closeNotEscalated',
  actorUserId: QA_LEAD_ID,
});

/**
 * A case as reconciliation opens it: two RF-07 occurrences, Targeted
 * Coaching, `open`, episode 1, with its opening statusHistory and `reset`
 * tierChanges entries.
 */
function openCase() {
  return {
    id: CASE_ID,
    version: 1,
    createdAtIso: OPENED_ISO,
    createdByUserId: null,
    updatedAtIso: OPENED_ISO,
    updatedByUserId: null,
    identityKey: `HAVEN|${CN_ID}|RF-07`,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    flagCode: 'RF-07',
    flagKind: 'red_flag',
    flagNameSnapshot: 'Hold without notice',
    severity: 'medium',
    occurrences: [occurrence('EV-1001', '2026-10-01T09:05'), occurrence('EV-1002', '2026-10-01T09:40')],
    count: 2,
    computedActionKey: 'targeted_coaching',
    requiredActionKey: 'targeted_coaching',
    requiredActionSetAtIso: OPENED_ISO,
    policyId: POLICY_ID,
    policyRevisionNumber: 1,
    windowStartDate: null,
    status: 'open',
    episode: 1,
    createdCause: { ...OPEN_CAUSE },
    statusHistory: [
      { id: `RCE-${testUlid(711)}`, fromStatus: null, toStatus: 'open', atIso: OPENED_ISO, byUserId: null, cause: { ...OPEN_CAUSE }, episode: 1 },
    ],
    actionLog: [],
    routings: [],
    resolutions: [],
    adjustments: [],
    tierChanges: [
      {
        id: `RCE-${testUlid(712)}`,
        atIso: OPENED_ISO,
        fromKey: null,
        toKey: 'targeted_coaching',
        direction: 'reset',
        count: 2,
        byUserId: null,
        reason: null,
        cause: { ...OPEN_CAUSE },
        policyId: POLICY_ID,
        policyRevisionNumber: 1,
        episode: 1,
      },
    ],
  };
}

/** A case changed by `mutate`. */
function caseWith(mutate) {
  const record = openCase();
  mutate(record);
  return record;
}

/** True when some failing path is `field` or lies inside it. */
function failsAt(fields, field) {
  return Object.keys(fields).some((path) => path === field || path.startsWith(`${field}.`));
}

// ---------------------------------------------------------------------------

describe('policyRevisionSchema', () => {
  // @spec RECUR-POLICY-005, RECUR-POLICY-028
  it('accepts the default revision and returns it unchanged', () => {
    const result = validate(policyRevisionSchema, defaultRevision());

    expect(result).toEqual({ ok: true, value: defaultRevision(), fields: {} });
  });

  // @spec RECUR-POLICY-007
  it.each(['targeted_coaching', 'formal_retraining', 'escalation_corrective'])('rejects a revision whose thresholds lack %s', (key) => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        delete r.thresholds[key];
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(failsAt(result.fields, 'thresholds')).toBe(true);
  });

  // @spec RECUR-POLICY-008
  it('rejects a threshold of 2.5 (2, 2.5, 4 rises strictly but is not whole)', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.thresholds.formal_retraining = 2.5;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'thresholds')).toBe(true);
  });

  // @spec RECUR-POLICY-009
  it('rejects targeted_coaching 1 (1, 3, 4 rises strictly)', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.thresholds.targeted_coaching = 1;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'thresholds')).toBe(true);
  });

  // @spec RECUR-POLICY-010
  it('rejects thresholds 2, 2, 4, which do not rise strictly by rank', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.thresholds = { targeted_coaching: 2, formal_retraining: 2, escalation_corrective: 4 };
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'thresholds')).toBe(true);
  });

  // @spec RECUR-POLICY-010
  it('rejects thresholds 2, 4, 3, which fall from formal_retraining to escalation_corrective', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.thresholds = { targeted_coaching: 2, formal_retraining: 4, escalation_corrective: 3 };
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'thresholds')).toBe(true);
  });

  // @spec RECUR-POLICY-011
  it("rejects criticalOverride.severity 'severe', which is not a severity key", () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.criticalOverride.severity = 'severe';
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'criticalOverride')).toBe(true);
  });

  // @spec RECUR-POLICY-012
  it.each([
    ['1', 1],
    ['2.5', 2.5],
    ["'2'", '2'],
  ])('rejects criticalOverride.minCount %s', (_label, minCount) => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.criticalOverride.minCount = minCount;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'criticalOverride')).toBe(true);
  });

  // @spec RECUR-POLICY-013
  it("rejects criticalOverride.tierKey 'urgent', which is not a tier key", () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.criticalOverride.tierKey = 'urgent';
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'criticalOverride')).toBe(true);
  });

  // @spec RECUR-POLICY-011, RECUR-POLICY-012, RECUR-POLICY-013
  it('accepts another valid override: severity high, minCount 3, tierKey escalation_corrective', () => {
    const revision = revisionWith((r) => {
      r.criticalOverride = { severity: 'high', minCount: 3, tierKey: 'escalation_corrective' };
    });

    expect(validate(policyRevisionSchema, revision)).toEqual({ ok: true, value: revision, fields: {} });
  });

  // @spec RECUR-POLICY-014
  it.each([
    ['0', 0],
    ['3651', 3651],
    ["'30'", '30'],
    ['-1', -1],
    ['30.5', 30.5],
  ])('rejects lookbackDays %s', (_label, lookbackDays) => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.lookbackDays = lookbackDays;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'lookbackDays')).toBe(true);
    expect(failsAt(result.fields, 'thresholds')).toBe(false);
  });

  // @spec RECUR-POLICY-014
  it.each([
    ['null', null],
    ['1', 1],
    ['3650', 3650],
  ])('accepts lookbackDays %s', (_label, lookbackDays) => {
    const revision = revisionWith((r) => {
      r.lookbackDays = lookbackDays;
    });

    const result = validate(policyRevisionSchema, revision);

    expect(result).toEqual({ ok: true, value: revision, fields: {} });
    expect(result.value.lookbackDays).toBe(lookbackDays);
  });

  // @spec RECUR-POLICY-015
  it('rejects a reason of 9 characters after trimming', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.reason = '   Too short\r\n  ';
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'reason')).toBe(true);
  });

  // @spec RECUR-POLICY-015
  it('accepts a reason of exactly 10 characters after trimming and stores it normalized', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.reason = '  Ten chars!\r\n';
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.reason).toBe('Ten chars!');
  });

  // @spec RECUR-POLICY-015
  it('accepts a multiline reason and normalizes CRLF to LF', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.reason = '  Pilot default.\r\nReviewed by the QA Lead group.  ';
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.reason).toBe('Pilot default.\nReviewed by the QA Lead group.');
  });

  // @spec RECUR-POLICY-005
  it.each(['id', 'revisionNumber', 'thresholds', 'criticalOverride', 'lookbackDays', 'reason', 'createdAtIso', 'createdByUserId'])(
    'rejects a revision without %s',
    (field) => {
      const result = validate(
        policyRevisionSchema,
        revisionWith((r) => {
          delete r[field];
        }),
      );

      expect(result.ok).toBe(false);
      expect(failsAt(result.fields, field)).toBe(true);
    },
  );

  // @spec RECUR-POLICY-005
  it('rejects a revision with an unknown field such as effectiveFromIso', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.effectiveFromIso = '2026-11-01T00:00:00.000Z';
      }),
    );

    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('effectiveFromIso');
  });

  // @spec RECUR-POLICY-004
  it('rejects a revision ID that is not RCR-<ULID>', () => {
    const result = validate(
      policyRevisionSchema,
      revisionWith((r) => {
        r.id = `RCP-${testUlid(799)}`;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'id')).toBe(true);
  });
});

describe('recurrencePolicyRecordSchema', () => {
  // @spec RECUR-POLICY-001, RECUR-POLICY-002, RECUR-POLICY-005
  it('accepts the organization default policy record (programCode null, one revision)', () => {
    const policy = defaultPolicy();

    expect(validate(recurrencePolicyRecordSchema, policy)).toEqual({ ok: true, value: policy, fields: {} });
  });

  // @spec RECUR-POLICY-001
  it('accepts a HAVEN program policy with two revisions', () => {
    const policy = {
      ...defaultPolicy(),
      id: `RCP-${testUlid(721)}`,
      programCode: 'HAVEN',
      revisions: [
        { ...defaultRevision(), id: `RCR-${testUlid(722)}` },
        revisionWith((r) => {
          r.id = `RCR-${testUlid(723)}`;
          r.revisionNumber = 2;
          r.lookbackDays = 90;
          r.reason = 'Ninety-day lookback for the HAVEN program.';
        }),
      ],
    };

    expect(validate(recurrencePolicyRecordSchema, policy).ok).toBe(true);
  });

  // @spec RECUR-POLICY-001
  it('rejects a policy record with a deleted field (policies are not soft-deletable)', () => {
    const result = validate(recurrencePolicyRecordSchema, { ...defaultPolicy(), deleted: null });

    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('deleted');
  });
});

describe('recurrenceCaseRecordSchema', () => {
  // @spec RECUR-CASE-001, RECUR-CASE-004
  it('accepts a case as reconciliation opens it, with RCE history entry IDs', () => {
    const record = openCase();

    expect(validate(recurrenceCaseRecordSchema, record)).toEqual({ ok: true, value: record, fields: {} });
  });

  // @spec RECUR-CASE-002
  it('rejects a deleted field: a recurrence case is never soft-deleted', () => {
    const result = validate(recurrenceCaseRecordSchema, { ...openCase(), deleted: null });

    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('deleted');
  });

  // @spec RECUR-CASE-002
  it('rejects a filled soft-delete marker', () => {
    const result = validate(recurrenceCaseRecordSchema, {
      ...openCase(),
      deleted: { atIso: '2026-10-03T12:00:00.000Z', byUserId: ADMIN_ID, reason: 'Removed by mistake in a test.' },
    });

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'deleted')).toBe(true);
  });

  // @spec RECUR-CASE-040
  it('rejects a due date on a case', () => {
    const result = validate(recurrenceCaseRecordSchema, { ...openCase(), dueAtIso: '2026-10-09T21:00:00.000Z' });

    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('dueAtIso');
  });

  // @spec RECUR-CASE-040
  it('rejects slaAttempts on a case, empty or not', () => {
    const empty = validate(recurrenceCaseRecordSchema, { ...openCase(), slaAttempts: [] });
    const filled = validate(recurrenceCaseRecordSchema, {
      ...openCase(),
      slaAttempts: [{ id: `ATT-${testUlid(731)}`, stageType: 'qa_lead_review', startedAtIso: OPENED_ISO }],
    });

    expect(empty.ok).toBe(false);
    expect(failsAt(empty.fields, 'slaAttempts')).toBe(true);
    expect(filled.ok).toBe(false);
    expect(failsAt(filled.fields, 'slaAttempts')).toBe(true);
  });

  // @spec RECUR-CASE-004
  it('rejects a history entry whose ID is not RCE-<ULID>', () => {
    const result = validate(
      recurrenceCaseRecordSchema,
      caseWith((c) => {
        c.statusHistory[0].id = `HIS-${testUlid(741)}`;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'statusHistory')).toBe(true);
  });

  // @spec RECUR-CASE-003
  it('rejects a case ID that is not RC-<ULID>', () => {
    const result = validate(
      recurrenceCaseRecordSchema,
      caseWith((c) => {
        c.id = `RCP-${testUlid(742)}`;
      }),
    );

    expect(result.ok).toBe(false);
    expect(failsAt(result.fields, 'id')).toBe(true);
  });

  // @spec RECUR-INV-004
  it('reports count 3 with two occurrences as recurrence_inv_2 (count must equal occurrences.length), a valid shape', () => {
    const record = caseWith((c) => {
      c.count = 3;
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_2');
  });

  // @spec RECUR-INV-004
  it('reports occurrences out of occurrence order as recurrence_inv_2', () => {
    const record = caseWith((c) => {
      c.occurrences.reverse();
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_2');
  });

  // @spec RECUR-INV-004
  it('orders by the numeric part of the evaluation ID on equal instants: EV-9999 before EV-10000 holds, the reverse is recurrence_inv_2', () => {
    const sameInstant = (ids) =>
      caseWith((c) => {
        c.occurrences = ids.map((id) => occurrence(id, '2026-10-01T09:05'));
      });

    expect(invariantsOf(sameInstant(['EV-9999', 'EV-10000']))).toEqual([]);
    expect(invariantsOf(sameInstant(['EV-10000', 'EV-9999']))).toContain('recurrence_inv_2');
  });

  // @spec RECUR-INV-006
  it('reports an active case whose computedActionKey is null as recurrence_inv_3', () => {
    const record = caseWith((c) => {
      c.computedActionKey = null;
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_3');
  });

  // @spec RECUR-INV-007
  it('reports an active case whose requiredActionKey ranks below computedActionKey as recurrence_inv_4', () => {
    const record = caseWith((c) => {
      c.occurrences.push(occurrence('EV-1003', '2026-10-01T10:15'));
      c.count = 3;
      c.computedActionKey = 'formal_retraining';
      c.requiredActionKey = 'targeted_coaching';
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_4');
  });

  // @spec RECUR-INV-007
  it('accepts a held case: requiredActionKey ranks above computedActionKey, no finding', () => {
    const record = caseWith((c) => {
      c.requiredActionKey = 'formal_retraining';
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toEqual([]);
  });

  // @spec RECUR-INV-008
  it('reports a routed case whose routing was made on targeted_coaching, a tier that is not a routing tier, as recurrence_inv_5', () => {
    const record = caseWith((c) => {
      c.status = 'routed';
      c.routings.push({
        id: `RCE-${testUlid(751)}`,
        routedAtIso: '2026-10-02T16:00:00.000Z',
        routedByUserId: QA_LEAD_ID,
        toRoles: ['ops_lead', 'program_director'],
        tierKey: 'targeted_coaching',
        note: null,
        episode: 1,
      });
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_5');
  });

  // @spec RECUR-INV-009, RECUR-INV-013
  it('reports a case resolved on formal_retraining with no routing in that episode as recurrence_inv_5', () => {
    const record = caseWith((c) => {
      c.status = 'resolved';
      c.resolutions.push({
        id: `RCE-${testUlid(752)}`,
        resolvedAtIso: '2026-10-02T16:00:00.000Z',
        resolvedByUserId: QA_LEAD_ID,
        note: 'Resolved without routing to Operations leadership.',
        countAtResolution: 2,
        evaluationIdsAtResolution: ['EV-1001', 'EV-1002'],
        tierKey: 'formal_retraining',
        episode: 1,
      });
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_5');
  });

  // @spec RECUR-INV-008
  it('reports nothing for a routed case whose held formal_retraining was lowered to targeted_coaching (it stays routed)', () => {
    const record = caseWith((c) => {
      c.status = 'routed';
      c.routings.push({
        id: `RCE-${testUlid(753)}`,
        routedAtIso: '2026-10-02T16:00:00.000Z',
        routedByUserId: QA_LEAD_ID,
        toRoles: ['ops_lead', 'program_director'],
        tierKey: 'formal_retraining',
        note: null,
        episode: 1,
      });
    });

    expect(record.requiredActionKey).toBe('targeted_coaching');
    expect(invariantsOf(record)).toEqual([]);
  });

  // @spec RECUR-INV-008
  it('reports a routed case in episode 2 whose only routing belongs to episode 1 as recurrence_inv_5', () => {
    const record = caseWith((c) => {
      c.status = 'routed';
      c.episode = 2;
      c.requiredActionKey = 'formal_retraining';
      c.routings.push({
        id: `RCE-${testUlid(754)}`,
        routedAtIso: '2026-10-02T16:00:00.000Z',
        routedByUserId: QA_LEAD_ID,
        toRoles: ['ops_lead', 'program_director'],
        tierKey: 'formal_retraining',
        note: null,
        episode: 1,
      });
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toEqual(['recurrence_inv_5']);
  });

  // @spec RECUR-INV-011
  it.each(['resolved', 'adjusted_below_threshold'])('reports a %s case with a windowStartDate as recurrence_inv_7', (status) => {
    const record = caseWith((c) => {
      c.status = status;
      c.windowStartDate = '2026-07-03';
    });

    expect(validate(recurrenceCaseRecordSchema, record).ok).toBe(true);
    expect(invariantsOf(record)).toContain('recurrence_inv_7');
  });

  // @spec RECUR-INV-013
  it('reports nothing for the case as reconciliation opens it, and each finding as { invariant, message }', () => {
    expect(recurrenceCaseInvariantFindings(openCase())).toEqual([]);
    for (const finding of recurrenceCaseInvariantFindings(caseWith((c) => (c.count = 3)))) {
      expect(Object.keys(finding).sort()).toEqual(['invariant', 'message']);
      expect(typeof finding.message).toBe('string');
    }
  });
});

/** The invariant codes recurrenceCaseInvariantFindings reports for a case. */
function invariantsOf(record) {
  return recurrenceCaseInvariantFindings(record).map((finding) => finding.invariant);
}

describe('caseActionSchemas', () => {
  // @spec RECUR-API-004, RECUR-API-005, RECUR-API-006, RECUR-API-007
  it('accepts each action body with baseVersion and its optional text field, leaving presence and length to business validation', () => {
    expect(validate(caseActionSchemas.logAction, { baseVersion: 3, note: 'Coaching booked.' }).ok).toBe(true);
    expect(validate(caseActionSchemas.route, { baseVersion: 3 }).ok).toBe(true);
    expect(validate(caseActionSchemas.resolve, { baseVersion: 3, note: 'short' }).ok).toBe(true);
    expect(validate(caseActionSchemas.confirmLowerTier, { baseVersion: 3 }).ok).toBe(true);
  });

  // @spec RECUR-API-019, RECUR-ERR-002
  it('rejects allowedActions, an unknown field, a wrong type and a missing baseVersion at the schema step', () => {
    expect(Object.keys(validate(caseActionSchemas.logAction, { baseVersion: 3, note: 'Coaching booked.', allowedActions: [] }).fields)).toContain('allowedActions');
    expect(Object.keys(validate(caseActionSchemas.confirmLowerTier, { baseVersion: 3, note: 'Not the field.' }).fields)).toContain('note');
    expect(Object.keys(validate(caseActionSchemas.resolve, { baseVersion: 3, note: 42 }).fields)).toContain('note');
    expect(Object.keys(validate(caseActionSchemas.route, {}).fields)).toContain('baseVersion');
  });
});
