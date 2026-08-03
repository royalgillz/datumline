// useReportQuery (src/insights/reportQuery.js): the reporting read every
// Insights page uses. One POST per body, the load status in DATA's shape,
// refetches on change refs (2 s debounce), at nextChangeAtIso (no sooner than
// 60 s after the previous fetch) and after a resync, and the error of a failed
// first load against a failed background refresh.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Computation and Delivery; View states) and the load-status shape of
// docs/intent/data-platform/data-platform-design.md (Status data).
//
// Vitest project 'ui' (jsdom). Test data only.
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { useReportQuery } from '@/insights/reportQuery.js';

const START = Date.parse('2026-10-05T14:00:00.000Z');

function fakeBoot() {
  const listeners = new Set();
  const boot = {
    state: 'ready',
    post: vi.fn(),
    // A stable snapshot per state, as the real boot's frozen snapshot is.
    snapshots: { ready: { state: 'ready' }, refreshing: { state: 'refreshing' } },
    getSnapshot: () => boot.snapshots[boot.state],
    subscribe: () => () => {},
    onLiveEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (type, payload) => listeners.forEach((l) => l(type, payload)),
  };
  return boot;
}

const ok = (data, nextChangeAtIso = null) => ({ data, meta: { storeEpoch: 'ep-test', storeRev: 1, nextChangeAtIso } });

function mount(boot, body = { page: 'overview' }) {
  const seen = { current: null };
  function Probe({ b }) {
    seen.current = useReportQuery('insights', b);
    return null;
  }
  const view = render(
    <SessionProvider value={{ boot }}>
      <Probe b={body} />
    </SessionProvider>,
  );
  const rerender = (next) =>
    view.rerender(
      <SessionProvider value={{ boot }}>
        <Probe b={next} />
      </SessionProvider>,
    );
  return { seen, rerender };
}

const flush = () => act(async () => {});
const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useReportQuery', () => {
  // @spec RPT-CALC-008
  it('posts the body once, then keeps the data with the load status in DATA shape', async () => {
    const boot = fakeBoot();
    boot.post.mockResolvedValue(ok({ page: 'overview' }));
    const { seen } = mount(boot);
    expect(seen.current.status.state).toBe('loading');
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(1);
    expect(boot.post).toHaveBeenCalledWith('/api/reports/queries/insights', { page: 'overview' });
    expect(seen.current.data).toEqual({ page: 'overview' });
    expect(seen.current.status).toMatchObject({ state: 'loaded', lastFailure: null });
    expect(seen.current.status.lastLoadedAtIso).toBeTruthy();
  });

  // @spec RPT-CALC-008
  it('refetches once 2 seconds after the last change ref of a report collection, never for notifications', async () => {
    const boot = fakeBoot();
    boot.post.mockResolvedValue(ok({}));
    mount(boot);
    await flush();
    boot.emit('change', { changes: [{ collection: 'notifications', id: 'N1', op: 'upsert' }] });
    await advance(5000);
    expect(boot.post).toHaveBeenCalledTimes(1);
    boot.emit('change', { changes: [{ collection: 'evaluations', id: 'EV-1', op: 'upsert' }] });
    await advance(1000);
    boot.emit('change', { changes: [{ collection: 'recurrenceCases', id: 'RC-1', op: 'upsert' }] });
    await advance(1900);
    expect(boot.post).toHaveBeenCalledTimes(1);
    await advance(200);
    expect(boot.post).toHaveBeenCalledTimes(2);
  });

  // @spec RPT-CALC-009
  it('refetches at nextChangeAtIso, no sooner than 60 seconds after the previous fetch', async () => {
    const boot = fakeBoot();
    boot.post.mockResolvedValueOnce(ok({}, new Date(START + 20 * 1000).toISOString())).mockResolvedValue(ok({}));
    mount(boot);
    await flush();
    await advance(58 * 1000);
    expect(boot.post).toHaveBeenCalledTimes(1);
    await advance(3 * 1000);
    expect(boot.post).toHaveBeenCalledTimes(2);
  });

  // @spec RPT-CALC-010
  it('refetches after a resync, waiting for Ready when the workspace is refreshing', async () => {
    const boot = fakeBoot();
    boot.post.mockResolvedValue(ok({}));
    mount(boot);
    await flush();
    boot.state = 'refreshing';
    boot.emit('resync', {});
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(1);
    boot.state = 'ready';
    boot.emit('resync', {});
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(2);
  });

  // @spec UI-NAV-LIVE-005
  it('reads the report again at once when Reload data sends the reload event', async () => {
    const boot = fakeBoot();
    boot.post.mockResolvedValue(ok({}));
    mount(boot);
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(1);
    boot.emit('reload', {});
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(2);
  });

  // @spec RPT-CALC-008
  it('reports a failed first load as error, and a failed refresh as a failed status with the data kept', async () => {
    const boot = fakeBoot();
    const failure = Object.assign(new Error('The figures could not be computed.'), { code: 'INTERNAL', status: 500, requestId: 'req-test-1' });
    boot.post.mockRejectedValueOnce(failure).mockResolvedValueOnce(ok({ n: 1 })).mockRejectedValueOnce(failure);
    const { seen } = mount(boot);
    await flush();
    expect(seen.current.error).toBe(failure);
    expect(seen.current.status).toMatchObject({ state: 'failed', lastLoadedAtIso: null, lastFailure: { requestId: 'req-test-1', status: 500 } });

    await act(async () => seen.current.refetch());
    expect(seen.current.data).toEqual({ n: 1 });
    expect(seen.current.error).toBeNull();

    await act(async () => seen.current.refetch());
    expect(seen.current.data).toEqual({ n: 1 });
    expect(seen.current.error).toBeNull();
    expect(seen.current.status.state).toBe('failed');
    expect(seen.current.status.lastLoadedAtIso).toBeTruthy();
  });

  // @spec RPT-CALC-008
  it('posts again when the body changes, keeping the previous data while refreshing', async () => {
    const boot = fakeBoot();
    let resolve;
    boot.post.mockResolvedValueOnce(ok({ v: 1 })).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { seen, rerender } = mount(boot, { page: 'overview', preset: 'last_30_days' });
    await flush();
    rerender({ page: 'overview', preset: 'last_30_days' });
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(1);
    rerender({ page: 'overview', preset: 'previous_quarter' });
    await flush();
    expect(boot.post).toHaveBeenCalledTimes(2);
    expect(seen.current).toMatchObject({ data: { v: 1 }, refreshing: true });
    await act(async () => resolve(ok({ v: 2 })));
    expect(seen.current).toMatchObject({ data: { v: 2 }, refreshing: false });
  });
});
