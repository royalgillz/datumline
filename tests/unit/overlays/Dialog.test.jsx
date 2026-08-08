// Dialog and ConfirmDialog (Radix Dialog): focus trap, Escape, focus return,
// and a confirm button that names its effect.
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dialog, ConfirmDialog } from '@/ui/Dialog.jsx';
import { Sheet } from '@/ui/Sheet.jsx';
import { Button } from '@/ui/Button.jsx';
import { captureRenderError } from '../helpers/primitives-part1.jsx';

function renderDialog() {
  return render(
    <div>
      <Button>Before</Button>
      <Dialog
        trigger={<Button>Edit note</Button>}
        title="Edit note"
        description="Change the note for this test evaluation."
      >
        <label htmlFor="area4-note">Note</label>
        <input id="area4-note" defaultValue="Test note" />
        <Button>Save note</Button>
      </Dialog>
      <Button>After</Button>
    </div>,
  );
}

function renderConfirm(onConfirm = vi.fn()) {
  render(
    <ConfirmDialog
      trigger={<Button variant="danger">Delete this draft</Button>}
      title="Delete draft EV-9001?"
      description="The draft moves to Recently deleted."
      confirmLabel="Delete draft"
      onConfirm={onConfirm}
    />,
  );
  return onConfirm;
}

