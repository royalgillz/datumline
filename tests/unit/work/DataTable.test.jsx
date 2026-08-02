// The shared DataTable (sub-slice 3d, area D4): table semantics and header
// cells, sortable headers as buttons inside th with aria-sort, one overline
// header style, the ID cell as the row's only link, the sticky header with no
// inner scroll box, the density toggle remembered per browser and cards below
// 768 px.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions, `DataTable` contract) and the design-system rules on
// table headers (UI-DS-A11Y-003, UI-DS-A11Y-004; the `text-overline` type
// class of src/ui/index.css, UI-DS-STYLE-006).
//
// Module contract under test (plan notes for area D4): src/work/DataTable.jsx
// exports DataTable. These tests render it as a presentational table over the
// rows they pass, inside the session and hash router providers:
//   <DataTable
//     label            the table's accessible name
//     columns          [{ key, header, sortKey?, cell(row) }]; a column with a
//                      sortKey is sortable
//     rows, rowKey(row)
//     sort             the list grammar: 'score', '-updatedAtIso' or null
//     onSortChange(s)  called with the requested sort in the same grammar
//     renderCard(row)  the card layout below 768 px
//   />
// Paging, the list query and the loading, empty, error and stale states are
// further props the list owners pass; DataTable renders without them, and
// those behaviors are tested through the real lists in EvaluationTable.test.jsx
// and MyCoaching.test.jsx.
//
// DOM contract relied on: the DataTable root carries data-slot="data-table"
// (the lists' tests use it to find the shared table); the table element
// carries data-density="comfortable" or "compact"; the density toggle offers
// two options named "Comfortable" and "Compact" (radio, menuitemradio or
// pressed buttons) whose selection shows in aria-checked or aria-pressed.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.

import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { DataTable } from '../../../src/work/DataTable.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

const ROWS = Object.freeze([
  Object.freeze({ id: 'EV-1001', program: 'HAVEN', classification: 'High', score: 71.5, updated: 'Oct 7' }),
  Object.freeze({ id: 'EV-1002', program: 'HAVEN', classification: 'Meets Standard', score: 96, updated: 'Oct 6' }),
  Object.freeze({ id: 'EV-1003', program: 'NOVA', classification: 'Critical', score: 40, updated: 'Oct 5' }),
]);

const COLUMNS = Object.freeze([
  { key: 'id', header: 'ID', sortKey: 'evaluationNumber', cell: (row) => <a href={`#/evaluations/${row.id}`}>{row.id}</a> },
  { key: 'program', header: 'Program', cell: (row) => row.program },
  { key: 'classification', header: 'Classification', cell: (row) => row.classification },
  { key: 'score', header: 'Score', sortKey: 'score', cell: (row) => String(row.score) },
  { key: 'updated', header: 'Updated', sortKey: 'updatedAtIso', cell: (row) => row.updated },
]);

const SORTABLE = Object.freeze({ ID: 'evaluationNumber', Score: 'score', Updated: 'updatedAtIso' });
const NOT_SORTABLE = Object.freeze(['Program', 'Classification']);

/** Type-scale and case classes a header button must not add over the th's overline style. */
const OTHER_TYPE_CLASSES = /\b(text-(display|h1|h2|h3|body|body-strong|small|caption|xs|sm|base)|normal-case|lowercase|capitalize)\b/;

function renderTable(props = {}) {
  const onSortChange = props.onSortChange ?? vi.fn();
  const ui = (
    <SessionProvider user={{ id: 'USR-TEST-0001', name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] }} capabilities={capabilitiesFor('qa_lead')}>
      <HashRouterProvider>
        <DataTable
          label="Test evaluations"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
          sort={null}
          onSortChange={onSortChange}
          renderCard={(row) => (
            <div>
              <a href={`#/evaluations/${row.id}`}>{row.id}</a> {row.program} {row.classification}
            </div>
          )}
          {...props}
        />
      </HashRouterProvider>
    </SessionProvider>
  );
  return { ...render(ui), onSortChange };
}

function headerCell(label) {
  return screen.getByRole('columnheader', { name: new RegExp(`^${label}\\b`) });
}

function root() {
  const el = document.querySelector('[data-slot="data-table"]');
  if (!el) throw new Error('No element with data-slot="data-table"');
  return el;
}

/** The density option named `name`, whatever control role carries it. */
function densityOption(name) {
  const pattern = new RegExp(`^${name}$`, 'i');
  for (const role of ['radio', 'menuitemradio', 'button', 'option', 'tab']) {
    const found = screen.queryAllByRole(role, { name: pattern });
    if (found.length > 0) return found[0];
  }
  return null;
}

/** Opens a density menu when the options sit behind a trigger. */
async function revealDensity(user) {
  if (densityOption('Compact')) return;
  await user.click(screen.getByRole('button', { name: /density/i }));
}

function isChosen(option) {
  return ['aria-checked', 'aria-pressed', 'aria-selected'].some((attr) => option.getAttribute(attr) === 'true') || option.getAttribute('data-state') === 'checked' || option.getAttribute('data-state') === 'on';
}

