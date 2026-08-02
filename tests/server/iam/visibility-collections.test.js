// @vitest-environment node
//
// canSee for every collection other than `evaluations` (sub-slice 2b,
// identity-access design: Visibility by collection; master-data design:
// Reads and Visibility, Care Navigator visibility; recurrence design:
// Visibility and Access; SLA design: Read Access).
//
// One row of the design's visibility table per describe block, each with a
// positive and a negative case per role. Care Navigator visibility reads
// evaluations and recurrence cases (named on a record in program scope; for
// Operational Personnel, named on an evaluation whose opsAssigneeUserIds
// contains them, counting the assigned-reader view, versions and Care
// Navigator correction history). Audit-event visibility reads the event's
// entity. slaOwnerEpisodes is visible to nobody, and the `system` link target
// only to an Administrator.
//
// Module contracts this file relies on, each read in one place:
//   - canSee(actor, collection, record, view): the optional fourth argument
//     is a store view offering get(collection, id) and list(collection,
//     query) (the repository or a transaction), which the Care Navigator and
//     audit-event rules read. `see` below is the only place that passes it.
//   - An audit event's entityType is DATA's singular entity key
//     (`evaluation`, `care_navigator`, `user`); canSee maps it to the entity's
//     collection.
// Test data only: every user and record is fictional and no record holds PHI.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee } from '../../../server/iam/visibility.js';

import {
  buildAudit,
  buildBreachCategory,
  buildCareNavigator,
  buildCareNavigatorCorrection,
  buildChangeSet,
  buildFlag,
  buildNotification,
  buildOwnerEpisode,
  buildProgram,
  buildProgramCalendar,
  buildProgramSlaConfig,
  buildRecurrenceCase,
  buildRecurrencePolicy,
  buildRouting,
  buildRubric,
  buildSettings,
  buildSlaHistory,
  buildSlaRequest,
  buildSnippet,
  buildVersion,
  buildVisibilityRepo,
  deletedMarker,
  entriesOf,
  evalAssignedOps,
  evalClosedCoachingAccepted,
  evalDraft,
  evalReturned,
  evalSubmitted,
  INACTIVE_PROGRAM,
  OTHER_PROGRAM,
  PROGRAM,
  ROLE_USERS,
  SCOPED_ROLE_USERS,
  USERS,
} from '../../helpers/server/iam-fixtures.js';

const OPS_A = USERS.opsAssigned.id;
const OPS_B = USERS.opsOther.id;

function actorOf(user) {
  return buildActor(user, { sessionId: 'S1', provider: 'local' });
}

// ---------------------------------------------------------------------------
// Fixture store

// Care Navigators for the scoped-role rule (MDATA-VIS-009).
const cnHaven = buildCareNavigator({ name: 'Avery Haven', programCodes: [PROGRAM] });
const cnMulti = buildCareNavigator({ name: 'Bailey Both', programCodes: [OTHER_PROGRAM, PROGRAM] });
const cnOtherUnnamed = buildCareNavigator({ name: 'Cameron Elsewhere', programCodes: [OTHER_PROGRAM] });
const cnMoved = buildCareNavigator({ name: 'Dana Moved', programCodes: [OTHER_PROGRAM] });
const cnOnCase = buildCareNavigator({ name: 'Eli Case', programCodes: [OTHER_PROGRAM] });
const cnNamedOnOther = buildCareNavigator({ name: 'Frankie Other', programCodes: [OTHER_PROGRAM] });
const cnDeleted = buildCareNavigator({ name: 'Gray Deleted', programCodes: [PROGRAM], deleted: deletedMarker() });

// Care Navigators for the Operational Personnel rule (IAM-VIS-009).
const cnCurrent = buildCareNavigator({ name: 'Harper Current', programCodes: [PROGRAM] });
const cnCorrectedFrom = buildCareNavigator({ name: 'Indy Corrected', programCodes: [OTHER_PROGRAM] });
const cnVersioned = buildCareNavigator({ name: 'Jordan Versioned', programCodes: [PROGRAM] });
const cnLatest = buildCareNavigator({ name: 'Kai Latest', programCodes: [PROGRAM] });
const cnReturnedVersion = buildCareNavigator({ name: 'Logan Returned', programCodes: [PROGRAM] });
const cnReworkCopy = buildCareNavigator({ name: 'Morgan Rework', programCodes: [PROGRAM] });
const cnOutOfScopeEval = buildCareNavigator({ name: 'Noel Outside', programCodes: [PROGRAM] });
const cnOtherCoach = buildCareNavigator({ name: 'Oakley Coached', programCodes: [PROGRAM] });

const careNavigators = [
  cnHaven,
  cnMulti,
  cnOtherUnnamed,
  cnMoved,
  cnOnCase,
  cnNamedOnOther,
  cnDeleted,
  cnCurrent,
  cnCorrectedFrom,
  cnVersioned,
  cnLatest,
  cnReturnedVersion,
  cnReworkCopy,
  cnOutOfScopeEval,
  cnOtherCoach,
];

