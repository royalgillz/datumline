// @vitest-environment node
//
// IAM's `canSee` for `recurrenceCases` delegates the role rule to RECUR's
// shared `canSeeRecurrenceCase` (sub-slice 2f).
//
// Expected behavior comes from:
//   - docs/intent/identity-access/identity-access-design.md, Visibility by
//     collection, `recurrenceCases` row: Administrator all; QA Lead in
//     program scope; Operational Lead and Program Director in program scope
//     and ever routed (RECUR `canSeeRecurrenceCase`); QAS and Operational
//     Personnel none (IAM-VIS-014);
//   - docs/intent/recurrence/recurrence-design.md, Visibility and Access:
//     "The role rule below is the shared function canSeeRecurrenceCase(actor,
//     case), which IAM's canSee, case lists, the live update stream, and
//     reporting all use" (RECUR-VIS-002).
// The test asks both functions about every pair of actor and case and
// requires the same answer, then pins the answers for the leads.
//
// Module contracts this file relies on:
//   - server/iam/actor.js exports buildActor(userRecord, { sessionId, provider });
//   - server/iam/visibility.js exports canSee(actor, collection, record, view),
//     the optional view a store view (get, list) over the fixture records;
//   - src/domain/recurrence.js exports canSeeRecurrenceCase(actor, case).
// The case fixtures are built here with RECUR's tier keys, statuses and
// routing entries (recurrence design, Recurrence Case Record).
//
// Test data only: every user, Care Navigator and identifier is fictional.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee } from '../../../server/iam/visibility.js';
import { canSeeRecurrenceCase } from '../../../src/domain/recurrence.js';

import { buildVisibilityRepo, entriesOf } from '../../helpers/server/iam-fixtures.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const USERS_MS = Date.parse('2026-04-01T00:00:00.000Z');
const CASE_MS = Date.parse('2026-09-01T00:00:00.000Z');

function user(n, key, role, programCodes) {
  return {
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name: `Test ${key}`,
    email: `${key.toLowerCase()}@test.local`,
    role,
    programCodes: [...programCodes],
    status: 'active',
  };
}

const USERS = {
  admin: user(1, 'admin', 'administrator', []),
  qas: user(2, 'qas', 'qas', ['HAVEN']),
  qaLead: user(3, 'qaLead', 'qa_lead', ['HAVEN']),
  qaLeadOther: user(4, 'qaLeadOther', 'qa_lead', ['OTHER']),
  qaLeadNone: user(5, 'qaLeadNone', 'qa_lead', []),
  opsPersonnel: user(6, 'opsPersonnel', 'ops_personnel', ['HAVEN']),
  opsLead: user(7, 'opsLead', 'ops_lead', ['HAVEN']),
  opsLeadBoth: user(8, 'opsLeadBoth', 'ops_lead', ['HAVEN', 'OTHER']),
  director: user(9, 'director', 'program_director', ['HAVEN']),
  directorOther: user(10, 'directorOther', 'program_director', ['OTHER']),
};

