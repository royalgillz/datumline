// The approval DiffCard rows (sub-slice 9, area A1, decisions G204 and G211):
// governanceDiffRows(item) builds the rows of an SLA configuration request
// and changeSetDiffRows(changeSet) the rows of a breach category change set,
// both in the pure module src/governance/diffRows.js, and src/ui/DiffCard.jsx
// (unchanged since slice 5) renders them. This file proves the approvals half
// of UI-DS-PAGE-008 (before and after columns per changed field) and
// UI-DS-PAGE-009 (unchanged fields collapsed); the version-comparison half is
// proven by tests/unit/primitives/DiffCard.test.jsx.
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/. Imports use the `@` alias (src/), so
// the move changes nothing. Plain .js with createElement, no JSX.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md, Page
//     patterns: DiffCard({ title, rows: [{ key, label, before, after,
//     changed }], collapsedLabel }), "Its consumers build the rows (... SLA's
//     approvals in slice 9)"; UI-DS-PAGE-008 and 009;
//   - docs/intent/sla/sla-design.md: the approval view shows each changed
//     field with prior and proposed values; `changedFields` lists one
//     { field, from, to } per changed leaf, `field` a dotted path, arrays
//     (`workingDays`, `holidays`) compared and listed whole;
//     `dueSoonRemainingFraction` is a fraction; a null
//     `followUpAfterOverdueBusinessHours` means one business-day length; a
//     change set stores `priorCategories` and `proposedCategories`, a created
//     category with `id: null`;
//   - decisions G204 and G211 in docs/research/slice9/decisions-9.md and the
//     A1 notes of docs/research/slice9/slice9-plan.json: one row per leaf of
//     the subject value, `changed` from `changedFields`, fractions as percent,
//     the null follow-up in its design wording, working days through
//     WEEKDAY_LABELS, holidays as a list of "{date} {label}"; one change set
//     row per category (label, active, position), a created category's before
//     "Not present"; untouched categories collapse.
//
// Contract choices where no design fixes the detail:
//   - A request row's `key` is the dotted leaf path `changedFields` uses
//     (`businessEndLocal`, `allowancesBusinessHours.qa_lead_review.critical`,
//     `alertPolicy.dueSoonRemainingFraction`) and its label is
//     governanceFieldLabel(key).
//   - `before` and `after` are strings or React nodes; the test reads their
//     rendered text.
//   - A change set row's `changed` is true when the category's label, active
//     state or position differs, or it is created.
//
// Not asserted, because no design fixes it: the exact wording of hours, times
// of day, dates, the active state and the position; the row order.
//
// Vitest project 'ui' (jsdom). Test data only: every value is fictional.
import { createElement, Fragment } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DiffCard } from '@/ui/DiffCard.jsx';
import { WEEKDAY_LABELS, governanceFieldLabel } from '@/ui/labels.js';
import { changeSetDiffRows, governanceDiffRows } from '@/governance/diffRows.js';

// ---------------------------------------------------------------------------
// Fixtures (fictional program TSTP, fictional users).

const CALENDAR_PRIOR = Object.freeze({
  timezone: 'America/New_York',
  businessStartLocal: '08:00',
  businessEndLocal: '17:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [{ holidayDate: '2026-11-26', label: 'Test Harvest Day' }],
  holidaysCoveredThroughDate: '2027-12-31',
});

const CALENDAR_PROPOSED = Object.freeze({
  ...CALENDAR_PRIOR,
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  holidays: [
    { holidayDate: '2026-11-26', label: 'Test Harvest Day' },
    { holidayDate: '2026-12-24', label: 'Test Winter Closure' },
  ],
});

const CALENDAR_LEAVES = ['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays', 'holidaysCoveredThroughDate'];
const CALENDAR_CHANGED = ['businessEndLocal', 'workingDays', 'holidays'];

function requestRecord(subject, priorValue, proposedValue, changedFields) {
  return {
    id: 'SCR-01JTESTGOVERNANCEDIFF00001',
    version: 1,
    programCode: 'TSTP',
    subject,
    direct: false,
    baseRevision: 3,
    priorValue,
    proposedValue,
    changedFields,
    requestReason: 'Fictional reason for a test proposal.',
    requestedByUserId: 'USR-TEST-PD-01',
    requestedAtIso: '2026-12-01T15:00:00.000Z',
    status: 'pending_approval',
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
  };
}

