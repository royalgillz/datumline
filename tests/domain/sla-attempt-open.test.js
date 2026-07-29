// Opening an SLA attempt in the shared domain module (src/domain/sla.js,
// sub-slice 2d): `openAttempt(evaluation, { stageType, owner, atIso,
// startBasis, effectiveSeverity, calendar, slaConfig, directory, ids })` and
// `openAttemptOf(evaluation)`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Attempt Model (the field table: `attemptNumber`, `startedAtIso`,
//     `startBasis`, `allowanceBusinessHours`, `effectiveSeveritySnapshot`, the
//     frozen instants, `calendarSnapshot` "`{ calendarId, revision, timezone,
//     businessStartLocal, businessEndLocal, workingDays, holidays }` frozen at
//     open. `holidays` holds only holidays dated from the start date to 366
//     days after it", the configuration snapshots, `continuesAttemptId` and
//     `chainRootAttemptId`);
//   - Owner model (the ownership entry shape, `ownerKind` `user` or
//     `role_pool`, "`ownerNameSnapshot` is the owner's directory name, or for
//     a pool the role key", both `already...AtAssignment` flags false on the
//     entry created when an attempt opens; episodes live outside the
//     evaluation, so the entry has no missing-owner field);
//   - Allowances and Alert Thresholds (the allowance table, `qa_lead_review`
//     keyed by effective severity, "`dueSoonAtIso = addBusinessHours(start,
//     allowance x (1 - fraction))` and `followUpAtIso =
//     addBusinessHours(deadline, followUp)`", `followUpAfterOverdueBusinessHours`
//     null meaning one business-day length);
//   - Business-hour arithmetic (rule 3, a start outside the window counts
//     from the next opening; rule 4, a deadline that uses up a day lands on
//     that day's close; rule 5, the input bounds `2000-01-01T00:00:00Z` to two
//     years after the current time);
//   - Interfaces, Shared domain functions ("IDs (`ATT-`, `OWN-`) and time
//     arrive from the caller ... The attempt lifecycle functions return a new
//     evaluation object and never change their input"; `openAttemptOf`
//     returns "the one attempt whose `closedAtIso` is null, or null").
// Module contract: SLA design, Code modules (`src/domain/sla.js`, every other
// shared domain function in sub-slice 2d), and data-platform design, Module
// Map (slice 2).
//
// Fixtures. FIXTURE_CALENDAR is the calendar `initializeProgramSla` creates for
// `HAVEN` in 2026 (revision 1, America/New_York, 09:00 to 18:00, Monday to
// Friday, the observed US federal holidays of 2026 and 2027,
// `holidaysCoveredThroughDate` 2027-12-31), written out as literals here so
// the expected snapshots are concrete; FIXTURE_SLA_CONFIG is the default SLA
// configuration (revision 1, default allowances, `dueSoonRemainingFraction`
// 0.5, `followUpAfterOverdueBusinessHours` null). America/New_York is UTC-4
// until 2026-11-01. Anchor: Monday 2026-10-05 10:00 EDT
// (2026-10-05T14:00:00.000Z).
//
// Contract choices this file makes where the designs name no detail:
//   - `directory` is an array of IAM directory entries `{ id, name, role,
//     status, programCodes }` (identity-access design, User Directory);
//   - the opened attempt is found in the returned evaluation by its ID;
//   - an unusable `atIso` is asserted only to throw an Error (the design names
//     `SlaTimeRangeError` for out-of-range instants but not the error a caller
//     sees from `openAttempt`).
//
// Not asserted, because no design or spec fixes it: the values of an opening
// entry's `reason`, `assignedByUserId` and, for a `user` owner, `ownerRole`
// (only that the keys exist); the order of `calendarSnapshot.holidays`; the
// open attempt's other closure fields beyond `closedAtIso` and `outcome`;
// whether `openAttempt` checks the calendar's `programCode`; the position of
// the new attempt in `slaAttempts`. Owner eligibility errors
// (`DEFAULT_OWNER_INELIGIBLE`, `VALIDATION_FAILED`, SLA-OWNER-037) and the
// missing-owner episode at open are covered by their own areas.
//
// Test data only: every name below is fictional.
//
// Vitest project 'server' (node environment).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openAttempt, openAttemptOf } from '../../src/domain/sla.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const ATT_ID_RE = new RegExp(`^ATT-${ULID}$`);

/** Monday 2026-10-05 10:00 EDT. */
const MON_10_EDT = '2026-10-05T14:00:00.000Z';
/** Friday 2026-10-09 20:00 EDT, after the close; Monday 2026-10-12 is Columbus Day. */
const FRI_20_EDT = '2026-10-10T00:00:00.000Z';

const WEEKDAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']);

const holiday = (holidayDate, label) => Object.freeze({ holidayDate, label });

/** usFederalHolidays(2026): observed dates (July 4 is a Saturday, observed Friday July 3). */
const HOLIDAYS_2026 = Object.freeze([
  holiday('2026-01-01', "New Year's Day"),
  holiday('2026-01-19', 'Birthday of Martin Luther King, Jr.'),
  holiday('2026-02-16', "Washington's Birthday"),
  holiday('2026-05-25', 'Memorial Day'),
  holiday('2026-06-19', 'Juneteenth National Independence Day'),
  holiday('2026-07-03', 'Independence Day'),
  holiday('2026-09-07', 'Labor Day'),
  holiday('2026-10-12', 'Columbus Day'),
  holiday('2026-11-11', 'Veterans Day'),
  holiday('2026-11-26', 'Thanksgiving Day'),
  holiday('2026-12-25', 'Christmas Day'),
]);

/**
 * usFederalHolidays(2027): observed dates (June 19 is a Saturday, observed June 18;
 * July 4 a Sunday, observed July 5; December 25 a Saturday, observed December 24;
 * New Year's Day 2028 is a Saturday, observed 2027-12-31, which belongs to 2027).
 */
const HOLIDAYS_2027 = Object.freeze([
  holiday('2027-01-01', "New Year's Day"),
  holiday('2027-01-18', 'Birthday of Martin Luther King, Jr.'),
  holiday('2027-02-15', "Washington's Birthday"),
  holiday('2027-05-31', 'Memorial Day'),
  holiday('2027-06-18', 'Juneteenth National Independence Day'),
  holiday('2027-07-05', 'Independence Day'),
  holiday('2027-09-06', 'Labor Day'),
  holiday('2027-10-11', 'Columbus Day'),
  holiday('2027-11-11', 'Veterans Day'),
  holiday('2027-11-25', 'Thanksgiving Day'),
  holiday('2027-12-24', 'Christmas Day'),
  holiday('2027-12-31', "New Year's Day"),
]);

/** The program calendar initializeProgramSla creates for HAVEN in 2026. */
const FIXTURE_CALENDAR = Object.freeze({
  id: `CAL-${testUlid(1)}`,
  programCode: 'HAVEN',
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: WEEKDAYS,
  holidays: Object.freeze([...HOLIDAYS_2026, ...HOLIDAYS_2027]),
  holidaysCoveredThroughDate: '2027-12-31',
  effectiveFromIso: '2026-01-05T14:00:00.000Z',
  activatedByRequestId: null,
});

/** The default SLA configuration initializeProgramSla creates for HAVEN. */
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

/** Holidays dated from 2026-10-05 to 2027-10-06 (366 days after), in date order. */
const HOLIDAY_DATES_FROM_2026_10_05 = Object.freeze([
  '2026-10-12',
  '2026-11-11',
  '2026-11-26',
  '2026-12-25',
  '2027-01-01',
  '2027-01-18',
  '2027-02-15',
  '2027-05-31',
  '2027-06-18',
  '2027-07-05',
  '2027-09-06',
]);

