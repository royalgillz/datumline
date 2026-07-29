// The capability test behind every route, navigation item and action
// (UI-NAV Route table; IAM Roles and Capabilities): null for any signed-in
// user, one capability, a non-empty list of alternatives, and an empty list
// that permits no one. The client's decisions take capabilities, never role
// names.
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, holdsCapability } from '@/domain/capabilities.js';
import { checkCapability } from '@/shell/guards.js';
import { NAV_ITEMS, navForCapabilities } from '@/shell/nav.js';
import { ROUTES, canOpenRoute, matchRoute } from '@/shell/routes.js';

describe('holdsCapability', () => {
  // @spec UI-NAV-ROUTE-034
  it('treats an empty list of alternatives as permitting no one, whatever the user holds', () => {
    expect(holdsCapability([...CAPABILITIES], [])).toBe(false);
    expect(holdsCapability(new Set(CAPABILITIES), [])).toBe(false);
    expect(holdsCapability([], [])).toBe(false);
    expect(holdsCapability(null, [])).toBe(false);
  });

  // @spec UI-NAV-ROUTE-034
  it('keeps null for any signed-in user, one capability, and any one of a non-empty list', () => {
    expect(holdsCapability([], null)).toBe(true);
    expect(holdsCapability([], undefined)).toBe(true);
    expect(holdsCapability(['reports.read'], 'reports.read')).toBe(true);
    expect(holdsCapability(['insights.own'], 'reports.read')).toBe(false);
    expect(holdsCapability(new Set(['insights.own']), ['reports.read', 'insights.own'])).toBe(true);
    expect(holdsCapability(['evaluation.read'], ['reports.read', 'insights.own'])).toBe(false);
    expect(holdsCapability(null, 'reports.read')).toBe(false);
  });
});

describe('routes and navigation items declared with an empty list', () => {
  // @spec UI-NAV-ROUTE-034
  it('canOpenRoute denies a route whose capability is [], whatever the user holds', () => {
    const route = { id: 'test.empty', pattern: '#/test-empty', navKey: null, capability: [], title: () => 'Empty' };
    expect(canOpenRoute(route, [...CAPABILITIES])).toBe(false);
    expect(canOpenRoute(route, [])).toBe(false);
    // A public route is open whatever its capability says.
    expect(canOpenRoute({ ...route, public: true }, [])).toBe(true);
  });

  // @spec UI-NAV-ROUTE-034
  it('declares no route or item with [], so a holder of every capability sees every item', () => {
    const items = navForCapabilities([...CAPABILITIES]).flatMap((group) => group.items);
    expect(items.map((item) => item.key).sort()).toEqual(NAV_ITEMS.map((item) => item.key).sort());
    // And no declared route or item uses the empty list.
    for (const route of ROUTES) expect(Array.isArray(route.capability) && route.capability.length === 0, route.id).toBe(false);
    for (const item of NAV_ITEMS) expect(Array.isArray(item.capability) && item.capability.length === 0, item.key).toBe(false);
  });
});

describe('client decisions follow capabilities, never role names', () => {
  // @spec IAM-ROLE-007
  it('decides routes, the guard and navigation from the capability set alone', () => {
    // A capability set that matches no role's set: the decisions follow it exactly.
    const capabilities = ['evaluation.read', 'users.manage'];
    expect(checkCapability(matchRoute('#/users'), capabilities)).toBe('allowed');
    expect(checkCapability(matchRoute('#/evaluations/EV-1034'), capabilities)).toBe('allowed');
    expect(checkCapability(matchRoute('#/pipeline'), capabilities)).toBe('forbidden');
    const keys = navForCapabilities(capabilities).flatMap((group) => group.items.map((item) => item.key));
    expect(keys).toEqual(['work', 'evaluations', 'users']);

    // The same capabilities give the same decisions whatever role a caller
    // might claim: none of the entry points takes a role.
    expect(checkCapability.length).toBe(2);
    expect(canOpenRoute.length).toBe(2);
    expect(navForCapabilities.length).toBe(1);
  });
});
