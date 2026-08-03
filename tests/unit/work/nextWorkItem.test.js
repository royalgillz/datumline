// Unit tests for the Next in My Work selection, nextWorkItem(items, now,
// { excludeEntityId }) in src/work/workGroups.js (sub-slice 4a, area A10):
// the first item My Work would show for a response at `now`, skipping waiting
// items and the record just acted on, read from the same groupWorkItems the
// My Work list uses.
//
// Staged under tests/_pending/unit/work/; the 4a pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Next in My Work:
// Source; My Work: Groups and ordering; Interfaces: "nextWorkItem(items, now,
// { excludeEntityId }) returning a WorkItem or null").
//
// Module contract under test:
//   nextWorkItem(items, now, { excludeEntityId } = {}) -> WorkItem | null,
//   pure; `now` an ISO instant (the caller's server-adjusted now). The item
//   returned is the WorkItem (it may carry groupWorkItems' computed
//   `liveState`), so the tests compare `key` and the item's own fields.
//
// Times: NOW is START_ISO, Thursday 2026-10-08 12:00 EDT. Vitest project 'ui'.
// Test data only: every name and ID is fictional.

import { describe, expect, it } from 'vitest';

import { groupWorkItems, nextWorkItem } from '../../../src/work/workGroups.js';
import { MINUTE, openAttempt, START_ISO, ulidId, workItem } from '../../helpers/ui/work-item-fixtures.js';

const NOW = START_ISO;

