// Where the organization's branding appears (master-data design,
// Organization settings and GET /api/public/branding; shell-and-navigation
// design, Branding and support contact; design-system Brand): the
// unavailable-mode screen shows the Groundline identity plus only the branding
// the tab already holds, browser titles carry the product name and never the
// organization name, and inside the signed-in app the organization appears
// through the sidebar endorsement line beneath the product name.
//
// Rendered through the real App (src/app/App.jsx, fed by the client data
// layer's boot, forLater F3) with the scripted fetch double of
// boot-fake-api.js. The BOOTSTRAP fixture's settings.organization
// (BOOTSTRAP_ORGANIZATION) deliberately differs from the public branding, so
// the tests can tell which source a value came from.
//
// Final location: tests/unit/shell/branding-display.test.jsx (Vitest project "ui").
// Test data only: every name, email and ID is fictional.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getSidebarRegion, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  BOOTSTRAP,
  BOOTSTRAP_ORGANIZATION,
  UNAVAILABLE_MESSAGE,
  createFakeApi,
  reply,
  replyError,
} from '../../helpers/server/boot-fake-api.js';
import {
  bodyText,
  brandingBody,
  renderApp,
  resetAppGlobals,
  scriptSignInFlow,
  scriptSignedInFlow,
} from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const BRANDING = Object.freeze({
  organizationName: 'CARE NETWORK',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: 'help@example.test',
});

function storeUnavailable() {
  return replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE, { reason: UNAVAILABLE_MESSAGE });
}

/** Sign in from the sign-in screen while the store is unavailable (POST /api/auth/login answers 503). */
async function signInWhileUnavailable(branding) {
  const fake = scriptSignInFlow(createFakeApi(), { branding, login: storeUnavailable() });
  await renderApp({ fake });
  const user = userEvent.setup();
  await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
  await user.type(screen.getByLabelText('Work email', { selector: 'input' }), 'qas@test.local');
  await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'QasTest2026!');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText(UNAVAILABLE_MESSAGE, { exact: false }, FIND);
  return fake;
}

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  resetAppGlobals();
});

describe('unavailable mode and the held branding', () => {
  // The StoreUnavailable screen replaces the sign-in screen (DATA-LOAD-029: instead of any screen).
  // @spec MDATA-READ-026, DATA-LOAD-029
  it('shows the Groundline identity and the unavailable message only, when no branding read ever succeeded', async () => {
    const fake = await signInWhileUnavailable(storeUnavailable());
    expect(screen.queryByLabelText('Work email', { selector: 'input' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(fake.requestsTo('GET', '/api/public/branding').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Groundline', { exact: true }).length).toBeGreaterThanOrEqual(1);
    const text = bodyText();
    expect(text).toContain(UNAVAILABLE_MESSAGE);
    expect(text).not.toContain('CARE NETWORK');
    expect(text).not.toContain('CALL QUALITY');
    expect(text).not.toMatch(/Support:/);
  });

  // @spec MDATA-READ-026
  it('also shows the branding the tab holds from an earlier successful read', async () => {
    await signInWhileUnavailable(reply(200, brandingBody(BRANDING)));
    expect(screen.getAllByText('Groundline', { exact: true }).length).toBeGreaterThanOrEqual(1);
    const text = bodyText();
    expect(text).toContain(UNAVAILABLE_MESSAGE);
    expect(screen.getByText('CARE NETWORK · CALL QUALITY', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Support: help@example.test', { exact: true })).toBeInTheDocument();
  });
});

describe('organization display', () => {
  // @spec MDATA-ORG-010
  it('keeps the browser title to "{route title} · Groundline" with no organization name, on the sign-in screen and in the app', async () => {
    const signedOut = scriptSignInFlow(createFakeApi(), { branding: reply(200, brandingBody(BRANDING)) });
    const first = await renderApp({ fake: signedOut });
    await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
    expect(document.title).toMatch(/^.+ · Groundline$/);
    expect(document.title).not.toContain('CARE NETWORK');
    first.unmount();
    resetAppGlobals();

    const signedIn = scriptSignedInFlow(createFakeApi(), {
      branding: reply(200, brandingBody(BRANDING)),
      bootstrap: reply(200, BOOTSTRAP),
    });
    await renderApp({ fake: signedIn, hash: '#/work' });
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(document.title).toBe('My Work · Groundline');
    expect(document.title).not.toContain(BOOTSTRAP_ORGANIZATION.name);
    expect(document.title).not.toContain('CARE NETWORK');
  });

  // @spec MDATA-ORG-012
  it('shows the bootstrap endorsement line beneath the product name in the sidebar', async () => {
    const fake = scriptSignedInFlow(createFakeApi(), {
      branding: reply(200, brandingBody(BRANDING)),
      bootstrap: reply(200, BOOTSTRAP),
    });
    await renderApp({ fake, hash: '#/work' });
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);

    const sidebar = getSidebarRegion();
    const product = within(sidebar).getByText('Groundline', { exact: true });
    const endorsement = within(sidebar).getByText(BOOTSTRAP_ORGANIZATION.endorsementLine, { exact: true });
    expect(product.compareDocumentPosition(endorsement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The bootstrap's settings.organization replaced the public branding.
    expect(screen.queryByText('CARE NETWORK · CALL QUALITY', { exact: true })).toBeNull();
    expect(within(sidebar).queryByText(BOOTSTRAP_ORGANIZATION.name, { exact: true })).toBeNull();
  });
});
