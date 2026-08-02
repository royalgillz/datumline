// IAM visibility fixtures for server unit tests of server/iam/actor.js and
// server/iam/visibility.js (sub-slice 2b, identity-access design: Visibility
// and Program Scope, Actors without a session).
//
// Fictional users and plain records shaped as their owners' designs define
// them: evaluations (evaluation-workflow design, The Evaluation Record and
// Visibility), Care Navigators, snippets, programs, rubrics and flags
// (master-data design, Data Model), recurrence cases and policies (recurrence
// design), SLA governance records and missing-owner episodes (SLA design),
// notifications (recipientUserId) and audit events (data-platform design,
// Audit Event Store). Only the fields visibility reads are filled beyond the
// record envelope.
//
// buildVisibilityRepo(entries) opens a real repository (memory store, empty
// registry, manual clock) over the given records, so canSee receives a store
// view with the repository's own get and list semantics, and scopeFilter's
// query object is applied by the repository's own repo.list.
//
// Test data only: every name below is fictional and no record holds PHI.

import { createManualClock } from '../../../server/clock.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore, emptyDocument } from '../../../server/repo/memory-store.js';
import { createRepository } from '../../../server/repo/repository.js';
import { nextTestId, TEST_PROGRAM_CODE, TEST_STORE_EPOCH, TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

/** The program every default fixture record and most fixture users belong to. */
export const PROGRAM = TEST_PROGRAM_CODE;
/** A second active program outside most fixture users' scope. */
export const OTHER_PROGRAM = 'OTHER';
/** An inactive program (its program record has status inactive). */
export const INACTIVE_PROGRAM = 'ARCHIVE';

const IAM_USERS_MS = Date.parse('2026-02-01T00:00:00.000Z');

function fixtureUser(n, key, name, role, programCodes, status = 'active') {
  return Object.freeze({
    key,
    id: `USR-${testUlid(100 + n, IAM_USERS_MS)}`,
    name,
    role,
    programCodes: Object.freeze([...programCodes]),
    status,
  });
}

/**
 * Fixture users. The six role users of record-builders' TEST_USER are reused;
 * the others cover authorship, reassignment, other programs, no programs,
 * several programs and an inactive program.
 */
export const USERS = Object.freeze({
  admin: TEST_USER.admin,
  qasAssigned: TEST_USER.qas,
  qasAuthor: fixtureUser(1, 'qasAuthor', 'Test Authoring QAS', 'qas', [PROGRAM]),
  qasOther: fixtureUser(2, 'qasOther', 'Test Other QAS', 'qas', [PROGRAM]),
  qaLead: TEST_USER.qaLead,
  opsAssigned: TEST_USER.opsPersonnel,
  opsOther: fixtureUser(3, 'opsOther', 'Test Second Ops Personnel', 'ops_personnel', [PROGRAM]),
  opsLead: TEST_USER.opsLead,
  director: TEST_USER.director,
  directorOther: fixtureUser(4, 'directorOther', 'Test Second Program Director', 'program_director', [PROGRAM]),
  qasOutside: TEST_USER.outsider,
  opsOutside: fixtureUser(5, 'opsOutside', 'Test Outside Ops Personnel', 'ops_personnel', [OTHER_PROGRAM]),
  qaLeadNoPrograms: fixtureUser(6, 'qaLeadNoPrograms', 'Test Unassigned QA Lead', 'qa_lead', []),
  qaLeadBoth: fixtureUser(7, 'qaLeadBoth', 'Test Two-Program QA Lead', 'qa_lead', [PROGRAM, OTHER_PROGRAM]),
  qaLeadArchive: fixtureUser(8, 'qaLeadArchive', 'Test Archive QA Lead', 'qa_lead', [INACTIVE_PROGRAM]),
  inactiveQas: TEST_USER.inactive,
});

/** One user per role key, each in PROGRAM (the Administrator has no programs). */
export const ROLE_USERS = Object.freeze({
  qas: USERS.qasAssigned,
  qa_lead: USERS.qaLead,
  ops_personnel: USERS.opsAssigned,
  ops_lead: USERS.opsLead,
  program_director: USERS.director,
  administrator: USERS.admin,
});

/** The five program-scoped role users, keyed by role. */
export const SCOPED_ROLE_USERS = Object.freeze({
  qas: USERS.qasAssigned,
  qa_lead: USERS.qaLead,
  ops_personnel: USERS.opsAssigned,
  ops_lead: USERS.opsLead,
  program_director: USERS.director,
});

/** Every collection the fixtures use, created empty in each fixture store. */
export const VISIBILITY_COLLECTIONS = Object.freeze([
  'evaluations',
  'users',
  'careNavigators',
  'programs',
  'rubrics',
  'flags',
  'snippets',
  'programSlaConfigs',
  'programCalendars',
  'breachCategories',
  'slaConfigurationRequests',
  'breachCategoryChangeSets',
  'slaConfigurationHistory',
  'slaOwnerEpisodes',
  'recurrenceCases',
  'recurrencePolicies',
  'notifications',
  'reportDefinitions',
]);

function envelope(fields, { softDelete = false, byUserId = null } = {}) {
  return {
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: byUserId,
    updatedAtIso: START_ISO,
    updatedByUserId: byUserId,
    ...(softDelete ? { deleted: null } : {}),
    ...fields,
  };
}

/** A soft-delete marker as DATA's record envelope defines it. */
export function deletedMarker(byUserId = USERS.admin.id) {
  return { atIso: START_ISO, byUserId, reason: 'Removed in a visibility test.' };
}

// ---------------------------------------------------------------------------
// Evaluations

let evaluationNumber = 1000;

/** The next unused `EV-<n>` fixture ID. */
export function nextEvaluationId() {
  evaluationNumber += 1;
  return `EV-${evaluationNumber}`;
}

/** An evaluation content version (versions[] element) naming a Care Navigator. */
export function buildVersion({ versionNumber = 1, careNavigatorId = null, programCode = PROGRAM, byUserId = USERS.qasAuthor.id } = {}) {
  return {
    id: nextTestId('VER'),
    versionNumber,
    reasonKey: versionNumber === 1 ? 'submitted' : 'resubmitted',
    createdAtIso: START_ISO,
    createdByUserId: byUserId,
    createdByRole: 'qas',
    programCode,
    content: { careNavigatorId, encounterLocal: '2026-10-01T09:30', timezone: 'America/New_York', results: {}, flags: {}, overallComment: '' },
    score: 90,
    scoreClassification: 'meets_standard',
    effectiveSeverity: null,
    configSnapshot: null,
    snippetUses: [],
  };
}

/** A coaching response submitted by `userId` (evaluation-workflow design, Coaching response). */
export function buildCoachingResponse(userId, { attemptNumber = 1 } = {}) {
  return {
    id: nextTestId('HIS'),
    attemptNumber,
    status: 'submitted',
    notes: 'Reviewed the call opening with the Care Navigator.',
    correctiveAction: 'Practice the greeting script.',
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-02',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: '' },
    savedAtIso: null,
    submittedAtIso: START_ISO,
    submittedByUserId: userId,
  };
}

/** A closure record of the given kind. */
export function buildClosure(kind) {
  return { id: nextTestId('HIS'), kind, atIso: START_ISO, byUserId: USERS.qaLead.id, comment: null };
}

/**
 * An evaluation record. Defaults: a live draft in PROGRAM authored by
 * qasAuthor and assigned to qasAssigned, with no Operations assignment.
 * @param {object} [overrides]
 */
export function buildEvaluation(overrides = {}) {
  const careNavigatorId = overrides.careNavigatorId ?? null;
  const rest = { ...overrides };
  delete rest.careNavigatorId;
  return envelope(
    {
      id: nextEvaluationId(),
      programCode: PROGRAM,
      programNameSnapshot: 'Haven',
      qasUserId: USERS.qasAuthor.id,
      qasNameSnapshot: USERS.qasAuthor.name,
      assignedQasUserId: USERS.qasAssigned.id,
      assignedOpsUserId: null,
      assignedOpsNameSnapshot: null,
      opsAssigneeUserIds: [],
      status: 'draft',
      currentVersionNumber: 0,
      submittedAtIso: null,
      closedAtIso: null,
      content: { careNavigatorId, encounterLocal: '2026-10-01T09:30', timezone: 'America/New_York', results: {}, flags: {}, overallComment: '' },
      versions: [],
      reviewDecisions: [],
      reworkHistory: [],
      coachingResponse: null,
      coachingHistory: [],
      closure: null,
      administrativeReopenings: [],
      encounterCorrectionHistory: [],
      careNavigatorCorrectionHistory: [],
      duplicateAcknowledgements: [],
      slaAttempts: [],
      ...rest,
    },
    { softDelete: true, byUserId: USERS.qasAuthor.id },
  );
}

function submittedShape(careNavigatorId, programCode) {
  return {
    currentVersionNumber: 1,
    submittedAtIso: START_ISO,
    versions: [buildVersion({ careNavigatorId, programCode })],
  };
}

/** A live, never-submitted draft. */
export function evalDraft(overrides = {}) {
  return buildEvaluation({ status: 'draft', ...overrides });
}

/** A soft-deleted, never-submitted draft. */
export function evalDeletedDraft(overrides = {}) {
  return buildEvaluation({ status: 'draft', deleted: deletedMarker(USERS.qasAssigned.id), ...overrides });
}

/** A `returned` evaluation (one version; working copy with the assigned QAS). */
export function evalReturned(overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({ status: 'returned', ...submittedShape(cn, overrides.programCode ?? PROGRAM), ...overrides });
}

/** A `submitted` evaluation awaiting QA Lead review. */
export function evalSubmitted(overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({ status: 'submitted', ...submittedShape(cn, overrides.programCode ?? PROGRAM), ...overrides });
}

/** An `assigned_ops` evaluation currently assigned to `opsUserId`. */
export function evalAssignedOps(opsUserId, overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({
    status: 'assigned_ops',
    ...submittedShape(cn, overrides.programCode ?? PROGRAM),
    assignedOpsUserId: opsUserId,
    opsAssigneeUserIds: [opsUserId],
    coachingResponse: null,
    ...overrides,
  });
}

/** A `coaching_delivered` evaluation whose coaching `opsUserId` submitted. */
export function evalCoachingDelivered(opsUserId, overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({
    status: 'coaching_delivered',
    ...submittedShape(cn, overrides.programCode ?? PROGRAM),
    assignedOpsUserId: opsUserId,
    opsAssigneeUserIds: [opsUserId],
    coachingResponse: buildCoachingResponse(opsUserId),
    ...overrides,
  });
}

/** A `closed` evaluation with `closure.kind` `not_escalated`. */
export function evalClosedNotEscalated(overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({
    status: 'closed',
    ...submittedShape(cn, overrides.programCode ?? PROGRAM),
    closedAtIso: START_ISO,
    closure: buildClosure('not_escalated'),
    ...overrides,
  });
}

/** A `closed` evaluation whose accepted coaching response `opsUserId` submitted. */
export function evalClosedCoachingAccepted(opsUserId, overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  return buildEvaluation({
    status: 'closed',
    ...submittedShape(cn, overrides.programCode ?? PROGRAM),
    assignedOpsUserId: null,
    opsAssigneeUserIds: [opsUserId],
    coachingResponse: buildCoachingResponse(opsUserId),
    closedAtIso: START_ISO,
    closure: buildClosure('coaching_accepted'),
    ...overrides,
  });
}

/**
 * An evaluation an Administrator reopened from `closed` (coaching accepted
 * from `opsUserId`) to QA Lead Review: the accepted response moved into
 * coachingHistory[], closure cleared, assignment cleared.
 */
export function evalReopenedFromAccepted(opsUserId, overrides = {}) {
  const cn = overrides.careNavigatorId ?? null;
  const priorClosure = buildClosure('coaching_accepted');
  return buildEvaluation({
    status: 'submitted',
    currentVersionNumber: 2,
    submittedAtIso: START_ISO,
    versions: [buildVersion({ careNavigatorId: cn }), buildVersion({ versionNumber: 2, careNavigatorId: cn, byUserId: USERS.admin.id })],
    assignedOpsUserId: null,
    opsAssigneeUserIds: [opsUserId],
    coachingResponse: null,
    coachingHistory: [
      {
        ...buildCoachingResponse(opsUserId),
        endedKind: 'administrative_reopening',
        endedReason: 'Reopened to correct the review decision.',
        endedByUserId: USERS.admin.id,
        endedAtIso: START_ISO,
      },
    ],
    closure: null,
    administrativeReopenings: [
      {
        id: nextTestId('HIS'),
        sequence: 1,
        reason: 'Reopened to correct the review decision.',
        destination: 'qa_lead_review',
        actorUserId: USERS.admin.id,
        reopenedAtIso: START_ISO,
        priorStatus: 'closed',
        priorClosure,
        withdrawnAttemptId: null,
        openedAttemptId: null,
        createdVersionNumber: 2,
        withdrawnOpsUserId: null,
      },
    ],
    ...overrides,
  });
}

/** A careNavigatorCorrectionHistory[] entry from one Care Navigator to another. */
export function buildCareNavigatorCorrection(fromCareNavigatorId, toCareNavigatorId) {
  return {
    id: nextTestId('HIS'),
    fromCareNavigatorId,
    fromNameSnapshot: 'Earlier Name',
    toCareNavigatorId,
    toNameSnapshot: 'Later Name',
    reason: 'The call was handled by a different Care Navigator.',
    actorUserId: USERS.qaLead.id,
    actorRole: 'qa_lead',
    workflowContext: 'correction',
    atIso: START_ISO,
    relatedVersionNumber: 2,
  };
}

// ---------------------------------------------------------------------------
// Master data (MDATA)

/** A Care Navigator record. */
export function buildCareNavigator(overrides = {}) {
  return envelope(
    { id: nextTestId('CN'), name: 'Test Care Navigator', employeeId: null, programCodes: [PROGRAM], status: 'active', ...overrides },
    { softDelete: true, byUserId: USERS.admin.id },
  );
}

/** A program record (`id` is the program code). */
export function buildProgram(code, overrides = {}) {
  return envelope(
    {
      id: code,
      name: `Program ${code}`,
      description: '',
      rubrics: [],
      classificationBands: [],
      encounterTypes: [],
      returnReasons: [],
      status: 'active',
      revision: 1,
      ...overrides,
    },
    { byUserId: USERS.admin.id },
  );
}

/** A rubric library entry. */
export function buildRubric(overrides = {}) {
  return envelope({ id: nextTestId('RUB'), code: 'L1', name: 'Greeting', status: 'active', revision: 1, ...overrides }, { softDelete: true, byUserId: USERS.admin.id });
}

/** A flag definition. */
export function buildFlag(overrides = {}) {
  return envelope(
    {
      id: nextTestId('FLG'),
      code: 'RF-1',
      kind: 'red_flag',
      name: 'Test Flag',
      description: 'A fictional flag for tests.',
      severity: 'high',
      relatedRubricCode: null,
      programCodes: [PROGRAM],
      status: 'active',
      revision: 1,
      ...overrides,
    },
    { softDelete: true, byUserId: USERS.admin.id },
  );
}

/** A snippet. */
export function buildSnippet(overrides = {}) {
  return envelope(
    {
      id: nextTestId('SNP'),
      programCode: PROGRAM,
      fieldKind: 'rubric_comment',
      title: 'Warm greeting',
      body: 'The greeting was warm and clear.',
      rubricCode: null,
      ratingBand: null,
      flagCode: null,
      status: 'active',
      ...overrides,
    },
    { softDelete: true, byUserId: USERS.admin.id },
  );
}

/** The settings singleton. */
export function buildSettings() {
  return envelope({ id: 'settings', organization: { name: 'CARE NETWORK' } });
}

// ---------------------------------------------------------------------------
// SLA

/** A program business calendar. */
export function buildProgramCalendar(overrides = {}) {
  return envelope({ id: nextTestId('CAL'), programCode: PROGRAM, timezone: 'America/New_York', revision: 1, ...overrides });
}

/** A program SLA configuration. */
export function buildProgramSlaConfig(overrides = {}) {
  return envelope({ id: nextTestId('SLC'), programCode: PROGRAM, revision: 1, ...overrides });
}

/** A breach category. */
export function buildBreachCategory(overrides = {}) {
  return envelope({ id: nextTestId('BRC'), programCode: PROGRAM, label: 'Staffing', active: true, order: 1, kind: 'standard', ...overrides });
}

/** An SLA configuration request. */
export function buildSlaRequest(overrides = {}) {
  return envelope({ id: nextTestId('SCR'), programCode: PROGRAM, subject: 'calendar', status: 'pending', direct: false, requestedByUserId: USERS.director.id, ...overrides });
}

/** A breach category change set (status `draft` is a Program Director's staged edits). */
export function buildChangeSet(overrides = {}) {
  return envelope({
    id: nextTestId('BCS'),
    programCode: PROGRAM,
    status: 'pending',
    direct: false,
    baseCategoriesRevision: 1,
    operations: [],
    requestedByUserId: USERS.director.id,
    ...overrides,
  });
}

/** An SLA configuration history entry. */
export function buildSlaHistory(overrides = {}) {
  return envelope({ id: nextTestId('SCH'), programCode: PROGRAM, subject: 'calendar', activatedAtIso: START_ISO, ...overrides });
}

/** A missing-owner episode (server-internal). */
export function buildOwnerEpisode(overrides = {}) {
  return envelope({
    id: nextTestId('SOE'),
    programCode: PROGRAM,
    evaluationId: 'EV-1001',
    attemptId: nextTestId('ATT'),
    chainRootAttemptId: null,
    ownershipEntryId: nextTestId('OWN'),
    missingOwnerSinceIso: START_ISO,
    endedAtIso: null,
    endReason: null,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Recurrence (RECUR)

/** A routing entry of a recurrence case. */
export function buildRouting() {
  return {
    id: nextTestId('RCE'),
    routedAtIso: START_ISO,
    routedByUserId: USERS.qaLead.id,
    toRoles: ['ops_lead', 'program_director'],
    tierKey: 'formal_retraining',
    note: null,
    episode: 1,
  };
}

/** A recurrence case (not routed unless `routings` is given). */
export function buildRecurrenceCase(overrides = {}) {
  const careNavigatorId = overrides.careNavigatorId ?? nextTestId('CN');
  const programCode = overrides.programCode ?? PROGRAM;
  return envelope({
    id: nextTestId('RC'),
    identityKey: `${programCode}|${careNavigatorId}|RF-1`,
    programCode,
    careNavigatorId,
    flagCode: 'RF-1',
    occurrences: [],
    count: 2,
    computedActionKey: 'targeted_coaching',
    requiredActionKey: 'targeted_coaching',
    status: 'open',
    episode: 1,
    statusHistory: [],
    actionLog: [],
    routings: [],
    resolutions: [],
    adjustments: [],
    tierChanges: [],
    ...overrides,
  });
}

/** A recurrence policy (`programCode` null is the organization default). */
export function buildRecurrencePolicy(overrides = {}) {
  return envelope({ id: nextTestId('RCP'), programCode: null, revisions: [], ...overrides });
}

// ---------------------------------------------------------------------------
// Notifications and audit events

/** A notification addressed to `recipientUserId`. */
export function buildNotification(recipientUserId, overrides = {}) {
  return envelope({
    id: nextTestId('NOTIF'),
    recipientUserId,
    type: 'evaluation_returned',
    programCode: PROGRAM,
    entity: { entityType: 'evaluation', entityId: 'EV-1001' },
    readAtIso: null,
    ...overrides,
  });
}

/** An audit event about one entity. */
export function buildAudit({ action, entityType, entityId, programCode = PROGRAM, actorUserId = USERS.qaLead.id }) {
  return {
    id: nextTestId('AUD'),
    atIso: START_ISO,
    actorUserId,
    actorRole: null,
    actorNameSnapshot: 'Test Actor',
    source: 'user',
    jobName: null,
    requestId: null,
    action,
    entityType,
    entityId,
    programCode,
    reason: null,
    details: {},
  };
}

// ---------------------------------------------------------------------------
// Store view

/**
 * Opens a repository over the given records (memory store, empty registry,
 * manual clock at START_ISO). The repository offers get(collection, id) and
 * list(collection, query) over the committed snapshot.
 * @param {Array<{ collection: string, record: object }>} entries
 */
export async function buildVisibilityRepo(entries) {
  const document = structuredClone(emptyDocument({ storeEpoch: TEST_STORE_EPOCH, nowIso: START_ISO, collections: VISIBILITY_COLLECTIONS }));
  for (const { collection, record } of entries) {
    if (collection === 'settings') {
      document.settings = [structuredClone(record)];
      continue;
    }
    (document[collection] ??= []).push(structuredClone(record));
  }
  return createRepository({ store: createMemoryStore(document), registry: createRegistry(), clock: createManualClock(START_ISO) });
}

/** Wraps records of one collection as repository entries. */
export function entriesOf(collection, records) {
  return records.map((record) => ({ collection, record }));
}

// ---------------------------------------------------------------------------
// The 40-record mixed list

/**
 * Forty records across the collections visibility covers, with the
 * cross-references the Care Navigator and audit rules read. Returns the
 * entries plus the named records for targeted assertions.
 */
export function buildMixedRecords() {
  const cnHaven = buildCareNavigator({ name: 'Avery Haven', programCodes: [PROGRAM] });
  const cnMoved = buildCareNavigator({ name: 'Blake Moved', programCodes: [OTHER_PROGRAM] });
  const cnOther = buildCareNavigator({ name: 'Casey Other', programCodes: [OTHER_PROGRAM] });
  const cnDeleted = buildCareNavigator({ name: 'Drew Deleted', programCodes: [PROGRAM], deleted: deletedMarker() });
  const cnInVersion = buildCareNavigator({ name: 'Emery Versioned', programCodes: [PROGRAM] });
  const cnCorrected = buildCareNavigator({ name: 'Finley Corrected', programCodes: [OTHER_PROGRAM] });

  const evaluations = {
    draftReassigned: evalDraft(),
    deletedDraft: evalDeletedDraft(),
    draftOwn: evalDraft({ qasUserId: USERS.qasAuthor.id, assignedQasUserId: USERS.qasAuthor.id }),
    returned: evalReturned({ careNavigatorId: cnHaven.id }),
    submittedMovedCn: evalSubmitted({ careNavigatorId: cnMoved.id }),
    assignedOps: evalAssignedOps(USERS.opsAssigned.id, {
      careNavigatorId: cnHaven.id,
      careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(cnCorrected.id, cnHaven.id)],
    }),
    deliveredReassigned: evalCoachingDelivered(USERS.opsOther.id, { opsAssigneeUserIds: [USERS.opsAssigned.id, USERS.opsOther.id] }),
    acceptedFromOpsAssigned: evalClosedCoachingAccepted(USERS.opsAssigned.id),
    acceptedFromOpsOther: evalClosedCoachingAccepted(USERS.opsOther.id, {
      opsAssigneeUserIds: [USERS.opsAssigned.id, USERS.opsOther.id],
      versions: [buildVersion({ careNavigatorId: cnInVersion.id })],
    }),
    closedNotEscalated: evalClosedNotEscalated(),
    reopenedFromAccepted: evalReopenedFromAccepted(USERS.opsAssigned.id),
    submittedOther: evalSubmitted({
      programCode: OTHER_PROGRAM,
      qasUserId: USERS.qasOutside.id,
      assignedQasUserId: USERS.qasOutside.id,
      careNavigatorId: cnOther.id,
    }),
    acceptedOtherProgram: evalClosedCoachingAccepted(USERS.opsAssigned.id, { programCode: OTHER_PROGRAM }),
    submittedInactiveProgram: evalSubmitted({ programCode: INACTIVE_PROGRAM }),
  };

  const careNavigators = { cnHaven, cnMoved, cnOther, cnDeleted, cnInVersion, cnCorrected };
  const snippets = {
    snHaven: buildSnippet(),
    snOther: buildSnippet({ programCode: OTHER_PROGRAM, title: 'Other greeting' }),
    snDeleted: buildSnippet({ title: 'Retired greeting', deleted: deletedMarker() }),
  };
  const notifications = {
    toQaLead: buildNotification(USERS.qaLead.id),
    toOpsAssigned: buildNotification(USERS.opsAssigned.id, { type: 'assigned_to_operations' }),
  };
  const recurrenceCases = {
    caseOpen: buildRecurrenceCase({ careNavigatorId: cnHaven.id }),
    caseRouted: buildRecurrenceCase({ careNavigatorId: cnHaven.id, status: 'routed', routings: [buildRouting()] }),
    caseOther: buildRecurrenceCase({ programCode: OTHER_PROGRAM, careNavigatorId: cnOther.id, status: 'routed', routings: [buildRouting()] }),
  };
  const recurrencePolicies = {
    policyDefault: buildRecurrencePolicy({ programCode: null }),
    policyHaven: buildRecurrencePolicy({ programCode: PROGRAM }),
    policyOther: buildRecurrencePolicy({ programCode: OTHER_PROGRAM }),
  };
  const sla = {
    requestHaven: buildSlaRequest(),
    changeSetDraft: buildChangeSet({ status: 'draft', requestedByUserId: USERS.director.id }),
    changeSetOther: buildChangeSet({ programCode: OTHER_PROGRAM }),
    historyHaven: buildSlaHistory(),
  };
  const ownerEpisode = buildOwnerEpisode({ evaluationId: evaluations.submittedMovedCn.id });
  const programHaven = buildProgram(PROGRAM, { name: 'Haven' });
  const flagOther = buildFlag({ code: 'RF-OTHER', programCodes: [OTHER_PROGRAM] });
  const auditSubmitted = buildAudit({ action: 'evaluation.submitted', entityType: 'evaluation', entityId: evaluations.submittedMovedCn.id });
  const auditUser = buildAudit({ action: 'user.updated', entityType: 'user', entityId: USERS.qasAssigned.id, programCode: null, actorUserId: USERS.admin.id });

  const entries = [
    ...entriesOf('evaluations', Object.values(evaluations)),
    ...entriesOf('careNavigators', Object.values(careNavigators)),
    ...entriesOf('snippets', Object.values(snippets)),
    ...entriesOf('notifications', Object.values(notifications)),
    ...entriesOf('recurrenceCases', Object.values(recurrenceCases)),
    ...entriesOf('recurrencePolicies', Object.values(recurrencePolicies)),
    { collection: 'slaConfigurationRequests', record: sla.requestHaven },
    { collection: 'breachCategoryChangeSets', record: sla.changeSetDraft },
    { collection: 'breachCategoryChangeSets', record: sla.changeSetOther },
    { collection: 'slaConfigurationHistory', record: sla.historyHaven },
    { collection: 'slaOwnerEpisodes', record: ownerEpisode },
    { collection: 'programs', record: programHaven },
    { collection: 'flags', record: flagOther },
    { collection: 'auditEvents', record: auditSubmitted },
    { collection: 'auditEvents', record: auditUser },
  ];

  return {
    entries,
    evaluations,
    careNavigators,
    snippets,
    notifications,
    recurrenceCases,
    recurrencePolicies,
    sla,
    ownerEpisode,
    programHaven,
    flagOther,
    auditSubmitted,
    auditUser,
  };
}
