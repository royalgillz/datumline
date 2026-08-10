// The approval DiffCard rows of the governance detail pages (SLA design,
// Governance Screens: Detail pages; UI-DS Page patterns, DiffCard): one row
// per leaf of an SLA configuration request's subject value, and one row per
// category of a breach category change set. Pure: the rows carry strings and
// React nodes, DiffCard renders them.
import { createElement } from 'react';

import { formatLocalDate, formatTimeOfDay, formatZoneName } from '../ui/format.js';
import { WEEKDAY_LABELS, governanceFieldLabel, label } from '../ui/labels.js';

const NOT_PRESENT = 'Not present';
const ONE_DAY_FOLLOW_UP = 'One business day after the deadline';

const byHolidayDate = (a, b) => (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0);
const holidayText = (holiday) => `${formatLocalDate(holiday.holidayDate)} ${holiday.label}`;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const hours = (n) => `${n} business ${n === 1 ? 'hour' : 'hours'}`;

/** A leaf value as shown in its row; `key` is its dotted path. */
function leafText(key, value) {
  if (value === undefined) return NOT_PRESENT;
  if (key === 'alertPolicy.followUpAfterOverdueBusinessHours') return value === null ? ONE_DAY_FOLLOW_UP : `${hours(value)} after the deadline`;
  if (key === 'alertPolicy.dueSoonRemainingFraction') return `${Number((value * 100).toFixed(1))}%`;
  if (key.startsWith('allowancesBusinessHours.')) return hours(value);
  if (key === 'workingDays') return value.map((day) => label(WEEKDAY_LABELS, day)).join(', ');
  if (key === 'holidaysCoveredThroughDate') return formatLocalDate(value);
  if (key === 'timezone' && value !== null) return formatZoneName(value);
  if ((key === 'businessStartLocal' || key === 'businessEndLocal') && value !== null) return formatTimeOfDay(value);
  if (key === 'holidays') {
    if (value.length === 0) return 'None';
    return createElement(
      'ul',
      { className: 'flex flex-col gap-1' },
      [...value].sort(byHolidayDate).map((holiday) => createElement('li', { key: holiday.holidayDate }, holidayText(holiday))),
    );
  }
  return value === null ? 'None' : String(value);
}

/** The dotted leaf paths of the prior and proposed values, in their key order; arrays are leaves. */
function leafPaths(prior, proposed, prefix = '') {
  const keys = [...new Set([...Object.keys(isPlainObject(prior) ? prior : {}), ...Object.keys(isPlainObject(proposed) ? proposed : {})])];
  return keys.flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key;
    const before = prior?.[key];
    const after = proposed?.[key];
    return isPlainObject(before) || isPlainObject(after) ? leafPaths(before, after, path) : [path];
  });
}

/**
 * One side of a changed holiday list: its `entries` (removed or added) tagged `tag`, in date order, "None" when empty,
 * then the count of unchanged holidays, or "Same holidays, new order" when the change adds and removes nothing.
 */
function holidaySide(entries, tag, unchanged, reordered) {
  const items = [...entries].sort(byHolidayDate).map((holiday) =>
    createElement(
      'li',
      { key: holiday.holidayDate, className: 'flex flex-wrap items-center gap-x-2' },
      createElement('span', { className: 'rounded-sm border border-border px-2 text-xs leading-5 font-medium text-text' }, tag),
      createElement('span', null, holidayText(holiday)),
    ),
  );
  const tail = reordered ? 'Same holidays, new order' : `${unchanged} ${unchanged === 1 ? 'holiday' : 'holidays'} unchanged`;
  return createElement(
    'div',
    { className: 'flex flex-col gap-1' },
    items.length > 0 ? createElement('ul', { className: 'flex flex-col gap-1' }, items) : reordered ? null : createElement('span', null, 'None'),
    createElement('span', { className: 'text-muted' }, tail),
  );
}

/** Before and after of a changed holiday list: only the removed and the added entries (SLA design, Detail pages). */
function holidayDiff(prior, proposed) {
  const key = (holiday) => `${holiday.holidayDate} ${holiday.label}`;
  const priorKeys = new Set(prior.map(key));
  const proposedKeys = new Set(proposed.map(key));
  const removed = prior.filter((holiday) => !proposedKeys.has(key(holiday)));
  const added = proposed.filter((holiday) => !priorKeys.has(key(holiday)));
  const unchanged = proposed.length - added.length;
  const reordered = removed.length === 0 && added.length === 0;
  return { before: holidaySide(removed, 'Removed', unchanged, reordered), after: holidaySide(added, 'Added', unchanged, reordered) };
}

const valueAt = (value, path) => path.split('.').reduce((node, key) => (isPlainObject(node) ? node[key] : undefined), value);

/**
 * One DiffCard row per leaf of the request's `priorValue` and
 * `proposedValue`, keyed by its dotted path, labelled by
 * `governanceFieldLabel`, changed exactly where `changedFields` names it.
 * @returns {Array<{ key: string, label: string, before: import('react').ReactNode, after: import('react').ReactNode, changed: boolean }>}
 */
// @spec SLA-SCREEN-021, SLA-SCREEN-036, UI-DS-PAGE-008, UI-DS-PAGE-009, UI-DS-FMT-034, UI-DS-FMT-035
export function governanceDiffRows(item) {
  const changed = new Set((item.changedFields ?? []).map((entry) => entry.field));
  return leafPaths(item.priorValue, item.proposedValue).map((key) => {
    const before = valueAt(item.priorValue, key);
    const after = valueAt(item.proposedValue, key);
    const sides =
      key === 'holidays' && changed.has(key) && Array.isArray(before) && Array.isArray(after)
        ? holidayDiff(before, after)
        : { before: leafText(key, before), after: leafText(key, after) };
    return { key, label: governanceFieldLabel(key), ...sides, changed: changed.has(key) };
  });
}

const categoryText = (category) => `${category.label}, ${category.active ? 'Active' : 'Inactive'}, position ${category.order}`;

/**
 * One DiffCard row per category of the change set's `priorCategories` and
 * `proposedCategories` (a created category, `id` null, keyed by its
 * position), labelled by its live label (a created one by its new label),
 * naming its label, active state and position before and after, changed when
 * any of them differs or the category is created.
 */
// @spec SLA-SCREEN-022, SLA-SCREEN-041, UI-DS-PAGE-008, UI-DS-PAGE-009
export function changeSetDiffRows(changeSet) {
  const prior = changeSet.priorCategories ?? [];
  const proposed = changeSet.proposedCategories ?? [];
  const priorById = new Map(prior.map((category) => [category.id, category]));
  const proposedIds = new Set(proposed.map((category) => category.id).filter(Boolean));
  const row = (key, before, after) => ({
    key,
    label: (before ?? after).label,
    before: before ? categoryText(before) : NOT_PRESENT,
    after: after ? categoryText(after) : NOT_PRESENT,
    changed: !before || !after || before.label !== after.label || before.active !== after.active || before.order !== after.order,
  });
  return [
    ...proposed.map((category, index) =>
      category.id ? row(category.id, priorById.get(category.id), category) : row(`created:${index + 1}`, undefined, category),
    ),
    ...prior.filter((category) => !proposedIds.has(category.id)).map((category) => row(category.id, category, undefined)),
  ];
}
