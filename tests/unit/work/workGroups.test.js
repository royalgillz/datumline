// Unit tests for the My Work grouping, src/work/workGroups.js (sub-slice 3d,
// area D1): which group each item lands in, the order of the groups and the
// order inside each group, judged with the shared attemptLiveState at the
// `now` the caller passes.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it to
// tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work, Groups
// and ordering; Work item read model: "The client computes each item's live
// state with the shared attemptLiveState(sla, now)").
//
// Module contract under test (work-queues design, Interfaces and Module Map;
// UI-WORK-NEXT-004):
//   groupWorkItems(items, now) -> an array of groups in display
//   order, each `{ key, items }`, where `key` is one of 'overdue', 'due_soon',
//   'due_today', 'upcoming', 'no_deadline', 'waiting' and each entry of
//   `items` is the WorkItem (it may carry extra computed fields, such as its
//   live state, but keeps the item's `key`). `now` is an ISO instant (the
//   server-adjusted time). Due today is judged in each item's own
//   calendarSnapshot.timezone, never in a display zone.
//   Empty groups may be returned or left out; the tests read only the
//   non-empty ones (rendering of empty groups is checked in MyWork.test.jsx).
//
// Times: NOW is START_ISO, Thursday 2026-10-08 12:00 EDT (11:00 CDT, 09:00
// PDT). Vitest project 'ui'. Test data only: every name and ID is fictional.

import { describe, expect, it } from 'vitest';

import { groupWorkItems } from '../../../src/work/workGroups.js';
import {
  CALENDARS,
  openAttempt,
  START_ISO,
  ulidId,
  workItem,
} from '../../helpers/ui/work-item-fixtures.js';

const NOW = START_ISO;
const GROUP_ORDER = ['overdue', 'due_soon', 'due_today', 'upcoming', 'no_deadline', 'waiting'];

