// FilterBar: chips, popovers, "+ Filter", "Clear all", the result count and
// the warning chip for an invalid URL parameter (work-queues design, Filter
// Chips and URL State; design-system design, Combobox). Module:
// src/work/FilterBar.jsx (sub-slice 3d, area D5).
//
// Contract the tests fix where the designs leave the shape open:
//   <FilterBar
//     filters={[{ field, op, values }]}   the active filters, the MRN filter
//                                         included (field 'mrn', values
//                                         [typedValue]); the encounter bounds
//                                         are one filter, field 'encounterDate',
//                                         values [fromDate, toDate]
//     onChange={(nextFilters) => {}}       called with the whole next list
//     resultCount={number}                 the list query's meta.total
//     invalidParams={['status']}           URL parameters that failed to parse
//     options={{ programs, careNavigators, qasUsers, opsUsers }}
//                                          each a list of { value, label }
//   />
//   - Each chip is a button whose accessible name is its label; activating it
//     opens a popover (role dialog) to edit the filter. Beside it, a button
//     whose name starts "Remove" and contains the label removes it.
//   - "+ Filter" opens a list of fields (menu items, options or buttons);
//     choosing one opens the editor for a new filter of that field.
//   - An editor applies on its "Apply" button when it has one (the helper
//     below clicks it when present), otherwise as the user chooses.
//   - Status values are offered under their UI-DS status labels.
//
// Test data only: every name, ID and MRN below is made up.
//
// Vitest project 'ui' (jsdom). Staged under tests/_pending/unit/work/; the 3d
// pre-flight moves it to tests/unit/work/ (imports are relative to that
// location).
import '../helpers/primitives-part1.jsx';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { FilterBar } from '@/work/FilterBar.jsx';

const WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'];

// More than 12 entries each, so UI-DS-FORM-023 calls for a Combobox.
const NAVIGATORS = WORDS.map((word, i) => ({ value: `CN-T${String(i + 1).padStart(2, '0')}`, label: `Test Navigator ${word}` }));
const QAS_USERS = WORDS.map((word, i) => ({ value: `USR-Q${String(i + 1).padStart(2, '0')}`, label: `Test QAS ${word}` }));
const OPS_USERS = [
  { value: 'USR-O01', label: 'Test Ops One' },
  { value: 'USR-O02', label: 'Test Ops Two' },
];
const OPTIONS = {
  programs: [
    { value: 'HAVEN', label: 'Haven' },
    { value: 'TESTP', label: 'Test Program' },
  ],
  careNavigators: NAVIGATORS,
  qasUsers: QAS_USERS,
  opsUsers: OPS_USERS,
};

const MRN = 'TEST900123';

const STATUS = { field: 'status', op: 'in', values: ['submitted', 'returned'] };
const ENCOUNTER = { field: 'encounterDate', op: 'between', values: ['2026-09-01', '2026-09-30'] };
const CRITICAL_ANY = { field: 'criticalFailure', op: 'in', values: ['any'] };
const PROGRAM = { field: 'programCode', op: 'in', values: ['HAVEN'] };
const MRN_FILTER = { field: 'mrn', op: 'is', values: [MRN] };