const evMovedCn = evalSubmitted({ careNavigatorId: cnMoved.id, qasUserId: USERS.qasAssigned.id, assignedQasUserId: USERS.qasAssigned.id });
const evNamedOnOther = evalSubmitted({ programCode: OTHER_PROGRAM, careNavigatorId: cnNamedOnOther.id, qasUserId: USERS.qasOutside.id, assignedQasUserId: USERS.qasOutside.id });
const evOpsCurrent = evalAssignedOps(OPS_A, {
  careNavigatorId: cnCurrent.id,
  careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(cnCorrectedFrom.id, cnCurrent.id)],
  versions: [buildVersion({ careNavigatorId: cnCorrectedFrom.id }), buildVersion({ versionNumber: 2, careNavigatorId: cnCurrent.id })],
  currentVersionNumber: 2,
});
const evOpsPast = evalClosedCoachingAccepted(OPS_B, {
  opsAssigneeUserIds: [OPS_A, OPS_B],
  careNavigatorId: cnLatest.id,
  versions: [buildVersion({ careNavigatorId: cnVersioned.id }), buildVersion({ versionNumber: 2, careNavigatorId: cnLatest.id })],
  currentVersionNumber: 2,
});
const evReworkReopen = evalReturned({
  opsAssigneeUserIds: [OPS_A],
  careNavigatorId: cnReworkCopy.id,
  versions: [buildVersion({ careNavigatorId: cnReturnedVersion.id })],
});
const evOutOfScope = evalAssignedOps(OPS_A, { programCode: OTHER_PROGRAM, careNavigatorId: cnOutOfScopeEval.id });
const evOtherCoach = evalAssignedOps(OPS_B, { careNavigatorId: cnOtherCoach.id });
const evDraft = evalDraft();

const evaluations = [evMovedCn, evNamedOnOther, evOpsCurrent, evOpsPast, evReworkReopen, evOutOfScope, evOtherCoach, evDraft];

const caseHaven = buildRecurrenceCase({ careNavigatorId: cnHaven.id });
const caseHavenRouted = buildRecurrenceCase({ careNavigatorId: cnOnCase.id, status: 'routed', routings: [buildRouting()] });
const caseOther = buildRecurrenceCase({ programCode: OTHER_PROGRAM, careNavigatorId: cnNamedOnOther.id, status: 'routed', routings: [buildRouting()] });

const policyDefault = buildRecurrencePolicy({ programCode: null });
const policyHaven = buildRecurrencePolicy({ programCode: PROGRAM });
const policyOther = buildRecurrencePolicy({ programCode: OTHER_PROGRAM });

const snHaven = buildSnippet();
const snOther = buildSnippet({ programCode: OTHER_PROGRAM, title: 'Other greeting' });
const snDeleted = buildSnippet({ title: 'Retired greeting', deleted: deletedMarker() });
const snDeletedOther = buildSnippet({ programCode: OTHER_PROGRAM, title: 'Retired other greeting', deleted: deletedMarker() });

const programHaven = buildProgram(PROGRAM, { name: 'Haven' });
const programOther = buildProgram(OTHER_PROGRAM, { name: 'Other' });
const programArchive = buildProgram(INACTIVE_PROGRAM, { name: 'Archive', status: 'inactive' });
const rubricActive = buildRubric();
const rubricDeleted = buildRubric({ code: 'L2', name: 'Closing', deleted: deletedMarker() });
const rubricInactive = buildRubric({ code: 'L3', name: 'Hold', status: 'inactive' });
const flagBoth = buildFlag({ code: 'RF-BOTH', programCodes: [PROGRAM, OTHER_PROGRAM] });
const flagOther = buildFlag({ code: 'RF-OTHER', programCodes: [OTHER_PROGRAM] });
const flagDeleted = buildFlag({ code: 'RF-GONE', programCodes: [PROGRAM], deleted: deletedMarker() });
const settings = buildSettings();
const calendarHaven = buildProgramCalendar();
const calendarOther = buildProgramCalendar({ programCode: OTHER_PROGRAM });
const slaConfigHaven = buildProgramSlaConfig();
const slaConfigOther = buildProgramSlaConfig({ programCode: OTHER_PROGRAM });
const categoryHaven = buildBreachCategory();
const categoryOther = buildBreachCategory({ programCode: OTHER_PROGRAM });

const requestHaven = buildSlaRequest();
const requestOther = buildSlaRequest({ programCode: OTHER_PROGRAM });
const changeSetHaven = buildChangeSet();
const changeSetOther = buildChangeSet({ programCode: OTHER_PROGRAM });
const changeSetDraft = buildChangeSet({ status: 'draft', requestedByUserId: USERS.director.id });
const historyHaven = buildSlaHistory();
const historyOther = buildSlaHistory({ programCode: OTHER_PROGRAM });

