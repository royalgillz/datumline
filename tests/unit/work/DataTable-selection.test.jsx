// The DataTable selection column (sub-slice 5c, area A2): where bulk actions
// are available the shared DataTable shows a selection checkbox per row and a
// select-page checkbox in the header, each the design-system Checkbox with its
// 24 px hit area; a table given no selection shows no checkboxes. The table
// reports the next selection as IDs with the versions of the rows shown, and
// selecting or clearing the page leaves rows selected on other pages alone.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions: "Selection checkboxes with 24 px hit areas when bulk
// actions or export by selection are available"; Bulk Actions: "selection is
// a set of IDs with their versions", it survives cursor paging) and decision
// G129 in docs/research/slice5/decisions-5.md (`DataTable` props `selection`
// and `onSelectionChange`). Export by selection is slice 11; this file covers
// the bulk half of UI-WORK-TABLE-023.
//
// Contract choices where no design fixes the detail:
//   - `selection` is a Map from rowKey(row) to the version the user saw (the
//     `ids` Map of useTableSelection); omitted, the table has no selection
//     column.
//   - `onSelectionChange(next)` receives the next Map; a row selected from
//     the table maps to its `row.version`.
//   - The header checkbox selects every row on the shown page (adding them to
//     the selection) and, when every shown row is selected, removes the shown
//     rows; it reads aria-checked "mixed" while some but not all shown rows are
//     selected.
//   - Each checkbox is src/ui/Checkbox.jsx (data-slot="checkbox"), whose root
//     is the 24 by 24 px hit area (class size-6; the browser measurement is
//     tests/e2e/form-controls.spec.js); a row checkbox's accessible name holds
//     the row's key, so a screen reader tells the checkboxes apart.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { DataTable } from '../../../src/work/DataTable.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

const ROWS = Object.freeze([
  Object.freeze({ id: 'EV-1001', version: 3, program: 'HAVEN', status: 'Submitted' }),
  Object.freeze({ id: 'EV-1002', version: 7, program: 'HAVEN', status: 'Coaching delivered' }),
  Object.freeze({ id: 'EV-1003', version: 1, program: 'NOVA', status: 'Submitted' }),
]);

/** A row selected on another cursor page, never shown in this table. */
const OFF_PAGE = Object.freeze(['EV-1090', 5]);

const COLUMNS = Object.freeze([
  { key: 'id', header: 'ID', cell: (row) => <a href={`#/evaluations/${row.id}`}>{row.id}</a> },
  { key: 'program', header: 'Program', cell: (row) => row.program },
  { key: 'status', header: 'Status', cell: (row) => row.status },
]);

function renderTable(props = {}) {
  const onSelectionChange = props.onSelectionChange ?? vi.fn();
  const ui = (
    <SessionProvider user={{ id: 'USR-TEST-0002', name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] }} capabilities={capabilitiesFor('qa_lead')}>
      <HashRouterProvider>
        <DataTable label="Test evaluations" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} onSelectionChange={onSelectionChange} {...props} />
      </HashRouterProvider>
    </SessionProvider>
  );
  return { ...render(ui), onSelectionChange };
}

function table() {
  return screen.getByRole('table', { name: 'Test evaluations' });
}

function bodyRow(id) {
  const tr = [...table().querySelectorAll('tbody tr')].find((row) => within(row).queryByRole('link', { name: id }));
  if (!tr) throw new Error(`No row for ${id}`);
  return tr;
}

function rowCheckbox(id) {
  return within(bodyRow(id)).getByRole('checkbox');
}

function headerCheckbox() {
  return within(table().querySelector('thead')).getByRole('checkbox');
}

