// Toast: polite status toasts for success and info, assertive alerts for failures.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider, useToast } from '@/ui/Toast.jsx';

function Harness({ variant, title }) {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ variant, title })}>
      Notify
    </button>
  );
}

function renderHarness(variant, title) {
  return render(
    <ToastProvider>
      <Harness variant={variant} title={title} />
    </ToastProvider>,
  );
}

async function fire(user) {
  await user.click(screen.getByRole('button', { name: 'Notify' }));
}

function regionHolding(role, text) {
  return screen.queryAllByRole(role).find((el) => el.textContent.includes(text)) || null;
}

describe('Toast', () => {
  // @spec UI-DS-FEED-001, UI-DS-A11Y-021
  it('shows a success toast in a role="status" region, not as an alert', async () => {
    const user = userEvent.setup();
    renderHarness('success', 'Evaluation EV-9001 submitted');
    await fire(user);
    await screen.findByText('Evaluation EV-9001 submitted');
    expect(regionHolding('status', 'Evaluation EV-9001 submitted')).not.toBeNull();
    expect(regionHolding('alert', 'Evaluation EV-9001 submitted')).toBeNull();
  });

  // @spec UI-DS-FEED-001, UI-DS-A11Y-021
  it('shows an info toast in a role="status" region, not as an alert', async () => {
    const user = userEvent.setup();
    renderHarness('info', 'Copied request ID');
    await fire(user);
    await screen.findByText('Copied request ID');
    expect(regionHolding('status', 'Copied request ID')).not.toBeNull();
    expect(regionHolding('alert', 'Copied request ID')).toBeNull();
  });

  // @spec UI-DS-FEED-002
  it('shows a failure toast in a role="alert" region, not as a status', async () => {
    const user = userEvent.setup();
    renderHarness('error', 'Could not submit EV-9001');
    await fire(user);
    await screen.findByText('Could not submit EV-9001');
    expect(regionHolding('alert', 'Could not submit EV-9001')).not.toBeNull();
    expect(regionHolding('status', 'Could not submit EV-9001')).toBeNull();
  });
});