/** An SLA with the given instants (ET calendar unless `calendar` is given). */
function sla(n, dueSoonAtIso, deadlineIso, followUpAtIso, extra = {}) {
  return openAttempt({ n, startedAtIso: '2026-10-05T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso, ...extra });
}

// Overdue: past the deadline, before follow-up (deadline Wed 10:00 EDT).
const OVERDUE = workItem('review', { id: 'EV-1040', sla: sla(1, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z') });
// Overdue, follow-up passed (deadline Tue 10:00 EDT).
const FOLLOW_UP = workItem('follow_up', { id: 'EV-1039', sla: sla(2, '2026-10-06T13:00:00.000Z', '2026-10-06T14:00:00.000Z', '2026-10-07T14:00:00.000Z', { stageType: 'qas_submission' }) });
// Due soon since 11:00 EDT, deadline 14:00 EDT today.
const DUE_SOON = workItem('rework', { id: 'EV-1041', sla: sla(3, '2026-10-08T15:00:00.000Z', '2026-10-08T18:00:00.000Z', '2026-10-09T18:00:00.000Z', { stageType: 'qas_rework' }) });
// Due soon although the deadline is tomorrow (Fri 10:00 EDT).
const DUE_SOON_TOMORROW = workItem('review', { id: 'EV-1050', sla: sla(4, '2026-10-08T15:30:00.000Z', '2026-10-09T14:00:00.000Z', '2026-10-12T14:00:00.000Z') });
// On track, deadline 17:00 EDT today.
const TODAY_A = workItem('review', { id: 'EV-1042', sla: sla(5, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z') });
// On track, deadline 17:30 EDT today.
const TODAY_B = workItem('coach', { id: 'EV-1044', sla: sla(6, '2026-10-08T20:00:00.000Z', '2026-10-08T21:30:00.000Z', '2026-10-09T21:30:00.000Z', { stageType: 'ops_coaching' }) });
// On track in Los Angeles: deadline Thu 23:30 PDT, which is already Friday 02:30 in New York.
const TODAY_PT = workItem('review', {
  id: 'EV-1049',
  sla: sla(7, '2026-10-09T04:00:00.000Z', '2026-10-09T06:30:00.000Z', '2026-10-10T06:30:00.000Z', { calendar: CALENDARS.PT }),
});
// On track, deadline Fri 10:00 EDT.
const UPCOMING_A = workItem('review', { id: 'EV-1045', sla: sla(8, '2026-10-09T13:00:00.000Z', '2026-10-09T14:00:00.000Z', '2026-10-12T14:00:00.000Z') });
// On track, deadline Mon 11:00 EDT.
const UPCOMING_B = workItem('verify_coaching', {
  id: 'EV-1046',
  sla: sla(9, '2026-10-12T13:00:00.000Z', '2026-10-12T15:00:00.000Z', '2026-10-13T15:00:00.000Z', { stageType: 'qa_lead_verification' }),
});
// No SLA: a draft without an encounter time and a case, created on different days.
const DRAFT = workItem('continue_draft', { id: 'EV-1047', createdAtIso: '2026-10-06T14:00:00.000Z' });
const CASE = workItem('act_on_case', { id: ulidId('RC', 1), title: 'Recurrence case 1', createdAtIso: '2026-10-05T14:00:00.000Z' });
// Waiting: one overdue, one with no SLA, updated at different times.
const WAITING_OVERDUE = workItem('awaiting_qa_review', {
  id: 'EV-1048',
  sla: sla(10, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z'),
  updatedAtIso: '2026-10-08T10:00:00.000Z',
});
const WAITING_NO_SLA = workItem('awaiting_decision', { id: ulidId('SCR', 1), title: 'SLA request', updatedAtIso: '2026-10-08T15:00:00.000Z' });

const ALL = [
  WAITING_OVERDUE,
  UPCOMING_B,
  TODAY_PT,
  DRAFT,
  OVERDUE,
  TODAY_B,
  WAITING_NO_SLA,
  DUE_SOON_TOMORROW,
  CASE,
  UPCOMING_A,
  FOLLOW_UP,
  TODAY_A,
  DUE_SOON,
];

function group(items, now = NOW) {
  return groupWorkItems(items, now).filter((g) => g.items.length > 0);
}

/** { groupKey: [item keys in order] } of the non-empty groups. */
function keysByGroup(items, now = NOW) {
  return Object.fromEntries(group(items, now).map((g) => [g.key, g.items.map((entry) => entry.key)]));
}

function groupOf(item, items = [item], now = NOW) {
  const found = group(items, now).filter((g) => g.items.some((entry) => entry.key === item.key));
  expect(found, `${item.title} sits in exactly one group`).toHaveLength(1);
  return found[0].key;
}

describe('one group per item, first matching rule wins', () => {
  // @spec UI-WORK-GROUP-001
  it('places every item in exactly one group', () => {
    const placed = group(ALL).flatMap((g) => g.items.map((entry) => entry.key));
    expect([...placed].sort()).toEqual(ALL.map((item) => item.key).sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  // @spec UI-WORK-GROUP-001, UI-WORK-GROUP-002
  it('puts a waiting item in Waiting on others whatever its SLA state, before the other rules', () => {
    expect(groupOf(WAITING_OVERDUE)).toBe('waiting');
    expect(groupOf(WAITING_NO_SLA)).toBe('waiting');
    const waitingDueSoon = workItem('with_operations', {
      id: 'EV-1060',
      sla: sla(20, '2026-10-08T15:00:00.000Z', '2026-10-08T18:00:00.000Z', '2026-10-09T18:00:00.000Z', { stageType: 'ops_coaching' }),
    });
    const waitingToday = workItem('awaiting_verification', {
      id: 'EV-1061',
      sla: sla(21, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z', { stageType: 'qa_lead_verification' }),
    });
    expect(groupOf(waitingDueSoon)).toBe('waiting');
    expect(groupOf(waitingToday)).toBe('waiting');
  });

  // @spec UI-WORK-GROUP-001, UI-WORK-GROUP-003
  it('puts a non-waiting item with sla null in No deadline', () => {
    expect(groupOf(DRAFT)).toBe('no_deadline');
    expect(groupOf(CASE)).toBe('no_deadline');
    expect(groupOf(workItem('finish_setup', { id: ulidId('USR', 40), title: 'Test New User' }))).toBe('no_deadline');
  });

  // @spec UI-WORK-GROUP-004
  it('puts a non-waiting item whose live state is overdue or overdue_follow_up in Overdue', () => {
    expect(groupOf(OVERDUE)).toBe('overdue');
    expect(groupOf(FOLLOW_UP)).toBe('overdue');
  });

  // @spec UI-WORK-GROUP-005
  it('puts a non-waiting item whose live state is due_soon in Due soon, even when its deadline is tomorrow', () => {
    expect(groupOf(DUE_SOON)).toBe('due_soon');
    expect(groupOf(DUE_SOON_TOMORROW)).toBe('due_soon');
  });

  // @spec UI-WORK-GROUP-006
  it('puts an on-track item whose deadline is before the end of today in its own calendar timezone in Due today', () => {
    expect(groupOf(TODAY_A)).toBe('due_today');
    expect(groupOf(TODAY_B)).toBe('due_today');
    // 23:30 PDT today is Friday in New York, the display zone: still Due today.
    expect(groupOf(TODAY_PT)).toBe('due_today');
    // The same instants under the New York calendar fall on Friday: Upcoming.
    const sameInstantsInNewYork = workItem('review', {
      id: 'EV-1062',
      sla: sla(22, '2026-10-09T04:00:00.000Z', '2026-10-09T06:30:00.000Z', '2026-10-10T06:30:00.000Z'),
    });
    expect(groupOf(sameInstantsInNewYork)).toBe('upcoming');
  });

  // @spec UI-WORK-GROUP-007
  it('puts every other non-waiting item with an SLA in Upcoming', () => {
    expect(groupOf(UPCOMING_A)).toBe('upcoming');
    expect(groupOf(UPCOMING_B)).toBe('upcoming');
  });

  // @spec UI-WORK-LIVE-001
  it('judges the live state with attemptLiveState at the given now, not the liveState the server stamped', () => {
    const stampedOnTrack = workItem('review', {
      id: 'EV-1063',
      sla: sla(23, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z', { liveState: 'on_track' }),
    });
    expect(groupOf(stampedOnTrack)).toBe('overdue');

    const stampedOverdue = workItem('review', {
      id: 'EV-1064',
      sla: sla(24, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z', { liveState: 'overdue' }),
    });
    expect(groupOf(stampedOverdue)).toBe('due_today');
    // The same item two hours later (server-adjusted now 16:00 EDT) is due soon.
    expect(groupOf(stampedOverdue, [stampedOverdue], '2026-10-08T20:00:00.000Z')).toBe('due_soon');
  });
});

describe('group order and order within groups', () => {
  // @spec UI-WORK-GROUP-013
  it('returns the groups in the order Overdue, Due soon, Due today, Upcoming, No deadline, Waiting on others', () => {
    expect(group(ALL).map((g) => g.key)).toEqual(GROUP_ORDER);
    const all = groupWorkItems(ALL, NOW).map((g) => g.key);
    expect(all.filter((key) => GROUP_ORDER.includes(key))).toEqual(GROUP_ORDER.filter((key) => all.includes(key)));
  });

  // @spec UI-WORK-GROUP-008, SLA-LIVE-007, SLA-LIVE-008
  it('orders Overdue by deadlineIso ascending, most overdue first', () => {
    expect(keysByGroup(ALL).overdue).toEqual([FOLLOW_UP.key, OVERDUE.key]);
  });

  // @spec UI-WORK-GROUP-009, SLA-LIVE-007, SLA-LIVE-008
  it('orders Due soon, Due today and Upcoming by deadlineIso ascending', () => {
    const groups = keysByGroup(ALL);
    expect(groups.due_soon).toEqual([DUE_SOON.key, DUE_SOON_TOMORROW.key]);
    expect(groups.due_today).toEqual([TODAY_A.key, TODAY_B.key, TODAY_PT.key]);
    expect(groups.upcoming).toEqual([UPCOMING_A.key, UPCOMING_B.key]);
  });

  // @spec UI-WORK-GROUP-010
  it('orders No deadline by createdAtIso ascending', () => {
    expect(keysByGroup(ALL).no_deadline).toEqual([CASE.key, DRAFT.key]);
  });

  // @spec UI-WORK-GROUP-011
  it('orders Waiting on others by updatedAtIso descending', () => {
    expect(keysByGroup(ALL).waiting).toEqual([WAITING_NO_SLA.key, WAITING_OVERDUE.key]);
  });

  // @spec UI-WORK-GROUP-001
  it('gives the same groups whatever the input order', () => {
    const reversed = [...ALL].reverse();
    expect(keysByGroup(reversed)).toEqual(keysByGroup(ALL));
  });
});
