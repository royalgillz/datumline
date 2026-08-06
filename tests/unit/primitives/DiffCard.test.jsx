// DiffCard (sub-slice 5a, area A5, decision G108): the diff card page
// pattern for version comparison (slice 5) and approvals (slice 9), with
// before and after columns for each changed field and the unchanged fields
// collapsed.
//
// Staged under tests/_pending/unit/primitives/; the 5a pre-flight moves it to
// tests/unit/primitives/. Imports use the `@` alias (src/), so the move
// changes nothing.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Page
// patterns: "Diff card for approvals and version comparison: before and after
// columns per changed field, unchanged fields collapsed"), UI-DS-PAGE-008 and
// 009, and decision G108 in docs/research/slice5/decisions-5.md.
//
// Partial in slice 5: UI-DS-PAGE-008 and 009 close their version-comparison
// half here; the approvals half joins in slice 9.
//
// Component contract (G108):
//   DiffCard({ title, rows: [{ key, label, before, after, changed }], collapsedLabel })
//   in src/ui/DiffCard.jsx (named export DiffCard).
//
// Contract choices where no design fixes the detail:
//   - The changed fields are a table: one row per changed field, its cells in
//     the order field label, before, after (so before and after are columns),
//     under a header row of three column headers.
//   - Unchanged fields are behind one disclosure button whose accessible name
//     contains `collapsedLabel`, collapsed at first (aria-expanded "false");
//     opening it shows each unchanged field's label and value. With no
//     unchanged row there is no disclosure.
//   - `changed` decides the side a row is on; the card never compares
//     `before` and `after` itself.
//   - The card shows `title` as its heading text.
//
// Vitest project 'ui' (jsdom). Test data only: every value is fictional.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DiffCard } from '@/ui/DiffCard';

const ROWS = Object.freeze([
  { key: 'content.encounterType', label: 'Encounter type', before: 'Inbound call', after: 'Outbound call', changed: true },
  { key: 'content.results.R1.rating', label: 'Greeting rating', before: 'Partially met', after: 'Met', changed: true },
  { key: 'content.sourceReference', label: 'Source reference', before: 'TEST-REF-01', after: 'TEST-REF-01', changed: false },
  { key: 'content.overallComment', label: 'Overall comment', before: 'Fictional comment one.', after: 'Fictional comment one.', changed: false },
]);

function renderCard(props = {}) {
  return render(<DiffCard title="Version 1 against version 2" rows={ROWS} collapsedLabel="Unchanged fields" {...props} />);
}

/** The table rows (not the header row) as arrays of cell texts. */
function bodyRows(container) {
  return within(container)
    .getAllByRole('row')
    .filter((row) => within(row).queryAllByRole('columnheader').length === 0)
    .map((row) => {
      // Testing Library 10 matches a role only by its name (a RegExp role finds nothing), so the two
      // roles are queried apart and read back in the row's own order.
      const cells = new Set([...within(row).queryAllByRole('rowheader'), ...within(row).queryAllByRole('cell')]);
      return [...row.children].filter((cell) => cells.has(cell)).map((cell) => cell.textContent.trim());
    });
}

/** True when the text is rendered and visible. */
function shown(text) {
  const el = screen.queryByText(text);
  if (!el) return false;
  for (let node = el; node; node = node.parentElement) {
    if (node.hidden || node.getAttribute?.('aria-hidden') === 'true' || node.style?.display === 'none') return false;
  }
  return true;
}

describe('DiffCard', () => {
  // @spec UI-DS-PAGE-008
  it('shows each changed field in one row with its before and after values in two columns', () => {
    const { container } = renderCard();
    expect(screen.getByText('Version 1 against version 2')).toBeInTheDocument();
    const table = within(container).getByRole('table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3);
    expect(bodyRows(table)).toEqual([
      ['Encounter type', 'Inbound call', 'Outbound call'],
      ['Greeting rating', 'Partially met', 'Met'],
    ]);
  });

  // @spec UI-DS-PAGE-008
  it('puts every before value in one column and every after value in the next', () => {
    const { container } = renderCard();
    const table = within(container).getByRole('table');
    const rows = bodyRows(table);
    expect(rows.map((cells) => cells[1])).toEqual(['Inbound call', 'Partially met']);
    expect(rows.map((cells) => cells[2])).toEqual(['Outbound call', 'Met']);
  });

  // @spec UI-DS-PAGE-009
  it('collapses the unchanged fields behind one disclosure named by collapsedLabel', () => {
    const { container } = renderCard();
    const toggle = screen.getByRole('button', { name: /Unchanged fields/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(shown('Source reference')).toBe(false);
    expect(shown('Overall comment')).toBe(false);
    // The changed rows never hide.
    expect(bodyRows(within(container).getByRole('table'))).toHaveLength(2);
  });

  // @spec UI-DS-PAGE-009
  it('shows each unchanged field with its value once the disclosure opens, and hides them again when it closes', async () => {
    const user = userEvent.setup();
    renderCard();
    const toggle = screen.getByRole('button', { name: /Unchanged fields/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(shown('Source reference')).toBe(true);
    expect(shown('Overall comment')).toBe(true);
    expect(screen.getAllByText('TEST-REF-01').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Fictional comment one.').length).toBeGreaterThan(0);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(shown('Source reference')).toBe(false);
  });

  // @spec UI-DS-PAGE-009
  it('offers no disclosure when every field changed', () => {
    renderCard({ rows: ROWS.filter((row) => row.changed) });
    expect(screen.queryByRole('button', { name: /Unchanged fields/ })).toBeNull();
  });

  // @spec UI-DS-PAGE-008, UI-DS-PAGE-009
  it('sides each row by its changed flag, never by comparing the values', () => {
    const { container } = renderCard({
      rows: [
        { key: 'content.mrn', label: 'MRN', before: 'MRN hidden', after: 'MRN hidden', changed: true },
        { key: 'content.careNavigatorId', label: 'Care Navigator', before: 'Test Navigator One', after: 'Test Navigator Two', changed: false },
      ],
    });
    expect(bodyRows(within(container).getByRole('table'))).toEqual([['MRN', 'MRN hidden', 'MRN hidden']]);
    expect(screen.getByRole('button', { name: /Unchanged fields/ })).toHaveAttribute('aria-expanded', 'false');
    expect(shown('Care Navigator')).toBe(false);
  });
});