/** Whether an element (or an ancestor up to the DataTable root) is an inner scroll box. */
function scrollBoxesUnder(start) {
  const boxes = [];
  for (let el = start; el; el = el.parentElement) {
    const cls = typeof el.className === 'string' ? el.className : '';
    const style = el.getAttribute('style') ?? '';
    if (/\boverflow(-[xy])?-(auto|scroll)\b/.test(cls) || /overflow(-[xy])?\s*:\s*(auto|scroll)/.test(style)) boxes.push(el);
    if (el === document.body) break;
  }
  return boxes;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('table semantics', () => {
  // @spec UI-WORK-TABLE-001
  it('renders one table named by its label under the shared data-table root', () => {
    renderTable();
    const table = screen.getByRole('table', { name: 'Test evaluations' });
    expect(root().contains(table)).toBe(true);
    // one header row plus one row per given row
    expect(within(table).getAllByRole('row')).toHaveLength(ROWS.length + 1);
  });

  // @spec UI-DS-A11Y-004
  it('renders every header cell as a th with a scope attribute', () => {
    renderTable();
    const table = screen.getByRole('table');
    const headers = [...table.querySelectorAll('thead th')];
    expect(headers).toHaveLength(COLUMNS.length);
    for (const th of headers) expect(th.getAttribute('scope'), th.textContent).toBe('col');
    for (const th of table.querySelectorAll('tbody th')) expect(th.getAttribute('scope')).toBe('row');
    expect(table.querySelectorAll('thead td')).toHaveLength(0);
  });
});

describe('sortable headers', () => {
  // @spec UI-WORK-TABLE-017, UI-DS-A11Y-003
  it('renders each sortable header as a button inside its th, and the th carries aria-sort', () => {
    renderTable({ sort: '-updatedAtIso' });
    for (const label of Object.keys(SORTABLE)) {
      const th = headerCell(label);
      expect(th.tagName).toBe('TH');
      expect(within(th).getByRole('button', { name: new RegExp(`^${label}\\b`) })).toBeTruthy();
      expect(['ascending', 'descending', 'none'], `${label} aria-sort`).toContain(th.getAttribute('aria-sort'));
    }
    expect(headerCell('Updated').getAttribute('aria-sort')).toBe('descending');
    expect(headerCell('Score').getAttribute('aria-sort')).toBe('none');
    expect(headerCell('ID').getAttribute('aria-sort')).toBe('none');
  });

  // @spec UI-WORK-TABLE-017, UI-DS-A11Y-003
  it('marks an ascending sort as aria-sort ascending on that header only', () => {
    renderTable({ sort: 'score' });
    expect(headerCell('Score').getAttribute('aria-sort')).toBe('ascending');
    expect(headerCell('Updated').getAttribute('aria-sort')).toBe('none');
  });

  // @spec UI-WORK-TABLE-017
  it('gives a column without a sort key no button and no aria-sort', () => {
    renderTable({ sort: 'score' });
    for (const label of NOT_SORTABLE) {
      const th = headerCell(label);
      expect(within(th).queryByRole('button'), label).toBeNull();
      expect(th.hasAttribute('aria-sort'), label).toBe(false);
    }
  });

  // @spec UI-WORK-TABLE-017, UI-WORK-TABLE-018
  it('asks for the column sort key on a header click and reverses the current sort', async () => {
    const user = userEvent.setup();
    const { onSortChange, unmount } = renderTable({ sort: 'score' });
    await user.click(within(headerCell('Score')).getByRole('button'));
    expect(onSortChange).toHaveBeenLastCalledWith('-score');

    await user.click(within(headerCell('Updated')).getByRole('button'));
    expect(onSortChange.mock.calls.at(-1)[0]).toMatch(/^-?updatedAtIso$/);
    unmount();

    const second = renderTable({ sort: '-updatedAtIso' });
    await user.click(within(headerCell('Updated')).getByRole('button'));
    expect(second.onSortChange).toHaveBeenLastCalledWith('updatedAtIso');
  });

  // RPT-LIST-033: the only sort is the server's, on the column's typed sort key; the table never orders rows by a display string.
  // @spec UI-WORK-TABLE-018, RPT-LIST-033
  it('never reorders the rows it is given, whatever the sort', () => {
    renderTable({ sort: 'score' });
    const ids = within(screen.getByRole('table'))
      .getAllByRole('link')
      .map((link) => link.textContent.trim());
    // ROWS are 71.5, 96, 40: not in score order, and shown exactly as given
    expect(ids).toEqual(ROWS.map((row) => row.id));
  });
});

describe('header style', () => {
  // @spec UI-WORK-TABLE-020
  it('uses one overline style for sortable and non-sortable headers alike', () => {
    renderTable({ sort: 'score' });
    const table = screen.getByRole('table');
    for (const th of table.querySelectorAll('thead th')) {
      expect(th.className, th.textContent).toMatch(/\btext-overline\b/);
      expect(th.className, th.textContent).toMatch(/\buppercase\b/);
      const button = th.querySelector('button');
      if (button) expect(button.className, `${th.textContent} button`).not.toMatch(OTHER_TYPE_CLASSES);
    }
  });
});

describe('rows and links', () => {
  // @spec UI-WORK-TABLE-021
  it('leaves the ID cell as the row link and never makes a tr clickable or focusable', async () => {
    const user = userEvent.setup();
    window.location.hash = '#/evaluations';
    renderTable();
    const table = screen.getByRole('table');
    const bodyRows = [...table.querySelectorAll('tbody tr')];
    expect(bodyRows).toHaveLength(ROWS.length);
    for (const tr of bodyRows) {
      expect(tr.hasAttribute('tabindex')).toBe(false);
      expect(tr.getAttribute('role') ?? 'row').toBe('row');
      expect(tr.hasAttribute('onclick')).toBe(false);
      expect(tr.className).not.toMatch(/\bcursor-pointer\b/);
      expect(within(tr).getAllByRole('link')).toHaveLength(1);
    }
    // A click on a cell other than the ID goes nowhere.
    await user.click(within(bodyRows[1]).getByText('Meets Standard'));
    expect(window.location.hash).toBe('#/evaluations');
  });
});

describe('scrolling', () => {
  // @spec UI-WORK-TABLE-011
  it('keeps the header sticky and puts no inner scroll box around the table', () => {
    renderTable();
    const table = screen.getByRole('table');
    const thead = table.querySelector('thead');
    const stickyHeads = [thead, ...thead.querySelectorAll('tr, th')].filter((el) => /\bsticky\b/.test(el.className) || /position\s*:\s*sticky/.test(el.getAttribute('style') ?? ''));
    expect(stickyHeads.length, 'a sticky thead, header row or header cells').toBeGreaterThan(0);
    expect(scrollBoxesUnder(table)).toEqual([]);
  });
});

describe('density', () => {
  // @spec UI-WORK-TABLE-022
  it('offers comfortable and compact density, comfortable first, and applies the choice', async () => {
    const user = userEvent.setup();
    renderTable();
    expect(screen.getByRole('table').getAttribute('data-density')).toBe('comfortable');
    await revealDensity(user);
    expect(densityOption('Comfortable')).toBeTruthy();
    expect(isChosen(densityOption('Comfortable'))).toBe(true);

    await user.click(densityOption('Compact'));
    expect(screen.getByRole('table').getAttribute('data-density')).toBe('compact');
  });

  // @spec UI-WORK-TABLE-022
  it('remembers the choice per browser across mounts', async () => {
    const user = userEvent.setup();
    const first = renderTable();
    await revealDensity(user);
    await user.click(densityOption('Compact'));
    first.unmount();

    renderTable();
    expect(screen.getByRole('table').getAttribute('data-density')).toBe('compact');
    await revealDensity(user);
    expect(isChosen(densityOption('Compact'))).toBe(true);
  });

  // @spec UI-WORK-TABLE-022
  it('still renders and switches density when browser storage throws', async () => {
    const user = userEvent.setup();
    // The pattern of tests/unit/shell/storage.test.js: reaching localStorage throws.
    const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const fail = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, get: fail });
    try {
      renderTable();
      expect(screen.getByRole('table').getAttribute('data-density')).toBe('comfortable');
      await revealDensity(user);
      await user.click(densityOption('Compact'));
      expect(screen.getByRole('table').getAttribute('data-density')).toBe('compact');
    } finally {
      if (own) Object.defineProperty(window, 'localStorage', own);
      else delete window.localStorage;
    }
  });
});

