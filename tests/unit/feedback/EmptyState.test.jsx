// EmptyState: all clear, no results, no access and error variants.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EmptyState } from '@/ui/EmptyState.jsx';
import { mockClipboard } from '../helpers/primitives-part2.jsx';

const SERVER_ERROR = {
  code: 'INTERNAL',
  message: 'The store could not be read.',
  details: { requestId: 'req-area4-0001' },
};

describe('EmptyState', () => {
  // @spec UI-DS-FEED-007
  it('all clear variant shows a positive message with the next deadline', () => {
    render(
      <EmptyState
        variant="all-clear"
        title="You are all caught up"
        nextDeadline="Next deadline: Oct 5, 2026, 12:29 PM EDT"
      />,
    );
    expect(screen.getByText('You are all caught up')).toBeInTheDocument();
    expect(screen.getByText(/Next deadline: Oct 5, 2026, 12:29 PM EDT/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  // @spec UI-DS-FEED-008
  it('no results variant offers a clear-filters action', async () => {
    const user = userEvent.setup();
    const onClearFilters = vi.fn();
    render(
      <EmptyState
        variant="no-results"
        title="No evaluations match these filters"
        onClearFilters={onClearFilters}
      />,
    );
    expect(screen.getByText('No evaluations match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-FEED-009
  it('offers a no access variant with no retry or clear-filters action', () => {
    render(<EmptyState variant="no-access" title="This page is not available for your role" />);
    expect(screen.getByText('This page is not available for your role')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /clear filters/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  // @spec UI-DS-FEED-010
  it('error variant shows the server message, the request ID and a Retry action', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<EmptyState variant="error" error={SERVER_ERROR} onRetry={onRetry} />);
    expect(screen.getByText('The store could not be read.')).toBeInTheDocument();
    expect(screen.getByText(/req-area4-0001/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-A11Y-022
  it('announces the error variant assertively and no other variant', () => {
    const { rerender } = render(<EmptyState variant="error" error={SERVER_ERROR} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The store could not be read.');
    for (const variant of ['all-clear', 'no-results', 'no-access']) {
      rerender(<EmptyState variant={variant} />);
      expect(screen.queryByRole('alert'), variant).toBeNull();
    }
  });

  // @spec UI-DS-FEED-010
  it('error variant copies the request ID with its copy control', async () => {
    const user = userEvent.setup();
    const writeText = mockClipboard();
    render(<EmptyState variant="error" error={SERVER_ERROR} onRetry={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('req-area4-0001'));
  });
});
