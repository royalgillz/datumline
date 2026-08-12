// The DataTable rules for every list page (sub-slice 11b, slice-9 critique
// C10 and C22, slice-10 critique C8, C22 and C23): one density control per
// page read by every table on it, the row-actions column at the table's
// right edge with every cell centred, and one narrow card layout.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions, `DataTable` contract; Decisions & Alternatives "One
// density control per page", "Row actions column", "One narrow card
// layout").
//
// Module contract (src/work/DataTable.jsx): `DensityProvider` holds a page's
// one density choice, `DensityControl` renders it where the page puts it
// (the filter row or the page header), and a DataTable inside the provider
// renders no control of its own; a column keyed `actions` is the row-actions
// column; `TableCard({ primary, meta, menu })` is the narrow card.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DataTable, DensityControl, DensityProvider, TableCard } from '../../../src/work/DataTable.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

const ROWS = Object.freeze([
  Object.freeze({ id: 'EV-1001', program: 'Haven', status: 'Active' }),
  Object.freeze({ id: 'EV-1002', program: 'Nova', status: 'Inactive' }),
]);

function menu(row) {
  return (
    <button type="button" aria-label={`More actions for ${row.id}`}>
      ...
    </button>
  );
}

const COLUMNS = Object.freeze([
  // Declared first on purpose: the actions column still renders last.
  { key: 'actions', header: <span className="sr-only">Actions</span>, cell: menu },
  { key: 'id', header: 'ID', cell: (row) => <a href={`#/evaluations/${row.id}`}>{row.id}</a> },
  { key: 'program', header: 'Program', cell: (row) => row.program },
  { key: 'status', header: 'Status', cell: (row) => row.status },
]);

function card(row) {
  return <TableCard primary={<a href={`#/evaluations/${row.id}`}>{row.id}</a>} meta={[row.program, null, row.status]} menu={menu(row)} />;
}

function table(label) {
  return <DataTable label={label} columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} renderCard={card} />;
}

function densityGroups() {
  return screen.queryAllByRole('radiogroup', { name: /density/i });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
});

afterEach(() => {
  resetBrowserState();
});

describe('one density control per page', () => {
  // @spec UI-WORK-TABLE-045
  it('shows one control in the page row for two tables, and every table follows it', async () => {
    const user = userEvent.setup();
    render(
      <DensityProvider>
        <div data-testid="filter-row">
          <span>Filters</span>
          <DensityControl />
        </div>
        {table('Active coaching')}
        {table('Completed coaching')}
      </DensityProvider>,
    );
    expect(densityGroups()).toHaveLength(1);
    expect(within(screen.getByTestId('filter-row')).getByRole('radiogroup', { name: /density/i })).toBeTruthy();
    for (const root of document.querySelectorAll('[data-slot="data-table"]')) {
      expect(within(root).queryByRole('radiogroup', { name: /density/i }), 'no control above a table').toBeNull();
    }

    const tables = screen.getAllByRole('table');
    expect(tables.map((t) => t.getAttribute('data-density'))).toEqual(['comfortable', 'comfortable']);
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(tables.map((t) => t.getAttribute('data-density'))).toEqual(['compact', 'compact']);
  });

  // @spec UI-WORK-TABLE-045
  it('renders no control below 768 px, where the tables are cards', () => {
    setViewportWidth(390);
    render(
      <DensityProvider>
        <DensityControl />
        {table('Active coaching')}
      </DensityProvider>,
    );
    expect(densityGroups()).toEqual([]);
  });
});

describe('the row-actions column', () => {
  // @spec UI-WORK-TABLE-046
  it('puts the menu in a fixed-width last column at the right edge and centres every cell vertically', () => {
    render(table('Programs'));
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader');
    expect(headers.map((th) => th.textContent)).toEqual(['ID', 'Program', 'Status', 'Actions']);
    expect(headers.at(-1).className).toMatch(/\bw-12\b/);
    expect(headers.at(-1).className).toMatch(/\btext-right\b/);

    for (const tr of screen.getByRole('table').querySelectorAll('tbody tr')) {
      expect(tr.className).toMatch(/\balign-middle\b/);
      expect(tr.className).not.toMatch(/\balign-top\b/);
      const cells = tr.querySelectorAll('td');
      const last = cells[cells.length - 1];
      expect(within(last).getByRole('button', { name: /^More actions for / })).toBeTruthy();
      expect(last.className).toMatch(/\bw-12\b/);
    }
  });
});

describe('one narrow card layout', () => {
  // @spec UI-WORK-TABLE-047
  it('shows the primary line, then one meta line joined with " · ", with the row menu at the top right', () => {
    setViewportWidth(390);
    render(table('Programs'));
    expect(screen.queryByRole('table')).toBeNull();
    const items = within(screen.getByRole('list', { name: 'Programs' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const first = items[0].querySelector('[data-slot="table-card"]');
    expect(first).not.toBeNull();
    const [top, meta] = first.children;
    expect(within(top).getByRole('link', { name: 'EV-1001' })).toBeTruthy();
    // The menu sits on the primary line, after the link (the top right of the card).
    const topParts = [...top.children];
    expect(within(topParts.at(-1)).getByRole('button', { name: 'More actions for EV-1001' })).toBeTruthy();
    expect(meta.getAttribute('data-slot')).toBe('table-card-meta');
    // Empty values leave no separator behind.
    expect(meta.textContent).toBe('Haven·Active');
    expect([...meta.querySelectorAll('[aria-hidden="true"]')].map((el) => el.textContent)).toEqual(['·']);
    expect(first.children).toHaveLength(2);
  });
});
