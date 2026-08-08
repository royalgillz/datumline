// The My Work grouping (work-queues design, My Work, Groups and ordering).
// Pure: the caller passes `now`, the server-adjusted ISO instant.
//
//   groupWorkItems(items, now) -> [{ key, items }] in display order; each
//   entry is the WorkItem plus `liveState` (null without an `sla`).

import { localDateOf } from '../domain/dates.js';
import { attemptLiveState } from '../domain/sla.js';

export const WORK_GROUP_KEYS = Object.freeze(['overdue', 'due_soon', 'due_today', 'upcoming', 'no_deadline', 'waiting']);

const byAsc = (field) => (a, b) => Date.parse(a[field] ?? a.sla?.[field]) - Date.parse(b[field] ?? b.sla?.[field]);
const ORDER = {
  overdue: byAsc('deadlineIso'),
  due_soon: byAsc('deadlineIso'),
  due_today: byAsc('deadlineIso'),
  upcoming: byAsc('deadlineIso'),
  no_deadline: byAsc('createdAtIso'),
  waiting: (a, b) => Date.parse(b.updatedAtIso) - Date.parse(a.updatedAtIso),
};

/** The group of one item at `now`; the first matching rule wins. */
function groupKeyOf(item, liveState, now) {
  if (item.waiting) return 'waiting';
  if (!item.sla) return 'no_deadline';
  if (liveState === 'overdue' || liveState === 'overdue_follow_up') return 'overdue';
  if (liveState === 'due_soon') return 'due_soon';
  // On track: the deadline is after now, so "before the end of today" is "on today's date" in the item's own zone.
  const zone = item.sla.calendarSnapshot?.timezone;
  const deadlineDay = localDateOf(item.sla.deadlineIso, zone);
  return deadlineDay !== null && deadlineDay <= localDateOf(now, zone) ? 'due_today' : 'upcoming';
}

/**
 * @spec UI-WORK-GROUP-001, UI-WORK-GROUP-002, UI-WORK-GROUP-003, UI-WORK-GROUP-004, UI-WORK-GROUP-005
 * @spec UI-WORK-GROUP-006, UI-WORK-GROUP-007, UI-WORK-GROUP-008, UI-WORK-GROUP-009, UI-WORK-GROUP-010
 * @spec UI-WORK-GROUP-011, UI-WORK-GROUP-013, UI-WORK-LIVE-001, SLA-LIVE-007, SLA-LIVE-008
 * @param {Array<object>} items
 * @param {string} now
 * @returns {Array<{ key: string, items: Array<object> }>}
 */
export function groupWorkItems(items, now) {
  const groups = Object.fromEntries(WORK_GROUP_KEYS.map((key) => [key, []]));
  for (const item of items ?? []) {
    const liveState = item.sla ? attemptLiveState(item.sla, now) : null;
    groups[groupKeyOf(item, liveState, now)].push({ ...item, liveState });
  }
  return WORK_GROUP_KEYS.map((key) => ({ key, items: groups[key].sort(ORDER[key]) }));
}

/**
 * The Next in My Work suggestion: the first row My Work would show at `now`,
 * skipping the waiting group and every item of the excluded record; null when
 * there is none.
 * @spec UI-WORK-NEXT-003, UI-WORK-NEXT-004
 * @param {Array<object>} items
 * @param {string} now
 * @param {{ excludeEntityId?: string | null }} [options]
 * @returns {object | null}
 */
export function nextWorkItem(items, now, { excludeEntityId = null } = {}) {
  for (const group of groupWorkItems(items, now)) {
    if (group.key === 'waiting') continue;
    const hit = group.items.find((item) => item.entity?.id !== excludeEntityId || excludeEntityId == null);
    if (hit) return hit;
  }
  return null;
}
