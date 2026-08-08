// Toast timing under a pointer and focus (design-system design, Toast; Decisions
// "Toast pause under a resting pointer"): a success or info toast leaves 5
// seconds after it appears, paused only while it holds focus or while a pointer
// that moved after it appeared is over it. Vitest project 'ui' (jsdom), fake
// timers. Test data only.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider, useToast } from '@/ui/Toast.jsx';

const TITLE = 'EV-9001 coaching submitted';

function Harness() {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ variant: 'success', title: TITLE })}>
      Notify
    </button>
  );
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function show() {
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Notify' }));
  return screen.getByText(TITLE).closest('[class*="pointer-events-auto"]');
}

const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const shown = () => screen.queryByText(TITLE) !== null;

describe('Toast pause', () => {
  // @spec UI-DS-FEED-017
  it('leaves after 5 seconds under a pointer that only entered without moving (a toast appearing under a resting pointer)', async () => {
    const item = show();
    fireEvent.mouseEnter(item);
    fireEvent.pointerEnter(item);
    fireEvent.mouseOver(item);
    await wait(5000);
    expect(shown()).toBe(false);
  });

  // @spec UI-DS-FEED-017
  it('pauses while a pointer that moved over it stays, and leaves 5 seconds after the pointer leaves', async () => {
    const item = show();
    fireEvent.pointerMove(item);
    await wait(8000);
    expect(shown()).toBe(true);
    fireEvent.pointerLeave(item);
    await wait(4900);
    expect(shown()).toBe(true);
    await wait(100);
    expect(shown()).toBe(false);
  });

  // @spec UI-DS-FEED-017
  it('pauses while it holds focus, also after a moved pointer leaves, and leaves 5 seconds after the blur', async () => {
    const item = show();
    const dismiss = screen.getByRole('button', { name: 'Dismiss notification' });
    fireEvent.pointerMove(item);
    fireEvent.focus(dismiss);
    fireEvent.pointerLeave(item);
    await wait(8000);
    expect(shown()).toBe(true);
    fireEvent.blur(dismiss, { relatedTarget: document.body });
    await wait(5000);
    expect(shown()).toBe(false);
  });
});