const QAS = Object.freeze({ id: `USR-${testUlid(11)}`, name: 'Avery Stone', role: 'qas', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const QA_LEAD = Object.freeze({ id: `USR-${testUlid(12)}`, name: 'Rowan Hale', role: 'qa_lead', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const OPS = Object.freeze({ id: `USR-${testUlid(13)}`, name: 'Jordan Lee', role: 'ops_personnel', status: 'active', programCodes: Object.freeze(['HAVEN']) });
const DIRECTORY = Object.freeze([QAS, QA_LEAD, OPS]);

const QAS_OWNER = Object.freeze({ ownerKind: 'user', ownerUserId: QAS.id, chosen: false });
const OPS_OWNER = Object.freeze({ ownerKind: 'user', ownerUserId: OPS.id, chosen: false });
const QA_LEAD_POOL = Object.freeze({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

const IDS = Object.freeze({ attemptId: `ATT-${testUlid(101)}`, ownershipEntryId: `OWN-${testUlid(201)}` });

const OWNERSHIP_ENTRY_KEYS = [
  'id',
  'ownerKind',
  'ownerUserId',
  'ownerRole',
  'ownerNameSnapshot',
  'assignedAtIso',
  'releasedAtIso',
  'reason',
  'assignedByUserId',
  'alreadyDueSoonAtAssignment',
  'alreadyOverdueAtAssignment',
];

/** A closed attempt already on the evaluation; only its stage, chain and closure matter here. */
function priorAttempt({ n, stageType, chainRoot = null, continues = null, closureKind = 'completed', closureReason = 'submitted', outcome = 'compliant' }) {
  const id = `ATT-${testUlid(n)}`;
  return {
    id,
    programCode: 'HAVEN',
    stageType,
    attemptNumber: 1,
    startedAtIso: '2026-10-02T13:00:00.000Z',
    startBasis: continues ? 'restore_continuation' : 'first_save',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: null,
    deadlineIso: '2026-10-02T22:00:00.000Z',
    dueSoonAtIso: '2026-10-02T17:30:00.000Z',
    followUpAtIso: '2026-10-05T22:00:00.000Z',
    calendarSnapshot: {
      calendarId: FIXTURE_CALENDAR.id,
      revision: 1,
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
      workingDays: [...WEEKDAYS],
      holidays: FIXTURE_CALENDAR.holidays.filter((h) => HOLIDAY_DATES_FROM_2026_10_05.includes(h.holidayDate)),
    },
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    ownershipHistory: [
      {
        id: `OWN-${testUlid(n + 1000)}`,
        ownerKind: 'user',
        ownerUserId: QAS.id,
        ownerRole: 'qas',
        ownerNameSnapshot: QAS.name,
        assignedAtIso: '2026-10-02T13:00:00.000Z',
        releasedAtIso: null,
        reason: null,
        assignedByUserId: null,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ],
    closedAtIso: '2026-10-02T20:00:00.000Z',
    closureKind,
    closureReason,
    closedByUserId: QAS.id,
    outcome,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: 'not_required',
    continuesAttemptId: continues,
    chainRootAttemptId: chainRoot ?? id,
  };
}

/** A HAVEN evaluation carrying the given attempts. */
function evaluationWith(slaAttempts = [], status = 'draft') {
  return { id: 'EV-1061', programCode: 'HAVEN', status, version: 3, slaAttempts };
}

/** Calls openAttempt with the qas_submission defaults, overridden by `args`. */
function open(args = {}, evaluation = evaluationWith()) {
  return openAttempt(evaluation, {
    stageType: 'qas_submission',
    owner: QAS_OWNER,
    atIso: MON_10_EDT,
    startBasis: 'first_save',
    effectiveSeverity: null,
    calendar: FIXTURE_CALENDAR,
    slaConfig: FIXTURE_SLA_CONFIG,
    directory: DIRECTORY,
    ids: IDS,
    ...args,
  });
}

/** The attempt `ids.attemptId` in a returned evaluation. */
const attemptIn = (evaluation, attemptId = IDS.attemptId) => evaluation.slaAttempts.find((a) => a.id === attemptId);

/** Opens and returns the new attempt. */
const openedAttempt = (args = {}, evaluation = evaluationWith()) => attemptIn(open(args, evaluation), args.ids?.attemptId);

const qaLeadReview = (effectiveSeverity, extra = {}) =>
  openedAttempt(
    { stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity, ...extra },
    evaluationWith([priorAttempt({ n: 301, stageType: 'qas_submission' })], 'submitted'),
  );

const configWith = ({ allowances = {}, alertPolicy = {} } = {}) => ({
  ...FIXTURE_SLA_CONFIG,
  allowancesBusinessHours: { ...FIXTURE_SLA_CONFIG.allowancesBusinessHours, ...allowances },
  alertPolicy: { ...FIXTURE_SLA_CONFIG.alertPolicy, ...alertPolicy },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('openAttempt: the attempt record', () => {
  // @spec SLA-ATTEMPT-001, SLA-ATTEMPT-012
  it('returns a new evaluation whose slaAttempts gains one attempt with the caller ATT- ID, leaving the input unchanged', () => {
    const prior = priorAttempt({ n: 301, stageType: 'qas_submission' });
    const input = evaluationWith([prior], 'submitted');
    const before = structuredClone(input);

    const result = open({ stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'high' }, input);

    expect(result).not.toBe(input);
    expect(input).toEqual(before);
    expect(result.id).toBe('EV-1061');
    expect(result.slaAttempts).toHaveLength(2);
    expect(result.slaAttempts.find((a) => a.id === prior.id)).toEqual(prior);
    const attempt = attemptIn(result);
    expect(attempt.id).toBe(IDS.attemptId);
    expect(attempt.id).toMatch(ATT_ID_RE);
    expect(attempt.stageType).toBe('qa_lead_review');
    expect(attempt.closedAtIso).toBeNull();
    expect(attempt.outcome).toBeNull();
  });

  // @spec SLA-ATTEMPT-002
  it("sets programCode to the evaluation's program and takes the calendar and configuration given for it", () => {
    const attempt = openedAttempt();
    expect(attempt.programCode).toBe('HAVEN');
    expect(attempt.calendarSnapshot.calendarId).toBe(FIXTURE_CALENDAR.id);
    expect(attempt.slaConfigRevisionSnapshot).toBe(1);
  });

  // @spec SLA-ATTEMPT-004
  it.each(['first_save', 'submit', 'transition'])('sets startedAtIso to the given commit time and startBasis %s', (startBasis) => {
    const attempt = openedAttempt({ startBasis });
    expect(attempt.startedAtIso).toBe(MON_10_EDT);
    expect(attempt.startBasis).toBe(startBasis);
  });

  // @spec SLA-ATTEMPT-016
  it('sets chainRootAttemptId to its own id and continuesAttemptId to null', () => {
    const attempt = openedAttempt();
    expect(attempt.chainRootAttemptId).toBe(IDS.attemptId);
    expect(attempt.continuesAttemptId).toBeNull();
  });
});

describe('openAttempt: attemptNumber', () => {
  // @spec SLA-ATTEMPT-003
  it('numbers the first attempt of a stage 1', () => {
    expect(openedAttempt().attemptNumber).toBe(1);
  });

  // @spec SLA-ATTEMPT-003
  it('numbers a second qa_lead_review 2 after a review, rework and resubmission', () => {
    const evaluation = evaluationWith(
      [
        priorAttempt({ n: 301, stageType: 'qas_submission' }),
        priorAttempt({ n: 302, stageType: 'qa_lead_review', closureReason: 'returned_for_rework' }),
        priorAttempt({ n: 303, stageType: 'qas_rework', closureReason: 'resubmitted' }),
      ],
      'submitted',
    );
    const attempt = openedAttempt({ stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'high' }, evaluation);
    expect(attempt.attemptNumber).toBe(2);
  });

  // @spec SLA-ATTEMPT-003
  it('numbers a third qas_rework 3 after two rework chains, ignoring the other stages', () => {
    const evaluation = evaluationWith(
      [
        priorAttempt({ n: 301, stageType: 'qas_submission' }),
        priorAttempt({ n: 302, stageType: 'qa_lead_review', closureReason: 'returned_for_rework' }),
        priorAttempt({ n: 303, stageType: 'qas_rework', closureReason: 'resubmitted' }),
        priorAttempt({ n: 304, stageType: 'qa_lead_review', closureReason: 'returned_for_rework' }),
        priorAttempt({ n: 305, stageType: 'qas_rework', closureReason: 'resubmitted' }),
        priorAttempt({ n: 306, stageType: 'qa_lead_review', closureReason: 'returned_for_rework' }),
      ],
      'returned',
    );
    const attempt = openedAttempt({ stageType: 'qas_rework', startBasis: 'transition' }, evaluation);
    expect(attempt.attemptNumber).toBe(3);
  });

  // @spec SLA-ATTEMPT-003
  it('counts a withdrawn attempt and its restore continuation as one chain', () => {
    // Formula check: a deleted draft's withdrawn qas_submission and the
    // continuation that resumed it share one chainRootAttemptId, so they count once.
    const withdrawn = priorAttempt({ n: 301, stageType: 'qas_submission', closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });
    const continuation = priorAttempt({ n: 302, stageType: 'qas_submission', chainRoot: withdrawn.id, continues: withdrawn.id, closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });
    const attempt = openedAttempt({}, evaluationWith([withdrawn, continuation]));
    expect(attempt.attemptNumber).toBe(2);
  });
});

describe('openAttempt: frozen timing', () => {
  // @spec SLA-ATTEMPT-005, SLA-ATTEMPT-006, SLA-ALLOW-016, SLA-ALLOW-015, SLA-ALLOW-017
  it('freezes a 9-hour qas_submission opened Monday 10:00 EDT: deadline Tuesday 10:00, Due Soon after 4.5 h, follow-up one business day later', () => {
    const attempt = openedAttempt();
    expect(attempt.allowanceBusinessHours).toBe(9);
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(attempt.dueSoonAtIso).toBe('2026-10-05T18:30:00.000Z');
    expect(attempt.followUpAtIso).toBe('2026-10-07T14:00:00.000Z');
  });

  // @spec SLA-ATTEMPT-005, SLA-HOURS-009
  it('counts a start after Friday close from the next opening, skipping Columbus Day', () => {
    const attempt = openedAttempt({ atIso: FRI_20_EDT });
    expect(attempt.startedAtIso).toBe(FRI_20_EDT);
    // Counting starts Tuesday 2026-10-13 09:00 EDT; 9 hours land on that day's 18:00 close.
    expect(attempt.deadlineIso).toBe('2026-10-13T22:00:00.000Z');
    expect(attempt.dueSoonAtIso).toBe('2026-10-13T17:30:00.000Z');
    expect(attempt.followUpAtIso).toBe('2026-10-14T22:00:00.000Z');
  });

  // @spec SLA-ALLOW-017
  it('adds followUpAfterOverdueBusinessHours to the deadline when the policy sets it', () => {
    const attempt = openedAttempt({ slaConfig: configWith({ alertPolicy: { followUpAfterOverdueBusinessHours: 2 } }) });
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(attempt.followUpAtIso).toBe('2026-10-06T16:00:00.000Z');
    expect(attempt.alertPolicySnapshot.followUpAfterOverdueBusinessHours).toBe(2);
  });

  // @spec SLA-ALLOW-015, SLA-CAL-002, SLA-ATTEMPT-005
  it("uses the given calendar's window and one business-day length of it (8 h for 09:00 to 17:00 UTC) as the null follow-up offset", () => {
    const utcCalendar = {
      ...FIXTURE_CALENDAR,
      id: `CAL-${testUlid(3)}`,
      revision: 3,
      timezone: 'UTC',
      businessStartLocal: '09:00',
      businessEndLocal: '17:00',
      holidays: [],
    };
    const attempt = openedAttempt({ calendar: utcCalendar });
    // Monday 14:00 UTC: 3 h on Monday, 6 h on Tuesday.
    expect(attempt.deadlineIso).toBe('2026-10-06T15:00:00.000Z');
    expect(attempt.dueSoonAtIso).toBe('2026-10-06T10:30:00.000Z');
    // 8 h after Tuesday 15:00: 2 h on Tuesday, 6 h on Wednesday.
    expect(attempt.followUpAtIso).toBe('2026-10-07T15:00:00.000Z');
    expect(attempt.calendarSnapshot).toEqual({
      calendarId: utcCalendar.id,
      revision: 3,
      timezone: 'UTC',
      businessStartLocal: '09:00',
      businessEndLocal: '17:00',
      workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      holidays: [],
    });
  });

  // @spec SLA-ATTEMPT-006, SLA-ATTEMPT-007, SLA-ATTEMPT-009
  it('keeps the frozen values when the calendar and configuration objects change after open', () => {
    const calendar = structuredClone(FIXTURE_CALENDAR);
    const slaConfig = structuredClone(FIXTURE_SLA_CONFIG);
    const result = open({ calendar, slaConfig });
    const frozen = structuredClone(attemptIn(result));

    calendar.timezone = 'Asia/Karachi';
    calendar.workingDays.push('sat');
    calendar.holidays.push({ holidayDate: '2026-10-06', label: 'Added later' });
    slaConfig.revision = 2;
    slaConfig.allowancesBusinessHours.qas_submission = 18;
    slaConfig.alertPolicy.dueSoonRemainingFraction = 0.25;
    slaConfig.alertPolicy.followUpAfterOverdueBusinessHours = 4;

    expect(attemptIn(result)).toEqual(frozen);
    expect(attemptIn(result).deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(attemptIn(result).calendarSnapshot.timezone).toBe('America/New_York');
    expect(attemptIn(result).alertPolicySnapshot).toEqual({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null });
  });
});

describe('openAttempt: allowances and effective severity', () => {
  // @spec SLA-ALLOW-007, SLA-ALLOW-010, SLA-ALLOW-016, SLA-ALLOW-017
  it('gives a critical qa_lead_review a 2-hour allowance, Due Soon after 1 h, and freezes the severity', () => {
    const attempt = qaLeadReview('critical');
    expect(attempt.allowanceBusinessHours).toBe(2);
    expect(attempt.effectiveSeveritySnapshot).toBe('critical');
    expect(attempt.deadlineIso).toBe('2026-10-05T16:00:00.000Z');
    expect(attempt.dueSoonAtIso).toBe('2026-10-05T15:00:00.000Z');
    expect(attempt.followUpAtIso).toBe('2026-10-06T16:00:00.000Z');
  });

  // @spec SLA-ALLOW-007, SLA-ALLOW-010
  it.each([
    ['high', 9, '2026-10-06T14:00:00.000Z'],
    ['medium', 18, '2026-10-07T14:00:00.000Z'],
    ['meets_standard', 18, '2026-10-07T14:00:00.000Z'],
  ])('selects the %s qa_lead_review allowance (%d h) and freezes that severity', (severity, allowance, deadlineIso) => {
    const attempt = qaLeadReview(severity);
    expect(attempt.allowanceBusinessHours).toBe(allowance);
    expect(attempt.deadlineIso).toBe(deadlineIso);
    expect(attempt.effectiveSeveritySnapshot).toBe(severity);
  });

  // @spec SLA-ALLOW-007
  it("reads the severity allowance from the program's SLA configuration, not from the defaults", () => {
    const slaConfig = configWith({ allowances: { qa_lead_review: { critical: 3, high: 9, medium: 18, meets_standard: 18 } } });
    const attempt = qaLeadReview('critical', { slaConfig });
    expect(attempt.allowanceBusinessHours).toBe(3);
    expect(attempt.deadlineIso).toBe('2026-10-05T17:00:00.000Z');
  });

  // @spec SLA-ALLOW-020
  it('freezes the severity on a qa_lead_verification but keeps the stage allowance of 9 hours', () => {
    const evaluation = evaluationWith(
      [
        priorAttempt({ n: 301, stageType: 'qas_submission' }),
        priorAttempt({ n: 302, stageType: 'qa_lead_review', closureReason: 'assigned_to_operations' }),
        priorAttempt({ n: 303, stageType: 'ops_coaching', closureReason: 'coaching_submitted' }),
      ],
      'coaching_delivered',
    );
    const attempt = openedAttempt(
      { stageType: 'qa_lead_verification', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'critical' },
      evaluation,
    );
    expect(attempt.effectiveSeveritySnapshot).toBe('critical');
    expect(attempt.allowanceBusinessHours).toBe(9);
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(attempt.dueSoonAtIso).toBe('2026-10-05T18:30:00.000Z');
  });

  // @spec SLA-ALLOW-011
  it.each([
    ['qas_submission', QAS_OWNER, 'first_save', null],
    ['qas_rework', QAS_OWNER, 'transition', null],
    ['ops_coaching', OPS_OWNER, 'transition', null],
    ['ops_coaching', OPS_OWNER, 'transition', 'critical'],
  ])('sets effectiveSeveritySnapshot to null on %s (severity argument %s) and uses the 9-hour stage allowance', (stageType, owner, startBasis, effectiveSeverity) => {
    const attempt = openedAttempt({ stageType, owner, startBasis, effectiveSeverity });
    expect(attempt.effectiveSeveritySnapshot).toBeNull();
    expect(attempt.allowanceBusinessHours).toBe(9);
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
  });

  // @spec SLA-ALLOW-012, SLA-ATTEMPT-009
  it('takes the Due Soon fraction from the alert policy: 0.25 puts Due Soon 6.75 h after the start', () => {
    const slaConfig = configWith({ alertPolicy: { dueSoonRemainingFraction: 0.25 } });
    const attempt = openedAttempt({ slaConfig });
    expect(attempt.dueSoonAtIso).toBe('2026-10-05T20:45:00.000Z');
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    expect(attempt.alertPolicySnapshot).toEqual({ dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: null });
  });

  // @spec SLA-ALLOW-012, SLA-ALLOW-016
  it('puts Due Soon at the start when the fraction is 1', () => {
    const slaConfig = configWith({ alertPolicy: { dueSoonRemainingFraction: 1 } });
    expect(openedAttempt({ slaConfig }).dueSoonAtIso).toBe(MON_10_EDT);
  });
});

describe('openAttempt: calendar and configuration snapshots', () => {
  // @spec SLA-ATTEMPT-007, SLA-CAL-002
  it('freezes calendarSnapshot as exactly the seven calendar fields', () => {
    const attempt = openedAttempt();
    expect(Object.keys(attempt.calendarSnapshot).sort()).toEqual(
      ['businessEndLocal', 'businessStartLocal', 'calendarId', 'holidays', 'revision', 'timezone', 'workingDays'],
    );
    const { holidays, ...rest } = attempt.calendarSnapshot;
    expect(rest).toEqual({
      calendarId: FIXTURE_CALENDAR.id,
      revision: 1,
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
      workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    });
    expect(Array.isArray(holidays)).toBe(true);
  });

  // @spec SLA-ATTEMPT-008
  it('keeps only the holidays dated from the start date to 366 days after it', () => {
    const { holidays } = openedAttempt().calendarSnapshot;
    const dates = holidays.map((h) => h.holidayDate);
    expect([...dates].sort()).toEqual([...HOLIDAY_DATES_FROM_2026_10_05]);
    expect(dates).toContain('2027-09-06');
    expect(dates).not.toContain('2026-09-07');
    expect(dates).not.toContain('2027-10-11');
    for (const entry of holidays) {
      expect(entry).toEqual(FIXTURE_CALENDAR.holidays.find((h) => h.holidayDate === entry.holidayDate));
    }
  });

  // SLA design, attempt table: the window runs through the date 366 days after the start date, both dates included.
  // @spec SLA-ATTEMPT-008
  it('includes a holiday dated exactly 366 days after the start date and leaves out the next day and the day before the start', () => {
    // Start date 2026-10-05; 366 days later is 2027-10-06.
    const edges = [
      { holidayDate: '2026-10-04', label: 'Test Day Before' },
      { holidayDate: '2027-10-06', label: 'Test Last Day' },
      { holidayDate: '2027-10-07', label: 'Test Day After' },
    ];
    const calendar = { ...FIXTURE_CALENDAR, holidays: [...FIXTURE_CALENDAR.holidays, ...edges] };
    const dates = openedAttempt({ calendar }).calendarSnapshot.holidays.map((h) => h.holidayDate);
    expect(dates).toContain('2027-10-06');
    expect(dates).not.toContain('2027-10-07');
    expect(dates).not.toContain('2026-10-04');
  });

  // @spec SLA-ATTEMPT-008
  it('includes a holiday dated on the start date itself and does not count it as a business day', () => {
    // Monday 2026-10-12 10:00 EDT, Columbus Day.
    const attempt = openedAttempt({ atIso: '2026-10-12T14:00:00.000Z' });
    expect(attempt.calendarSnapshot.holidays.map((h) => h.holidayDate)).toContain('2026-10-12');
    // The clock starts Tuesday 09:00 EDT; 9 business hours end Tuesday 18:00 EDT.
    expect(attempt.deadlineIso).toBe('2026-10-13T22:00:00.000Z');
  });

  // @spec SLA-ATTEMPT-008
  it('takes the start date in the calendar timezone, not in UTC', () => {
    // Monday 2026-10-12 21:00 EDT, whose UTC date is 2026-10-13.
    const attempt = openedAttempt({ atIso: '2026-10-13T01:00:00.000Z' });
    expect(attempt.calendarSnapshot.holidays.map((h) => h.holidayDate)).toContain('2026-10-12');
  });

  // @spec SLA-ATTEMPT-009
  it('freezes slaConfigRevisionSnapshot and alertPolicySnapshot from the configuration given', () => {
    const slaConfig = { ...configWith({ alertPolicy: { followUpAfterOverdueBusinessHours: 4.5 } }), revision: 4 };
    const attempt = openedAttempt({ slaConfig });
    expect(attempt.slaConfigRevisionSnapshot).toBe(4);
    expect(attempt.alertPolicySnapshot).toEqual({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 4.5 });
    // Tuesday 10:00 EDT plus 4.5 business hours.
    expect(attempt.followUpAtIso).toBe('2026-10-06T18:30:00.000Z');
  });
});

describe('openAttempt: the first ownership entry', () => {
  // @spec SLA-OWNER-001, SLA-OWNER-002, SLA-OWNER-035
  it('opens a user-owned qas_submission with one entry naming the QAS from the directory', () => {
    const attempt = openedAttempt();
    expect(attempt.ownershipHistory).toHaveLength(1);
    const [entry] = attempt.ownershipHistory;
    expect(Object.keys(entry).sort()).toEqual([...OWNERSHIP_ENTRY_KEYS].sort());
    expect(entry).not.toHaveProperty('missingOwnerSinceIso');
    expect(entry).toMatchObject({
      id: IDS.ownershipEntryId,
      ownerKind: 'user',
      ownerUserId: QAS.id,
      ownerNameSnapshot: 'Avery Stone',
      assignedAtIso: MON_10_EDT,
      releasedAtIso: null,
      alreadyDueSoonAtAssignment: false,
      alreadyOverdueAtAssignment: false,
    });
  });

  // @spec SLA-OWNER-002, SLA-OWNER-035
  it('opens an ops_coaching attempt owned by the named Operational Personnel user', () => {
    const [entry] = openedAttempt({ stageType: 'ops_coaching', owner: OPS_OWNER, startBasis: 'transition' }).ownershipHistory;
    expect(entry).toMatchObject({
      id: IDS.ownershipEntryId,
      ownerKind: 'user',
      ownerUserId: OPS.id,
      ownerNameSnapshot: 'Jordan Lee',
      assignedAtIso: MON_10_EDT,
      releasedAtIso: null,
      alreadyDueSoonAtAssignment: false,
      alreadyOverdueAtAssignment: false,
    });
  });

  // @spec SLA-OWNER-001, SLA-OWNER-003, SLA-OWNER-035
  it('opens a qa_lead_review owned by the qa_lead pool: ownerUserId null, ownerRole and ownerNameSnapshot the role key', () => {
    const attempt = qaLeadReview('high');
    expect(attempt.ownershipHistory).toHaveLength(1);
    const [entry] = attempt.ownershipHistory;
    expect(Object.keys(entry).sort()).toEqual([...OWNERSHIP_ENTRY_KEYS].sort());
    expect(entry).not.toHaveProperty('missingOwnerSinceIso');
    expect(entry).toMatchObject({
      id: IDS.ownershipEntryId,
      ownerKind: 'role_pool',
      ownerUserId: null,
      ownerRole: 'qa_lead',
      ownerNameSnapshot: 'qa_lead',
      assignedAtIso: MON_10_EDT,
      releasedAtIso: null,
      alreadyDueSoonAtAssignment: false,
      alreadyOverdueAtAssignment: false,
    });
  });
});

describe('openAttempt: IDs and time come from the caller', () => {
  // @spec SLA-HOURS-015
  it('uses the attempt and ownership entry IDs it is given and draws no random numbers', () => {
    const random = vi.spyOn(Math, 'random');
    const ids = { attemptId: `ATT-${testUlid(102)}`, ownershipEntryId: `OWN-${testUlid(202)}` };
    const attempt = openedAttempt({ ids });
    expect(attempt.id).toBe(ids.attemptId);
    expect(attempt.chainRootAttemptId).toBe(ids.attemptId);
    expect(attempt.ownershipHistory[0].id).toBe(ids.ownershipEntryId);
    expect(random).not.toHaveBeenCalled();
  });

  // @spec SLA-HOURS-015, SLA-HOURS-009
  it('gives deep-equal results for the same inputs under two different system clocks', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2001-01-01T00:00:00.000Z'));
    const early = open({ stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'critical' });
    vi.setSystemTime(new Date('2031-06-01T12:00:00.000Z'));
    const late = open({ stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'critical' });
    vi.useRealTimers();

    expect(late).toEqual(early);
    const attempt = attemptIn(early);
    expect(attempt.startedAtIso).toBe(MON_10_EDT);
    expect(attempt.ownershipHistory[0].assignedAtIso).toBe(MON_10_EDT);
    expect(attempt.deadlineIso).toBe('2026-10-05T16:00:00.000Z');
  });
});

describe('openAttempt: unusable timing', () => {
  // @spec SLA-ATTEMPT-018
  it.each([
    ['null', null],
    ['an empty string', ''],
    ['an instant before 2000-01-01', '1999-12-31T23:00:00.000Z'],
  ])('throws for atIso %s and leaves the input evaluation unchanged', (_label, atIso) => {
    const input = evaluationWith([priorAttempt({ n: 301, stageType: 'qas_submission' })], 'submitted');
    const before = structuredClone(input);
    let caught = null;
    try {
      open({ stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'high', atIso }, input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(input).toEqual(before);
    expect(input.slaAttempts).toHaveLength(1);
  });
});

describe('openAttemptOf', () => {
  // @spec SLA-ATTEMPT-021
  it('returns null for an evaluation with no attempts', () => {
    expect(openAttemptOf(evaluationWith([]))).toBeNull();
  });

  // @spec SLA-ATTEMPT-021
  it('returns null when every attempt is closed', () => {
    const evaluation = evaluationWith(
      [priorAttempt({ n: 301, stageType: 'qas_submission' }), priorAttempt({ n: 302, stageType: 'qa_lead_review', closureReason: 'closed_not_escalated' })],
      'closed',
    );
    expect(openAttemptOf(evaluation)).toBeNull();
  });

  // @spec SLA-ATTEMPT-021
  it('returns the one attempt whose closedAtIso is null', () => {
    const result = open(
      { stageType: 'qa_lead_review', owner: QA_LEAD_POOL, startBasis: 'transition', effectiveSeverity: 'medium' },
      evaluationWith([priorAttempt({ n: 301, stageType: 'qas_submission' })], 'submitted'),
    );
    const current = openAttemptOf(result);
    expect(current).not.toBeNull();
    expect(current.id).toBe(IDS.attemptId);
    expect(current.closedAtIso).toBeNull();
    expect(current).toEqual(attemptIn(result));
  });
});
