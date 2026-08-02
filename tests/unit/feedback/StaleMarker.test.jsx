// StaleMarker (sub-slice 3b, area B1): "Not up to date since {time}" with a
// Retry action, for a list whose background refresh failed while its earlier
// content stays visible, dated from that list's own per-query load status.
//
// Staged under tests/_pending/unit/feedback/; the 3b pre-flight moves it
// unchanged to tests/unit/feedback/, so the relative imports below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Components:
// the StaleMarker row, "The time is lastLoadedAtIso from that list's own load
// status ... DATA's global loadStatus and liveStatus serve the shell only";
// Skeleton and Spinner "never shown in place of an error"; Formatting:
// formatDateTime; the display timezone rule, under which an instant that
// belongs to no program shows in settings.organization.timezone) and
// docs/intent/data-platform/data-platform-design.md (Status data:
// queryStatus(queryKey)).
//
// Component contract under test (plan notes for area B1):
//   <StaleMarker status timeZone onRetry /> from src/ui/StaleMarker.jsx,
//   re-exported by src/ui/index.js. `status` is a query's load status
//   { state, lastLoadedAtIso, lastFailure }; `timeZone` is the display zone
//   the list owner passes; `onRetry` runs on Retry. It renders only for a
//   failed status that has an earlier load (failed with lastLoadedAtIso set):
//   a first load that failed shows the error EmptyState instead, owned by the
//   view.
//
// Vitest project 'ui' (jsdom). Test data only.

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '@/data/api.js';
import { createCache } from '@/data/cache.js';
import { createStatusStore } from '@/data/status.js';
import { formatDateTime } from '@/ui/format.js';
import * as ui from '@/ui/index.js';
import { StaleMarker } from '@/ui/StaleMarker.jsx';
import {
  advance,
  createFakeApi,
  flush,
  reply,
  replyError,
  START_ISO,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const TIME_ZONE = 'America/New_York';
const LOADED_ISO = '2026-10-08T14:05:00.000Z';
const GLOBAL_LOADED_ISO = '2026-10-08T15:00:00.000Z';
const LIST_KEY = '/api/evaluations?status=draft';

function failedStatus(lastLoadedAtIso = LOADED_ISO) {
  return {
    state: 'failed',
    lastLoadedAtIso,
    lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: 'Groundline hit an unexpected error. Try again.', requestId: 'req-refresh-0500', atIso: '2026-10-08T14:10:00.000Z' },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('StaleMarker', () => {
  // @spec UI-DS-FEED-013
  it('reads "Not up to date since {time}" with lastLoadedAtIso formatted by formatDateTime, and offers Retry', () => {
    const onRetry = vi.fn();
    render(<StaleMarker status={failedStatus()} timeZone={TIME_ZONE} onRetry={onRetry} />);

    const expected = `Not up to date since ${formatDateTime(LOADED_ISO, { timeZone: TIME_ZONE })}`;
    expect(expected).toContain('EDT');
    const text = document.body.textContent.replace(/\s+/g, ' ').trim();
    expect(text).toContain(expected);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-FEED-013
  it("dates the marker from the list's own query status after its background refresh fails, never from the workspace loadStatus", async () => {
    useBootClock();
    const fake = createFakeApi().on('GET', '/api/evaluations', reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }));
    const status = createStatusStore();
    status.setLoadStatus({ state: 'loaded', lastLoadedAtIso: GLOBAL_LOADED_ISO, lastFailure: null });
    const cache = createCache({ api: createApiClient({ fetch: fake.fetch }), status });

    track(cache.fetchQuery(LIST_KEY));
    await flush();
    await advance(7 * 60_000);
    fake.on('GET', '/api/evaluations', replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.'));
    track(cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
    await flush();

    await act(async () => {
      render(<StaleMarker status={cache.queryStatus(LIST_KEY)} timeZone={TIME_ZONE} onRetry={() => {}} />);
    });
    const text = document.body.textContent.replace(/\s+/g, ' ').trim();
    expect(text).toContain(`Not up to date since ${formatDateTime(START_ISO, { timeZone: TIME_ZONE })}`);
    expect(text).not.toContain(formatDateTime(GLOBAL_LOADED_ISO, { timeZone: TIME_ZONE }));
    expect(text).not.toContain(formatDateTime(new Date().toISOString(), { timeZone: TIME_ZONE }));
  });

  // @spec UI-DS-FEED-013
  it('shows nothing while the list is loaded, while a refresh is in flight, or when no earlier load exists', () => {
    const cases = [
      { state: 'loaded', lastLoadedAtIso: LOADED_ISO, lastFailure: null },
      { state: 'loading', lastLoadedAtIso: LOADED_ISO, lastFailure: null },
      { state: 'loading', lastLoadedAtIso: null, lastFailure: null },
      failedStatus(null),
    ];
    for (const status of cases) {
      const { unmount } = render(<StaleMarker status={status} timeZone={TIME_ZONE} onRetry={() => {}} />);
      expect(screen.queryByText(/Not up to date/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      unmount();
    }
  });

  // @spec UI-DS-FEED-012
  it('reports the failed refresh with text and Retry, never with a Skeleton or Spinner', () => {
    const { container } = render(<StaleMarker status={failedStatus()} timeZone={TIME_ZONE} onRetry={() => {}} />);
    expect(screen.getByText(/Not up to date since/)).toBeInTheDocument();
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();
  });

  // @spec UI-DS-FEED-013
  it('is exported from the design-system index', () => {
    expect(ui.StaleMarker).toBe(StaleMarker);
  });
});

// Design-system design, the StaleMarker row: a failed refresh that carries a
// request ID shows it with Copy request ID, the control of the EmptyState
// error (Decisions row "Request ID on StaleMarker").
describe('StaleMarker request ID', () => {
  // @spec UI-DS-FEED-016
  it('shows "Request ID {id}" from lastFailure with a Copy request ID control that copies it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<StaleMarker status={failedStatus()} timeZone={TIME_ZONE} onRetry={() => {}} />);
    const text = document.body.textContent.replace(/\s+/g, ' ').trim();
    expect(text).toContain('Request ID req-refresh-0500');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy request ID' }));
    });
    expect(writeText).toHaveBeenCalledWith('req-refresh-0500');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  // @spec UI-DS-FEED-016
  it('shows no request ID and no copy control when the failure carries none', () => {
    const status = failedStatus();
    render(<StaleMarker status={{ ...status, lastFailure: { ...status.lastFailure, requestId: null } }} timeZone={TIME_ZONE} onRetry={() => {}} />);
    expect(document.body.textContent).not.toContain('Request ID');
    expect(screen.queryByRole('button', { name: 'Copy request ID' })).toBeNull();
  });
});