const CALENDAR_REQUEST = requestRecord(
  'calendar',
  CALENDAR_PRIOR,
  CALENDAR_PROPOSED,
  CALENDAR_CHANGED.map((field) => ({ field, from: CALENDAR_PRIOR[field], to: CALENDAR_PROPOSED[field] })),
);

const SLA_PRIOR = Object.freeze({
  allowancesBusinessHours: {
    qas_submission: 9,
    qas_rework: 9,
    qa_lead_review: { critical: 2, high: 4, medium: 9, meets_standard: 18 },
    ops_coaching: 27,
    qa_lead_verification: 9,
  },
  alertPolicy: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
});

const SLA_PROPOSED = Object.freeze({
  allowancesBusinessHours: { ...SLA_PRIOR.allowancesBusinessHours, qa_lead_review: { critical: 3, high: 4, medium: 9, meets_standard: 18 } },
  alertPolicy: { dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: 4.5 },
});

const SLA_LEAVES = [
  'allowancesBusinessHours.qas_submission',
  'allowancesBusinessHours.qas_rework',
  'allowancesBusinessHours.qa_lead_review.critical',
  'allowancesBusinessHours.qa_lead_review.high',
  'allowancesBusinessHours.qa_lead_review.medium',
  'allowancesBusinessHours.qa_lead_review.meets_standard',
  'allowancesBusinessHours.ops_coaching',
  'allowancesBusinessHours.qa_lead_verification',
  'alertPolicy.dueSoonRemainingFraction',
  'alertPolicy.followUpAfterOverdueBusinessHours',
];

const SLA_REQUEST = requestRecord('sla_config', SLA_PRIOR, SLA_PROPOSED, [
  { field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 },
  { field: 'alertPolicy.dueSoonRemainingFraction', from: 0.5, to: 0.25 },
  { field: 'alertPolicy.followUpAfterOverdueBusinessHours', from: null, to: 4.5 },
]);

function category(id, label, order, { active = true, kind = 'standard' } = {}) {
  return { id, programCode: 'TSTP', label, active, order, kind };
}

const PRIOR_CATEGORIES = Object.freeze([
  category('BRC-01JTESTCATEGORY000000001', 'Test staffing gap', 1),
  category('BRC-01JTESTCATEGORY000000002', 'Test tooling outage', 2),
  category('BRC-01JTESTCATEGORY000000003', 'Test training backlog', 3),
  category('BRC-01JTESTCATEGORY000000004', 'Other', 4, { kind: 'other' }),
]);

function changeSetRecord(proposedCategories, operations, changeSummary) {
  return {
    id: 'BCS-01JTESTGOVERNANCEDIFF00001',
    version: 2,
    programCode: 'TSTP',
    status: 'pending_approval',
    direct: false,
    baseCategoriesRevision: 5,
    operations,
    priorCategories: PRIOR_CATEGORIES,
    proposedCategories,
    changeSummary,
    requestReason: 'Fictional reason for a test change set.',
    requestedByUserId: 'USR-TEST-PD-01',
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
  };
}

// Rename the second, deactivate the third, create one: the first and Other are untouched.
const EDIT_SET = changeSetRecord(
  [
    category('BRC-01JTESTCATEGORY000000001', 'Test staffing gap', 1),
    category('BRC-01JTESTCATEGORY000000002', 'Test system outage', 2),
    category('BRC-01JTESTCATEGORY000000003', 'Test training backlog', 3, { active: false }),
    category('BRC-01JTESTCATEGORY000000004', 'Other', 4, { kind: 'other' }),
    category(null, 'Test schedule conflict', 5),
  ],
  [
    { op: 'rename', breachCategoryId: 'BRC-01JTESTCATEGORY000000002', label: 'Test system outage' },
    { op: 'deactivate', breachCategoryId: 'BRC-01JTESTCATEGORY000000003' },
    { op: 'create', label: 'Test schedule conflict' },
  ],
  [
    { op: 'rename', breachCategoryId: 'BRC-01JTESTCATEGORY000000002', labelBefore: 'Test tooling outage', labelAfter: 'Test system outage' },
    { op: 'deactivate', breachCategoryId: 'BRC-01JTESTCATEGORY000000003', labelBefore: 'Test training backlog', labelAfter: 'Test training backlog' },
    { op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: 'Test schedule conflict' },
  ],
);

