// The router context: HashRouterProvider, useRouter, Link, the #/ redirect,
// history entries per route change, and document.title per navigation
// (UI-NAV, Router context and URL state; UI-DS, Brand and Accessibility).
import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HashRouterProvider, Link, linkBackHash, useRouter } from '@/shell/router.jsx';
import { RoutedPage } from '@/shell/RoutedPage.jsx';
import { documentTitle, matchRoute } from '@/shell/routes.js';
import { ROUTE_SAMPLES, renderInApp, routeForHash, setInitialHash, stripHash } from '../helpers/routing.jsx';

let router;

function Capture() {
  router = useRouter();
  return null;
}

function renderRouter(hash, children = null) {
  setInitialHash(hash);
  return render(
    <HashRouterProvider>
      <Capture />
      {children}
    </HashRouterProvider>,
  );
}

function expectedTitle(hash, record) {
  const match = matchRoute(hash);
  return `${routeForHash(hash).title(match.params, record)} · Groundline`;
}

beforeEach(() => {
  router = undefined;
  setInitialHash('#/work');
});

describe('useRouter', () => {
  // @spec UI-NAV-ROUTE-032
  it('returns { location, match, navigate, hrefFor } for the current hash', () => {
    renderRouter('#/evaluations/EV-1034?focus=sla');
    expect(stripHash(router.location.path)).toBe('/evaluations/EV-1034');
    expect(router.location.query).toEqual({ focus: 'sla' });
    expect(router.match).toEqual(matchRoute('#/evaluations/EV-1034?focus=sla'));
    expect(typeof router.navigate).toBe('function');
    expect(typeof router.hrefFor).toBe('function');
  });

  // @spec UI-NAV-ROUTE-038
  it('carries previousHash: null at first, then the route shown before, after a navigate and after an outside hash change', async () => {
    renderRouter('#/work');
    expect(router.previousHash).toBeNull();
    await act(async () => {
      router.navigate('#/evaluations');
    });
    expect(router.previousHash).toBe('#/work');
    window.location.hash = '#/evaluations/EV-1034';
    await waitFor(() => expect(stripHash(router.location.path)).toBe('/evaluations/EV-1034'));
    expect(router.previousHash).toBe('#/evaluations');
  });

  // @spec UI-NAV-ROUTE-038
  it('gives a record guard previousHash as its link back, and My Work when previousHash is null or equals the current route', async () => {
    renderRouter('#/evaluations/EV-1034');
    expect(linkBackHash(router), 'no route change yet').toBe('#/work');
    await act(async () => {
      router.navigate('#/evaluations/EV-4040');
    });
    expect(linkBackHash(router)).toBe('#/evaluations/EV-1034');
    // A router value whose previous route is the current one never links back to itself.
    const same = { ...router, previousHash: router.location.hash };
    expect(router.location.hash).toBe('#/evaluations/EV-4040');
    expect(linkBackHash(same), 'previousHash equals the current route').toBe('#/work');
  });

  // @spec UI-NAV-ROUTE-032
  it('maps a route hash to an href one to one in the app', () => {
    renderRouter('#/work');
    expect(router.hrefFor('#/evaluations/EV-1034?focus=sla')).toBe('#/evaluations/EV-1034?focus=sla');
    expect(router.hrefFor('#/work')).toBe('#/work');
  });

  // @spec UI-NAV-ROUTE-032
  it('follows a hash change made outside the router (Back, Forward, typed URL)', async () => {
    renderRouter('#/work');
    window.location.hash = '#/audit';
    await waitFor(() => expect(stripHash(router.location.path)).toBe('/audit'));
    expect(router.match.routeId).toBe(matchRoute('#/audit').routeId);
  });

  // @spec UI-NAV-ROUTE-032
  it('replaces the current history entry when navigate is called with { replace: true }', async () => {
    renderRouter('#/evaluations');
    const length = window.history.length;
    await act(async () => {
      router.navigate('#/evaluations?status=open', { replace: true });
    });
    await waitFor(() => expect(router.location.query).toEqual({ status: 'open' }));
    expect(window.location.hash).toBe('#/evaluations?status=open');
    expect(window.history.length).toBe(length);
  });
});