const episodeHaven = buildOwnerEpisode({ evaluationId: evMovedCn.id });
const episodeOther = buildOwnerEpisode({ programCode: OTHER_PROGRAM, evaluationId: evNamedOnOther.id });

const notificationsByUser = Object.fromEntries(Object.entries(ROLE_USERS).map(([role, user]) => [role, buildNotification(user.id)]));

const auditEvaluationSubmitted = buildAudit({ action: 'evaluation.submitted', entityType: 'evaluation', entityId: evMovedCn.id });
const auditOpsAction = buildAudit({ action: 'evaluation.coaching_draft_saved', entityType: 'evaluation', entityId: evOpsCurrent.id, actorUserId: OPS_A });
const auditDraftCreated = buildAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: evDraft.id, actorUserId: USERS.qasAuthor.id });
const auditOtherProgram = buildAudit({ action: 'evaluation.submitted', entityType: 'evaluation', entityId: evNamedOnOther.id, programCode: OTHER_PROGRAM });
const auditCareNavigator = buildAudit({ action: 'care_navigator.created', entityType: 'care_navigator', entityId: cnHaven.id, actorUserId: USERS.admin.id });
const auditUserUpdated = buildAudit({ action: 'user.updated', entityType: 'user', entityId: USERS.qasAssigned.id, programCode: null, actorUserId: USERS.admin.id });
const auditSignedIn = buildAudit({ action: 'user.signed_in', entityType: 'user', entityId: USERS.qaLead.id, programCode: null, actorUserId: USERS.qaLead.id });

let view;
let see;

beforeAll(async () => {
  view = await buildVisibilityRepo([
    ...entriesOf('careNavigators', careNavigators),
    ...entriesOf('evaluations', evaluations),
    ...entriesOf('recurrenceCases', [caseHaven, caseHavenRouted, caseOther]),
    ...entriesOf('recurrencePolicies', [policyDefault, policyHaven, policyOther]),
    ...entriesOf('snippets', [snHaven, snOther, snDeleted, snDeletedOther]),
    ...entriesOf('programs', [programHaven, programOther, programArchive]),
    ...entriesOf('rubrics', [rubricActive, rubricDeleted]),
    ...entriesOf('flags', [flagBoth, flagOther, flagDeleted]),
    { collection: 'settings', record: settings },
    ...entriesOf('programCalendars', [calendarHaven, calendarOther]),
    ...entriesOf('programSlaConfigs', [slaConfigHaven, slaConfigOther]),
    ...entriesOf('breachCategories', [categoryHaven, categoryOther]),
    ...entriesOf('slaConfigurationRequests', [requestHaven, requestOther]),
    ...entriesOf('breachCategoryChangeSets', [changeSetHaven, changeSetOther, changeSetDraft]),
    ...entriesOf('slaConfigurationHistory', [historyHaven, historyOther]),
    ...entriesOf('slaOwnerEpisodes', [episodeHaven, episodeOther]),
    ...entriesOf('notifications', Object.values(notificationsByUser)),
    ...entriesOf('users', Object.values(USERS)),
    ...entriesOf('auditEvents', [auditEvaluationSubmitted, auditOpsAction, auditDraftCreated, auditOtherProgram, auditCareNavigator, auditUserUpdated, auditSignedIn]),
  ]);
  see = (actor, collection, record) => canSee(actor, collection, record, view);
});

/** canSee for each named user on one record. */
function seenBy(users, collection, record) {
  return Object.fromEntries(Object.entries(users).map(([key, user]) => [key, see(actorOf(user), collection, record)]));
}

/** An object mapping each key of `users` to `value`. */
function all(users, value) {
  return Object.fromEntries(Object.keys(users).map((key) => [key, value]));
}

const LEADS_AND_QAS = { qas: USERS.qasAssigned, qa_lead: USERS.qaLead, ops_lead: USERS.opsLead, program_director: USERS.director };
const LEADS = { qa_lead: USERS.qaLead, ops_lead: USERS.opsLead, program_director: USERS.director };

// ---------------------------------------------------------------------------