// Swap the first two: a reorder summary carries null labels, the rows carry the positions.
const REORDER_SET = changeSetRecord(
  [
    category('BRC-01JTESTCATEGORY000000002', 'Test tooling outage', 1),
    category('BRC-01JTESTCATEGORY000000001', 'Test staffing gap', 2),
    category('BRC-01JTESTCATEGORY000000003', 'Test training backlog', 3),
    category('BRC-01JTESTCATEGORY000000004', 'Other', 4, { kind: 'other' }),
  ],
  [
    {
      op: 'reorder',
      breachCategoryIds: ['BRC-01JTESTCATEGORY000000002', 'BRC-01JTESTCATEGORY000000001', 'BRC-01JTESTCATEGORY000000003', 'BRC-01JTESTCATEGORY000000004'],
    },
  ],
  [{ op: 'reorder', breachCategoryId: null, labelBefore: null, labelAfter: null }],
);

// ---------------------------------------------------------------------------
// Helpers.

/** The rendered text of a row value (a string or a React node). */
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  const { container, unmount } = render(createElement(Fragment, null, node));
  const text = container.textContent;
  unmount();
  return text;
}

const byKey = (rows) => Object.fromEntries(rows.map((row) => [row.key, row]));

/** The row whose before or after text names the category label. */
function categoryRow(rows, labelText) {
  const found = rows.filter((row) => textOf(row.label).includes(labelText) || textOf(row.before).includes(labelText) || textOf(row.after).includes(labelText));
  expect(found, labelText).toHaveLength(1);
  return found[0];
}

/** The table body rows as arrays of cell texts (as the slice-5 DiffCard test reads them). */
function bodyRows(table) {
  return within(table)
    .getAllByRole('row')
    .filter((row) => within(row).queryAllByRole('columnheader').length === 0)
    .map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent.trim()));
}

function renderCard(rows) {
  return render(createElement(DiffCard, { title: 'Proposed changes', rows, collapsedLabel: 'Unchanged fields' }));
}

function expectRowShape(row) {
  expect(Object.keys(row).sort()).toEqual(['after', 'before', 'changed', 'key', 'label']);
  expect(typeof row.key).toBe('string');
  expect(typeof row.changed).toBe('boolean');
}

// ---------------------------------------------------------------------------

