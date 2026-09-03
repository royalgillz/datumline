// The inactivity warning (identity-access design, Inactivity Timeout): the
// activity ping at most once a minute, the dialog 2 minutes before the idle
// deadline with a countdown, "Stay signed in" and "Sign out", the unsaved
// forms with their own save action and no automatic save, and the session
// check at the deadline. The boot is a stub; the 401 idle_expired path itself
// is covered in tests/unit/data/reauth.test.js.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InactivityDialog } from '../../../src/shell/InactivityDialog.jsx';

const DEADLINE_MS = Date.parse('2026-10-08T16:15:00.000Z');
const IDLE = Object.freeze({ timeoutMinutes: 15, expiresAtIso: '2026-10-08T16:15:00.000Z' });

function stubBoot() {
  return { recordActivity: vi.fn(() => Promise.resolve()), get: vi.fn(() => Promise.resolve()) };
}

function setup({ msLeft, registry = null } = {}) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  let nowMs = DEADLINE_MS - msLeft;
  const now = () => nowMs;
  const boot = stubBoot();
  const onSignOut = vi.fn();
  const view = render(<InactivityDialog boot={boot} idle={IDLE} registry={registry} onSignOut={onSignOut} now={now} />);
  const advance = (ms) =>
    act(() => {
      nowMs += ms;
      vi.advanceTimersByTime(ms);
    });
  return { boot, onSignOut, view, advance };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the inactivity timeout in the browser', () => {
  // @spec IAM-IDLE-008
  it('sends the activity ping on typing or clicking, at most once a minute', () => {
    const { boot, advance } = setup({ msLeft: 10 * 60_000 });

    fireEvent.keyDown(document.body, { key: 'a' });
    fireEvent.pointerDown(document.body);
    expect(boot.recordActivity).toHaveBeenCalledTimes(1);

    advance(59_000);
    fireEvent.keyDown(document.body, { key: 'b' });
    expect(boot.recordActivity).toHaveBeenCalledTimes(1);

    advance(1_000);
    fireEvent.pointerDown(document.body);
    expect(boot.recordActivity).toHaveBeenCalledTimes(2);
  });

  // @spec IAM-IDLE-009
  it('shows no dialog before the last 2 minutes, then the warning with a countdown', () => {
    const { advance } = setup({ msLeft: 2 * 60_000 + 5_000 });
    expect(screen.queryByRole('dialog')).toBeNull();

    advance(5_000);
    const dialog = screen.getByRole('dialog', { name: 'Are you still there?' });
    expect(dialog).toHaveTextContent('you will be signed out in 2:00 because of inactivity');
    expect(screen.getByRole('button', { name: 'Stay signed in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();

    advance(15_000);
    expect(screen.getByRole('dialog')).toHaveTextContent('signed out in 1:45');
  });

  // @spec IAM-IDLE-010
  it('"Stay signed in" sends the activity ping', () => {
    const { boot } = setup({ msLeft: 60_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(boot.recordActivity).toHaveBeenCalledTimes(1);
  });

  // @spec IAM-IDLE-015
  it('"Sign out" runs the sign-out sequence and sends no activity', () => {
    const { boot, onSignOut } = setup({ msLeft: 60_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(boot.recordActivity).not.toHaveBeenCalled();
  });

  // @spec IAM-IDLE-011, IAM-IDLE-012
  it('names the unsaved forms with their own save action, and saves nothing by itself', async () => {
    const save = vi.fn(() => Promise.resolve());
    const registry = { dirtySaves: () => [{ id: 'scoring', label: 'Evaluation draft', save }] };
    const { boot, advance } = setup({ msLeft: 60_000, registry });

    expect(screen.getByRole('dialog')).toHaveTextContent('You have unsaved changes in Evaluation draft');
    advance(70_000);
    expect(save).not.toHaveBeenCalled();

    // Past the deadline nothing is saved either: the server's answer decides.
    expect(boot.get).toHaveBeenCalledWith('/api/auth/me');
    expect(save).not.toHaveBeenCalled();
  });

  // @spec IAM-IDLE-011
  it("the form's save action saves it and counts as activity", async () => {
    const save = vi.fn(() => Promise.resolve());
    const registry = { dirtySaves: () => [{ id: 'scoring', label: 'Evaluation draft', save }] };
    const { boot } = setup({ msLeft: 60_000, registry });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Evaluation draft' }));
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(boot.recordActivity).toHaveBeenCalledTimes(1);
  });

  // @spec IAM-IDLE-013
  it('checks the session once at the deadline', () => {
    const { boot, advance } = setup({ msLeft: 3_000 });
    expect(boot.get).not.toHaveBeenCalled();
    advance(3_000);
    advance(5_000);
    expect(boot.get).toHaveBeenCalledTimes(1);
    expect(boot.get).toHaveBeenCalledWith('/api/auth/me');
  });
});
