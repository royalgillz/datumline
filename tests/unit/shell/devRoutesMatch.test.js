// matchDevRoute and loadDevRoute: the development-only routes, matched outside
// the route table and only while import.meta.env.DEV is true
// (UI-NAV, Route table and Shell Preview, Availability).
import { afterEach, describe, expect, it, vi } from 'vitest';

function isNoMatch(match) {
  return match == null || match.routeId == null;
}

async function loadDevRoutes() {
  vi.resetModules();
  return import('@/app/devRoutes.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('while import.meta.env.DEV is true', () => {
  // @spec UI-NAV-ROUTE-033
  it('matches #/dev/gallery and #/dev/shell with their query', async () => {
    vi.stubEnv('DEV', true);
    const { matchDevRoute } = await loadDevRoutes();
    expect(matchDevRoute('#/dev/gallery')).toEqual({ id: 'gallery', query: {} });
    expect(matchDevRoute('#/dev/shell?role=qa_lead&theme=dark')).toEqual({
      id: 'shell',
      query: { role: 'qa_lead', theme: 'dark' },
    });
    expect(matchDevRoute('#/dev/shell?role=qas&path=%23%2Fevaluations%2FEV-1034')).toEqual({
      id: 'shell',
      query: { role: 'qas', path: '#/evaluations/EV-1034' },
    });
  });

  // @spec UI-NAV-ROUTE-033
  it('returns null for route table hashes and unknown dev hashes', async () => {
    vi.stubEnv('DEV', true);
    const { matchDevRoute } = await loadDevRoutes();
    expect(matchDevRoute('#/work')).toBeNull();
    expect(matchDevRoute('#/evaluations/EV-1034')).toBeNull();
    expect(matchDevRoute('#/dev/other')).toBeNull();
    expect(matchDevRoute('#/')).toBeNull();
  });

  // @spec UI-NAV-ROUTE-033
  it('loads a dev route module through loadDevRoute', async () => {
    vi.stubEnv('DEV', true);
    const { loadDevRoute } = await loadDevRoutes();
    const pending = loadDevRoute('gallery');
    expect(pending).not.toBeNull();
    expect(typeof pending.then).toBe('function');
    await expect(pending).resolves.toBeTruthy();
  }, 30000); // the cold import of the gallery module pulls in the chart library

  // @spec UI-NAV-ROUTE-033
  it('keeps the dev hashes out of the route table', async () => {
    vi.stubEnv('DEV', true);
    const { matchRoute } = await import('@/shell/routes.js');
    expect(isNoMatch(matchRoute('#/dev/gallery'))).toBe(true);
    expect(isNoMatch(matchRoute('#/dev/shell?role=qa_lead'))).toBe(true);
  });
});

describe('while import.meta.env.DEV is false', () => {
  // @spec UI-NAV-ROUTE-033
  it('matches no dev route and loads nothing', async () => {
    vi.stubEnv('DEV', false);
    const { matchDevRoute, loadDevRoute } = await loadDevRoutes();
    expect(matchDevRoute('#/dev/gallery')).toBeNull();
    expect(matchDevRoute('#/dev/shell?role=qa_lead&theme=light')).toBeNull();
    expect(loadDevRoute('gallery')).toBeNull();
    expect(loadDevRoute('shell')).toBeNull();
  });
});