const CN = `CN-${testUlid(21, CASE_MS)}`;
const POLICY_ID = `RCP-${testUlid(22, CASE_MS)}`;
let seq = 100;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${testUlid(seq, CASE_MS)}`;
}

function occurrence(evaluationId, encounterLocalDate, encounterAtIso) {
  return {
    evaluationId,
    duplicateEvaluationIds: [],
    encounterAtIso,
    encounterLocalDate,
    severitySnapshot: 'high',
    flagKind: 'red_flag',
    flagNameSnapshot: 'Wrong referral',
  };
}

function routing(episode, tierKey) {
  return {
    id: nextId('RCE'),
    routedAtIso: '2026-09-11T14:00:00.000Z',
    routedByUserId: USERS.qaLead.id,
    toRoles: ['ops_lead', 'program_director'],
    tierKey,
    note: null,
    episode,
  };
}

/** A recurrence case with RECUR tier keys; `routedEpisodes` lists the episode of each routing. */
function recurrenceCase({ label, programCode, status, episode = 1, requiredActionKey, computedActionKey = requiredActionKey, routedEpisodes = [] }) {
  const occurrences = [
    occurrence('EV-1101', '2026-09-02', '2026-09-02T14:00:00.000Z'),
    occurrence('EV-1102', '2026-09-05', '2026-09-05T14:00:00.000Z'),
    occurrence('EV-1103', '2026-09-09', '2026-09-09T14:00:00.000Z'),
  ];
  return {
    label,
    record: {
      id: nextId('RC'),
      version: 3,
      createdAtIso: '2026-09-10T14:00:00.000Z',
      createdByUserId: null,
      updatedAtIso: '2026-09-12T14:00:00.000Z',
      updatedByUserId: null,
      identityKey: `${programCode}|${CN}|RF-02`,
      programCode,
      careNavigatorId: CN,
      flagCode: 'RF-02',
      flagKind: 'red_flag',
      flagNameSnapshot: 'Wrong referral',
      severity: 'high',
      occurrences,
      count: occurrences.length,
      computedActionKey,
      requiredActionKey,
      requiredActionSetAtIso: '2026-09-10T14:00:00.000Z',
      policyId: POLICY_ID,
      policyRevisionNumber: 1,
      windowStartDate: null,
      status,
      episode,
      createdCause: { kind: 'reconcile_job', jobRunId: 'RUN-TEST-1' },
      statusHistory: [],
      actionLog: [],
      routings: routedEpisodes.map((e) => routing(e, 'formal_retraining')),
      resolutions: [],
      adjustments: [],
      tierChanges: [],
    },
  };
}

const CASES = [
  recurrenceCase({ label: 'havenOpen', programCode: 'HAVEN', status: 'open', requiredActionKey: 'targeted_coaching' }),
  recurrenceCase({ label: 'havenLogged', programCode: 'HAVEN', status: 'action_logged', requiredActionKey: 'formal_retraining' }),
  recurrenceCase({ label: 'havenRouted', programCode: 'HAVEN', status: 'routed', requiredActionKey: 'formal_retraining', routedEpisodes: [1] }),
  recurrenceCase({ label: 'havenResolvedNeverRouted', programCode: 'HAVEN', status: 'resolved', requiredActionKey: 'targeted_coaching' }),
  recurrenceCase({ label: 'havenResolvedRouted', programCode: 'HAVEN', status: 'resolved', requiredActionKey: 'escalation_corrective', routedEpisodes: [1] }),
  recurrenceCase({ label: 'havenReopenedRoutedEarlier', programCode: 'HAVEN', status: 'open', episode: 2, requiredActionKey: 'immediate_leadership', routedEpisodes: [1] }),
  recurrenceCase({ label: 'havenAdjustedRouted', programCode: 'HAVEN', status: 'adjusted_below_threshold', requiredActionKey: 'formal_retraining', computedActionKey: null, routedEpisodes: [1] }),
  recurrenceCase({ label: 'otherOpen', programCode: 'OTHER', status: 'open', requiredActionKey: 'targeted_coaching' }),
  recurrenceCase({ label: 'otherRouted', programCode: 'OTHER', status: 'routed', requiredActionKey: 'formal_retraining', routedEpisodes: [1] }),
];

let view;
let actors;

beforeAll(async () => {
  view = await buildVisibilityRepo(entriesOf('recurrenceCases', CASES.map((c) => c.record)));
  actors = Object.fromEntries(Object.entries(USERS).map(([key, u]) => [key, buildActor(u, { sessionId: null, provider: null })]));
});

/** The labels of the cases the actor sees through IAM's canSee. */
function seenThroughIam(key) {
  return CASES.filter((c) => canSee(actors[key], 'recurrenceCases', c.record, view) === true).map((c) => c.label);
}

describe("canSee('recurrenceCases') delegates to canSeeRecurrenceCase", () => {
  // @spec IAM-VIS-014, RECUR-VIS-002
  it('answers exactly as canSeeRecurrenceCase for every actor and every case', () => {
    const disagreements = [];
    for (const [key, actor] of Object.entries(actors)) {
      for (const { label, record } of CASES) {
        const iam = canSee(actor, 'recurrenceCases', record, view);
        const recur = canSeeRecurrenceCase(actor, record);
        if (iam !== recur) disagreements.push({ actor: key, label, iam, recur });
      }
    }
    expect(disagreements).toEqual([]);
  });

  // @spec IAM-VIS-014, RECUR-VIS-004, RECUR-VIS-008
  it('shows an Operational Lead only the cases of their programs that were ever routed', () => {
    expect(seenThroughIam('opsLead')).toEqual(['havenRouted', 'havenResolvedRouted', 'havenReopenedRoutedEarlier', 'havenAdjustedRouted']);
    expect(seenThroughIam('opsLeadBoth')).toEqual(['havenRouted', 'havenResolvedRouted', 'havenReopenedRoutedEarlier', 'havenAdjustedRouted', 'otherRouted']);
  });

  // @spec IAM-VIS-014, RECUR-VIS-005, RECUR-VIS-008
  it('shows a Program Director the same ever-routed set of their programs', () => {
    expect(seenThroughIam('director')).toEqual(['havenRouted', 'havenResolvedRouted', 'havenReopenedRoutedEarlier', 'havenAdjustedRouted']);
    expect(seenThroughIam('directorOther')).toEqual(['otherRouted']);
  });

  // @spec RECUR-VIS-002, RECUR-VIS-003, RECUR-VIS-006, RECUR-VIS-007
  it('carries the rest of the role rule unchanged: QA Leads by program, the Administrator everything, QAS and Operational Personnel nothing', () => {
    expect(seenThroughIam('qaLead')).toEqual([
      'havenOpen',
      'havenLogged',
      'havenRouted',
      'havenResolvedNeverRouted',
      'havenResolvedRouted',
      'havenReopenedRoutedEarlier',
      'havenAdjustedRouted',
    ]);
    expect(seenThroughIam('qaLeadOther')).toEqual(['otherOpen', 'otherRouted']);
    expect(seenThroughIam('qaLeadNone')).toEqual([]);
    expect(seenThroughIam('admin')).toEqual(CASES.map((c) => c.label));
    expect(seenThroughIam('qas')).toEqual([]);
    expect(seenThroughIam('opsPersonnel')).toEqual([]);
  });
});