describe('governanceDiffRows(item) for a calendar request', () => {
  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009, SLA-SCREEN-021
  it('returns one row per leaf of the calendar value, labelled by governanceFieldLabel, changed exactly where changedFields says', () => {
    const rows = governanceDiffRows(CALENDAR_REQUEST);
    rows.forEach(expectRowShape);
    expect(rows.map((row) => row.key).sort()).toEqual([...CALENDAR_LEAVES].sort());
    for (const row of rows) {
      expect(row.label, row.key).toBe(governanceFieldLabel(row.key));
      expect(row.changed, row.key).toBe(CALENDAR_CHANGED.includes(row.key));
    }
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('formats the working days through WEEKDAY_LABELS, never the raw keys, before and after', () => {
    const row = byKey(governanceDiffRows(CALENDAR_REQUEST)).workingDays;
    const before = textOf(row.before);
    const after = textOf(row.after);
    for (const day of CALENDAR_PRIOR.workingDays) expect(before).toContain(WEEKDAY_LABELS[day]);
    expect(before).not.toContain(WEEKDAY_LABELS.sat);
    for (const day of CALENDAR_PROPOSED.workingDays) expect(after).toContain(WEEKDAY_LABELS[day]);
    expect(after).not.toMatch(/\bmon\b|\bsat\b/);
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021, SLA-SCREEN-036
  it('shows a changed holiday list as its added entry only after, tagged and dated, with the unchanged entry counted on both sides', () => {
    const row = byKey(governanceDiffRows(CALENDAR_REQUEST)).holidays;
    const before = textOf(row.before);
    const after = textOf(row.after);
    expect(before).not.toContain('Test Winter Closure');
    expect(before).toContain('None');
    expect(after).toContain('Added');
    expect(after).toContain('Test Winter Closure');
    expect(after).toContain('2026');
    // The unchanged holiday is counted, never listed again (SLA design, Detail pages).
    for (const side of [before, after]) {
      expect(side).not.toContain('Test Harvest Day');
      expect(side).toContain('1 holiday unchanged');
    }
  });

  // @spec SLA-SCREEN-036
  it('lists removed entries before and added entries after, each tagged and in date order', () => {
    const prior = [
      { holidayDate: '2026-11-26', label: 'Test Harvest Day' },
      { holidayDate: '2026-07-03', label: 'Test Summer Day' },
      { holidayDate: '2026-12-25', label: 'Test Winter Day' },
    ];
    const proposed = [
      { holidayDate: '2026-11-26', label: 'Test Harvest Day' },
      { holidayDate: '2027-08-24', label: 'Test Late Closure' },
      { holidayDate: '2027-01-04', label: 'Test Early Closure' },
    ];
    const item = {
      ...CALENDAR_REQUEST,
      priorValue: { ...CALENDAR_PRIOR, holidays: prior },
      proposedValue: { ...CALENDAR_PRIOR, holidays: proposed },
      changedFields: [{ field: 'holidays', from: prior, to: proposed }],
    };
    const row = byKey(governanceDiffRows(item)).holidays;
    const before = textOf(row.before);
    const after = textOf(row.after);
    expect(row.changed).toBe(true);
    expect(before).toContain('Removed');
    expect(before.indexOf('Test Summer Day')).toBeGreaterThan(-1);
    expect(before.indexOf('Test Summer Day')).toBeLessThan(before.indexOf('Test Winter Day'));
    expect(before).not.toContain('Test Late Closure');
    expect(after).toContain('Added');
    expect(after.indexOf('Test Early Closure')).toBeGreaterThan(-1);
    expect(after.indexOf('Test Early Closure')).toBeLessThan(after.indexOf('Test Late Closure'));
    expect(after).not.toContain('Test Summer Day');
    expect(before).toContain('1 holiday unchanged');
    expect(after).toContain('1 holiday unchanged');
  });

  // @spec SLA-SCREEN-036
  it('says "Same holidays, new order" when a changed holiday list adds and removes nothing', () => {
    const prior = [
      { holidayDate: '2026-12-25', label: 'Test Winter Day' },
      { holidayDate: '2026-11-26', label: 'Test Harvest Day' },
    ];
    const proposed = [...prior].reverse();
    const item = {
      ...CALENDAR_REQUEST,
      priorValue: { ...CALENDAR_PRIOR, holidays: prior },
      proposedValue: { ...CALENDAR_PRIOR, holidays: proposed },
      changedFields: [{ field: 'holidays', from: prior, to: proposed }],
    };
    const row = byKey(governanceDiffRows(item)).holidays;
    expect(textOf(row.after)).toContain('Same holidays, new order');
    expect(textOf(row.after)).not.toContain('Test Winter Day');
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('gives the changed business end time distinct before and after values', () => {
    const row = byKey(governanceDiffRows(CALENDAR_REQUEST)).businessEndLocal;
    expect(textOf(row.before).trim()).not.toBe('');
    expect(textOf(row.after).trim()).not.toBe('');
    expect(textOf(row.before)).not.toBe(textOf(row.after));
  });

  // @spec UI-DS-FMT-034, UI-DS-FMT-035
  it('writes the business window in the 12-hour form and the time zone by its name with its ID', () => {
    const rows = byKey(governanceDiffRows(CALENDAR_REQUEST));
    expect(textOf(rows.businessStartLocal.before)).toBe('8:00 AM');
    expect(textOf(rows.businessEndLocal.before)).toBe('5:00 PM');
    expect(textOf(rows.businessEndLocal.after)).toBe('6:00 PM');
    expect(textOf(rows.timezone.before)).toBe('Eastern Time (America/New_York)');
    expect(textOf(rows.timezone.after)).toBe('Eastern Time (America/New_York)');
  });
});

describe('governanceDiffRows(item) for an SLA configuration request', () => {
  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009, SLA-SCREEN-021
  it('returns one row per allowance and alert policy leaf, changed exactly where changedFields says', () => {
    const rows = governanceDiffRows(SLA_REQUEST);
    rows.forEach(expectRowShape);
    expect(rows.map((row) => row.key).sort()).toEqual([...SLA_LEAVES].sort());
    const changed = SLA_REQUEST.changedFields.map((entry) => entry.field);
    for (const row of rows) {
      expect(row.label, row.key).toBe(governanceFieldLabel(row.key));
      expect(row.changed, row.key).toBe(changed.includes(row.key));
    }
    expect(byKey(rows)['allowancesBusinessHours.qa_lead_review.critical'].label).toBe('QA Lead Review, Critical');
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('shows the due-soon fraction as a percent', () => {
    const row = byKey(governanceDiffRows(SLA_REQUEST))['alertPolicy.dueSoonRemainingFraction'];
    expect(textOf(row.before)).toMatch(/\b50\s?%/);
    expect(textOf(row.after)).toMatch(/\b25\s?%/);
    expect(textOf(row.before)).not.toContain('0.5');
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('shows a null follow-up as one business day, never "null" or a blank', () => {
    const row = byKey(governanceDiffRows(SLA_REQUEST))['alertPolicy.followUpAfterOverdueBusinessHours'];
    const before = textOf(row.before);
    expect(before).toMatch(/one business[- ]day/i);
    expect(before).not.toMatch(/null/i);
    expect(textOf(row.after).trim()).not.toBe('');
    expect(textOf(row.after)).not.toBe(before);
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('shows the changed Critical review allowance with its prior and proposed hours', () => {
    const row = byKey(governanceDiffRows(SLA_REQUEST))['allowancesBusinessHours.qa_lead_review.critical'];
    expect(textOf(row.before)).toMatch(/(?<![\d.])2(?![\d.])/);
    expect(textOf(row.after)).toMatch(/(?<![\d.])3(?![\d.])/);
  });
});

describe('the request rows in DiffCard', () => {
  // @spec UI-DS-PAGE-008, SLA-SCREEN-021
  it('puts each changed field in the table with its before and after values in two columns', () => {
    const rows = governanceDiffRows(SLA_REQUEST);
    const { container } = renderCard(rows);
    const table = within(container).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent.trim())).toEqual(['Field', 'Before', 'After']);
    const cells = bodyRows(table);
    expect(cells).toHaveLength(3);
    const byLabel = Object.fromEntries(cells.map((row) => [row[0], row]));
    for (const row of rows.filter((r) => r.changed)) {
      expect(byLabel[textOf(row.label)], row.key).toEqual([textOf(row.label), textOf(row.before).trim(), textOf(row.after).trim()]);
    }
  });

  // @spec UI-DS-PAGE-009, SLA-SCREEN-021, UI-DS-PAGE-016
  it('collapses the unchanged fields behind the one disclosure and shows them when it opens', async () => {
    const user = userEvent.setup();
    const rows = governanceDiffRows(SLA_REQUEST);
    const { container } = renderCard(rows);
    const toggle = screen.getByRole('button', { name: 'Unchanged fields (7)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('QA Lead Review, High')).toBeNull();
    const changed = bodyRows(within(container).getByRole('table')).length;
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('QA Lead Review, High')).toBeInTheDocument();
    // The unchanged rows join the same table, with the label, Before and After columns (UI-DS-PAGE-016).
    expect(changed).toBe(3);
    expect(container.querySelectorAll('table')).toHaveLength(1);
    expect(bodyRows(within(container).getByRole('table'))).toHaveLength(changed + 7);
  });

  // @spec UI-DS-PAGE-009, SLA-SCREEN-021
  it('collapses the three untouched calendar fields of a calendar request', () => {
    renderCard(governanceDiffRows(CALENDAR_REQUEST));
    expect(screen.getByRole('button', { name: 'Unchanged fields (3)' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('changeSetDiffRows(changeSet)', () => {
  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009, SLA-SCREEN-022
  it('returns one row per category of the prior and proposed lists, changed only for the edited and created ones', () => {
    const rows = changeSetDiffRows(EDIT_SET);
    rows.forEach(expectRowShape);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((row) => row.key)).size).toBe(5);
    expect(categoryRow(rows, 'Test staffing gap').changed).toBe(false);
    expect(categoryRow(rows, 'Other').changed).toBe(false);
    expect(categoryRow(rows, 'Test system outage').changed).toBe(true);
    expect(categoryRow(rows, 'Test training backlog').changed).toBe(true);
    expect(categoryRow(rows, 'Test schedule conflict').changed).toBe(true);
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-022
  it('shows a created category with before "Not present"', () => {
    const row = categoryRow(changeSetDiffRows(EDIT_SET), 'Test schedule conflict');
    expect(textOf(row.before).trim()).toBe('Not present');
    expect(textOf(row.after)).toContain('Test schedule conflict');
    expect(textOf(row.after)).toContain('5');
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-022
  it('shows a renamed category with the prior label before and the proposed label after', () => {
    const row = categoryRow(changeSetDiffRows(EDIT_SET), 'Test system outage');
    expect(textOf(row.before)).toContain('Test tooling outage');
    expect(textOf(row.after)).toContain('Test system outage');
  });

  // @spec SLA-SCREEN-022, SLA-SCREEN-041
  it('keys a renamed category by its live label and a created one by its new label', () => {
    const rows = changeSetDiffRows(EDIT_SET);
    const renamed = categoryRow(rows, 'Test system outage');
    expect(textOf(renamed.label)).toBe('Test tooling outage');
    const created = rows.find((row) => textOf(row.before).trim() === 'Not present');
    expect(textOf(created.label)).toBe('Test schedule conflict');
  });

  // @spec UI-DS-PAGE-008, SLA-SCREEN-022
  it('shows a deactivated category active before and inactive after', () => {
    const row = categoryRow(changeSetDiffRows(EDIT_SET), 'Test training backlog');
    expect(textOf(row.before)).toMatch(/active/i);
    expect(textOf(row.before)).not.toMatch(/inactive/i);
    expect(textOf(row.after)).toMatch(/inactive/i);
  });

  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009, SLA-SCREEN-022
  it('shows a reorder as the before and after positions of the moved rows and leaves the others unchanged', () => {
    const rows = changeSetDiffRows(REORDER_SET);
    expect(rows).toHaveLength(4);
    const first = categoryRow(rows, 'Test staffing gap');
    const second = categoryRow(rows, 'Test tooling outage');
    expect(first.changed).toBe(true);
    expect(second.changed).toBe(true);
    expect(textOf(first.before)).toContain('1');
    expect(textOf(first.after)).toContain('2');
    expect(textOf(second.before)).toContain('2');
    expect(textOf(second.after)).toContain('1');
    expect(categoryRow(rows, 'Test training backlog').changed).toBe(false);
    expect(categoryRow(rows, 'Other').changed).toBe(false);
  });

  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009, SLA-SCREEN-022
  it('renders in DiffCard with the three edited categories in the table and the two untouched ones collapsed', async () => {
    const user = userEvent.setup();
    const { container } = renderCard(changeSetDiffRows(EDIT_SET));
    const table = within(container).getByRole('table');
    const cells = bodyRows(table);
    expect(cells).toHaveLength(3);
    expect(cells.find((row) => row[1] === 'Not present')?.[2]).toContain('Test schedule conflict');
    const toggle = screen.getByRole('button', { name: 'Unchanged fields (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(container).queryByText(/Test staffing gap/)).toBeNull();
    await user.click(toggle);
    expect(within(container).getAllByText(/Test staffing gap/).length).toBeGreaterThan(0);
  });
});
