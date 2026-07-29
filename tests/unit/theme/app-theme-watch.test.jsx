// The App starts following the operating-system colour scheme once (theme
// watch), stops on unmount, and pins the theme while a development route
// that sets it from its `theme` parameter is shown. Test data only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

const stop = vi.fn();
const watchSystemTheme = vi.fn(() => stop);

vi.mock('@/ui/theme.js', async (importOriginal) => ({ ...(await importOriginal()), watchSystemTheme }));
// The development pages themselves are not under test here.
vi.mock('@/app/devRoutes.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadDevRoute: () => Promise.resolve({ default: () => null }),
}));

const { App } = await import('@/app/App.jsx');

async function goTo(hash) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(() => {
  watchSystemTheme.mockClear();
  stop.mockClear();
});

afterEach(async () => {
  await goTo('');
});

describe('App colour-scheme watch', () => {
  // @spec UI-DS-THEME-015
  it('starts watchSystemTheme once for the page and stops it on unmount', async () => {
    await goTo('#/my-work');
    const { unmount } = render(<App />);
    expect(watchSystemTheme).toHaveBeenCalledTimes(1);
    expect(typeof watchSystemTheme.mock.calls[0][0]?.isThemePinned).toBe('function');
    unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-THEME-020
  it('pins the theme on #/dev/gallery and #/dev/shell only, following hash changes', async () => {
    await goTo('#/my-work');
    render(<App />);
    const { isThemePinned } = watchSystemTheme.mock.calls[0][0];
    expect(isThemePinned()).toBe(false);
    await goTo('#/dev/gallery?theme=dark');
    await waitFor(() => expect(isThemePinned()).toBe(true));
    await goTo('#/dev/shell');
    await waitFor(() => expect(isThemePinned()).toBe(true));
    await goTo('#/evaluations');
    await waitFor(() => expect(isThemePinned()).toBe(false));
    expect(watchSystemTheme).toHaveBeenCalledTimes(1);
  });
});
