// The SLA attempt schema in the shared domain module (src/domain/schemas/sla.js,
// sub-slice 2d): `slaAttemptSchema`, the schema of one element of
// `evaluation.slaAttempts[]`, and `isClosedAttempt(attempt)`, the predicate EVAL
// passes as the `immutableElements` entry for `slaAttempts`; checked through
// DATA's `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Store Collections ("SLA attempts are embedded in their evaluation
//     (`evaluation.slaAttempts[]`, IDs `ATT-<ULID>`) and share the evaluation's
//     `version`. Ownership entries are embedded in their attempt with IDs
//     `OWN-<ULID>`");
//   - SLA Attempt Model (the field table; `calendarSnapshot` is `{ calendarId,
//     revision, timezone, businessStartLocal, businessEndLocal, workingDays,
//     holidays }`; `closedAtIso` "Set once at close");
//   - Owner model (the ownership entry shape, with no missing-owner field);
//   - Code modules (`src/domain/schemas/sla.js`: "Schemas of the attempt ...
//     with closed attempts declared immutable through the exported predicate
//     `isClosedAttempt(attempt)`"), and the data-platform design, Shared Domain
//     Module, Schema validation ("Schemas are strict, so an unknown key is a
//     failing path"; `fields` keys are dotted paths with numeric indexes).
//
// The attempts under test are built by `openAttempt` (src/domain/sla.js) from
// the HAVEN fixture calendar and default SLA configuration, so the schema is
// checked against the record the domain module actually produces. The closed
// variant adds the closure fields of the SLA Attempt Model to that attempt.
//
// Not asserted, because no design or spec fixes it: the display messages; the
// export names of the other SLA collection schemas; whether the schema checks
// cross-field rules such as INV-8 timing order (that is `checkSlaInvariants`).
//
// Test data only: every name below is fictional.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { openAttempt } from '../../../src/domain/sla.js';
import { isClosedAttempt, slaAttemptSchema } from '../../../src/domain/schemas/sla.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

/** Monday 2026-10-05 10:00 EDT. */
const MON_10_EDT = '2026-10-05T14:00:00.000Z';

const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

/** The HAVEN calendar initializeProgramSla creates in 2026, with the holidays near the anchor. */
const FIXTURE_CALENDAR = Object.freeze({
  id: `CAL-${testUlid(1)}`,
  programCode: 'HAVEN',
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WEEKDAYS,
  holidays: Object.freeze([
    Object.freeze({ holidayDate: '2026-09-07', label: 'Labor Day' }),
    Object.freeze({ holidayDate: '2026-10-12', label: 'Columbus Day' }),
    Object.freeze({ holidayDate: '2026-11-11', label: 'Veterans Day' }),
    Object.freeze({ holidayDate: '2026-11-26', label: 'Thanksgiving Day' }),
    Object.freeze({ holidayDate: '2026-12-25', label: 'Christmas Day' }),
    Object.freeze({ holidayDate: '2027-09-06', label: 'Labor Day' }),
    Object.freeze({ holidayDate: '2027-10-11', label: 'Columbus Day' }),
  ]),
  holidaysCoveredThroughDate: '2027-12-31',
  effectiveFromIso: '2026-01-05T14:00:00.000Z',
  activatedByRequestId: null,
});

/** The default HAVEN SLA configuration. */
const FIXTURE_SLA_CONFIG = Object.freeze({
  id: `SLC-${testUlid(2)}`,
  programCode: 'HAVEN',
  revision: 1,
  allowancesBusinessHours: Object.freeze({
    qas_submission: 9,
    qas_rework: 9,
    qa_lead_review: Object.freeze({ critical: 2, high: 9, medium: 18, meets_standard: 18 }),
    ops_coaching: 9,
    qa_lead_verification: 9,
  }),
  alertPolicy: Object.freeze({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null }),
  breachCategoriesRevision: 1,
  effectiveFromIso: '2026-01-05T14:00:00.000Z',
  activatedByRequestId: null,
});

