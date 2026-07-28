// Shell preferences in browser storage (UI-NAV Browser storage, App Shell):
// the sidebar choice and the keyboard-shortcuts switch, per browser.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { SHORTCUTS_KEY, SIDEBAR_KEY, useShortcutsEnabled, useSidebarCollapsed } from '@/shell/preferences.js';

let restoreStorage = null;

function makeLocalStorageThrow() {
  const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const fail = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get: () => ({ getItem: fail, setItem: fail, removeItem: fail, clear: fail, key: fail }),
  });
  restoreStorage = () => {
    if (own) Object.defineProperty(window, 'localStorage', own);
    else delete window.localStorage;
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  if (restoreStorage) {
    restoreStorage();
    restoreStorage = null;
  }
});

describe('keys', () => {
  // @spec UI-NAV-STORE-003, UI-NAV-STORE-002
  it('stores the sidebar under groundline:sidebar and the shortcuts switch under groundline:shortcuts', () => {
    expect(SIDEBAR_KEY).toBe('groundline:sidebar');
    expect(SHORTCUTS_KEY).toBe('groundline:shortcuts');
  });
});

describe('useSidebarCollapsed', () => {
  // @spec UI-NAV-SHELL-013
  it('starts expanded when nothing is stored', () => {
    const { result } = renderHook(() => useSidebarCollapsed());
    expect(result.current[0]).toBe(false);
  });

  // @spec UI-NAV-SHELL-012, UI-NAV-STORE-003
  it('stores "collapsed" and "expanded" as the user changes the choice', () => {
    const { result } = renderHook(() => useSidebarCollapsed());
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(window.localStorage.getItem('groundline:sidebar')).toBe('collapsed');
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(window.localStorage.getItem('groundline:sidebar')).toBe('expanded');
  });

  // @spec UI-NAV-SHELL-012
  it('restores the stored choice on the next load', () => {
    window.localStorage.setItem('groundline:sidebar', 'collapsed');
    const first = renderHook(() => useSidebarCollapsed());
    expect(first.result.current[0]).toBe(true);
    first.unmount();

    window.localStorage.setItem('groundline:sidebar', 'expanded');
    const second = renderHook(() => useSidebarCollapsed());
    expect(second.result.current[0]).toBe(false);
  });

  // @spec UI-NAV-STORE-003
  it('treats a value other than "collapsed" or "expanded" as expanded', () => {
    window.localStorage.setItem('groundline:sidebar', 'true');
    const { result } = renderHook(() => useSidebarCollapsed());
    expect(result.current[0]).toBe(false);
  });

  // @spec UI-NAV-STORE-001
  it('works for the session without throwing when storage is unavailable', () => {
    makeLocalStorageThrow();
    const { result } = renderHook(() => useSidebarCollapsed());
    expect(result.current[0]).toBe(false);
    expect(() => act(() => result.current[1](true))).not.toThrow();
    expect(result.current[0]).toBe(true);
  });
});

describe('useShortcutsEnabled', () => {
  // @spec UI-NAV-STORE-003
  it('starts on when nothing is stored, so the switch only turns shortcuts off', () => {
    const { result } = renderHook(() => useShortcutsEnabled());
    expect(result.current[0]).toBe(true);
  });

  // @spec UI-NAV-STORE-003
  it('stores "off" and "on" as the user changes the switch', () => {
    const { result } = renderHook(() => useShortcutsEnabled());
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(window.localStorage.getItem('groundline:shortcuts')).toBe('off');
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(window.localStorage.getItem('groundline:shortcuts')).toBe('on');
  });

  // @spec UI-NAV-STORE-003
  it('restores a stored "off" on the next load', () => {
    window.localStorage.setItem('groundline:shortcuts', 'off');
    const { result } = renderHook(() => useShortcutsEnabled());
    expect(result.current[0]).toBe(false);
  });

  // @spec UI-NAV-STORE-001
  it('works for the session without throwing when storage is unavailable', () => {
    makeLocalStorageThrow();
    const { result } = renderHook(() => useShortcutsEnabled());
    expect(result.current[0]).toBe(true);
    expect(() => act(() => result.current[1](false))).not.toThrow();
    expect(result.current[0]).toBe(false);
  });
});
