// Raised layers (elevation e2 and e3) paint --surface-raised, the lighter
// surface that expresses elevation in the dark theme, and modal overlays sit
// on the --scrim token. Test data only.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Popover, PopoverTrigger, PopoverContent } from '@/ui/Popover.jsx';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/ui/DropdownMenu.jsx';
import { Field } from '@/ui/Field.jsx';
import { Select } from '@/ui/Select.jsx';
import { Combobox } from '@/ui/Combobox.jsx';
import { ToastProvider, useToast } from '@/ui/Toast.jsx';
import { Dialog, ConfirmDialog } from '@/ui/Dialog.jsx';
import { Sheet } from '@/ui/Sheet.jsx';
import { Button } from '@/ui/Button.jsx';

const OPTIONS = [
  { value: 'cn-1', label: 'Test Navigator One' },
  { value: 'cn-2', label: 'Test Navigator Two' },
];

const classesOf = (el) => String(el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

/** The nearest ancestor (or self) that paints a background token. */
function paintedLayer(el) {
  let node = el;
  while (node && node.nodeType === 1) {
    if (classesOf(node).some((c) => /^bg-(surface|surface-raised|bg)$/.test(c))) return node;
    node = node.parentElement;
  }
  return null;
}

function expectRaised(el, what) {
  const layer = paintedLayer(el);
  expect(layer, `${what}: a painted layer`).not.toBeNull();
  expect(classesOf(layer), `${what}: paints --surface-raised`).toContain('bg-surface-raised');
}

function ToastButton() {
  const { toast } = useToast();
  return (
    <Button variant="secondary" onClick={() => toast({ variant: 'success', title: 'Test note saved' })}>
      Save test note
    </Button>
  );
}

describe('raised layers paint --surface-raised', () => {
  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-033
  it('Popover and DropdownMenu content', () => {
    render(
      <>
        <Popover open>
          <PopoverTrigger asChild>
            <Button variant="secondary">Filters</Button>
          </PopoverTrigger>
          <PopoverContent>Popover body text</PopoverContent>
        </Popover>
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary">Row actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Open test record</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );
    expectRaised(screen.getByText('Popover body text'), 'Popover');
    expectRaised(screen.getByRole('menu'), 'DropdownMenu');
  });

  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-033
  it('Select and Combobox lists', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Field label="Program">
          <Select options={OPTIONS} placeholder="Choose a program" />
        </Field>
        <Field label="Care Navigator">
          <Combobox options={OPTIONS} placeholder="Choose a Care Navigator" />
        </Field>
      </>,
    );
    await user.click(screen.getByRole('combobox', { name: 'Program' }));
    const listbox = await screen.findByRole('listbox');
    expectRaised(listbox, 'Select');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());

    await user.click(screen.getByRole('combobox', { name: 'Care Navigator' }));
    const option = await screen.findByRole('option', { name: 'Test Navigator One' });
    expectRaised(option, 'Combobox list');
  });

  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-033
  it('Toast', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastButton />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Save test note' }));
    expectRaised(await screen.findByText('Test note saved'), 'Toast');
  });

  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-048
  it('Dialog panel over the --scrim token', () => {
    render(
      <Dialog defaultOpen title="Edit test note">
        <p>Dialog body text</p>
      </Dialog>,
    );
    expectRaised(screen.getByText('Dialog body text'), 'Dialog');
    expect(document.querySelector('[class~="bg-scrim"]'), 'Dialog scrim').not.toBeNull();
  });

  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-048
  it('ConfirmDialog panel over the --scrim token', () => {
    render(<ConfirmDialog defaultOpen title="Delete test draft" confirmLabel="Delete draft" onConfirm={() => {}} />);
    expectRaised(screen.getByRole('alertdialog'), 'ConfirmDialog');
    expect(document.querySelector('[class~="bg-scrim"]'), 'ConfirmDialog scrim').not.toBeNull();
  });

  // @spec UI-DS-TOKEN-047, UI-DS-TOKEN-048
  it('Sheet panel over the --scrim token', () => {
    render(
      <Sheet defaultOpen title="Edit test program">
        <p>Sheet body text</p>
      </Sheet>,
    );
    expectRaised(screen.getByText('Sheet body text'), 'Sheet');
    expect(document.querySelector('[class~="bg-scrim"]'), 'Sheet scrim').not.toBeNull();
  });
});
