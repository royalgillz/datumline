// DiffCard pinned rows and groups (sub-slice 11b, area B9; design-system
// design, Page patterns: "Diff card summary and unchanged rows"; decision
// G293): `pinned` rows first under the heading "Outcome", never collapsed;
// `groups` labels heading each run of rows; the unchanged rows, once the
// disclosure opens, in the same table with the label, Before and After
// columns.
//
// Spec citation: UI-DS-PAGE-016. The version comparison that uses it is
// checked in tests/unit/evaluation/version-comparison-order.test.jsx.
//
// Vitest project 'ui' (jsdom). Test data only: every value is fictional.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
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

describe('DiffCard pinned rows, groups and unchanged rows in the table', () => {
  const PINNED = [
    { key: 'score', label: 'Score', before: '76.0%', after: '76.0%', changed: false },
    { key: 'classification', label: 'Classification', before: 'Medium', after: 'Medium', changed: false },
  ];
  const GROUPS = [{ key: 'R1', label: 'R1 Greeting', rowKeys: ['content.results.R1.rating'] }];

  /** Every table row's cell texts, header rows included. */
  const allRows = (container) => [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent.trim()));

  // @spec UI-DS-PAGE-016
  it('shows the pinned rows first under "Outcome", changed or not, and heads each run with its group label', () => {
    const { container } = renderCard({ pinned: PINNED, groups: GROUPS });
    expect(allRows(container)).toEqual([
      ['Outcome'],
      ['Score', '76.0%', '76.0%'],
      ['Classification', 'Medium', 'Medium'],
      ['Encounter type', 'Inbound call', 'Outbound call'],
      ['R1 Greeting'],
      ['Greeting rating', 'Partially met', 'Met'],
    ]);
    expect(screen.getByRole('button', { name: /Unchanged fields \(2\)/ })).toHaveAttribute('aria-expanded', 'false');
  });

  // @spec UI-DS-PAGE-016
  it('shows the unchanged rows, once expanded, in the same table with the label, Before and After columns', async () => {
    const user = userEvent.setup();
    const { container } = renderCard({ pinned: PINNED });
    await user.click(screen.getByRole('button', { name: /Unchanged fields/ }));
    expect(container.querySelector('dl')).toBeNull();
    expect(container.querySelectorAll('table')).toHaveLength(1);
    const rows = allRows(container);
    expect(rows).toContainEqual(['Source reference', 'TEST-REF-01', 'TEST-REF-01']);
    expect(rows).toContainEqual(['Overall comment', 'Fictional comment one.', 'Fictional comment one.']);
  });
});
