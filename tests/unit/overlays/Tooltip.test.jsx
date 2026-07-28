// Tooltip (Radix): opens on hover and focus, Escape dismisses it, and the
// trigger keeps its own visible content. Hovering the tooltip itself needs real
// layout and is checked in the browser (tests/e2e/overlays.spec.js).
import { describe, it, expect, beforeAll } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider, Tooltip } from '@/ui/Tooltip.jsx';
import { Button } from '@/ui/Button.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

const ABSOLUTE = 'Oct 5, 2026, 12:29 PM EDT';

function renderTooltip() {
  return render(
    <TooltipProvider delayDuration={0}>
      <Tooltip content={ABSOLUTE}>
        <Button>Due today</Button>
      </Tooltip>
    </TooltipProvider>,
  );
}

describe('Tooltip', () => {
  beforeAll(() => {
    installResizeObserverStub();
  });

  // @spec UI-DS-OVERLAY-007
  it('opens on keyboard focus and is dismissed with Escape', async () => {
    const user = userEvent.setup();
    renderTooltip();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Due today' })).toHaveFocus();
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(ABSOLUTE);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Due today' })).toHaveFocus();
  });

  // @spec UI-DS-OVERLAY-007
  it('opens on hover and is dismissed with Escape while the pointer stays on the trigger', async () => {
    const user = userEvent.setup();
    renderTooltip();
    await user.hover(screen.getByRole('button', { name: 'Due today' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(ABSOLUTE);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  // @spec UI-DS-OVERLAY-009
  it('keeps the trigger content on screen and its accessible name independent of the tooltip', async () => {
    const user = userEvent.setup();
    renderTooltip();
    // Closed: the essential information is the trigger's own visible text.
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Due today' });
    expect(trigger).toHaveTextContent('Due today');
    // Open: the tooltip adds a description; it never replaces the name.
    await user.hover(trigger);
    await screen.findByRole('tooltip');
    expect(screen.getByRole('button', { name: 'Due today' })).toBe(trigger);
    expect(trigger).toHaveAccessibleDescription(ABSOLUTE);
  });
});
