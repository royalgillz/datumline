// Reload data reaches the screens that read outside DATA's cache
// (shell-and-navigation design, Live updates: "each screen that reads outside
// the cache ... reads again on it through useReloadData(read)"; data-platform
// design, `onLiveEvent` and the `reload` event).
//
// The hook is exercised directly on a fake boot; the screens are held to the
// rule by reading their source, because each one's own read is already
// covered by its page tests.
//
// Vitest project 'ui' (jsdom). Test data only.
import { act, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { useReloadData } from '@/shell/useReloadData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function fakeBoot() {
  const listeners = new Set();
  const snapshot = Object.freeze({ state: 'ready' });
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (type, payload) => listeners.forEach((l) => l(type, payload)),
    count: () => listeners.size,
  };
}

describe('useReloadData', () => {
  // @spec UI-NAV-LIVE-005
  it('calls the read on the reload event only, and unsubscribes on unmount', () => {
    const boot = fakeBoot();
    const read = vi.fn();
    function Probe() {
      useReloadData(read);
      return null;
    }
    const view = render(
      <SessionProvider value={{ boot }}>
        <Probe />
      </SessionProvider>,
    );
    act(() => boot.emit('change', { changes: [] }));
    act(() => boot.emit('resync', {}));
    expect(read).not.toHaveBeenCalled();
    act(() => boot.emit('reload', {}));
    expect(read).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(boot.count()).toBe(0);
  });

  // @spec UI-NAV-LIVE-005
  it('is used by every screen that reads outside the cache', () => {
    const readers = [
      'src/insights/ReportsPage.jsx',
      'src/insights/ReportPage.jsx',
      'src/insights/DrillPage.jsx',
      'src/governance/GovernanceInbox.jsx',
      'src/governance/SlaSettingsPage.jsx',
      'src/admin/AuditHistoryPage.jsx',
      'src/insights/CareNavigatorDirectoryPage.jsx',
      'src/insights/CareNavigatorProfilePage.jsx',
    ];
    for (const file of readers) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source, file).toMatch(/useReloadData\(/);
    }
  });
});