function renderBar(props = {}) {
  const onChange = vi.fn();
  const utils = render(<FilterBar filters={[]} onChange={onChange} resultCount={0} invalidParams={[]} options={OPTIONS} {...props} />);
  return { ...utils, onChange };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The last filter list FilterBar handed to onChange. */
function lastFilters(onChange) {
  expect(onChange).toHaveBeenCalled();
  return onChange.mock.calls.at(-1)[0];
}

function find(filters, field) {
  return filters.find((f) => f.field === field);
}

/** The first element with one of `roles` and accessible name `name`. */
async function findControl(name, roles) {
  return waitFor(() => {
    for (const role of roles) {
      const found = screen.queryAllByRole(role, { name });
      if (found.length > 0) return found[0];
    }
    throw new Error(`no ${roles.join(' or ')} named ${name}`);
  });
}

/** Choose a field in the "+ Filter" list. */
async function addField(user, name) {
  await user.click(screen.getByRole('button', { name: /^\+\s*Filter$/ }));
  await user.click(await findControl(name, ['menuitem', 'option', 'button']));
}

/** Choose a value inside an open editor. */
async function chooseValue(user, name) {
  await user.click(await findControl(name, ['checkbox', 'menuitemcheckbox', 'option', 'radio']));
}

async function applyIfOffered(user) {
  const apply = screen.queryByRole('button', { name: /^apply$/i });
  if (apply) await user.click(apply);
}

describe('FilterBar chips', () => {
  // @spec UI-WORK-FILTER-002
  it('shows one chip per active filter with a readable label', () => {
    renderBar({ filters: [STATUS, ENCOUNTER, CRITICAL_ANY] });
    expect(screen.getByRole('button', { name: 'Status is QA Lead Review or Rework' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Encounter date Sep 1 to Sep 30, 2026' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Critical Failure: any' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Remove\b/ })).toHaveLength(3);
  });

  // @spec UI-WORK-FILTER-002, UI-DS-FORM-023
  it('labels person chips with names, never IDs', () => {
    renderBar({ filters: [{ field: 'careNavigatorId', op: 'in', values: ['CN-T13'] }] });
    const chip = screen.getByRole('button', { name: /^(?!Remove\b)(?=.*Test Navigator Thirteen)/ });
    expect(chip).not.toHaveTextContent('CN-T13');
    expect(chip.getAttribute('aria-label') ?? '').not.toContain('CN-T13');
  });

  // @spec UI-WORK-URL-005
  it('labels the Operational Personnel filter "ever assigned"', () => {
    renderBar({ filters: [{ field: 'opsAssigneeUserId', op: 'in', values: ['USR-O02'] }] });
    expect(screen.getByRole('button', { name: /^(?!Remove\b)(?=.*Test Ops Two)(?=.*ever assigned)/i })).toBeInTheDocument();
  });

  // @spec UI-WORK-FILTER-003
  it('opens a popover to edit a chip and applies the edit', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [STATUS, PROGRAM] });
    await user.click(screen.getByRole('button', { name: 'Status is QA Lead Review or Rework' }));
    const popover = await screen.findByRole('dialog');
    const rework = within(popover).getByRole('checkbox', { name: /Rework/ });
    expect(rework).toBeChecked();
    expect(within(popover).getByRole('checkbox', { name: /QA Lead review/i })).toBeChecked();
    await user.click(rework);
    await applyIfOffered(user);
    const next = lastFilters(onChange);
    expect(find(next, 'status').values).toEqual(['submitted']);
    expect(find(next, 'programCode')).toEqual(PROGRAM);
  });

  // @spec UI-WORK-FILTER-004
  it('removes one chip and keeps the others', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [STATUS, ENCOUNTER, CRITICAL_ANY] });
    await user.click(screen.getByRole('button', { name: new RegExp(`^Remove\\b.*${escapeRegExp('Encounter date Sep 1 to Sep 30, 2026')}`) }));
    expect(lastFilters(onChange)).toEqual([STATUS, CRITICAL_ANY]);
  });

  // @spec UI-WORK-FILTER-006
  it('offers Clear all, which removes every chip the user added', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [STATUS, ENCOUNTER, MRN_FILTER] });
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(lastFilters(onChange)).toEqual([]);
  });
});

