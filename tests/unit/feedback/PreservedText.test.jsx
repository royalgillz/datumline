// PreservedText: read-only block of text the user typed for an action that
// can no longer be sent, with "Copy text" and "Dismiss".
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PreservedText } from '@/ui/PreservedText.jsx';
import { mockClipboard } from '../helpers/primitives-part2.jsx';

const TYPED = 'Test return reason: the encounter time does not match the call log.\nSecond line.';

describe('PreservedText', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // @spec UI-DS-FEED-014
  it('shows the typed text read-only', () => {
    const { container } = render(<PreservedText text={TYPED} />);
    expect(container.textContent).toContain('Test return reason: the encounter time does not match the call log.');
    expect(container.textContent).toContain('Second line.');
    const editable = screen
      .queryAllByRole('textbox')
      .filter((el) => !el.readOnly && el.getAttribute('aria-readonly') !== 'true');
    expect(editable).toHaveLength(0);
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
  });

  // @spec UI-DS-FEED-015
  it('copies the full text with "Copy text" and stays on screen', async () => {
    const user = userEvent.setup();
    const writeText = mockClipboard();
    const { container } = render(<PreservedText text={TYPED} />);
    await user.click(screen.getByRole('button', { name: 'Copy text' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TYPED));
    expect(container.textContent).toContain('Second line.');
  });

  // @spec UI-DS-FEED-015
  it('stays on screen with no timeout until the user dismisses it', () => {
    vi.useFakeTimers();
    const { container } = render(<PreservedText text={TYPED} />);
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(container.textContent).toContain('Second line.');
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  // @spec UI-DS-FEED-015
  it('goes away when the user presses "Dismiss" and tells its owner', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<PreservedText text={TYPED} onDismiss={onDismiss} />);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Second line\./)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy text' })).not.toBeInTheDocument();
  });
});
