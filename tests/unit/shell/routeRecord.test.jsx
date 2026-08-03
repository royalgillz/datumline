// The route-record seam (src/shell/routeRecord.jsx): a record page hands the
// shell its loaded record and an Insights route its paused-banner suffix,
// both held per route hash and cleared on a hash change and on unmount.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Router context: "Record of a record page"; Module Map row routeRecord.jsx).
//
// Vitest project 'ui' (jsdom). Test data only.
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HashRouterProvider, useRouter } from '@/shell/router.jsx';
import {
  RouteRecordProvider,
  useCurrentPausedSuffix,
  useCurrentRouteRecord,
  usePausedSuffix,
  useRouteRecord,
} from '@/shell/routeRecord.jsx';

const RECORD = Object.freeze({ id: 'CN-0001', name: 'Test Navigator One' });

function Page({ record = null, suffix = null }) {
  useRouteRecord(record);
  usePausedSuffix(suffix);
  return null;
}

function Reader() {
  const record = useCurrentRouteRecord();
  const suffix = useCurrentPausedSuffix();
  return (
    <>
      <span data-testid="record">{record ? record.name : 'none'}</span>
      <span data-testid="suffix">{suffix ?? 'none'}</span>
    </>
  );
}

function renderSeam(page) {
  return render(
    <HashRouterProvider>
      <RouteRecordProvider>
        <Reader />
        {page}
      </RouteRecordProvider>
    </HashRouterProvider>,
  );
}

const shown = (id) => screen.getByTestId(id).textContent;

beforeEach(() => {
  window.history.replaceState(null, '', '#/care-navigators/CN-0001');
});
afterEach(() => {
  window.history.replaceState(null, '', '#/');
});

describe('route record seam', () => {
  // @spec UI-NAV-ROUTE-012, UI-NAV-MENU-025, RPT-VIEW-007
  it('hands the shell the page record and the paused suffix, null until set', () => {
    const { rerender } = renderSeam(<Page />);
    expect(shown('record')).toBe('none');
    expect(shown('suffix')).toBe('none');
    rerender(
      <HashRouterProvider>
        <RouteRecordProvider>
          <Reader />
          <Page record={RECORD} suffix="Figures as of 14:05 UTC." />
        </RouteRecordProvider>
      </HashRouterProvider>,
    );
    expect(shown('record')).toBe('Test Navigator One');
    expect(shown('suffix')).toBe('Figures as of 14:05 UTC.');
  });

  // @spec UI-NAV-ROUTE-012, RPT-VIEW-007
  it('clears both when the page unmounts', () => {
    const { rerender } = renderSeam(<Page record={RECORD} suffix="Figures as of 14:05 UTC." />);
    expect(shown('record')).toBe('Test Navigator One');
    rerender(
      <HashRouterProvider>
        <RouteRecordProvider>
          <Reader />
        </RouteRecordProvider>
      </HashRouterProvider>,
    );
    expect(shown('record')).toBe('none');
    expect(shown('suffix')).toBe('none');
  });

  // @spec UI-NAV-ROUTE-012, RPT-VIEW-007
  it('clears both when the route hash changes', () => {
    // A page that holds its record for its own hash only, as a page loading per route does.
    function ProfileOnly() {
      const { hash } = useRouter().location;
      const own = hash === '#/care-navigators/CN-0001';
      return <Page record={own ? RECORD : null} suffix={own ? 'Figures as of 14:05 UTC.' : null} />;
    }
    renderSeam(<ProfileOnly />);
    expect(shown('record')).toBe('Test Navigator One');
    act(() => {
      window.history.pushState(null, '', '#/insights');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(shown('record')).toBe('none');
    expect(shown('suffix')).toBe('none');
  });

  // @spec UI-NAV-ROUTE-012
  it('does nothing outside a provider', () => {
    render(
      <HashRouterProvider>
        <Reader />
        <Page record={RECORD} />
      </HashRouterProvider>,
    );
    expect(shown('record')).toBe('none');
  });
});
