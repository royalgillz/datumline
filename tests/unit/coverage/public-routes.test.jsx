// The public routes (UI-NAV, Route table): #/sign-in and #/set-password need
// no session and no capability, and #/set-password is IAM's screen.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HashRouterProvider } from '@/shell/router.jsx';
import { PAGE_COMPONENTS, RoutedPage } from '@/shell/RoutedPage.jsx';
import { PlaceholderPage } from '@/shell/pages/PlaceholderPage.jsx';
import { canOpenRoute, matchRoute } from '@/shell/routes.js';
import { checkCapability } from '@/shell/guards.js';
import { routeForHash, setInitialHash } from '../helpers/routing.jsx';

const PUBLIC_HASHES = ['#/sign-in', '#/set-password?token=TEST-TOKEN'];

describe('public routes', () => {
  // @spec UI-NAV-ROUTE-029
  it.each(PUBLIC_HASHES)('%s is a public route with no capability and no sidebar item', (hash) => {
    const route = routeForHash(hash);
    expect(route, hash).toBeDefined();
    expect(route.public).toBe(true);
    expect(route.capability ?? null).toBeNull();
    expect(route.navKey ?? null).toBeNull();
  });

  // @spec UI-NAV-ROUTE-029
  it.each(PUBLIC_HASHES)('%s opens with no session and no capability', (hash) => {
    const route = routeForHash(hash);
    expect(canOpenRoute(route, undefined)).toBe(true);
    expect(canOpenRoute(route, null)).toBe(true);
    expect(canOpenRoute(route, [])).toBe(true);
    expect(checkCapability(matchRoute(hash), [])).toBe('allowed');
  });

  // @spec UI-NAV-ROUTE-029
  it.each(PUBLIC_HASHES)('renders %s without a session provider and without the not-permitted page', (hash) => {
    setInitialHash(hash);
    render(
      <HashRouterProvider>
        <RoutedPage />
      </HashRouterProvider>,
    );
    expect(screen.queryByText(/not available for your role/i)).toBeNull();
    expect(screen.queryByText(/This page does not exist/i)).toBeNull();
  });

  // @spec UI-NAV-ROUTE-029
  it("renders #/set-password with IAM's set-password screen, not the slice placeholder", () => {
    const route = routeForHash('#/set-password');
    const Page = PAGE_COMPONENTS[route.id];
    expect(Page, `PAGE_COMPONENTS has no screen registered for ${route.id}`).toBeDefined();
    expect(Page).not.toBe(PlaceholderPage);
  });
});