describe('history entries', () => {
  // @spec UI-NAV-URL-003
  it('pushes one history entry when the route changes', async () => {
    renderRouter('#/work');
    const length = window.history.length;
    await act(async () => {
      router.navigate('#/pipeline');
    });
    await waitFor(() => expect(stripHash(router.location.path)).toBe('/pipeline'));
    expect(window.location.hash).toBe('#/pipeline');
    expect(window.history.length).toBe(length + 1);
    expect(router.match.routeId).toBe(matchRoute('#/pipeline').routeId);
  });

  // @spec UI-NAV-URL-003
  it('pushes one entry per route change across several navigations', async () => {
    renderRouter('#/work');
    const length = window.history.length;
    for (const to of ['#/evaluations', '#/evaluations/EV-1034', '#/recurrence/RC-0012']) {
      await act(async () => {
        router.navigate(to);
      });
      await waitFor(() => expect(window.location.hash).toBe(to));
    }
    expect(window.history.length).toBe(length + 3);
  });

  // @spec UI-NAV-URL-003, UI-NAV-ROUTE-032
  it('Link renders the hrefFor target and pushes one entry when followed', async () => {
    const user = userEvent.setup();
    renderRouter('#/work', <Link to="#/evaluations/EV-1034">Open EV-1034</Link>);
    const link = screen.getByRole('link', { name: 'Open EV-1034' });
    expect(link).toHaveAttribute('href', '#/evaluations/EV-1034');
    const length = window.history.length;
    await user.click(link);
    await waitFor(() => expect(stripHash(router.location.path)).toBe('/evaluations/EV-1034'));
    expect(window.location.hash).toBe('#/evaluations/EV-1034');
    expect(window.history.length).toBe(length + 1);
  });
});

describe('#/ redirect', () => {
  // @spec UI-NAV-ROUTE-005
  it('redirects #/ to #/work', async () => {
    renderRouter('#/');
    await waitFor(() => expect(window.location.hash).toBe('#/work'));
    expect(stripHash(router.location.path)).toBe('/work');
    expect(router.match.routeId).toBe(matchRoute('#/work').routeId);
  });

  // @spec UI-NAV-ROUTE-005
  it('redirects an empty hash to #/work', async () => {
    renderRouter('');
    await waitFor(() => expect(window.location.hash).toBe('#/work'));
    expect(stripHash(router.location.path)).toBe('/work');
  });
});

describe('document.title', () => {
  // @spec UI-NAV-URL-005, UI-DS-BRAND-019, UI-DS-A11Y-012
  it('documentTitle gives "{title} · Groundline", for example "EV-1034 · Groundline"', () => {
    expect(documentTitle(matchRoute('#/evaluations/EV-1034'))).toBe('EV-1034 · Groundline');
    for (const sample of ROUTE_SAMPLES) {
      expect(documentTitle(matchRoute(sample.hash)), sample.hash).toBe(expectedTitle(sample.hash));
    }
  });

  // @spec UI-NAV-URL-005
  it('documentTitle passes the record to the route title', () => {
    const record = { id: 'CN-0007', name: 'Test CN One' };
    const match = matchRoute('#/care-navigators/CN-0007');
    expect(documentTitle(match, record)).toBe(expectedTitle('#/care-navigators/CN-0007', record));
  });

  // @spec UI-NAV-URL-005, UI-DS-BRAND-019, UI-DS-A11Y-012
  it('sets document.title on the first page load', async () => {
    document.title = 'Before';
    renderInApp(<RoutedPage />, { role: 'qa_lead', hash: '#/evaluations/EV-1034' });
    await waitFor(() => expect(document.title).toBe('EV-1034 · Groundline'));
  });

  // @spec UI-NAV-URL-005, UI-DS-BRAND-019, UI-DS-A11Y-012
  it('sets document.title on every navigation', async () => {
    renderInApp(
      <>
        <Capture />
        <RoutedPage />
      </>,
      { role: 'administrator', hash: '#/work' },
    );
    await waitFor(() => expect(document.title).toBe(expectedTitle('#/work')));

    for (const to of ['#/pipeline', '#/evaluations/EV-1040', '#/recurrence/RC-0012', '#/admin/health']) {
      await act(async () => {
        router.navigate(to);
      });
      await waitFor(() => expect(document.title).toBe(expectedTitle(to)));
    }
    expect(document.title).not.toContain('Workspace');
  });
});