describe('careNavigators', () => {
  // @spec IAM-VIS-007, IAM-SCOPE-002
  it('shows the Administrator every Care Navigator, in any program and whether named anywhere or not', () => {
    for (const record of careNavigators.filter((cn) => !cn.deleted)) {
      expect(see(actorOf(USERS.admin), 'careNavigators', record)).toBe(true);
    }
  });

  // @spec IAM-VIS-007, IAM-VIS-031
  it('shows the Administrator a soft-deleted Care Navigator', () => {
    expect(see(actorOf(USERS.admin), 'careNavigators', cnDeleted)).toBe(true);
  });

  // @spec IAM-VIS-008, IAM-SCOPE-004
  it('shows QAS, QA Lead, Operational Lead and Program Director a Care Navigator of their program', () => {
    expect(seenBy(LEADS_AND_QAS, 'careNavigators', cnHaven)).toEqual(all(LEADS_AND_QAS, true));
  });

  // @spec IAM-VIS-008, IAM-SCOPE-005
  it('shows them a multi-program Care Navigator whose programs intersect theirs', () => {
    expect(seenBy(LEADS_AND_QAS, 'careNavigators', cnMulti)).toEqual(all(LEADS_AND_QAS, true));
    expect(see(actorOf(USERS.qasOutside), 'careNavigators', cnMulti)).toBe(true);
  });

  // @spec IAM-VIS-008, IAM-SCOPE-005
  it('hides from them a Care Navigator of another program named on nothing in their scope', () => {
    expect(seenBy(LEADS_AND_QAS, 'careNavigators', cnOtherUnnamed)).toEqual(all(LEADS_AND_QAS, false));
    expect(see(actorOf(USERS.qasOutside), 'careNavigators', cnOtherUnnamed)).toBe(true);
  });

  // @spec IAM-VIS-008
  it('shows a QA Lead, Operational Lead, Program Director and the assigned QAS a Care Navigator of another program named on an evaluation in their program', () => {
    expect(cnMoved.programCodes).toEqual([OTHER_PROGRAM]);
    expect(evMovedCn.programCode).toBe(PROGRAM);
    expect(seenBy(LEADS_AND_QAS, 'careNavigators', cnMoved)).toEqual(all(LEADS_AND_QAS, true));
  });

  // @spec IAM-VIS-008
  it('shows the leads a Care Navigator of another program named on a routed recurrence case in their program', () => {
    expect(seenBy(LEADS, 'careNavigators', cnOnCase)).toEqual(all(LEADS, true));
  });

  // @spec IAM-VIS-008, IAM-SCOPE-004
  it('hides a Care Navigator named only on another program\'s evaluation and case', () => {
    expect(seenBy(LEADS_AND_QAS, 'careNavigators', cnNamedOnOther)).toEqual(all(LEADS_AND_QAS, false));
    expect(see(actorOf(USERS.qaLeadBoth), 'careNavigators', cnNamedOnOther)).toBe(true);
  });

  // @spec IAM-VIS-008, IAM-SCOPE-004
  it('shows no Care Navigator to a QA Lead with no programs', () => {
    for (const record of careNavigators) {
      expect(see(actorOf(USERS.qaLeadNoPrograms), 'careNavigators', record)).toBe(false);
    }
  });

  // @spec IAM-VIS-032
  it('hides a soft-deleted Care Navigator from every program-scoped role', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'careNavigators', cnDeleted)).toEqual(all(SCOPED_ROLE_USERS, false));
  });

  // @spec IAM-VIS-009, IAM-ROLE-023
  it('shows Operational Personnel the current Care Navigator of an evaluation assigned to them, and not another coach', () => {
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnCurrent)).toBe(true);
    expect(see(actorOf(USERS.opsOther), 'careNavigators', cnCurrent)).toBe(false);
  });

  // @spec IAM-VIS-009
  it('counts the Care Navigator correction history and the versions of an evaluation ever assigned to them', () => {
    expect(cnCorrectedFrom.programCodes).toEqual([OTHER_PROGRAM]);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnCorrectedFrom)).toBe(true);
  });

  // @spec IAM-VIS-009, IAM-VIS-036
  it('keeps Care Navigators of an evaluation reassigned away from them visible while the evaluation itself is not', () => {
    expect(see(actorOf(USERS.opsAssigned), 'evaluations', evOpsPast)).toBe(false);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnVersioned)).toBe(true);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnLatest)).toBe(true);
    expect(see(actorOf(USERS.opsOther), 'careNavigators', cnVersioned)).toBe(true);
  });

  // @spec IAM-VIS-009
  it('reads a returned evaluation through the latest version view, not the rework working copy', () => {
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnReturnedVersion)).toBe(true);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnReworkCopy)).toBe(false);
  });

  // @spec IAM-VIS-009, IAM-ROLE-023
  it('hides from Operational Personnel a Care Navigator of their program that no evaluation ever assigned to them names', () => {
    expect(cnHaven.programCodes).toEqual([PROGRAM]);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnHaven)).toBe(false);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnMulti)).toBe(false);
  });

  // @spec IAM-VIS-009
  it('hides a Care Navigator named only on an evaluation assigned to another coach', () => {
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnOtherCoach)).toBe(false);
    expect(see(actorOf(USERS.opsOther), 'careNavigators', cnOtherCoach)).toBe(true);
  });

  // @spec IAM-VIS-009, IAM-SCOPE-004
  it('hides a Care Navigator named on an evaluation outside their program scope even when it was assigned to them', () => {
    expect(evOutOfScope.opsAssigneeUserIds).toEqual([OPS_A]);
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnOutOfScopeEval)).toBe(false);
  });

  // @spec IAM-VIS-009
  it('gives Operational Personnel nothing through recurrence cases', () => {
    expect(see(actorOf(USERS.opsAssigned), 'careNavigators', cnOnCase)).toBe(false);
  });
});

