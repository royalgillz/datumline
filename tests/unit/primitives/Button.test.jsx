// Button and IconButton: native button, variants, sizes, default type,
// required aria-label, loading state, and unavailable-with-a-reason state.
//
// Contract assumed by these tests (UI-DS Primitives table):
//   <Button variant="primary|secondary|ghost|danger|link" size={32|36|40}
//           loading disabledReason="..." type="...">
//   <IconButton aria-label="..." size={32|36|40} loading disabledReason="...">
//   The loading spinner is the Spinner primitive, whose root carries
//   data-slot="spinner".
import '../helpers/primitives-part1.jsx';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, IconButton } from '@/ui/Button';
import { TooltipProvider } from '@/ui/Tooltip';
import { captureRenderError } from '../helpers/primitives-part1.jsx';

const VARIANTS = ['primary', 'secondary', 'ghost', 'danger', 'link'];
const SIZES = [32, 36, 40];
const REASON = 'Sign-out is not available in the shell preview';

function Icon() {
  return <svg aria-hidden="true" data-testid="icon" />;
}

function classTokens(el) {
  return el.className.split(/\s+/).filter(Boolean);
}

describe('Button', () => {
  // @spec UI-DS-PRIM-004
  it('renders a native button element with its label as the accessible name', () => {
    render(<Button>Save draft</Button>);
    const button = screen.getByRole('button', { name: 'Save draft' });
    expect(button).toBeInstanceOf(HTMLButtonElement);
  });

  // @spec UI-DS-PRIM-004
  it('offers the variants primary, secondary, ghost, danger and link, each styled differently', () => {
    render(
      <div>
        {VARIANTS.map((variant) => (
          <Button key={variant} variant={variant}>
            {`Variant ${variant}`}
          </Button>
        ))}
      </div>,
    );
    const classNames = VARIANTS.map((variant) => {
      const button = screen.getByRole('button', { name: `Variant ${variant}` });
      expect(button.tagName).toBe('BUTTON');
      expect(button.className.trim()).not.toBe('');
      return button.className;
    });
    expect(new Set(classNames).size).toBe(VARIANTS.length);
  });

  // @spec UI-DS-PRIM-005
  it('offers the sizes 32, 36 and 40, each styled differently', () => {
    render(
      <div>
        {SIZES.map((size) => (
          <Button key={size} size={size}>
            {`Size ${size}`}
          </Button>
        ))}
      </div>,
    );
    const classNames = SIZES.map((size) => screen.getByRole('button', { name: `Size ${size}` }).className);
    expect(new Set(classNames).size).toBe(SIZES.length);
  });

  // @spec UI-DS-PRIM-006
  it('renders type="button" by default and keeps a type the caller sets', () => {
    render(
      <div>
        <Button>Default type</Button>
        <Button type="submit">Submit type</Button>
        <Button type="reset">Reset type</Button>
      </div>,
    );
    expect(screen.getByRole('button', { name: 'Default type' })).toHaveAttribute('type', 'button');
    expect(screen.getByRole('button', { name: 'Submit type' })).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('button', { name: 'Reset type' })).toHaveAttribute('type', 'reset');
  });

  // @spec UI-DS-PRIM-006
  it('does not submit its enclosing form unless the caller sets type="submit"', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button>Add row</Button>
        <Button type="submit">Send</Button>
      </form>,
    );
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-PRIM-008
  it('shows a spinner and sets aria-busy while loading', () => {
    const { rerender } = render(<Button>Submit coaching</Button>);
    const button = screen.getByRole('button', { name: /Submit coaching/ });
    expect(button).not.toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('[data-slot="spinner"]')).toBeNull();

    rerender(<Button loading>Submit coaching</Button>);
    const busy = screen.getByRole('button', { name: /Submit coaching/ });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy.querySelector('[data-slot="spinner"]')).not.toBeNull();
  });

  // @spec UI-DS-PRIM-019
  it('keeps a --border-control outline on a disabled or unavailable primary or danger button, so it still reads as a button', () => {
    render(
      <TooltipProvider>
        <Button disabled>Submit for QA Lead review</Button>
        <Button variant="danger" disabled>
          Delete draft
        </Button>
        <Button disabledReason={REASON}>Restore</Button>
      </TooltipProvider>,
    );
    // jsdom applies no Tailwind: the outline is read from the state-scoped classes that draw it.
    for (const [name, state] of [
      ['Submit for QA Lead review', 'disabled'],
      ['Delete draft', 'disabled'],
      ['Restore', 'aria-disabled'],
    ]) {
      const classes = [...screen.getByRole('button', { name }).classList];
      expect(classes, name).toEqual(expect.arrayContaining([`${state}:border`, `${state}:border-control`]));
    }
  });

  // @spec UI-DS-PRIM-009
  it('stays focusable with aria-disabled, not the native disabled attribute, when unavailable with a reason', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <Button disabledReason={REASON} onClick={onClick}>
          Sign out
        </Button>
      </TooltipProvider>,
    );
    const button = screen.getByRole('button', { name: 'Sign out' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    expect(button.disabled).toBe(false);

    await user.tab();
    expect(button).toHaveFocus();

    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  // @spec UI-DS-PRIM-009
  it('exposes the unavailable reason through aria-describedby before any interaction', () => {
    render(
      <TooltipProvider>
        <Button disabledReason={REASON}>Sign out</Button>
      </TooltipProvider>,
    );
    const button = screen.getByRole('button', { name: 'Sign out' });
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const texts = describedBy
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .filter(Boolean)
      .map((el) => el.textContent);
    expect(texts.join(' ')).toContain(REASON);
    expect(button).toHaveAccessibleDescription(new RegExp(REASON));
  });

  // @spec UI-DS-PRIM-009
  it('shows the unavailable reason in a tooltip on keyboard focus', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <Button disabledReason={REASON}>Sign out</Button>
      </TooltipProvider>,
    );
    await user.tab();
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(REASON);
  });

  // @spec UI-DS-PRIM-009
  it('shows the unavailable reason in a tooltip on hover', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <Button disabledReason={REASON}>Sign out</Button>
      </TooltipProvider>,
    );
    await user.hover(screen.getByRole('button', { name: 'Sign out' }));
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(REASON);
  });

  // @spec UI-DS-PRIM-002
  it('lets a caller class override a conflicting default class through cn()', () => {
    render(<Button className="px-7">Wide</Button>);
    const tokens = classTokens(screen.getByRole('button', { name: 'Wide' }));
    expect(tokens).toContain('px-7');
    expect(tokens.filter((t) => /^px-/.test(t))).toEqual(['px-7']);
  });
});

