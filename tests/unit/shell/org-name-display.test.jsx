// Where the organization name may appear (master-data design, Organization
// settings; shell-and-navigation design, URL state and browser titles): on
// the sign-in screen from GET /api/public/branding, and inside the signed-in
// app only through the sidebar endorsement line. Every browser title is
// "{route title} · Groundline" with no organization name.
//
// Rendered through the real App with the scripted fetch double of
// boot-fake-api.js and the live-stream doubles of fake-event-source.js. Data
// reads the fake does not script never answer, so each page stays in its
// loading state; the title, the shell chrome and the page header still
// render. The bootstrap's settings.organization and the public branding use
// two different, distinctive names, so a test can tell which source leaked.
//
// #/insights/brief is not visited: the weekly brief header names the
// organization (decision G27, RPT-BRIEF-012), as export metadata does,
// because the brief is a document that leaves the app.
//
// Final location: tests/unit/shell/org-name-display.test.jsx (Vitest project
// "ui"; imports below are relative to that location).
// Test data only: every name, email and ID is fictional.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ROUTES, documentTitle, matchRoute, routeById } from '@/shell/routes.js';
import { getSidebarRegion, openUserMenu, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, createFakeApi, reply } from '../../helpers/server/boot-fake-api.js';
import {
  bootstrapFor,
  brandingBody,
  renderApp,
  resetAppGlobals,
  scriptSignInFlow,
  scriptSignedInFlow,
} from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };

const PUBLIC_BRANDING = Object.freeze({
  organizationName: 'Quillfield Health Network',
  endorsementLine: 'QUILLFIELD · CALL QUALITY',
  supportContact: 'help@quillfield.example.test',
});

const ORGANIZATION = Object.freeze({
  name: 'Zephyrine Care Collective',
  endorsementLine: 'ZEPHYRINE · CALL QUALITY',
  supportContact: 'qa-help@zephyrine.example.test',
  timezone: 'America/New_York',
});

const ORGANIZATION_NAMES = [PUBLIC_BRANDING.organizationName, ORGANIZATION.name];

/**
 * Routes visited as the QA Lead: data pages of slice 3, placeholders of later
 * slices, a route the QA Lead may not open and a hash that names no route.
 */
const VISITS = [
  '#/work',
  '#/pipeline',
  '#/evaluations',
  '#/care-navigators',
  '#/notifications',
  '#/search',
  '#/insights',
  '#/insights/flow',
  '#/sla/compliance',
  '#/sla/settings',
  '#/recurrence',
  '#/users',
  '#/no-such-page',
];

function expectedTitle(hash) {
  const match = matchRoute(hash);
  const route = routeById(match.routeId);
  if (!route) return 'Page not found · Groundline';
  return `${route.title(match.params)} · Groundline`;
}

function signedInBootstrap() {
  const body = bootstrapFor(AUTH_ME_QA_LEAD);
  body.data.settings.organization = { ...ORGANIZATION };
  return body;
}

