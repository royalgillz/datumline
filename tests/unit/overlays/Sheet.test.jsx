// Sheet (Radix Dialog side panel): focus trap, Escape, focus return.
// The slide-in from the right edge is checked in the browser (tests/e2e/overlays.spec.js).
import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Sheet } from '@/ui/Sheet.jsx';
import { Button } from '@/ui/Button.jsx';

function renderSheet() {
  return render(
    <div>
      <Button>Before</Button>
      <Sheet
        trigger={<Button>Edit encounter type</Button>}
        title="Edit encounter type"
        description="Test encounter type for the HAVEN program."
      >
        <label htmlFor="area4-et-name">Name</label>
        <input id="area4-et-name" defaultValue="Test inbound call" />
        <Button>Save encounter type</Button>
      </Sheet>
    </div>,
  );
}

describe('Sheet', () => {
  // @spec UI-DS-OVERLAY-001
  it('traps focus inside the open sheet', async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(screen.getByRole('button', { name: 'Edit encounter type' }));
    const sheet = await screen.findByRole('dialog', { name: 'Edit encounter type' });
    expect(sheet).toContainElement(document.activeElement);
    for (let i = 0; i < 5; i += 1) {
      await user.tab();
      expect(sheet).toContainElement(document.activeElement);
    }
    for (let i = 0; i < 4; i += 1) {
      await user.tab({ shift: true });
      expect(sheet).toContainElement(document.activeElement);
    }
  }, 20000);

  // @spec UI-DS-OVERLAY-011
  it('moves focus to the main region when the element that opened it has left the page', async () => {
    const user = userEvent.setup();
    function Host() {
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <main id="main-content" tabIndex={-1}>
          {opener ? <Button onClick={() => setOpen(true)}>Open it</Button> : null}
          <Sheet open={open} onOpenChange={setOpen} title="Result">
            <Button onClick={() => setOpener(false)}>Remove the opener</Button>
          </Sheet>
        </main>
      );
    }
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await screen.findByRole('dialog', { name: 'Result' });
    await user.click(screen.getByRole('button', { name: 'Remove the opener' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.getElementById('main-content')).toHaveFocus();
  });

  // @spec UI-DS-OVERLAY-002
  it('closes when the user presses Escape', async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(screen.getByRole('button', { name: 'Edit encounter type' }));
    await screen.findByRole('dialog', { name: 'Edit encounter type' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // @spec UI-DS-OVERLAY-003
  it('returns focus to its trigger when it closes', async () => {
    const user = userEvent.setup();
    renderSheet();
    const trigger = screen.getByRole('button', { name: 'Edit encounter type' });
    await user.click(trigger);
    await screen.findByRole('dialog', { name: 'Edit encounter type' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});
