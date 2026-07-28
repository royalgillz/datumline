// buildQuery: the one query serializer, with a stable key order
// (UI-NAV, URL state).
import { describe, expect, it } from 'vitest';
import { buildQuery, matchRoute } from '@/shell/routes.js';
import { withQuery } from '../helpers/routing.jsx';

describe('buildQuery', () => {
  // @spec UI-NAV-URL-002
  it('produces the same string for equal states whatever the insertion order', () => {
    const a = buildQuery({ status: 'open', sort: 'due', program: 'HAVEN', cursor: 'c-20' });
    const b = buildQuery({ cursor: 'c-20', program: 'HAVEN', sort: 'due', status: 'open' });
    const c = buildQuery({ sort: 'due', cursor: 'c-20', status: 'open', program: 'HAVEN' });
    expect(typeof a).toBe('string');
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  // @spec UI-NAV-URL-002
  it('round-trips through matchRoute to the same query', () => {
    const query = { status: 'open', sort: 'due', program: 'HAVEN', view: 'table' };
    const match = matchRoute(withQuery('#/evaluations', buildQuery(query)));
    expect(match.query).toEqual(query);
  });

  // @spec UI-NAV-URL-002
  it('encodes reserved characters so values survive the round trip', () => {
    const query = { cn: 'Test CN One', note: 'a&b=c', compare: '2..3' };
    const qs = buildQuery(query);
    expect(qs).not.toContain('a&b=c');
    expect(qs).not.toContain(' ');
    expect(matchRoute(withQuery('#/evaluations', qs)).query).toEqual(query);
  });

  // @spec UI-NAV-URL-002
  it('writes each key once and omits undefined and null values', () => {
    const qs = buildQuery({ sort: 'due', status: undefined, program: null, view: 'board' });
    expect(qs).toBe(buildQuery({ view: 'board', sort: 'due' }));
    expect(qs).not.toMatch(/status|program|undefined|null/);
    const keys = [...new URLSearchParams(qs.replace(/^\?/, '')).keys()];
    expect(keys.slice().sort()).toEqual(['sort', 'view']);
  });

  // @spec UI-NAV-URL-002
  it('returns an empty string for an empty state, so the URL carries no bare "?"', () => {
    expect(buildQuery({})).toBe('');
    expect(withQuery('#/evaluations', buildQuery({}))).toBe('#/evaluations');
  });
});
