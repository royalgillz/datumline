// PageHeader: the page's one h1 (title plus optional count), an optional
// one-line description beneath it, and page actions at its right edge.
//
// Contract assumed by these tests:
//   <PageHeader title count description actions />
//   The description renders in a single element whose text is the
//   description; the actions render in one container after the title block.
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { PageHeader } from '@/ui/PageHeader';
import { Button } from '@/ui/Button';

const following = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('PageHeader', () => {
  // @spec UI-DS-PAGE-002
  it('renders the title and count in the one h1', () => {
    render(<PageHeader title="My Work" count={12} />);
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('My Work');
    expect(headings[0]).toHaveTextContent('12');
  });

  // @spec UI-DS-PAGE-002
  it('shows the description as one line beneath the h1', () => {
    const { container } = render(
      <PageHeader title="Evaluations" description="Every evaluation you can read, newest first." />,
    );
    const h1 = screen.getByRole('heading', { level: 1, name: 'Evaluations' });
    const description = screen.getByText('Every evaluation you can read, newest first.');
    expect(description.textContent).toBe('Every evaluation you can read, newest first.');
    expect(h1).not.toContainElement(description);
    expect(following(h1, description)).toBe(true);
    // One line: a single text element, no line breaks inside it.
    expect(description.querySelector('br')).toBeNull();
    expect(container.contains(description)).toBe(true);
  });

  // @spec UI-DS-PAGE-002
  it('renders no description element when none is given', () => {
    const { container } = render(<PageHeader title="Audit history" />);
    const h1 = screen.getByRole('heading', { level: 1, name: 'Audit history' });
    const textElements = Array.from(container.querySelectorAll('p'));
    expect(textElements).toHaveLength(0);
    expect(h1).toBeInTheDocument();
  });

  // @spec UI-DS-PAGE-002
  it('places page actions after the title block, in one actions container', () => {
    const { container } = render(
      <PageHeader
        title="Users"
        description="Accounts for this Groundline workspace."
        actions={
          <>
            <Button variant="secondary">Export</Button>
            <Button>New user</Button>
          </>
        }
      />,
    );
    const root = container.firstElementChild;
    const h1 = screen.getByRole('heading', { level: 1, name: 'Users' });
    const exportButton = screen.getByRole('button', { name: 'Export' });
    const newButton = screen.getByRole('button', { name: 'New user' });
    expect(root).toContainElement(exportButton);
    expect(following(h1, exportButton)).toBe(true);
    expect(following(exportButton, newButton)).toBe(true);
    // Both actions share one container that does not hold the h1.
    const actions = exportButton.parentElement;
    expect(actions).toBe(newButton.parentElement);
    expect(actions).not.toContainElement(h1);
    expect(within(actions).getAllByRole('button')).toHaveLength(2);
    // The description stays with the title, not with the actions.
    expect(actions).not.toContainElement(screen.getByText('Accounts for this Groundline workspace.'));
  });

  // The description wraps (UI-DS-PAGE-017, PageHeader-wrap.test.jsx); here it sits beneath the h1 and the actions at the right edge.
  // @spec UI-DS-PAGE-002
  it('shows the description beneath the h1 and pushes the actions to the right edge', () => {
    const long = 'Every evaluation you can read, newest first, with its stage, owner, due time and classification. '.repeat(4).trim();
    const { container } = render(<PageHeader title="Evaluations" description={long} actions={<Button>New evaluation</Button>} />);
    const description = screen.getByText(long);
    const h1 = screen.getByRole('heading', { level: 1, name: 'Evaluations' });
    expect(description.parentElement).toBe(h1.parentElement);
    expect(h1.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const header = container.querySelector('[data-slot="page-header"]');
    const actions = screen.getByRole('button', { name: 'New evaluation' }).parentElement;
    expect(actions.parentElement).toBe(header);
    expect(header.lastElementChild).toBe(actions);
    expect(header.className.split(/\s+/)).toContain('justify-between');
  });
});