/** An SLA with the given instants on the New York calendar. */
function sla(n, dueSoonAtIso, deadlineIso, followUpAtIso, extra = {}) {
  return openAttempt({ n, startedAtIso: '2026-10-05T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso, ...extra });
}

// Overdue since Wednesday 10:00 EDT and since Wednesday 14:00 EDT.
const OVERDUE_EARLY = workItem('review', { id: 'EV-1040', sla: sla(1, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z') });
const OVERDUE_LATE = workItem('review', { id: 'EV-1041', sla: sla(2, '2026-10-07T17:00:00.000Z', '2026-10-07T18:00:00.000Z', '2026-10-09T18:00:00.000Z') });
// Due soon since 11:00 EDT, deadline 14:00 EDT today.
const DUE_SOON = workItem('rework', { id: 'EV-1042', sla: sla(3, '2026-10-08T15:00:00.000Z', '2026-10-08T18:00:00.000Z', '2026-10-09T18:00:00.000Z', { stageType: 'qas_rework' }) });
// On track, deadline 17:00 EDT today.
const DUE_TODAY = workItem('review', { id: 'EV-1043', sla: sla(4, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z') });
// On track, deadline Friday 10:00 EDT and Monday 11:00 EDT.
const UPCOMING_SOON = workItem('review', { id: 'EV-1044', sla: sla(5, '2026-10-09T13:00:00.000Z', '2026-10-09T14:00:00.000Z', '2026-10-12T14:00:00.000Z') });
const UPCOMING_LATER = workItem('verify_coaching', {
  id: 'EV-1045',
  sla: sla(6, '2026-10-12T13:00:00.000Z', '2026-10-12T15:00:00.000Z', '2026-10-13T15:00:00.000Z', { stageType: 'qa_lead_verification' }),
});
// No SLA, created on different days.
const DRAFT_OLD = workItem('continue_draft', { id: 'EV-1046', createdAtIso: '2026-10-05T14:00:00.000Z' });
const CASE_NEW = workItem('act_on_case', { id: ulidId('RC', 1), title: 'Recurrence case 1', createdAtIso: '2026-10-06T14:00:00.000Z' });
// Waiting items: one overdue before every other deadline, one with no SLA.
const WAITING_OVERDUE = workItem('awaiting_qa_review', {
  id: 'EV-1047',
  sla: sla(7, '2026-10-06T13:00:00.000Z', '2026-10-06T14:00:00.000Z', '2026-10-07T14:00:00.000Z'),
});
const WAITING_NO_SLA = workItem('with_operations', { id: 'EV-1048', createdAtIso: '2026-10-01T14:00:00.000Z' });

const ALL = [UPCOMING_LATER, DRAFT_OLD, WAITING_OVERDUE, DUE_TODAY, OVERDUE_LATE, CASE_NEW, DUE_SOON, WAITING_NO_SLA, UPCOMING_SOON, OVERDUE_EARLY];

/** The key of what nextWorkItem returns, or null. */
function nextKey(items, now = NOW, options) {
  const item = options === undefined ? nextWorkItem(items, now) : nextWorkItem(items, now, options);
  return item === null ? null : item.key;
}

describe('nextWorkItem: the first item in My Work display order', () => {
  // @spec UI-WORK-NEXT-003
  it('returns the overdue item with the earliest deadline, whatever the input order', () => {
    expect(nextKey(ALL)).toBe(OVERDUE_EARLY.key);
    expect(nextKey([...ALL].reverse())).toBe(OVERDUE_EARLY.key);
  });

  // @spec UI-WORK-NEXT-003
  it('returns the WorkItem itself, with its own fields', () => {
    const item = nextWorkItem(ALL, NOW, { excludeEntityId: null });
    expect(item).toMatchObject({ key: OVERDUE_EARLY.key, verb: 'review', entity: OVERDUE_EARLY.entity, title: 'EV-1040', sla: OVERDUE_EARLY.sla });
  });

  // @spec UI-WORK-NEXT-003
  it('walks the groups in the order Overdue, Due soon, Due today, Upcoming, No deadline', () => {
    const steps = [
      [OVERDUE_EARLY, OVERDUE_LATE],
      [DUE_SOON],
      [DUE_TODAY],
      [UPCOMING_SOON, UPCOMING_LATER],
      [DRAFT_OLD, CASE_NEW],
    ];
    let remaining = [...ALL];
    for (const [first, ...rest] of steps) {
      expect(nextKey(remaining)).toBe(first.key);
      remaining = remaining.filter((item) => item !== first && !rest.includes(item));
    }
    expect(remaining.every((item) => item.waiting)).toBe(true);
  });

  // @spec UI-WORK-NEXT-003
  it('orders inside a group as My Work does: deadline first, then creation for items with no deadline', () => {
    expect(nextKey([OVERDUE_LATE, OVERDUE_EARLY])).toBe(OVERDUE_EARLY.key);
    expect(nextKey([UPCOMING_LATER, UPCOMING_SOON])).toBe(UPCOMING_SOON.key);
    expect(nextKey([CASE_NEW, DRAFT_OLD])).toBe(DRAFT_OLD.key);
  });

  // @spec UI-WORK-NEXT-003
  it('skips every waiting item, even one overdue before every other deadline', () => {
    expect(nextKey([WAITING_OVERDUE, DUE_TODAY])).toBe(DUE_TODAY.key);
    expect(nextKey([WAITING_NO_SLA, DRAFT_OLD])).toBe(DRAFT_OLD.key);
    expect(nextKey([WAITING_OVERDUE, WAITING_NO_SLA])).toBeNull();
  });

  // @spec UI-WORK-NEXT-003
  it('judges the groups at the `now` it is given', () => {
    // A: on track at 12:00 EDT (deadline 13:00 EDT today, Due Soon from 12:30); B: Due Soon (deadline 16:00 EDT).
    const a = workItem('review', { id: 'EV-1050', sla: sla(10, '2026-10-08T16:30:00.000Z', '2026-10-08T17:00:00.000Z', '2026-10-09T17:00:00.000Z') });
    const b = workItem('review', { id: 'EV-1051', sla: sla(11, '2026-10-08T15:00:00.000Z', '2026-10-08T20:00:00.000Z', '2026-10-09T20:00:00.000Z') });
    // At 12:00 B is Due soon and A Due today; at 12:45 both are Due soon and A's deadline is earlier.
    expect(nextKey([a, b], NOW)).toBe(b.key);
    expect(nextKey([a, b], new Date(Date.parse(NOW) + 45 * MINUTE).toISOString())).toBe(a.key);
  });

  // @spec UI-WORK-NEXT-003
  it('returns null for no items', () => {
    expect(nextWorkItem([], NOW, {})).toBeNull();
  });
});

describe('nextWorkItem: excludeEntityId', () => {
  // @spec UI-WORK-NEXT-003
  it('skips the item whose entity.id equals excludeEntityId', () => {
    expect(nextKey(ALL, NOW, { excludeEntityId: 'EV-1040' })).toBe(OVERDUE_LATE.key);
    expect(nextKey([DUE_SOON, DRAFT_OLD], NOW, { excludeEntityId: 'EV-1042' })).toBe(DRAFT_OLD.key);
  });

  // @spec UI-WORK-NEXT-003
  it('skips every item of the excluded record, not only the first', () => {
    const assign = workItem('assign_owner', {
      id: 'EV-1040',
      sla: sla(12, '2026-10-07T12:00:00.000Z', '2026-10-07T13:00:00.000Z', '2026-10-09T13:00:00.000Z', { missingOwnerReason: 'pool_empty' }),
    });
    expect(nextKey([assign, OVERDUE_EARLY, DUE_TODAY], NOW, { excludeEntityId: 'EV-1040' })).toBe(DUE_TODAY.key);
  });

  // @spec UI-WORK-NEXT-003
  it('returns null when the excluded record is the only active item', () => {
    expect(nextKey([OVERDUE_EARLY, WAITING_NO_SLA], NOW, { excludeEntityId: 'EV-1040' })).toBeNull();
  });

  // @spec UI-WORK-NEXT-003
  it('excludes nothing without the option or with a null excludeEntityId', () => {
    expect(nextKey([OVERDUE_EARLY, DUE_TODAY])).toBe(OVERDUE_EARLY.key);
    expect(nextKey([OVERDUE_EARLY, DUE_TODAY], NOW, { excludeEntityId: null })).toBe(OVERDUE_EARLY.key);
  });
});

describe('nextWorkItem and groupWorkItems share one order', () => {
  /** The first non-waiting, non-excluded item of the My Work groups, by key. */
  function firstShown(items, now, excludeEntityId) {
    for (const group of groupWorkItems(items, now)) {
      if (group.key === 'waiting') continue;
      const hit = group.items.find((item) => item.entity.id !== excludeEntityId);
      if (hit) return hit.key;
    }
    return null;
  }

  // @spec UI-WORK-NEXT-004
  it('agrees with the first row the My Work groups show, for every subset of items, three nows and three exclusions', () => {
    const nows = [NOW, new Date(Date.parse(NOW) + 2 * 60 * MINUTE).toISOString(), '2026-10-09T15:00:00.000Z'];
    const exclusions = [null, 'EV-1040', 'EV-1042'];
    let checked = 0;
    for (let mask = 0; mask < 1 << ALL.length; mask += 1) {
      const subset = ALL.filter((_, i) => mask & (1 << i));
      for (const now of nows) {
        for (const excludeEntityId of exclusions) {
          expect(nextKey(subset, now, { excludeEntityId }), `mask ${mask} at ${now} excluding ${excludeEntityId}`).toBe(
            firstShown(subset, now, excludeEntityId),
          );
          checked += 1;
        }
      }
    }
    expect(checked).toBe((1 << ALL.length) * 9);
  });
});