describe('Dialog', () => {
  // @spec UI-DS-OVERLAY-001
  it('traps focus inside the open dialog while tabbing forward and backward', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Edit note' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit note' });
    expect(dialog).toContainElement(document.activeElement);

    for (let i = 0; i < 5; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement);
    }
    for (let i = 0; i < 5; i += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(document.activeElement);
    }
    // The page behind the modal never receives focus.
    expect(screen.getByText('Before')).not.toHaveFocus();
    expect(screen.getByText('After')).not.toHaveFocus();
  }, 20000);

  // @spec UI-DS-OVERLAY-002
  it('closes when the user presses Escape', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Edit note' }));
    await screen.findByRole('dialog', { name: 'Edit note' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // @spec UI-DS-OVERLAY-003
  it('returns focus to its trigger when it closes', async () => {
    const user = userEvent.setup();
    renderDialog();
    const trigger = screen.getByRole('button', { name: 'Edit note' });
    await user.click(trigger);
    await screen.findByRole('dialog', { name: 'Edit note' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  // @spec UI-DS-OVERLAY-011
  it('moves focus to the main region when the element that opened it has left the page', async () => {
    const user = userEvent.setup();
    function Host() {
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <main id="main-content" tabIndex={-1}>
          {opener ? <Button onClick={() => setOpen(true)}>Open it</Button> : null}
          <Dialog open={open} onOpenChange={setOpen} title="Result">
            <Button onClick={() => setOpener(false)}>Remove the opener</Button>
          </Dialog>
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

  // @spec UI-DS-OVERLAY-011
  it('returns focus inside the overlay beneath it, not to the main region behind it, when its opener inside that overlay has left', async () => {
    const user = userEvent.setup();
    // As the pipeline side panel hosts a More actions dialog whose success re-renders the opener away.
    function Host() {
      const [panel, setPanel] = useState(false);
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <main id="main-content" tabIndex={-1}>
          <Button onClick={() => setPanel(true)}>Open panel</Button>
          <Sheet open={panel} onOpenChange={setPanel} title="Panel">
            {opener ? <Button onClick={() => setOpen(true)}>Open it</Button> : null}
            <Dialog open={open} onOpenChange={setOpen} title="Result">
              <Button onClick={() => setOpener(false)}>Remove the opener</Button>
            </Dialog>
          </Sheet>
        </main>
      );
    }
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Open panel' }));
    const sheet = await screen.findByRole('dialog', { name: 'Panel' });
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await screen.findByRole('dialog', { name: 'Result' });
    await user.click(screen.getByRole('button', { name: 'Remove the opener' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Result' })).not.toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('dialog', { name: 'Panel' })).toBe(sheet);
    expect(document.activeElement).not.toBe(document.body);
    expect(sheet.contains(document.activeElement), 'focus stays in the panel').toBe(true);
  });

  // @spec UI-DS-OVERLAY-011
  it('returns focus inside an overlay that opened together with it, as the side panel does with a card menu action, when its opener has left', async () => {
    const user = userEvent.setup();
    function Host() {
      const [panel, setPanel] = useState(false);
      const [open, setOpen] = useState(false);
      const [opener, setOpener] = useState(true);
      return (
        <main id="main-content" tabIndex={-1}>
          {opener ? (
            <Button
              onClick={() => {
                setPanel(true);
                setOpen(true);
              }}
            >
              Open both
            </Button>
          ) : null}
          <Sheet open={panel} onOpenChange={setPanel} title="Panel">
            <p>Panel body</p>
            <Dialog open={open} onOpenChange={setOpen} title="Result">
              <Button onClick={() => setOpener(false)}>Remove the opener</Button>
            </Dialog>
          </Sheet>
        </main>
      );
    }
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Open both' }));
    await screen.findByRole('dialog', { name: 'Result' });
    const sheet = [...document.querySelectorAll('[role="dialog"]')].find((el) => el.textContent.includes('Panel body'));
    expect(sheet, 'the panel is open').toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove the opener' }));
    // The dialog's own Close, as a success closes it: the panel stays open.
    await user.click(within(screen.getByRole('dialog', { name: 'Result' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Result' })).not.toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sheet.isConnected, 'the panel is still open').toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(sheet.contains(document.activeElement), 'focus stays in the panel').toBe(true);
  });

  // @spec UI-DS-OVERLAY-011
  it('moves no focus when it closes because the page it opened on was replaced by another', async () => {
    const user = userEvent.setup();
    // As the router does on a route change: the main region stays, the routed page under it is mounted afresh.
    function Host() {
      const [page, setPage] = useState('first');
      const [open, setOpen] = useState(false);
      return (
        <main id="main-content" tabIndex={-1}>
          {page === 'first' ? (
            <div key="first">
              <Button onClick={() => setOpen(true)}>Open it</Button>
              <Dialog open={open} onOpenChange={setOpen} title="Result">
                <Button onClick={() => setPage('second')}>Go to another page</Button>
              </Dialog>
            </div>
          ) : (
            <div key="second">
              <h1>Another page</h1>
            </div>
          )}
        </main>
      );
    }
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await screen.findByRole('dialog', { name: 'Result' });
    await user.click(screen.getByRole('button', { name: 'Go to another page' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await screen.findByRole('heading', { name: 'Another page' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.getElementById('main-content')).not.toHaveFocus();
  });

  // @spec UI-DS-A11Y-013
  it('places the Close button in the title row in DOM order, before the body and the footer, never positioned out of flow', async () => {
    render(
      <Dialog defaultOpen title="Edit note" footer={<Button>Save note</Button>}>
        <Button>Body action</Button>
      </Dialog>,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Edit note' });
    const stops = [...dialog.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim());
    expect(stops).toEqual(['Close', 'Body action', 'Save note']);
    const close = screen.getByRole('button', { name: 'Close' });
    // The title and the Close button share one row.
    const title = screen.getByRole('heading', { name: 'Edit note' });
    const row = close.parentElement;
    expect(row).toContainElement(title);
    for (let el = close; el && el !== dialog; el = el.parentElement) {
      expect(String(el.className)).not.toMatch(/(^|\s)(absolute|fixed)(\s|$)/);
    }
  });
});

describe('ConfirmDialog', () => {
  // @spec UI-DS-OVERLAY-001
  it('traps focus inside the open confirm dialog', async () => {
    const user = userEvent.setup();
    renderConfirm();
    await user.click(screen.getByRole('button', { name: 'Delete this draft' }));
    const title = await screen.findByText('Delete draft EV-9001?');
    const dialog = title.closest('[role="dialog"], [role="alertdialog"]');
    expect(dialog).not.toBeNull();
    for (let i = 0; i < 5; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement);
    }
  }, 20000);

  // @spec UI-DS-OVERLAY-002, UI-DS-OVERLAY-003
  it('closes on Escape without confirming and returns focus to its trigger', async () => {
    const user = userEvent.setup();
    const onConfirm = renderConfirm();
    const trigger = screen.getByRole('button', { name: 'Delete this draft' });
    await user.click(trigger);
    await screen.findByText('Delete draft EV-9001?');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Delete draft EV-9001?')).not.toBeInTheDocument());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
  });

  // @spec UI-DS-OVERLAY-005
  it('names the effect in its confirm button and never labels it "OK"', async () => {
    const user = userEvent.setup();
    const onConfirm = renderConfirm();
    await user.click(screen.getByRole('button', { name: 'Delete this draft' }));
    const confirm = await screen.findByRole('button', { name: 'Delete draft' });
    expect(screen.queryByRole('button', { name: /^ok$/i })).not.toBeInTheDocument();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-OVERLAY-005
  it('refuses a confirm label of "OK", "Okay" or none: it throws naming confirmLabel and renders no OK button', () => {
    for (const confirmLabel of ['OK', 'ok', ' Okay ', 'okay', '', '   ', undefined]) {
      const error = captureRenderError(
        <ConfirmDialog defaultOpen title="Delete draft EV-9002?" confirmLabel={confirmLabel} onConfirm={() => true} />,
      );
      expect(error, JSON.stringify(confirmLabel)).toBeInstanceOf(Error);
      expect(error.message, JSON.stringify(confirmLabel)).toMatch(/confirmLabel/);
      expect(screen.queryByRole('button', { name: /^\s*ok(ay)?\s*$/i })).not.toBeInTheDocument();
      document.body.innerHTML = '';
    }
  });
});