describe('snippets', () => {
  // @spec IAM-VIS-045, IAM-SCOPE-002
  it('shows the Administrator every snippet, soft-deleted ones included', () => {
    for (const record of [snHaven, snOther, snDeleted, snDeletedOther]) {
      expect(see(actorOf(USERS.admin), 'snippets', record)).toBe(true);
    }
  });

  // @spec IAM-VIS-046
  it('shows every program-scoped role the non-deleted snippets of its program, with no capability beyond scope', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'snippets', snHaven)).toEqual(all(SCOPED_ROLE_USERS, true));
  });

  // @spec IAM-VIS-046, IAM-SCOPE-004
  it('hides other programs\' snippets from every program-scoped role', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'snippets', snOther)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(see(actorOf(USERS.qaLeadNoPrograms), 'snippets', snHaven)).toBe(false);
  });

  // @spec IAM-VIS-046, IAM-VIS-032
  it('hides soft-deleted snippets from every program-scoped role, even in its program', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'snippets', snDeleted)).toEqual(all(SCOPED_ROLE_USERS, false));
  });
});

describe('programs, rubrics, flags, settings and SLA reference data', () => {
  // @spec IAM-VIS-010, IAM-SCOPE-002
  it('shows the Administrator every program, the inactive one included, and every reference record', () => {
    const admin = actorOf(USERS.admin);
    for (const record of [programHaven, programOther, programArchive]) expect(see(admin, 'programs', record)).toBe(true);
    for (const record of [rubricActive, rubricDeleted]) expect(see(admin, 'rubrics', record)).toBe(true);
    for (const record of [flagBoth, flagOther, flagDeleted]) expect(see(admin, 'flags', record)).toBe(true);
    expect(see(admin, 'settings', settings)).toBe(true);
    for (const record of [calendarHaven, calendarOther]) expect(see(admin, 'programCalendars', record)).toBe(true);
    for (const record of [slaConfigHaven, slaConfigOther]) expect(see(admin, 'programSlaConfigs', record)).toBe(true);
    for (const record of [categoryHaven, categoryOther]) expect(see(admin, 'breachCategories', record)).toBe(true);
  });

  // @spec IAM-VIS-011, IAM-SCOPE-004
  it('shows every program-scoped role its own program record and not another program\'s', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'programs', programHaven)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'programs', programOther)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(seenBy(SCOPED_ROLE_USERS, 'programs', programArchive)).toEqual(all(SCOPED_ROLE_USERS, false));
  });

  // @spec IAM-SCOPE-011
  it('keeps an inactive program in the read scope of a scoped user who holds it', () => {
    expect(programArchive.status).toBe('inactive');
    expect(see(actorOf(USERS.qaLeadArchive), 'programs', programArchive)).toBe(true);
    expect(see(actorOf(USERS.qaLeadArchive), 'programs', programHaven)).toBe(false);
  });

  // @spec IAM-VIS-011, IAM-SCOPE-005
  it('shows a flag whose programCodes intersect the actor\'s programs, and hides one that does not', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'flags', flagBoth)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'flags', flagOther)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(see(actorOf(USERS.qasOutside), 'flags', flagOther)).toBe(true);
  });

  // @spec IAM-VIS-049, IAM-VIS-032
  it('shows the rubric library to every role and soft-deleted rubrics and flags to none of the scoped roles', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'rubrics', rubricActive)).toEqual(all(SCOPED_ROLE_USERS, true));
    // Every non-deleted rubric, an inactive one included.
    expect(seenBy(SCOPED_ROLE_USERS, 'rubrics', rubricInactive)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'rubrics', rubricDeleted)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(seenBy(SCOPED_ROLE_USERS, 'flags', flagDeleted)).toEqual(all(SCOPED_ROLE_USERS, false));
  });

  // @spec IAM-VIS-031
  it('shows soft-deleted rubrics and flags to the Administrator', () => {
    expect(see(actorOf(USERS.admin), 'rubrics', rubricDeleted)).toBe(true);
    expect(see(actorOf(USERS.admin), 'flags', flagDeleted)).toBe(true);
  });

  // @spec IAM-VIS-050
  it('shows every signed-in role the settings singleton', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'settings', settings)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(see(actorOf(USERS.admin), 'settings', settings)).toBe(true);
  });

  // @spec IAM-VIS-011, IAM-SCOPE-004
  it('trims program calendars and breach categories to the actor\'s programs for every scoped role', () => {
    expect(seenBy(SCOPED_ROLE_USERS, 'programCalendars', calendarHaven)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'programCalendars', calendarOther)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(seenBy(SCOPED_ROLE_USERS, 'breachCategories', categoryHaven)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'breachCategories', categoryOther)).toEqual(all(SCOPED_ROLE_USERS, false));
  });

  // @spec IAM-VIS-011, IAM-VIS-048
  it('shows QAS and Operational Personnel no program SLA configuration and no inactive breach category, even in their program, while the leads see both', () => {
    const frontLine = { qas: USERS.qasAssigned, ops_personnel: USERS.opsAssigned };
    const inactiveCategory = buildBreachCategory({ active: false });
    expect(seenBy(frontLine, 'programSlaConfigs', slaConfigHaven)).toEqual(all(frontLine, false));
    expect(seenBy(frontLine, 'breachCategories', inactiveCategory)).toEqual(all(frontLine, false));
    expect(seenBy(frontLine, 'breachCategories', categoryHaven)).toEqual(all(frontLine, true));
    expect(seenBy(LEADS, 'programSlaConfigs', slaConfigHaven)).toEqual(all(LEADS, true));
    expect(seenBy(LEADS, 'breachCategories', inactiveCategory)).toEqual(all(LEADS, true));
    expect(see(actorOf(USERS.admin), 'breachCategories', inactiveCategory)).toBe(true);
  });

  // @spec IAM-VIS-011, IAM-SCOPE-004
  it('trims encounter types with their program: an embedded list is seen only by readers of that program', () => {
    const havenWithTypes = buildProgram(PROGRAM, { name: 'Haven', encounterTypes: [{ id: 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E2F', label: 'Inbound call', status: 'active' }] });
    const otherWithTypes = buildProgram(OTHER_PROGRAM, { name: 'Other', encounterTypes: [{ id: 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E3G', label: 'Outbound call', status: 'active' }] });
    expect(seenBy(SCOPED_ROLE_USERS, 'programs', havenWithTypes)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'programs', otherWithTypes)).toEqual(all(SCOPED_ROLE_USERS, false));
    expect(see(actorOf(USERS.qasOutside), 'programs', otherWithTypes)).toBe(true);
    // A program-scoped encounter type record follows the same scope.
    const typeHaven = { id: 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E4H', version: 1, programCode: PROGRAM, label: 'Inbound call', status: 'active', deleted: null };
    const typeOther = { ...typeHaven, id: 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E5J', programCode: OTHER_PROGRAM };
    expect(seenBy(SCOPED_ROLE_USERS, 'encounterTypes', typeHaven)).toEqual(all(SCOPED_ROLE_USERS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'encounterTypes', typeOther)).toEqual(all(SCOPED_ROLE_USERS, false));
  });

  // @spec IAM-VIS-011, IAM-SCOPE-004
  it('shows the governance roles their program\'s SLA configuration and hides another program\'s from every scoped role', () => {
    expect(seenBy(LEADS, 'programSlaConfigs', slaConfigHaven)).toEqual(all(LEADS, true));
    expect(seenBy(SCOPED_ROLE_USERS, 'programSlaConfigs', slaConfigOther)).toEqual(all(SCOPED_ROLE_USERS, false));
  });
});

describe('recurrenceCases', () => {
  // @spec IAM-VIS-012
  it('shows the Administrator every case, routed or not, in any program', () => {
    for (const record of [caseHaven, caseHavenRouted, caseOther]) {
      expect(see(actorOf(USERS.admin), 'recurrenceCases', record)).toBe(true);
    }
  });

  // @spec IAM-VIS-013, IAM-SCOPE-004
  it('shows a QA Lead every case of their program, routed or not, and no case of another program', () => {
    expect(see(actorOf(USERS.qaLead), 'recurrenceCases', caseHaven)).toBe(true);
    expect(see(actorOf(USERS.qaLead), 'recurrenceCases', caseHavenRouted)).toBe(true);
    expect(see(actorOf(USERS.qaLead), 'recurrenceCases', caseOther)).toBe(false);
  });

  // @spec IAM-VIS-015
  it('shows QAS and Operational Personnel no case at all, routed ones in their program included', () => {
    const noCases = { qas: USERS.qasAssigned, ops_personnel: USERS.opsAssigned };
    for (const record of [caseHaven, caseHavenRouted]) {
      expect(seenBy(noCases, 'recurrenceCases', record)).toEqual(all(noCases, false));
    }
    expect(see(actorOf(USERS.qasOutside), 'recurrenceCases', caseOther)).toBe(false);
  });
});

describe('recurrencePolicies', () => {
  // @spec IAM-VIS-016
  it('shows the Administrator the default and every program policy', () => {
    for (const record of [policyDefault, policyHaven, policyOther]) {
      expect(see(actorOf(USERS.admin), 'recurrencePolicies', record)).toBe(true);
    }
  });

  // @spec IAM-VIS-017, IAM-SCOPE-004
  it('shows a QA Lead and a Program Director the organization default and their program\'s policy, not another program\'s', () => {
    const readers = { qa_lead: USERS.qaLead, program_director: USERS.director };
    expect(seenBy(readers, 'recurrencePolicies', policyDefault)).toEqual(all(readers, true));
    expect(seenBy(readers, 'recurrencePolicies', policyHaven)).toEqual(all(readers, true));
    expect(seenBy(readers, 'recurrencePolicies', policyOther)).toEqual(all(readers, false));
  });

  // @spec IAM-VIS-018
  it('shows QAS, Operational Lead and Operational Personnel no policy, the default included', () => {
    const none = { qas: USERS.qasAssigned, ops_lead: USERS.opsLead, ops_personnel: USERS.opsAssigned };
    for (const record of [policyDefault, policyHaven, policyOther]) {
      expect(seenBy(none, 'recurrencePolicies', record)).toEqual(all(none, false));
    }
  });
});

describe('SLA governance records', () => {
  const governance = () => [
    ['slaConfigurationRequests', requestHaven, requestOther],
    ['breachCategoryChangeSets', changeSetHaven, changeSetOther],
    ['slaConfigurationHistory', historyHaven, historyOther],
  ];

  // @spec IAM-VIS-019
  it('shows the Administrator every request, change set (drafts included) and history entry', () => {
    const admin = actorOf(USERS.admin);
    for (const [collection, haven, other] of governance()) {
      expect(see(admin, collection, haven)).toBe(true);
      expect(see(admin, collection, other)).toBe(true);
    }
    expect(see(admin, 'breachCategoryChangeSets', changeSetDraft)).toBe(true);
  });

  // @spec IAM-VIS-020, IAM-SCOPE-004
  it('shows the QA Lead, Operational Lead and Program Director their program\'s records and not another program\'s', () => {
    for (const [collection, haven, other] of governance()) {
      expect(seenBy(LEADS, collection, haven)).toEqual(all(LEADS, true));
      expect(seenBy(LEADS, collection, other)).toEqual(all(LEADS, false));
    }
  });

  // @spec IAM-VIS-021
  it('shows a draft change set only to its owner and Administrators', () => {
    expect(changeSetDraft.requestedByUserId).toBe(USERS.director.id);
    expect(see(actorOf(USERS.director), 'breachCategoryChangeSets', changeSetDraft)).toBe(true);
    expect(see(actorOf(USERS.admin), 'breachCategoryChangeSets', changeSetDraft)).toBe(true);
    expect(see(actorOf(USERS.directorOther), 'breachCategoryChangeSets', changeSetDraft)).toBe(false);
    expect(see(actorOf(USERS.qaLead), 'breachCategoryChangeSets', changeSetDraft)).toBe(false);
    expect(see(actorOf(USERS.opsLead), 'breachCategoryChangeSets', changeSetDraft)).toBe(false);
  });

  // @spec IAM-VIS-022
  it('shows QAS and Operational Personnel none of these records, even in their program', () => {
    const none = { qas: USERS.qasAssigned, ops_personnel: USERS.opsAssigned };
    for (const [collection, haven] of governance()) {
      expect(seenBy(none, collection, haven)).toEqual(all(none, false));
    }
    expect(seenBy(none, 'breachCategoryChangeSets', changeSetDraft)).toEqual(all(none, false));
  });

  // @spec IAM-VIS-022, IAM-VIS-021
  it('hides a draft change set from its owner once the owner is a QAS or Operational Personnel', () => {
    const owner = USERS.director;
    const draftOfOwner = buildChangeSet({ status: 'draft', requestedByUserId: owner.id });
    expect(see(actorOf(owner), 'breachCategoryChangeSets', draftOfOwner)).toBe(true);
    for (const role of ['qas', 'ops_personnel']) {
      const demoted = actorOf({ ...owner, role });
      expect(demoted.userId).toBe(owner.id);
      expect(see(demoted, 'breachCategoryChangeSets', draftOfOwner)).toBe(false);
    }
  });

  // @spec IAM-VIS-021, IAM-VIS-020, IAM-SCOPE-004
  it('hides a draft change set from its owner once the owner no longer holds its program', () => {
    const owner = USERS.director;
    const draftOfOwner = buildChangeSet({ status: 'draft', requestedByUserId: owner.id });
    const movedAway = actorOf({ ...owner, programCodes: [OTHER_PROGRAM] });
    expect(see(movedAway, 'breachCategoryChangeSets', draftOfOwner)).toBe(false);
    const noPrograms = actorOf({ ...owner, programCodes: [] });
    expect(see(noPrograms, 'breachCategoryChangeSets', draftOfOwner)).toBe(false);
  });
});

describe('notifications', () => {
  // @spec IAM-VIS-023
  it.each(Object.keys(ROLE_USERS))('shows the %s user only the notification addressed to them', (role) => {
    const actor = actorOf(ROLE_USERS[role]);
    for (const [recipientRole, notification] of Object.entries(notificationsByUser)) {
      expect(see(actor, 'notifications', notification)).toBe(recipientRole === role);
    }
  });

  // @spec IAM-VIS-023
  it('applies the recipient rule to the Administrator too', () => {
    expect(see(actorOf(USERS.admin), 'notifications', notificationsByUser.qa_lead)).toBe(false);
    expect(see(actorOf(USERS.admin), 'notifications', notificationsByUser.administrator)).toBe(true);
  });
});

describe('auditEvents', () => {
  // @spec IAM-VIS-029
  it('shows the Administrator every audit event, user events included', () => {
    for (const record of [auditEvaluationSubmitted, auditOpsAction, auditDraftCreated, auditOtherProgram, auditCareNavigator, auditUserUpdated, auditSignedIn]) {
      expect(see(actorOf(USERS.admin), 'auditEvents', record)).toBe(true);
    }
  });

  // @spec IAM-VIS-030
  it('shows a non-Administrator an event only when they can see its entity', () => {
    expect(seenBy({ qasAssigned: USERS.qasAssigned, qaLead: USERS.qaLead, opsLead: USERS.opsLead, director: USERS.director }, 'auditEvents', auditEvaluationSubmitted)).toEqual({
      qasAssigned: true,
      qaLead: true,
      opsLead: true,
      director: true,
    });
    expect(see(actorOf(USERS.opsAssigned), 'auditEvents', auditEvaluationSubmitted)).toBe(false);
    expect(see(actorOf(USERS.qasOther), 'auditEvents', auditEvaluationSubmitted)).toBe(false);
    expect(see(actorOf(USERS.opsAssigned), 'auditEvents', auditOpsAction)).toBe(true);
    expect(see(actorOf(USERS.opsOther), 'auditEvents', auditOpsAction)).toBe(false);
    expect(see(actorOf(USERS.qaLead), 'auditEvents', auditDraftCreated)).toBe(true);
    expect(see(actorOf(USERS.opsLead), 'auditEvents', auditDraftCreated)).toBe(false);
    expect(see(actorOf(USERS.qaLead), 'auditEvents', auditOtherProgram)).toBe(false);
    expect(see(actorOf(USERS.qaLead), 'auditEvents', auditCareNavigator)).toBe(true);
    expect(see(actorOf(USERS.opsAssigned), 'auditEvents', auditCareNavigator)).toBe(false);
  });

  // @spec IAM-VIS-030
  it('hides user.* events from every non-Administrator, the subject user included', () => {
    for (const user of Object.values(SCOPED_ROLE_USERS)) {
      expect(see(actorOf(user), 'auditEvents', auditUserUpdated)).toBe(false);
      expect(see(actorOf(user), 'auditEvents', auditSignedIn)).toBe(false);
    }
  });
});

describe('server-internal and system targets', () => {
  // @spec IAM-VIS-044, SLA-EPISODE-006
  it.each(Object.keys(ROLE_USERS))('never shows a missing-owner episode to the %s role', (role) => {
    expect(see(actorOf(ROLE_USERS[role]), 'slaOwnerEpisodes', episodeHaven)).toBe(false);
    expect(see(actorOf(ROLE_USERS[role]), 'slaOwnerEpisodes', episodeOther)).toBe(false);
  });

  // @spec IAM-VIS-047
  it('answers the system link target with true only for the Administrator', () => {
    const target = { entityType: 'system' };
    expect(see(actorOf(USERS.admin), 'system', target)).toBe(true);
    for (const user of Object.values(SCOPED_ROLE_USERS)) {
      expect(see(actorOf(user), 'system', target)).toBe(false);
    }
    expect(see(actorOf(USERS.qaLeadNoPrograms), 'system', target)).toBe(false);
  });
});

describe('the single visibility function', () => {
  // @spec IAM-VIS-001
  it('answers with a boolean for every role on every collection of the table', () => {
    const samples = [
      ['careNavigators', cnHaven],
      ['snippets', snHaven],
      ['programs', programHaven],
      ['rubrics', rubricActive],
      ['flags', flagBoth],
      ['settings', settings],
      ['programSlaConfigs', slaConfigHaven],
      ['programCalendars', calendarHaven],
      ['breachCategories', categoryHaven],
      ['recurrenceCases', caseHaven],
      ['recurrencePolicies', policyDefault],
      ['slaConfigurationRequests', requestHaven],
      ['breachCategoryChangeSets', changeSetHaven],
      ['slaConfigurationHistory', historyHaven],
      ['notifications', notificationsByUser.qa_lead],
      ['users', USERS.qasAssigned],
      ['auditEvents', auditEvaluationSubmitted],
      ['slaOwnerEpisodes', episodeHaven],
      ['system', { entityType: 'system' }],
    ];
    for (const user of Object.values(ROLE_USERS)) {
      for (const [collection, record] of samples) {
        expect(typeof see(actorOf(user), collection, record)).toBe('boolean');
      }
    }
  });
});
