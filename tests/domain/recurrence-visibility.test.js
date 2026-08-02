// RECUR's visibility rule and allowed actions in the shared domain module:
// `canSeeRecurrenceCase(actor, case)` and `allowedCaseActions(actor, case)` in
// src/domain/recurrence.js (sub-slice 2f).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Visibility and Access: a QA Lead sees every case in their programs, in
//     any status; an Operational Lead and a Program Director see a case in
//     their programs only when it has at least one `routings` entry in any
//     episode, and keep seeing it when it later rests, reopens or
//     requalifies; an Administrator sees every case; QAS and Operational
//     Personnel see none. A case belongs to its `programCode`, never to its
//     Care Navigator's current `programCodes`.
//   - Human Actions and API, Allowed actions: `allowedActions: [{ action,
//     requires: { note | reason }, minLength: 10 }]`, evaluated with the
//     visibility, role, status and case-state checks of the actions: a
//     Program Director or Administrator gets an empty list; an Operational
//     Lead gets `logAction` only while the case is `routed`; a QA Lead gets
//     `logAction` from `open`, `action_logged` and `routed`, `route` from
//     `action_logged` on a routing tier, `resolve` from `action_logged` on a
//     non-routing tier and from `routed` (on a routing tier only with
//     completion evidence of the current episode dated after the evidence
//     cutoff, the later of the latest routing and the latest `up` or `reset`
//     tier entry of the episode; `down_confirmed` does not move it), and
//     `confirmLowerTier` when `requiredActionKey` ranks above
//     `computedActionKey` in an active status. `requires` is `note` for
//     `logAction` and `resolve`, `reason` for `confirmLowerTier`, neither for
//     `route`; `minLength` is 10 on every entry.
//   - Tiers: targeted_coaching (rank 1, no routing), formal_retraining (2),
//     escalation_corrective (3) and immediate_leadership (4), the last three
//     routing tiers.
// Actors have IAM's buildActor shape (identity-access design, Actors without
// a session): { userId, role, programCodes, isAdministrator, capabilities,
// sessionId, provider }, with capabilities from the shared capability matrix.
//
// Assumptions where no design fixes the detail:
//   - `requires` is an object holding `note: true` or `reason: true`, and is
//     the empty object for `route`;
//   - the entries are listed in the order of the design's action table:
//     logAction, route, resolve, confirmLowerTier.
//
// Test data only: every identifier and note below is fictional.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../src/domain/capabilities.js';
import { allowedCaseActions, canSeeRecurrenceCase, caseActionRefusal, evidenceCutoffIso } from '../../src/domain/recurrence.js';

import { occurrence } from '../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const ACTOR_MS = Date.parse('2026-03-01T00:00:00.000Z');
const CASE_MS = Date.parse('2026-09-01T00:00:00.000Z');

/** One Care Navigator named on cases of both programs (a Care Navigator of HAVEN and OTHER). */
const CN_BOTH = `CN-${testUlid(301, CASE_MS)}`;
const POLICY_ID = `RCP-${testUlid(302, CASE_MS)}`;

/** An Actor in IAM's buildActor shape. */
function actor(n, role, programCodes) {
  return {
    userId: `USR-${testUlid(n, ACTOR_MS)}`,
    role,
    programCodes: new Set(programCodes),
    isAdministrator: role === 'administrator',
    capabilities: new Set(capabilitiesFor(role)),
    sessionId: null,
    provider: 'seed',
  };
}

const ACTORS = {
  qasHaven: actor(1, 'qas', ['HAVEN']),
  qaLeadHaven: actor(2, 'qa_lead', ['HAVEN']),
  qaLeadOther: actor(3, 'qa_lead', ['OTHER']),
  qaLeadBoth: actor(4, 'qa_lead', ['HAVEN', 'OTHER']),
  qaLeadNone: actor(5, 'qa_lead', []),
  opsPersonnelHaven: actor(6, 'ops_personnel', ['HAVEN']),
  opsLeadHaven: actor(7, 'ops_lead', ['HAVEN']),
  opsLeadOther: actor(8, 'ops_lead', ['OTHER']),
  directorHaven: actor(9, 'program_director', ['HAVEN']),
  directorOther: actor(10, 'program_director', ['OTHER']),
  admin: actor(11, 'administrator', []),
};