const QAS = Object.freeze({ id: `USR-${testUlid(11)}`, name: 'Avery Stone', role: 'qas', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const QA_LEAD = Object.freeze({ id: `USR-${testUlid(12)}`, name: 'Rowan Hale', role: 'qa_lead', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const DIRECTORY = Object.freeze([QAS, QA_LEAD]);

const ATTEMPT_ID = `ATT-${testUlid(101)}`;
const OWNERSHIP_ENTRY_ID = `OWN-${testUlid(201)}`;

/** A qas_submission opened Monday 10:00 EDT by the QAS's first save. */
function openedSubmission() {
  const evaluation = openAttempt(
    { id: 'EV-1061', programCode: 'HAVEN', status: 'draft', version: 1, slaAttempts: [] },
    {
      stageType: 'qas_submission',
      owner: { ownerKind: 'user', ownerUserId: QAS.id, chosen: false },
      atIso: MON_10_EDT,
      startBasis: 'first_save',
      effectiveSeverity: null,
      calendar: FIXTURE_CALENDAR,
      slaConfig: FIXTURE_SLA_CONFIG,
      directory: DIRECTORY,
      ids: { attemptId: ATTEMPT_ID, ownershipEntryId: OWNERSHIP_ENTRY_ID },
    },
  );
  return structuredClone(evaluation.slaAttempts.find((a) => a.id === ATTEMPT_ID));
}

/** A critical qa_lead_review opened Monday 10:00 EDT, owned by the qa_lead pool. */
function openedReview() {
  const evaluation = openAttempt(
    { id: 'EV-1062', programCode: 'HAVEN', status: 'submitted', version: 2, slaAttempts: [] },
    {
      stageType: 'qa_lead_review',
      owner: { ownerKind: 'role_pool', ownerRole: 'qa_lead' },
      atIso: MON_10_EDT,
      startBasis: 'transition',
      effectiveSeverity: 'critical',
      calendar: FIXTURE_CALENDAR,
      slaConfig: FIXTURE_SLA_CONFIG,
      directory: DIRECTORY,
      ids: { attemptId: ATTEMPT_ID, ownershipEntryId: OWNERSHIP_ENTRY_ID },
    },
  );
  return structuredClone(evaluation.slaAttempts.find((a) => a.id === ATTEMPT_ID));
}

/** The submission completed compliantly at Monday 16:00 EDT. */
function closedSubmission() {
  return {
    ...openedSubmission(),
    closedAtIso: '2026-10-05T20:00:00.000Z',
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS.id,
    outcome: 'compliant',
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: 'not_required',
  };
}

const CALENDAR_SNAPSHOT_KEYS = ['calendarId', 'revision', 'timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays'];

describe('slaAttemptSchema', () => {
  // @spec SLA-ATTEMPT-001
  it('accepts the qas_submission attempt openAttempt builds', () => {
    const result = validate(slaAttemptSchema, openedSubmission());
    expect(result.fields).toEqual({});
    expect(result.ok).toBe(true);
    expect(result.value.id).toBe(ATTEMPT_ID);
  });

  // @spec SLA-ATTEMPT-001
  it('accepts the pool-owned critical qa_lead_review attempt openAttempt builds', () => {
    const result = validate(slaAttemptSchema, openedReview());
    expect(result.fields).toEqual({});
    expect(result.ok).toBe(true);
  });

  // @spec SLA-ATTEMPT-001
  it('accepts a closed, compliant attempt', () => {
    const result = validate(slaAttemptSchema, closedSubmission());
    expect(result.fields).toEqual({});
    expect(result.ok).toBe(true);
  });

  // @spec SLA-ATTEMPT-001
  it.each(CALENDAR_SNAPSHOT_KEYS)('rejects an attempt whose calendarSnapshot lacks %s, at that path', (key) => {
    const attempt = openedSubmission();
    delete attempt.calendarSnapshot[key];
    const result = validate(slaAttemptSchema, attempt);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain(`calendarSnapshot.${key}`);
  });

  // @spec SLA-ATTEMPT-001
  it('rejects an attempt without a calendarSnapshot', () => {
    const attempt = openedSubmission();
    delete attempt.calendarSnapshot;
    const result = validate(slaAttemptSchema, attempt);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('calendarSnapshot');
  });

  // @spec SLA-ATTEMPT-001
  it.each([
    ['a non-ATT prefix', `OWN-${testUlid(101)}`],
    ['a non-ULID body', 'ATT-1061'],
  ])('rejects an attempt ID with %s at id', (_label, id) => {
    const attempt = { ...openedSubmission(), id };
    const result = validate(slaAttemptSchema, attempt);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('id');
  });

  // @spec SLA-OWNER-001
  it('rejects an ownership entry that carries a missing-owner episode field', () => {
    const attempt = openedReview();
    attempt.ownershipHistory[0].missingOwnerSinceIso = MON_10_EDT;
    const result = validate(slaAttemptSchema, attempt);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toContain('ownershipHistory.0.missingOwnerSinceIso');
  });
});

describe('isClosedAttempt', () => {
  // @spec SLA-ATTEMPT-001
  it('is false for an open attempt', () => {
    expect(isClosedAttempt(openedSubmission())).toBe(false);
  });

  // @spec SLA-ATTEMPT-001
  it('is true once closedAtIso is set', () => {
    expect(isClosedAttempt(closedSubmission())).toBe(true);
  });

  // @spec SLA-ATTEMPT-001
  it('is false when closedAtIso is null even if other closure fields are present', () => {
    expect(isClosedAttempt({ ...closedSubmission(), closedAtIso: null })).toBe(false);
  });
});