describe('small screens', () => {
  // @spec UI-WORK-TABLE-024
  it('renders the rows as cards instead of a table below 768 px, with no horizontal scroller', () => {
    setViewportWidth(600);
    renderTable();
    expect(screen.queryByRole('table')).toBeNull();
    const dataTable = root();
    for (const row of ROWS) {
      const link = within(dataTable).getByRole('link', { name: row.id });
      expect(link.closest('[data-slot="data-table"]')).toBe(dataTable);
    }
    expect(dataTable.textContent).toContain('Critical');
    expect(scrollBoxesUnder(within(dataTable).getByRole('link', { name: 'EV-1001' }))).toEqual([]);
    expect(dataTable.querySelectorAll('[class*="overflow-x-"]')).toHaveLength(0);
  });

  // @spec UI-WORK-TABLE-024
  it('switches between cards and the table when the viewport crosses 768 px', async () => {
    setViewportWidth(1024);
    renderTable();
    expect(screen.getByRole('table')).toBeTruthy();
    await act(async () => {
      setViewportWidth(700);
    });
    expect(screen.queryByRole('table')).toBeNull();
    expect(within(root()).getByRole('link', { name: 'EV-1003' })).toBeTruthy();
    await act(async () => {
      setViewportWidth(900);
    });
    expect(screen.getByRole('table')).toBeTruthy();
  });
});