describe('+ Filter', () => {
  // @spec UI-WORK-FILTER-005
  it('offers + Filter, which lists the list fields and adds a filter of the chosen field', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [STATUS] });
    await user.click(screen.getByRole('button', { name: /^\+\s*Filter$/ }));
    for (const name of [/^Program/, /^Care Navigator/, /Classification/i, /^MRN is/]) {
      await findControl(name, ['menuitem', 'option', 'button']);
    }
    await user.click(await findControl(/^Program/, ['menuitem', 'option', 'button']));
    await chooseValue(user, /Haven/);
    await applyIfOffered(user);
    const next = lastFilters(onChange);
    expect(find(next, 'status')).toEqual(STATUS);
    expect(find(next, 'programCode').values).toEqual(['HAVEN']);
  });

  // @spec UI-DS-FORM-023
  it('picks a Care Navigator from more than 12 through a searchable Combobox', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar();
    await addField(user, /^Care Navigator/);
    const popover = await screen.findByRole('dialog');
    const trigger = within(popover)
      .getAllByRole('combobox')
      .find((el) => el.tagName === 'BUTTON');
    expect(trigger, 'the Combobox trigger').toBeTruthy();
    await user.click(trigger);
    const search = await waitFor(() => {
      const input = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
      expect(input).toBeTruthy();
      return input;
    });
    await user.type(search, 'Thirteen');
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent.trim())).toEqual(['Test Navigator Thirteen']));
    await user.click(screen.getByRole('option', { name: 'Test Navigator Thirteen' }));
    await applyIfOffered(user);
    expect(find(lastFilters(onChange), 'careNavigatorId').values).toEqual(['CN-T13']);
  });

  // @spec UI-DS-FORM-023
  it('picks a QAS from more than 12 users through a searchable Combobox', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar();
    await addField(user, /^QAS/);
    const popover = await screen.findByRole('dialog');
    const trigger = within(popover)
      .getAllByRole('combobox')
      .find((el) => el.tagName === 'BUTTON');
    expect(trigger, 'the Combobox trigger').toBeTruthy();
    await user.click(trigger);
    const search = await waitFor(() => {
      const input = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
      expect(input).toBeTruthy();
      return input;
    });
    await user.type(search, 'Eleven');
    await user.click(await screen.findByRole('option', { name: 'Test QAS Eleven' }));
    await applyIfOffered(user);
    expect(find(lastFilters(onChange), 'qasUserId').values).toEqual(['USR-Q11']);
  });
});

describe('result count and invalid parameters', () => {
  // @spec UI-WORK-FILTER-007
  it('shows the list result count beside the bar', () => {
    const { rerender, onChange } = renderBar({ filters: [STATUS], resultCount: 240 });
    expect(screen.getByText(/(^|\D)240(\D|$)/)).toBeInTheDocument();
    rerender(<FilterBar filters={[STATUS]} onChange={onChange} resultCount={7} invalidParams={[]} options={OPTIONS} />);
    expect(screen.getByText(/(^|\D)7(\D|$)/)).toBeInTheDocument();
    expect(screen.queryByText(/(^|\D)240(\D|$)/)).toBeNull();
  });

  // @spec UI-WORK-FILTER-012
  it('shows a warning chip naming each parameter that failed to parse', () => {
    renderBar({ filters: [PROGRAM], invalidParams: ['encounterToDate', 'status'] });
    expect(screen.getByText('Ignored invalid filter: encounter date')).toBeInTheDocument();
    expect(screen.getByText('Ignored invalid filter: status')).toBeInTheDocument();
  });
});

describe('MRN filter', () => {
  // @spec UI-WORK-MRN-001
  it('offers "MRN is", an exact-match filter on the typed value', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [PROGRAM] });
    await addField(user, /^MRN is/);
    const popover = await screen.findByRole('dialog');
    const input = within(popover).getByRole('textbox');
    await user.type(input, MRN);
    const apply = within(popover).queryByRole('button', { name: /^apply$/i });
    if (apply) await user.click(apply);
    else await user.keyboard('{Enter}');
    const next = lastFilters(onChange);
    expect(find(next, 'programCode')).toEqual(PROGRAM);
    expect(find(next, 'mrn').values).toEqual([MRN]);
  });

  // @spec UI-WORK-MRN-002
  it('labels an active MRN chip "MRN: exact match" without showing the value', () => {
    const { container } = renderBar({ filters: [PROGRAM, MRN_FILTER] });
    expect(screen.getByRole('button', { name: 'MRN: exact match' })).toBeInTheDocument();
    expect(container.textContent).not.toContain(MRN);
    expect(document.body.innerHTML).not.toContain(MRN);
  });

  // @spec UI-WORK-MRN-003
  it('shows the typed value for editing when its chip popover opens', async () => {
    const user = userEvent.setup();
    const { onChange } = renderBar({ filters: [MRN_FILTER] });
    await user.click(screen.getByRole('button', { name: 'MRN: exact match' }));
    const popover = await screen.findByRole('dialog');
    const input = within(popover).getByRole('textbox');
    expect(input).toHaveValue(MRN);
    await user.clear(input);
    await user.type(input, 'TEST900777');
    const apply = within(popover).queryByRole('button', { name: /^apply$/i });
    if (apply) await user.click(apply);
    else await user.keyboard('{Enter}');
    expect(find(lastFilters(onChange), 'mrn').values).toEqual(['TEST900777']);
  });
});