/** Elements whose own text (all text children together) is exactly `text`. */
function elementsWithOwnText(text) {
  return [...document.body.querySelectorAll('*')].filter(
    (el) =>
      [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
        .trim() === text,
  );
}

/** The organization name appears nowhere in the rendered document: text, attributes or title. */
function expectNoOrganizationName(label) {
  const html = document.body.innerHTML;
  for (const name of ORGANIZATION_NAMES) {
    expect(html.includes(name), `${label}: "${name}" in the page`).toBe(false);
    expect(document.title.includes(name), `${label}: "${name}" in the title`).toBe(false);
  }
}

/** The endorsement line is shown once, in the sidebar, beneath the product name. */
function expectEndorsementOnlyInSidebar(label) {
  const lines = elementsWithOwnText(ORGANIZATION.endorsementLine);
  expect(lines, `${label}: endorsement line elements`).toHaveLength(1);
  const sidebar = getSidebarRegion();
  expect(sidebar.contains(lines[0]), `${label}: the endorsement line sits in the sidebar`).toBe(true);
  const product = within(sidebar).getByText('Groundline', { exact: true });
  expect(product.compareDocumentPosition(lines[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const main = screen.getByRole('main');
  expect(main.textContent.includes(ORGANIZATION.endorsementLine), `${label}: not in main`).toBe(false);
  const banner = screen.queryByRole('banner');
  if (banner) expect(banner.textContent.includes(ORGANIZATION.endorsementLine), `${label}: not in the top bar`).toBe(false);
}

async function goTo(hash) {
  await act(async () => {
    window.location.hash = hash;
  });
  await waitFor(() => expect(document.title).toBe(expectedTitle(hash)), FIND);
}

let globals;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  globals = installLiveGlobals({ sources: createFakeEventSources() });
});

afterEach(() => {
  globals?.restore();
  resetAppGlobals();
});

describe('organization name on the sign-in screen', () => {
  // @spec MDATA-ORG-010, UI-NAV-URL-012
  it('shows the organization name from GET /api/public/branding, with the title "Sign in · Groundline"', async () => {
    const fake = scriptSignInFlow(createFakeApi(), { branding: reply(200, brandingBody(PUBLIC_BRANDING)) });
    await renderApp({ fake });
    await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
    expect(await screen.findByText(PUBLIC_BRANDING.organizationName, { exact: true }, FIND)).toBeInTheDocument();
    expect(fake.requestsTo('GET', '/api/public/branding').length).toBeGreaterThanOrEqual(1);
    expect(document.title).toBe('Sign in · Groundline');
  });
});

describe('organization name inside the signed-in app', () => {
  // @spec MDATA-ORG-010, UI-NAV-URL-012
  it('shows the organization only through the sidebar endorsement line, on every visited route, with "{route title} · Groundline" titles', async () => {
    const fake = scriptLiveRoutes(
      scriptSignedInFlow(createFakeApi(), {
        authMe: AUTH_ME_QA_LEAD,
        branding: reply(200, brandingBody(PUBLIC_BRANDING)),
        bootstrap: reply(200, signedInBootstrap()),
      }),
    );
    await renderApp({ fake, hash: '#/work' });
    await screen.findByRole('main', {}, FIND);
    await waitFor(() => expect(document.title).toBe('My Work · Groundline'), FIND);

    for (const hash of VISITS) {
      await goTo(hash);
      expect(document.title, hash).toBe(expectedTitle(hash));
      expect(document.title, hash).toMatch(/^.+ · Groundline$/);
      expectNoOrganizationName(hash);
      expectEndorsementOnlyInSidebar(hash);
    }
  });

  // @spec MDATA-ORG-010
  it('keeps the organization name out of the open user menu', async () => {
    const fake = scriptLiveRoutes(
      scriptSignedInFlow(createFakeApi(), {
        authMe: AUTH_ME_QA_LEAD,
        branding: reply(200, brandingBody(PUBLIC_BRANDING)),
        bootstrap: reply(200, signedInBootstrap()),
      }),
    );
    await renderApp({ fake, hash: '#/work' });
    await waitFor(() => expect(document.title).toBe('My Work · Groundline'), FIND);
    const { popup } = await openUserMenu(userEvent.setup(), { name: AUTH_ME_QA_LEAD.data.user.name });
    for (const name of ORGANIZATION_NAMES) {
      expect(popup.innerHTML.includes(name), `user menu holds "${name}"`).toBe(false);
    }
    expect(popup.textContent.includes(ORGANIZATION.endorsementLine)).toBe(false);
    expectNoOrganizationName('user menu open');
  });
});

describe('browser titles', () => {
  /** A concrete hash for a route pattern: every :param filled with a sample value. */
  function sampleHash(pattern) {
    return pattern.replace(/:id\b/g, 'EV-1034').replace(/:code\b/g, 'HAVEN');
  }

  // @spec UI-NAV-URL-012
  it('gives every route the browser title "{route title} · Groundline", whatever record is loaded', () => {
    const list = Array.isArray(ROUTES) ? ROUTES : Object.values(ROUTES);
    expect(list.length).toBeGreaterThan(20);
    for (const route of list) {
      const match = matchRoute(sampleHash(route.pattern));
      expect(match.routeId, route.pattern).toBe(route.id);
      expect(documentTitle(match), route.id).toBe(`${route.title(match.params)} · Groundline`);
      // A loaded record never brings the organization into the title.
      const record = { id: 'EV-1034', name: 'Test Record', organizationName: ORGANIZATION.name };
      const titled = documentTitle(match, record);
      expect(titled, route.id).toBe(`${route.title(match.params, record)} · Groundline`);
      expect(titled.includes(ORGANIZATION.name), route.id).toBe(false);
    }
  });
});