// Instants of one case history (UTC).
const T = {
  opened: '2026-09-10T14:00:00.000Z',
  escalated: '2026-09-10T18:00:00.000Z',
  logged: '2026-09-11T13:00:00.000Z',
  routed: '2026-09-11T14:00:00.000Z',
  evidence: '2026-09-12T14:00:00.000Z',
  escalatedAfterEvidence: '2026-09-13T14:00:00.000Z',
  held: '2026-09-14T14:00:00.000Z',
  lowered: '2026-09-15T14:00:00.000Z',
  resolved: '2026-09-16T14:00:00.000Z',
  reopened: '2026-09-20T14:00:00.000Z',
};

let seq = 400;
function entryId() {
  seq += 1;
  return `RCE-${testUlid(seq, CASE_MS)}`;
}

function routing(episode, tierKey = 'formal_retraining', routedAtIso = T.routed) {
  return {
    id: entryId(),
    routedAtIso,
    routedByUserId: ACTORS.qaLeadHaven.userId,
    toRoles: ['ops_lead', 'program_director'],
    tierKey,
    note: null,
    episode,
  };
}

function evidence(episode, atIso = T.evidence) {
  return {
    id: entryId(),
    type: 'completion_evidence',
    note: 'Retraining delivered and signed off by Operations.',
    byUserId: ACTORS.opsLeadHaven.userId,
    byRole: 'ops_lead',
    atIso,
    episode,
  };
}

function tierChange(direction, fromKey, toKey, atIso, episode, count = 3) {
  return {
    id: entryId(),
    atIso,
    fromKey,
    toKey,
    direction,
    count,
    byUserId: direction === 'down_confirmed' ? ACTORS.qaLeadHaven.userId : null,
    reason: direction === 'down_confirmed' ? 'Pattern has eased; coaching is enough now.' : null,
    cause: direction === 'down_confirmed' ? null : { kind: 'evaluation_action', evaluationId: 'EV-1003', evaluationAction: 'closeNotEscalated', actorUserId: ACTORS.qaLeadHaven.userId },
    policyId: POLICY_ID,
    policyRevisionNumber: 1,
    episode,
  };
}

/**
 * A recurrence case record. `routingEpisodes` lists the episode of each
 * routing; `tierChanges` defaults to one `reset` entry per episode.
 */
function buildCase({
  programCode = 'HAVEN',
  status,
  episode = 1,
  requiredActionKey = 'formal_retraining',
  computedActionKey = requiredActionKey,
  routings,
  routingEpisodes = [],
  actionLog = [],
  tierChanges,
}) {
  seq += 1;
  const occurrences = [
    occurrence({ evaluationId: 'EV-1001', flagCode: 'RF-04', encounterLocal: '2026-09-02T10:00' }),
    occurrence({ evaluationId: 'EV-1002', flagCode: 'RF-04', encounterLocal: '2026-09-05T10:00' }),
    occurrence({ evaluationId: 'EV-1003', flagCode: 'RF-04', encounterLocal: '2026-09-09T10:00' }),
  ];
  const resets = [];
  for (let e = 1; e <= episode; e += 1) resets.push(tierChange('reset', null, requiredActionKey, e === 1 ? T.opened : T.reopened, e));
  return {
    id: `RC-${testUlid(seq, CASE_MS)}`,
    version: 4,
    createdAtIso: T.opened,
    createdByUserId: null,
    updatedAtIso: T.resolved,
    updatedByUserId: null,
    identityKey: `${programCode}|${CN_BOTH}|RF-04`,
    programCode,
    careNavigatorId: CN_BOTH,
    flagCode: 'RF-04',
    flagKind: 'red_flag',
    flagNameSnapshot: 'Missed follow-up booking',
    severity: 'high',
    occurrences,
    count: occurrences.length,
    computedActionKey,
    requiredActionKey,
    requiredActionSetAtIso: T.opened,
    policyId: POLICY_ID,
    policyRevisionNumber: 1,
    windowStartDate: null,
    status,
    episode,
    createdCause: { kind: 'evaluation_action', evaluationId: 'EV-1002', evaluationAction: 'closeNotEscalated', actorUserId: ACTORS.qaLeadHaven.userId },
    statusHistory: [],
    actionLog,
    routings: routings ?? routingEpisodes.map((e) => routing(e)),
    resolutions: [],
    adjustments: [],
    tierChanges: tierChanges ?? resets,
  };
}

