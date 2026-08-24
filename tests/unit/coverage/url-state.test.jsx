// List state in the URL (UI-NAV, URL state): a list page's filters, sort,
// cursor, view mode and open side panel live in the hash's query parameters,
// and a change to filters, sort or cursor replaces the history entry.
//
// Slice 1 registers no list screen (PAGE_COMPONENTS is empty), so these tests
// exercise the router mechanism a list uses: buildQuery into the hash,
// useRouter().location.query back out, and navigate with { replace: true }.
import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { HashRouterProvider, useRouter } from '@/shell/router.jsx';
import { buildQuery } from '@/shell/routes.js';
import { setInitialHash, withQuery } from '../helpers/routing.jsx';

let router;

function Capture() {
  router = useRouter();
  return null;
}

function mountAt(hash) {
  setInitialHash(hash);
  return render(
    <HashRouterProvider>
      <Capture />
    </HashRouterProvider>,
  );
}

// A list state with every kind of parameter the spec names (test data only).
const LIST_STATE = {
  status: 'in_review',
  program: 'HAVEN',
  sort: '-submittedAt',
  cursor: 'c_0042',
  view: 'table',
  panel: 'EV-1034',
};

beforeEach(() => {
  router = undefined;
  setInitialHash('#/work');
});

describe('list state in the hash query', () => {
  // @spec UI-NAV-URL-001
  it('holds filters, sort, cursor, view mode and open side panel in the hash query', async () => {
    mountAt('#/evaluations');
    await act(async () => {
      router.navigate(withQuery('#/evaluations', buildQuery(LIST_STATE)), { replace: true });
    });
    await waitFor(() => expect(router.location.query).toEqual(LIST_STATE));
    const query = new URLSearchParams(window.location.hash.split('?')[1]);
    expect(Object.fromEntries(query)).toEqual(LIST_STATE);
    expect(router.location.path).toBe('#/evaluations');
  });

  // @spec UI-NAV-URL-001
  it('restores the same list state from the hash on a fresh load of the URL', () => {
    const hash = withQuery('#/evaluations', buildQuery(LIST_STATE));
    const view = mountAt(hash);
    expect(router.location.query).toEqual(LIST_STATE);
    view.unmount();
    mountAt(hash);
    expect(router.location.query).toEqual(LIST_STATE);
  });
});

describe('list state changes replace the history entry', () => {
  // @spec UI-NAV-URL-004
  it('adds no history entry when filters, sort and cursor change one after another', async () => {
    mountAt('#/evaluations');
    const length = window.history.length;
    const steps = [
      { status: 'in_review' },
      { status: 'in_review', sort: '-submittedAt' },
      { status: 'in_review', sort: '-submittedAt', cursor: 'c_0042' },
      { status: 'closed', sort: '-submittedAt' },
    ];
    for (const state of steps) {
      await act(async () => {
        router.navigate(withQuery('#/evaluations', buildQuery(state)), { replace: true });
      });
      await waitFor(() => expect(router.location.query).toEqual(state));
      expect(window.history.length).toBe(length);
    }
    expect(window.location.hash).toBe(`#/evaluations${buildQuery(steps.at(-1))}`);
  });

  // @spec UI-NAV-URL-004
  it('leaves Back to the page before the list, not an earlier filter state', async () => {
    mountAt('#/work');
    await act(async () => {
      router.navigate('#/evaluations');
    });
    await act(async () => {
      router.navigate(withQuery('#/evaluations', buildQuery({ status: 'open' })), { replace: true });
    });
    await act(async () => {
      router.navigate(withQuery('#/evaluations', buildQuery({ status: 'closed' })), { replace: true });
    });
    await waitFor(() => expect(router.location.query).toEqual({ status: 'closed' }));
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(router.location.path).toBe('#/work'));
  });
});