/** The Map of the last onSelectionChange call, as sorted entries. */
function lastSelection(onSelectionChange) {
  expect(onSelectionChange).toHaveBeenCalled();
  const next = onSelectionChange.mock.calls.at(-1)[0];
  expect(next).toBeInstanceOf(Map);
  return [...next.entries()].sort(([a], [b]) => a.localeCompare(b));
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('selection checkboxes where bulk actions are available', () => {
  // @spec UI-WORK-TABLE-023
  it('shows no checkbox when the table is given no selection', () => {
    renderTable({ onSelectionChange: undefined });
    expect(within(table()).queryAllByRole('checkbox')).toEqual([]);
  });

  // @spec UI-WORK-TABLE-023
  it('shows a select-page checkbox in the header and one checkbox per row, each with a 24 px hit area', () => {
    renderTable({ selection: new Map() });
    const boxes = [headerCheckbox(), ...ROWS.map((row) => rowCheckbox(row.id))];
    expect(within(table()).getAllByRole('checkbox')).toHaveLength(ROWS.length + 1);
    for (const box of boxes) {
      // The design-system Checkbox: its root is the 24 by 24 px hit area.
      expect(box.getAttribute('data-slot'), box.outerHTML).toBe('checkbox');
      expect(box.className, box.outerHTML).toMatch(/\bsize-6\b/);
    }
    // The header checkbox sits in a header cell with a scope, the row checkboxes in body cells.
    expect(headerCheckbox().closest('th')?.getAttribute('scope')).toBe('col');
    for (const row of ROWS) expect(rowCheckbox(row.id).closest('td, th')).not.toBeNull();
  });

  // @spec UI-WORK-TABLE-023
  it('names each row checkbox by its row, so the checkboxes are told apart', () => {
    renderTable({ selection: new Map() });
    for (const row of ROWS) {
      const name = rowCheckbox(row.id).getAttribute('aria-label') ?? '';
      const labelled = rowCheckbox(row.id).getAttribute('aria-labelledby');
      const text = labelled ? labelled.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : name;
      expect(text, row.id).toContain(row.id);
    }
  });

  // @spec UI-WORK-TABLE-023
  it('shows the given selection as checked rows', () => {
    renderTable({ selection: new Map([['EV-1002', 7]]) });
    expect(rowCheckbox('EV-1002').getAttribute('aria-checked')).toBe('true');
    expect(rowCheckbox('EV-1001').getAttribute('aria-checked')).toBe('false');
    expect(rowCheckbox('EV-1003').getAttribute('aria-checked')).toBe('false');
    expect(headerCheckbox().getAttribute('aria-checked')).toBe('mixed');
  });
});

describe('the reported selection: IDs with the versions shown', () => {
  // @spec UI-WORK-TABLE-023, UI-WORK-BULK-007
  it('reports a row selected from the table with the version it shows', async () => {
    const user = userEvent.setup();
    const { onSelectionChange } = renderTable({ selection: new Map() });
    await user.click(rowCheckbox('EV-1002'));
    expect(lastSelection(onSelectionChange)).toEqual([['EV-1002', 7]]);
  });

  // @spec UI-WORK-TABLE-023, UI-WORK-BULK-007
  it('reports a checked row cleared from the table without it, keeping the rest', async () => {
    const user = userEvent.setup();
    const { onSelectionChange } = renderTable({ selection: new Map([['EV-1001', 3], ['EV-1003', 1]]) });
    await user.click(rowCheckbox('EV-1001'));
    expect(lastSelection(onSelectionChange)).toEqual([['EV-1003', 1]]);
  });

  // @spec UI-WORK-TABLE-023, UI-WORK-BULK-007, UI-WORK-BULK-008
  it('selects every shown row from the header checkbox, keeping a row selected on another page', async () => {
    const user = userEvent.setup();
    const { onSelectionChange } = renderTable({ selection: new Map([OFF_PAGE, ['EV-1001', 3]]) });
    await user.click(headerCheckbox());
    expect(lastSelection(onSelectionChange)).toEqual([['EV-1001', 3], ['EV-1002', 7], ['EV-1003', 1], OFF_PAGE]);
  });

  // @spec UI-WORK-TABLE-023, UI-WORK-BULK-008
  it('reads checked when every shown row is selected, and clears only the shown rows', async () => {
    const user = userEvent.setup();
    const all = new Map([OFF_PAGE, ...ROWS.map((row) => [row.id, row.version])]);
    const { onSelectionChange } = renderTable({ selection: all });
    expect(headerCheckbox().getAttribute('aria-checked')).toBe('true');
    await user.click(headerCheckbox());
    expect(lastSelection(onSelectionChange)).toEqual([OFF_PAGE]);
  });

  // @spec UI-WORK-TABLE-023
  it('toggles a row checkbox with Space from the keyboard', async () => {
    const user = userEvent.setup();
    const { onSelectionChange } = renderTable({ selection: new Map() });
    rowCheckbox('EV-1003').focus();
    await user.keyboard(' ');
    expect(lastSelection(onSelectionChange)).toEqual([['EV-1003', 1]]);
  });

  // @spec UI-WORK-TABLE-021, UI-WORK-TABLE-023
  it('keeps the ID cell as the row link: a checkbox click does not navigate', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/evaluations';
    renderTable({ selection: new Map() });
    await user.click(rowCheckbox('EV-1001'));
    expect(window.location.hash).toBe('#/evaluations');
    for (const row of ROWS) expect(within(bodyRow(row.id)).getAllByRole('link')).toHaveLength(1);
  });
});

describe('cell padding with the selection column', () => {
  /** Horizontal padding classes of every header and body cell. */
  function paddings() {
    return [...table().querySelectorAll('th, td')].map((cell) => cell.className.split(/\s+/).filter((c) => /^p[xlr]-/.test(c)).join(' '));
  }

  // @spec UI-WORK-TABLE-041
  it('uses 8 px horizontal padding in every cell and a 40 px selection column when the table shows the selection column', () => {
    renderTable({ selection: new Map() });
    expect(paddings().every((p) => p === 'px-2'), paddings().join(', ')).toBe(true);
    expect(table().querySelector('thead th').className.split(/\s+/)).toContain('w-10');
  });

  // @spec UI-WORK-TABLE-041
  it('uses 8 px horizontal padding in the loading cells and a 40 px selection column while a first load is pending', () => {
    renderTable({ selection: new Map(), rows: [], loading: true });
    expect(table()).toHaveAttribute('aria-busy', 'true');
    expect(paddings().length).toBeGreaterThan(0);
    expect(paddings().every((p) => p === 'px-2'), paddings().join(', ')).toBe(true);
    expect(table().querySelector('thead th').className.split(/\s+/)).toContain('w-10');
  });

  // @spec UI-WORK-TABLE-041
  it('keeps 12 px horizontal padding in a table with no selection column', () => {
    renderTable({ onSelectionChange: undefined });
    expect(paddings().every((p) => p === 'px-3'), paddings().join(', ')).toBe(true);
  });
});
