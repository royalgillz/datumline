// checkCapability: the slice 1 capability guard (UI-NAV, Guards, in order).
import { describe, expect, it } from 'vitest';
import { matchRoute } from '@/shell/routes.js';
import { checkCapability } from '@/shell/guards.js';
import { CAPS, ROLE_KEYS, ROUTE_SAMPLES, expectedAllowed } from '../helpers/routing.jsx';

describe('checkCapability per role', () => {
  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-GUARD-003
    it(`returns "allowed" or "forbidden" for every route as IAM's matrix gives it (${role})`, () => {
      for (const sample of ROUTE_SAMPLES) {
        const expected = expectedAllowed(sample, CAPS[role]) ? 'allowed' : 'forbidden';
        expect(checkCapability(matchRoute(sample.hash), CAPS[role]), `${role} ${sample.hash}`).toBe(expected);
      }
    });
  }
});

describe('checkCapability cases named by the design', () => {
  // @spec UI-NAV-GUARD-003
  it('forbids the Care Navigator directory to Operational Personnel but allows a profile', () => {
    expect(checkCapability(matchRoute('#/care-navigators'), CAPS.ops_personnel)).toBe('forbidden');
    expect(checkCapability(matchRoute('#/care-navigators/CN-0007'), CAPS.ops_personnel)).toBe('allowed');
  });

  // @spec UI-NAV-GUARD-003
  it('allows #/insights through either alternative and forbids it with neither', () => {
    expect(checkCapability(matchRoute('#/insights'), ['insights.own'])).toBe('allowed');
    expect(checkCapability(matchRoute('#/insights'), ['reports.read'])).toBe('allowed');
    expect(checkCapability(matchRoute('#/insights'), ['evaluation.read'])).toBe('forbidden');
  });

  // @spec UI-NAV-GUARD-003
  it('allows the governance inbox to a Program Director and an Administrator only', () => {
    expect(checkCapability(matchRoute('#/governance'), CAPS.program_director)).toBe('allowed');
    expect(checkCapability(matchRoute('#/governance'), CAPS.administrator)).toBe('allowed');
    expect(checkCapability(matchRoute('#/governance'), CAPS.qa_lead)).toBe('forbidden');
    expect(checkCapability(matchRoute('#/governance/sla-configuration-requests/SCR-0004'), CAPS.qa_lead)).toBe(
      'allowed',
    );
  });

  // @spec UI-NAV-GUARD-003
  it('allows #/evaluations/new only with evaluation.author and #/deleted with author or administer', () => {
    expect(checkCapability(matchRoute('#/evaluations/new'), CAPS.qas)).toBe('allowed');
    expect(checkCapability(matchRoute('#/evaluations/new'), CAPS.administrator)).toBe('forbidden');
    expect(checkCapability(matchRoute('#/deleted'), CAPS.qas)).toBe('allowed');
    expect(checkCapability(matchRoute('#/deleted'), CAPS.administrator)).toBe('allowed');
    expect(checkCapability(matchRoute('#/deleted'), CAPS.qa_lead)).toBe('forbidden');
  });

  // @spec UI-NAV-GUARD-003
  it('takes the capability from the route, not from the query', () => {
    expect(checkCapability(matchRoute('#/pipeline?view=board'), CAPS.qas)).toBe('forbidden');
    expect(checkCapability(matchRoute('#/evaluations/EV-1034?focus=sla&attempt=SLA-0007'), CAPS.ops_personnel)).toBe(
      'allowed',
    );
  });

  // @spec UI-NAV-GUARD-004
  it('answers only "allowed" or "forbidden", never a redirect target', () => {
    const results = new Set();
    for (const role of ROLE_KEYS) {
      for (const sample of ROUTE_SAMPLES) {
        results.add(checkCapability(matchRoute(sample.hash), CAPS[role]));
      }
    }
    expect([...results].sort()).toEqual(['allowed', 'forbidden']);
  });

  // @spec UI-NAV-GUARD-003
  it('does not mutate the match or the capability list', () => {
    const match = matchRoute('#/users/USR-0009?tab=access');
    const snapshot = JSON.parse(JSON.stringify(match));
    const caps = [...CAPS.qas];
    checkCapability(match, caps);
    expect(match).toEqual(snapshot);
    expect(caps).toEqual(CAPS.qas);
  });
});
