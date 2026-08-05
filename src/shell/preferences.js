// Shell preferences remembered per browser: the sidebar choice and the
// keyboard-shortcuts switch. Storage goes through src/ui/storage.js, which
// wraps every access in try/catch, so the choice still works for the session
// when storage is unavailable.
import { useCallback, useEffect, useRef, useState } from 'react';
import { readStored, writeStored } from '../ui/storage.js';

/** @spec UI-NAV-STORE-002, UI-NAV-STORE-003 */
export const SIDEBAR_KEY = 'groundline:sidebar';
/** @spec UI-NAV-STORE-002, UI-NAV-STORE-003 */
export const SHORTCUTS_KEY = 'groundline:shortcuts';

// Every mounted hook for a key hears a change made through any other one, so a
// switch in the user menu reaches NextInMyWork and My Work at once
// (UI-SCORE-NEXT-008, UI-WORK-NEXT-014).
const listeners = new Map();

function broadcast(key, value) {
  for (const listener of listeners.get(key) ?? []) listener(value);
}

function useStoredBoolean(key, trueValue, falseValue, defaultValue) {
  const [value, setValue] = useState(() => {
    const stored = readStored(key);
    if (stored === trueValue) return true;
    if (stored === falseValue) return false;
    return defaultValue;
  });
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    const listener = (next) => {
      latest.current = next;
      setValue(next);
    };
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(listener);
    return () => listeners.get(key).delete(listener);
  }, [key]);
  const update = useCallback(
    (next) => {
      const resolved = typeof next === 'function' ? Boolean(next(latest.current)) : Boolean(next);
      latest.current = resolved;
      writeStored(key, resolved ? trueValue : falseValue);
      broadcast(key, resolved);
    },
    [key, trueValue, falseValue],
  );
  return [value, update];
}

/**
 * `[collapsed, setCollapsed]`: the sidebar starts expanded unless this browser
 * stored "collapsed", and only the user's choice changes it.
 * @spec UI-NAV-SHELL-011, UI-NAV-SHELL-012, UI-NAV-SHELL-013, UI-NAV-SHELL-023, UI-NAV-STORE-001, UI-NAV-STORE-003
 */
export function useSidebarCollapsed() {
  return useStoredBoolean(SIDEBAR_KEY, 'collapsed', 'expanded', false);
}

/**
 * `[enabled, setEnabled]`: keyboard shortcuts start on unless this browser
 * stored "off".
 * @spec UI-DS-A11Y-010, UI-DS-A11Y-011, UI-NAV-STORE-001, UI-NAV-STORE-003
 */
export function useShortcutsEnabled() {
  return useStoredBoolean(SHORTCUTS_KEY, 'on', 'off', true);
}