// ---------------------------------------------------------------------------
// Visibility grid: every status, routed never / in the current episode / in
// an earlier episode only, in HAVEN and in OTHER.

const VARIANTS = [
  ['open', 'never'],
  ['open', 'earlier'],
  ['action_logged', 'never'],
  ['action_logged', 'earlier'],
  ['routed', 'current'],
  ['resolved', 'never'],
  ['resolved', 'current'],
  ['resolved', 'earlier'],
  ['adjusted_below_threshold', 'never'],
  ['adjusted_below_threshold', 'current'],
  ['adjusted_below_threshold', 'earlier'],
];

function gridCase(programCode, status, routed) {
  const routingEpisodes = routed === 'never' ? [] : [1];
  const episode = routed === 'earlier' ? 2 : 1;
  const requiredActionKey = routed === 'never' ? 'targeted_coaching' : 'formal_retraining';
  return { label: `${programCode}:${status}:${routed}`, record: buildCase({ programCode, status, episode, routingEpisodes, requiredActionKey }) };
}

const GRID = ['HAVEN', 'OTHER'].flatMap((programCode) => VARIANTS.map(([status, routed]) => gridCase(programCode, status, routed)));

const HAVEN_ALL = [
  'HAVEN:open:never',
  'HAVEN:open:earlier',
  'HAVEN:action_logged:never',
  'HAVEN:action_logged:earlier',
  'HAVEN:routed:current',
  'HAVEN:resolved:never',
  'HAVEN:resolved:current',
  'HAVEN:resolved:earlier',
  'HAVEN:adjusted_below_threshold:never',
  'HAVEN:adjusted_below_threshold:current',
  'HAVEN:adjusted_below_threshold:earlier',
];
const HAVEN_EVER_ROUTED = [
  'HAVEN:open:earlier',
  'HAVEN:action_logged:earlier',
  'HAVEN:routed:current',
  'HAVEN:resolved:current',
  'HAVEN:resolved:earlier',
  'HAVEN:adjusted_below_threshold:current',
  'HAVEN:adjusted_below_threshold:earlier',
];
const OTHER_ALL = [
  'OTHER:open:never',
  'OTHER:open:earlier',
  'OTHER:action_logged:never',
  'OTHER:action_logged:earlier',
  'OTHER:routed:current',
  'OTHER:resolved:never',
  'OTHER:resolved:current',
  'OTHER:resolved:earlier',
  'OTHER:adjusted_below_threshold:never',
  'OTHER:adjusted_below_threshold:current',
  'OTHER:adjusted_below_threshold:earlier',
];
const OTHER_EVER_ROUTED = [
  'OTHER:open:earlier',
  'OTHER:action_logged:earlier',
  'OTHER:routed:current',
  'OTHER:resolved:current',
  'OTHER:resolved:earlier',
  'OTHER:adjusted_below_threshold:current',
  'OTHER:adjusted_below_threshold:earlier',
];

function visibleLabels(who) {
  return GRID.filter(({ record }) => canSeeRecurrenceCase(who, record) === true).map(({ label }) => label);
}

function caseByLabel(label) {
  return GRID.find((c) => c.label === label).record;
}