describe('IconButton', () => {
  // @spec UI-DS-PRIM-004
  it('renders a native button element', () => {
    render(
      <IconButton aria-label="Open menu">
        <Icon />
      </IconButton>,
    );
    const button = screen.getByRole('button', { name: 'Open menu' });
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button).toContainElement(screen.getByTestId('icon'));
  });

  // @spec UI-DS-PRIM-005
  it('offers the sizes 32, 36 and 40, each styled differently', () => {
    render(
      <div>
        {SIZES.map((size) => (
          <IconButton key={size} size={size} aria-label={`Icon size ${size}`}>
            <Icon />
          </IconButton>
        ))}
      </div>,
    );
    const classNames = SIZES.map(
      (size) => screen.getByRole('button', { name: `Icon size ${size}` }).className,
    );
    expect(new Set(classNames).size).toBe(SIZES.length);
  });

  // @spec UI-DS-PRIM-006
  it('renders type="button" by default and keeps a type the caller sets', () => {
    render(
      <div>
        <IconButton aria-label="Default icon">
          <Icon />
        </IconButton>
        <IconButton aria-label="Submit icon" type="submit">
          <Icon />
        </IconButton>
      </div>,
    );
    expect(screen.getByRole('button', { name: 'Default icon' })).toHaveAttribute('type', 'button');
    expect(screen.getByRole('button', { name: 'Submit icon' })).toHaveAttribute('type', 'submit');
  });

  // @spec UI-DS-PRIM-007
  it('refuses to render without an aria-label', () => {
    const error = captureRenderError(
      <IconButton>
        <Icon />
      </IconButton>,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error.message)).toMatch(/aria-label/);
  });

  // @spec UI-DS-PRIM-007
  it('uses the aria-label as its accessible name', () => {
    render(
      <IconButton aria-label="Notifications, 3 unread">
        <Icon />
      </IconButton>,
    );
    expect(screen.getByRole('button', { name: 'Notifications, 3 unread' })).toBeInTheDocument();
  });

  // @spec UI-DS-PRIM-008
  it('shows a spinner and sets aria-busy while loading', () => {
    render(
      <IconButton aria-label="Refresh" loading>
        <Icon />
      </IconButton>,
    );
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();
  });

  // @spec UI-DS-PRIM-009
  it('stays focusable and describes its unavailable reason', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <IconButton aria-label="Delete draft" disabledReason="Only the author can delete a draft" onClick={onClick}>
          <Icon />
        </IconButton>
      </TooltipProvider>,
    );
    const button = screen.getByRole('button', { name: 'Delete draft' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    expect(button).toHaveAccessibleDescription(/Only the author can delete a draft/);
    await user.tab();
    expect(button).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Only the author can delete a draft');
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
