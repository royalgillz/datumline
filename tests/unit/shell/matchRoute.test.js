// matchRoute: the pure hash matcher of the route table (UI-NAV, Routing and
// Deep Links).
import { describe, expect, it } from 'vitest';
import { matchRoute } from '@/shell/routes.js';
import { ROUTE_SAMPLES, isNoMatch, routeForHash, routeList, stripHash } from '../helpers/routing.jsx';

describe('matchRoute result shape', () => {
  // @spec UI-NAV-ROUTE-002
  it('returns { routeId, params, query } for a matching hash', () => {
    const match = matchRoute('#/evaluations/EV-1034?focus=sla');
    expect(match).toEqual({
      routeId: expect.any(String),
      params: { id: 'EV-1034' },
      query: { focus: 'sla' },
    });
    expect(routeList().some((route) => route.id === match.routeId)).toBe(true);
  });

  // @spec UI-NAV-ROUTE-002
  it('returns an empty query object when the hash has no query', () => {
    const match = matchRoute('#/work');
    expect(match.params).toEqual({});
    expect(match.query).toEqual({});
  });

  // @spec UI-NAV-ROUTE-002
  it('is pure: equal input gives equal output, independent of the browser location', () => {
    const before = window.location.href;
    const historyLength = window.history.length;
    window.history.replaceState(null, '', '#/audit');

    const first = matchRoute('#/recurrence/RC-0012?tab=actions');
    const second = matchRoute('#/recurrence/RC-0012?tab=actions');
    expect(second).toEqual(first);
    expect(first.params).toEqual({ id: 'RC-0012' });
    expect(first.query).toEqual({ tab: 'actions' });

    // The current browser hash does not influence the result, and matching
    // never changes the location or the history.
    expect(matchRoute('#/work').routeId).not.toBe(matchRoute('#/audit').routeId);
    expect(window.location.hash).toBe('#/audit');
    expect(window.history.length).toBe(historyLength);
    window.history.replaceState(null, '', before);
  });

  // @spec UI-NAV-ROUTE-002
  it('resolves every sample hash of the route table to the route with that pattern', () => {
    for (const sample of ROUTE_SAMPLES) {
      const route = routeForHash(sample.hash);
      expect(route, sample.hash).toBeDefined();
      expect(stripHash(route.pattern), sample.hash).toBe(sample.pattern);
    }
  });

  // @spec UI-NAV-ROUTE-002
  it('decodes percent-encoded query values', () => {
    const match = matchRoute('#/evaluations?program=HAVEN&cn=Test%20CN%20One&note=a%26b%3Dc');
    expect(match.query).toEqual({ program: 'HAVEN', cn: 'Test CN One', note: 'a&b=c' });
  });
});

describe('literal routes take precedence over parameter routes', () => {
  // @spec UI-NAV-ROUTE-003
  it('resolves #/evaluations/new to the new evaluation route, not #/evaluations/:id', () => {
    const match = matchRoute('#/evaluations/new');
    const route = routeForHash('#/evaluations/new');
    expect(stripHash(route.pattern)).toBe('/evaluations/new');
    expect(match.params).toEqual({});
    expect(match.routeId).not.toBe(matchRoute('#/evaluations/EV-1034').routeId);
  });

  // @spec UI-NAV-ROUTE-003
  it('resolves #/reports/builder to the report builder route, not #/reports/:id', () => {
    const match = matchRoute('#/reports/builder');
    const route = routeForHash('#/reports/builder');
    expect(stripHash(route.pattern)).toBe('/reports/builder');
    expect(match.params).toEqual({});
    expect(match.routeId).not.toBe(matchRoute('#/reports/RPD-01JA4M3Z8K0000000000000003').routeId);
  });

  // @spec UI-NAV-ROUTE-003
  it('still resolves other IDs under the same prefixes to the parameter routes', () => {
    expect(matchRoute('#/evaluations/EV-1040').params).toEqual({ id: 'EV-1040' });
    expect(matchRoute('#/reports/RPD-01JA4M3Z8K0000000000000001').params).toEqual({ id: 'RPD-01JA4M3Z8K0000000000000001' });
    expect(stripHash(routeForHash('#/evaluations/EV-1040').pattern)).toBe('/evaluations/:id');
    expect(stripHash(routeForHash('#/reports/RPD-01JA4M3Z8K0000000000000001').pattern)).toBe('/reports/:id');
  });

  // @spec UI-NAV-ROUTE-003
  it('keeps the literal routes when they carry a query', () => {
    expect(stripHash(routeForHash('#/evaluations/new?program=HAVEN').pattern)).toBe('/evaluations/new');
    expect(stripHash(routeForHash('#/reports/builder?id=RPD-01JA4M3Z8K0000000000000003').pattern)).toBe('/reports/builder');
  });
});

describe('hashes that match no route', () => {
  // @spec UI-NAV-ROUTE-030
  it('returns no route for an unknown hash', () => {
    expect(isNoMatch(matchRoute('#/does-not-exist'))).toBe(true);
    expect(isNoMatch(matchRoute('#/evaluations/EV-1034/unknown-child'))).toBe(true);
    expect(isNoMatch(matchRoute('#/workx'))).toBe(true);
  });

  // @spec UI-NAV-ROUTE-033
  it('returns no route for the development-only hashes', () => {
    expect(isNoMatch(matchRoute('#/dev/gallery'))).toBe(true);
    expect(isNoMatch(matchRoute('#/dev/shell?role=qa_lead&theme=light'))).toBe(true);
  });
});