describe('canSeeRecurrenceCase', () => {
  // @spec RECUR-VIS-003
  it('lets a QA Lead see every case of their programs in every status, routed or not, and nothing elsewhere', () => {
    expect(visibleLabels(ACTORS.qaLeadHaven)).toEqual(HAVEN_ALL);
    expect(visibleLabels(ACTORS.qaLeadOther)).toEqual(OTHER_ALL);
    expect(visibleLabels(ACTORS.qaLeadBoth)).toEqual([...HAVEN_ALL, ...OTHER_ALL]);
  });

  // @spec RECUR-VIS-003, RECUR-VIS-001
  it('gives a QA Lead with no programs no case', () => {
    expect(visibleLabels(ACTORS.qaLeadNone)).toEqual([]);
  });

  // @spec RECUR-VIS-004
  it('lets an Operational Lead see only the cases of their programs routed in some episode', () => {
    expect(visibleLabels(ACTORS.opsLeadHaven)).toEqual(HAVEN_EVER_ROUTED);
    expect(visibleLabels(ACTORS.opsLeadOther)).toEqual(OTHER_EVER_ROUTED);
    expect(canSeeRecurrenceCase(ACTORS.opsLeadHaven, caseByLabel('HAVEN:open:never'))).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.opsLeadHaven, caseByLabel('HAVEN:action_logged:never'))).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.opsLeadHaven, caseByLabel('HAVEN:routed:current'))).toBe(true);
  });

  // @spec RECUR-VIS-005
  it('lets a Program Director see exactly the Operational Lead set of their programs', () => {
    expect(visibleLabels(ACTORS.directorHaven)).toEqual(HAVEN_EVER_ROUTED);
    expect(visibleLabels(ACTORS.directorOther)).toEqual(OTHER_EVER_ROUTED);
    expect(canSeeRecurrenceCase(ACTORS.directorHaven, caseByLabel('HAVEN:resolved:never'))).toBe(false);
  });

  // @spec RECUR-VIS-006
  it('lets an Administrator see every case of every program', () => {
    expect(visibleLabels(ACTORS.admin)).toEqual([...HAVEN_ALL, ...OTHER_ALL]);
  });

  // @spec RECUR-VIS-007
  it('lets QAS and Operational Personnel see no case, routed or not, in their own program', () => {
    expect(visibleLabels(ACTORS.qasHaven)).toEqual([]);
    expect(visibleLabels(ACTORS.opsPersonnelHaven)).toEqual([]);
    expect(canSeeRecurrenceCase(ACTORS.qasHaven, caseByLabel('HAVEN:routed:current'))).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.opsPersonnelHaven, caseByLabel('HAVEN:routed:current'))).toBe(false);
  });

  // @spec RECUR-VIS-008
  it('keeps a routed case visible to the leads after it resolves, is adjusted, reopens or requalifies', () => {
    for (const who of [ACTORS.opsLeadHaven, ACTORS.directorHaven]) {
      // Routed, then resolved or adjusted in the same episode.
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:resolved:current'))).toBe(true);
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:adjusted_below_threshold:current'))).toBe(true);
      // Routed in episode 1 only, now in episode 2 (reopened or requalified, then worked or rested again).
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:open:earlier'))).toBe(true);
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:action_logged:earlier'))).toBe(true);
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:resolved:earlier'))).toBe(true);
      expect(canSeeRecurrenceCase(who, caseByLabel('HAVEN:adjusted_below_threshold:earlier'))).toBe(true);
    }
  });

  // @spec RECUR-VIS-001
  it("scopes a case by its own programCode, never by its Care Navigator's programs", () => {
    // Both grids name the same Care Navigator; only the case's programCode decides.
    const havenCase = caseByLabel('HAVEN:routed:current');
    const otherCase = caseByLabel('OTHER:routed:current');
    expect(havenCase.careNavigatorId).toBe(otherCase.careNavigatorId);
    expect(canSeeRecurrenceCase(ACTORS.qaLeadOther, havenCase)).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.qaLeadHaven, otherCase)).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.opsLeadOther, havenCase)).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.directorOther, havenCase)).toBe(false);
    expect(canSeeRecurrenceCase(ACTORS.qaLeadBoth, havenCase)).toBe(true);
    expect(canSeeRecurrenceCase(ACTORS.qaLeadBoth, otherCase)).toBe(true);
  });

  // @spec RECUR-VIS-002, RECUR-API-014
  it('is the visibility step of allowedCaseActions: an actor who cannot see a case is offered nothing on it', () => {
    for (const who of Object.values(ACTORS)) {
      for (const { label, record } of GRID) {
        if (!canSeeRecurrenceCase(who, record)) {
          expect({ label, role: who.role, actions: allowedCaseActions(who, record) }).toEqual({ label, role: who.role, actions: [] });
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Allowed actions

const LOG = { action: 'logAction', requires: { note: true }, minLength: 10 };
const ROUTE = { action: 'route', requires: {}, minLength: 10 };
const RESOLVE = { action: 'resolve', requires: { note: true }, minLength: 10 };
const LOWER = { action: 'confirmLowerTier', requires: { reason: true }, minLength: 10 };

const CASES = {
  open: buildCase({ status: 'open', requiredActionKey: 'targeted_coaching' }),
  openHeld: buildCase({ status: 'open', requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' }),
  openCriticalOverride: buildCase({ status: 'open', requiredActionKey: 'immediate_leadership' }),
  loggedNonRouting: buildCase({ status: 'action_logged', requiredActionKey: 'targeted_coaching' }),
  loggedRouting: buildCase({ status: 'action_logged', requiredActionKey: 'formal_retraining' }),
  loggedHeld: buildCase({ status: 'action_logged', requiredActionKey: 'escalation_corrective', computedActionKey: 'formal_retraining' }),
  routedNoEvidence: buildCase({ status: 'routed', routingEpisodes: [1] }),
  routedEvidence: buildCase({ status: 'routed', routingEpisodes: [1], actionLog: [evidence(1)] }),
  // Evidence logged, then the case escalated: the evidence predates the new cutoff.
  routedEscalatedAfterEvidence: buildCase({
    status: 'routed',
    requiredActionKey: 'escalation_corrective',
    routingEpisodes: [1],
    actionLog: [evidence(1)],
    tierChanges: [
      tierChange('reset', null, 'formal_retraining', T.opened, 1),
      tierChange('up', 'formal_retraining', 'escalation_corrective', T.escalatedAfterEvidence, 1, 4),
    ],
  }),
  // Escalated before routing, evidence after routing, then held and lowered: lowering does not move the cutoff.
  routedEvidenceThenLowered: buildCase({
    status: 'routed',
    requiredActionKey: 'formal_retraining',
    computedActionKey: 'formal_retraining',
    routings: [routing(1, 'escalation_corrective')],
    actionLog: [evidence(1)],
    tierChanges: [
      tierChange('reset', null, 'formal_retraining', T.opened, 1),
      tierChange('up', 'formal_retraining', 'escalation_corrective', T.escalated, 1, 4),
      tierChange('held', 'escalation_corrective', 'formal_retraining', T.held, 1, 3),
      tierChange('down_confirmed', 'escalation_corrective', 'formal_retraining', T.lowered, 1, 3),
    ],
  }),
  // Lowered to a non-routing tier while routed: resolving needs only a note.
  routedLoweredNonRouting: buildCase({
    status: 'routed',
    requiredActionKey: 'targeted_coaching',
    computedActionKey: 'targeted_coaching',
    routingEpisodes: [1],
    tierChanges: [
      tierChange('reset', null, 'formal_retraining', T.opened, 1),
      tierChange('held', 'formal_retraining', 'targeted_coaching', T.held, 1, 2),
      tierChange('down_confirmed', 'formal_retraining', 'targeted_coaching', T.lowered, 1, 2),
    ],
  }),
  routedHeldNoEvidence: buildCase({ status: 'routed', requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching', routingEpisodes: [1] }),
  // Routed again in episode 2; the only evidence belongs to episode 1.
  routedEvidenceEarlierEpisode: buildCase({
    status: 'routed',
    episode: 2,
    routings: [routing(1), routing(2, 'formal_retraining', '2026-09-21T14:00:00.000Z')],
    actionLog: [evidence(1)],
  }),
  reopenedAfterRouting: buildCase({ status: 'open', episode: 2, routingEpisodes: [1] }),
  resolved: buildCase({ status: 'resolved', routingEpisodes: [1], actionLog: [evidence(1)] }),
  adjusted: buildCase({ status: 'adjusted_below_threshold', routingEpisodes: [1], computedActionKey: null }),
  routedOther: buildCase({ programCode: 'OTHER', status: 'routed', routingEpisodes: [1], actionLog: [evidence(1)] }),
};

/** QA Lead of HAVEN: the expected list for every case. */
const QA_LEAD_EXPECTED = {
  open: [LOG],
  openHeld: [LOG, LOWER],
  openCriticalOverride: [LOG],
  loggedNonRouting: [LOG, RESOLVE],
  loggedRouting: [LOG, ROUTE],
  loggedHeld: [LOG, ROUTE, LOWER],
  routedNoEvidence: [LOG],
  routedEvidence: [LOG, RESOLVE],
  routedEscalatedAfterEvidence: [LOG],
  routedEvidenceThenLowered: [LOG, RESOLVE],
  routedLoweredNonRouting: [LOG, RESOLVE],
  routedHeldNoEvidence: [LOG, LOWER],
  routedEvidenceEarlierEpisode: [LOG],
  reopenedAfterRouting: [LOG],
  resolved: [],
  adjusted: [],
  routedOther: [],
};

/** Operational Lead of HAVEN: logAction only on the routed cases of HAVEN. */
const OPS_LEAD_EXPECTED = {
  open: [],
  openHeld: [],
  openCriticalOverride: [],
  loggedNonRouting: [],
  loggedRouting: [],
  loggedHeld: [],
  routedNoEvidence: [LOG],
  routedEvidence: [LOG],
  routedEscalatedAfterEvidence: [LOG],
  routedEvidenceThenLowered: [LOG],
  routedLoweredNonRouting: [LOG],
  routedHeldNoEvidence: [LOG],
  routedEvidenceEarlierEpisode: [LOG],
  reopenedAfterRouting: [],
  resolved: [],
  adjusted: [],
  routedOther: [],
};

function actionsFor(who) {
  return Object.fromEntries(Object.entries(CASES).map(([key, record]) => [key, allowedCaseActions(who, record)]));
}

function allEmpty() {
  return Object.fromEntries(Object.keys(CASES).map((key) => [key, []]));
}

describe('allowedCaseActions', () => {
  // @spec RECUR-CORE-021, RECUR-API-017, RECUR-API-014
  it('offers a QA Lead each action only where its status and case-state guards pass', () => {
    expect(actionsFor(ACTORS.qaLeadHaven)).toEqual(QA_LEAD_EXPECTED);
  });

  // @spec RECUR-CORE-021, RECUR-API-016
  it('offers an Operational Lead logAction only while a visible case is routed, and nothing else', () => {
    expect(actionsFor(ACTORS.opsLeadHaven)).toEqual(OPS_LEAD_EXPECTED);
  });

  // @spec RECUR-CORE-021, RECUR-API-015
  it('offers a Program Director and an Administrator nothing on any case', () => {
    expect(actionsFor(ACTORS.directorHaven)).toEqual(allEmpty());
    expect(actionsFor(ACTORS.admin)).toEqual(allEmpty());
  });

  // @spec RECUR-CORE-021, RECUR-API-014
  it('offers QAS, Operational Personnel and a QA Lead without the program nothing', () => {
    expect(actionsFor(ACTORS.qasHaven)).toEqual(allEmpty());
    expect(actionsFor(ACTORS.opsPersonnelHaven)).toEqual(allEmpty());
    expect(actionsFor(ACTORS.qaLeadNone)).toEqual(allEmpty());
    expect(actionsFor(ACTORS.qaLeadOther)).toEqual({ ...allEmpty(), routedOther: [LOG, RESOLVE] });
  });

  // @spec RECUR-API-014, RECUR-VIS-001
  it('applies program scope from the case: a two-program QA Lead and the OTHER Operational Lead act on the OTHER case', () => {
    expect(allowedCaseActions(ACTORS.qaLeadBoth, CASES.routedOther)).toEqual([LOG, RESOLVE]);
    expect(allowedCaseActions(ACTORS.qaLeadBoth, CASES.loggedRouting)).toEqual([LOG, ROUTE]);
    expect(allowedCaseActions(ACTORS.opsLeadOther, CASES.routedOther)).toEqual([LOG]);
    expect(allowedCaseActions(ACTORS.opsLeadOther, CASES.routedEvidence)).toEqual([]);
  });

  // @spec RECUR-API-018
  it('names the free-text field each action needs and a minLength of 10 on every entry', () => {
    const seen = new Map();
    for (const who of Object.values(ACTORS)) {
      for (const record of Object.values(CASES)) {
        for (const entry of allowedCaseActions(who, record)) {
          expect(Object.keys(entry).sort()).toEqual(['action', 'minLength', 'requires']);
          expect(entry.minLength).toBe(10);
          seen.set(entry.action, entry.requires);
        }
      }
    }
    expect(Object.fromEntries(seen)).toEqual({
      logAction: { note: true },
      route: {},
      resolve: { note: true },
      confirmLowerTier: { reason: true },
    });
  });

  // @spec RECUR-API-014
  it('reads the case it is given and changes nothing in it', () => {
    const record = structuredClone(CASES.routedEvidence);
    const before = JSON.stringify(record);
    allowedCaseActions(ACTORS.qaLeadHaven, record);
    allowedCaseActions(ACTORS.opsLeadHaven, record);
    expect(JSON.stringify(record)).toBe(before);
  });

  // @spec RECUR-API-017
  it('offers resolve on a routing tier only once evidence of the current episode postdates the cutoff', () => {
    const withoutEvidence = buildCase({ status: 'routed', routingEpisodes: [1] });
    expect(allowedCaseActions(ACTORS.qaLeadHaven, withoutEvidence)).toEqual([LOG]);
    const withEvidence = { ...withoutEvidence, actionLog: [evidence(1, '2026-09-11T14:00:01.000Z')] };
    expect(allowedCaseActions(ACTORS.qaLeadHaven, withEvidence)).toEqual([LOG, RESOLVE]);
    // A QA Lead note is not completion evidence.
    const withQaNote = {
      ...withoutEvidence,
      actionLog: [{ ...evidence(1), type: 'action', byUserId: ACTORS.qaLeadHaven.userId, byRole: 'qa_lead' }],
    };
    expect(allowedCaseActions(ACTORS.qaLeadHaven, withQaNote)).toEqual([LOG]);
  });
});

// ---------------------------------------------------------------------------
// The shared refusal rule and the evidence cutoff (build contract exports the
// case action handlers apply, so handlers and allowedActions cannot drift).

describe('evidenceCutoffIso', () => {
  // @spec RECUR-STATE-018
  it('is the later of the latest routing and the latest up or reset entry of the current episode, null when neither exists', () => {
    expect(evidenceCutoffIso(CASES.routedNoEvidence)).toBe(T.routed);
    expect(evidenceCutoffIso(CASES.routedEscalatedAfterEvidence)).toBe(T.escalatedAfterEvidence);
    expect(evidenceCutoffIso({ ...CASES.open, tierChanges: [] })).toBeNull();
    // Episode 2: the episode-1 routing does not count; the episode-2 routing does.
    expect(evidenceCutoffIso(CASES.routedEvidenceEarlierEpisode)).toBe('2026-09-21T14:00:00.000Z');
  });

  // @spec RECUR-STATE-019
  it('is not moved by a down_confirmed entry', () => {
    expect(evidenceCutoffIso(CASES.routedEvidenceThenLowered)).toBe(T.routed);
  });
});

describe('caseActionRefusal', () => {
  // @spec RECUR-CORE-021, RECUR-ERR-007, RECUR-ERR-008
  it('answers 403 FORBIDDEN with details.action for a role without recurrence.act and for an Operational Lead route, resolve or confirmLowerTier', () => {
    for (const name of ['logAction', 'route', 'resolve', 'confirmLowerTier']) {
      expect(caseActionRefusal(ACTORS.directorHaven, CASES.routedEvidence, name)).toEqual({ status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${name}` } });
      expect(caseActionRefusal(ACTORS.admin, CASES.routedEvidence, name)).toEqual({ status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${name}` } });
    }
    for (const name of ['route', 'resolve', 'confirmLowerTier']) {
      expect(caseActionRefusal(ACTORS.opsLeadHaven, CASES.routedEvidence, name)).toEqual({ status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${name}` } });
    }
  });

  // @spec RECUR-ERR-009, RECUR-ERR-010
  it('answers 409 INVALID_TRANSITION with status and allowedFrom, routed only for an Operational Lead', () => {
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.open, 'route')).toEqual({ status: 409, code: 'INVALID_TRANSITION', details: { status: 'open', allowedFrom: ['action_logged'] } });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.resolved, 'logAction')).toEqual({
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'resolved', allowedFrom: ['open', 'action_logged', 'routed'] },
    });
    expect(caseActionRefusal(ACTORS.opsLeadHaven, CASES.reopenedAfterRouting, 'logAction')).toEqual({ status: 409, code: 'INVALID_TRANSITION', details: { status: 'open', allowedFrom: ['routed'] } });
  });

  // @spec RECUR-ERR-011, RECUR-ERR-012, RECUR-ERR-013, RECUR-ERR-014
  it('answers the four case-state codes with their details', () => {
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.loggedNonRouting, 'route')).toEqual({ status: 409, code: 'ROUTING_NOT_REQUIRED', details: { requiredActionKey: 'targeted_coaching' } });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.loggedRouting, 'resolve')).toEqual({ status: 409, code: 'ROUTING_REQUIRED', details: { requiredActionKey: 'formal_retraining' } });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.routedEscalatedAfterEvidence, 'resolve')).toEqual({
      status: 409,
      code: 'COMPLETION_EVIDENCE_REQUIRED',
      details: { evidenceCutoffIso: T.escalatedAfterEvidence },
    });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.open, 'confirmLowerTier')).toEqual({
      status: 409,
      code: 'REQUIRED_ACTION_NOT_HELD',
      details: { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' },
    });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, CASES.routedEvidence, 'resolve')).toBeNull();
  });

  // @spec RECUR-STATE-009, RECUR-STATE-018, RECUR-ERR-013
  it('counts evidence at the cutoff instant only when it was appended after the cutoff entry', () => {
    // Entry IDs are allocated in append order, as DATA's monotonic generator does.
    const routed = routing(1);
    const sameInstantEvidence = evidence(1, T.routed);
    const afterRouting = buildCase({ status: 'routed', routings: [routed], actionLog: [sameInstantEvidence] });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, afterRouting, 'resolve')).toBeNull();

    // A tier raise appended after that evidence at the same instant still invalidates it.
    const raised = tierChange('up', 'formal_retraining', 'escalation_corrective', T.routed, 1, 4);
    const raisedAfter = buildCase({
      status: 'routed',
      requiredActionKey: 'escalation_corrective',
      routings: [routed],
      actionLog: [sameInstantEvidence],
      tierChanges: [tierChange('reset', null, 'formal_retraining', T.opened, 1), raised],
    });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, raisedAfter, 'resolve')).toEqual({ status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: T.routed } });

    // Evidence appended before a routing at the same instant does not count.
    const earlyEvidence = evidence(1, T.routed);
    const beforeRouting = buildCase({ status: 'routed', routings: [routing(1)], actionLog: [earlyEvidence] });
    expect(caseActionRefusal(ACTORS.qaLeadHaven, beforeRouting, 'resolve')).toMatchObject({ code: 'COMPLETION_EVIDENCE_REQUIRED' });
  });
});
