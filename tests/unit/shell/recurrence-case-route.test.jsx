// The recurrence case route renders the case page (sub-slice 5a, area A7,
// decision G101): src/shell/RoutedPage.jsx registers `recurrenceCase` to
// UI-PAGE's RecurrenceCasePage, and the session, capability and record
// guards and Recent, written for "a record route" and so far exercised on
// the evaluation route, hold on #/recurrence/:id. These are regression tests
// of specs already implemented; their markers do not change.
//
// Staged under tests/_pending/unit/shell/; the 5a pre-flight moves it to
// tests/unit/shell/, so the relative imports below are written for that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Routes: `#/recurrence/:id`, route ID `recurrenceCase`, capability
// `recurrence.read`, slice 5; Guards: session, capability and record guards
// in that order, the record guard message and its link back, forced
// navigation on a revoked record; Recent records) and decision G101 in
// docs/research/slice5/decisions-5.md.
//
// The App is the black box: openCasePage of
// tests/helpers/ui/recurrence-case-fixtures.js (signed in, fake timers) for
// the capability and record guards and Recent; the signed-out flow of
// signin-app-harness.js (real timers) for the session guard.
//
// Not covered here: UI-NAV-GUARD-008 (a dirty registered form on the route
// when the record goes away). The read-mode case page registers no form until
// the slice-8 case actions add the note (UI-PAGE-RECUR-023), so that branch
// cannot be reached on this route in slice 5.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is
// fictional.

import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecurrenceCasePage } from '../../../src/recurrence/RecurrenceCasePage.jsx';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { readRecent } from '../../../src/shell/recent.js';
import { matchRoute, routeById } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, pageH1s, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CASE_ID,
  CN_NAME,
  GUARD_MESSAGE,
  LOG,
  caseRecord,
  caseSection,
  closeCasePage,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CASE_HASH = `#/recurrence/${CASE_ID}`;
const NOT_PERMITTED = 'This page is not available for your role';
const MISSING_ID = 'RC-01JA4M3Z8K0000000000000404';
const FORBIDDEN_ID = 'RC-01JA4M3Z8K0000000000000403';

let signedInHarness = false;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  if (signedInHarness) closeCasePage();
  else resetAppGlobals();
  signedInHarness = false;
});

async function open(options) {
  signedInHarness = true;
  return openCasePage(options);
}

async function reopen(options) {
  closeCasePage();
  cleanup();
  resetBrowserState();
  setViewportWidth(1280);
  return open(options);
}

function guardLinks() {
  return within(mainRegion())
    .queryAllByRole('link')
    .map((a) => a.getAttribute('href'));
}

describe('the route entry and its page', () => {
  // @spec UI-NAV-ROUTE-013
  it('registers RecurrenceCasePage for recurrenceCase, the slice-5 route that requires recurrence.read', () => {
    const match = matchRoute(CASE_HASH);
    expect(match.routeId).toBe('recurrenceCase');
    expect(match.params.id).toBe(CASE_ID);
    const route = routeById('recurrenceCase');
    expect(route.capability).toBe('recurrence.read');
    expect(route.navKey).toBe('recurrence');
    expect(route.slice).toBe(5);
    expect(PAGE_COMPONENTS.recurrenceCase).toBe(RecurrenceCasePage);
  });

  // @spec UI-NAV-ROUTE-013, UI-PAGE-RECUR-001
  it('renders the case page with the id param for every role holding recurrence.read', async () => {
    const readers = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
    for (const [i, role] of readers.entries()) {
      const options = { role, record: caseRecord('routed', { allowedActions: ['qa_lead', 'ops_lead'].includes(role) ? [LOG] : [] }) };
      const p = i === 0 ? await open(options) : await reopen(options);
      expect(p.caseRequests(CASE_ID).length, `${role} reads the case named by the route`).toBeGreaterThan(0);
      expect(caseSection('summary'), role).not.toBeNull();
      expect(squash(mainRegion().textContent), role).not.toContain(squash('Arrives in slice'));
      expect(squash(pageH1s()[0]?.textContent), role).toContain(squash(CN_NAME));
    }
  });
});

describe('the session guard', () => {
  // @spec UI-NAV-GUARD-002, UI-NAV-ROUTE-013
  it('shows sign-in for a signed-out load of the case route, reads no case, and opens the case after sign-in', async () => {
    const fake = scriptSignInFlow(createFakeApi(), { signedInAs: AUTH_ME_QA_LEAD });
    const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
    fake.on('GET', `/api/recurrence-cases/${CASE_ID}`, () => reply(200, { data: caseRecord('open', { allowedActions: [LOG] }), meta }));
    fake.on('GET', '/api/evaluations', () => reply(200, { data: [], meta: { ...meta, nextCursor: null, missing: [] } }));
    fake.on('GET', '/api/recurrence-policies', () => reply(200, { data: [], meta: { ...meta, nextCursor: null } }));
    await renderApp({ fake, hash: CASE_HASH });

    const email = await screen.findByLabelText('Work email', { selector: 'input' }, { timeout: 15000 });
    expect(fake.requestsTo('GET', `/api/recurrence-cases/${CASE_ID}`)).toHaveLength(0);

    const user = userEvent.setup();
    await user.type(email, 'qa.lead@test.local');
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'QaLeadTest2026!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(window.location.hash).toBe(CASE_HASH), { timeout: 15000 });
    await waitFor(() => expect(fake.requestsTo('GET', `/api/recurrence-cases/${CASE_ID}`).length).toBeGreaterThan(0), { timeout: 15000 });
  });
});

describe('the capability guard', () => {
  // @spec UI-NAV-GUARD-003, UI-NAV-ROUTE-013
  it('shows the not-permitted page to a QAS and to Operational Personnel and never reads the case', async () => {
    for (const [i, role] of ['qas', 'ops_personnel'].entries()) {
      const options = { role, record: caseRecord('routed') };
      const p = i === 0 ? await open(options) : await reopen(options);
      expect(squash(mainRegion().textContent), role).toContain(squash(NOT_PERMITTED));
      expect(guardLinks(), role).toContain('#/work');
      expect(p.caseRequests(CASE_ID), `${role}: no case read`).toHaveLength(0);
      expect(window.location.hash, `${role}: no redirect`).toBe(CASE_HASH);
    }
  });
});

describe('the record guard', () => {
  // @spec UI-NAV-GUARD-005
  it('shows the record guard with a link to My Work when the case read returns 404 NOT_FOUND on a first page', async () => {
    await open({ role: 'qa_lead', hash: `#/recurrence/${MISSING_ID}`, responders: { [MISSING_ID]: replyError(404, 'NOT_FOUND', 'Recurrence case not found.') } });
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(guardLinks()).toContain('#/work');
    expect(caseSection('summary')).toBeNull();
  });

  // @spec UI-NAV-GUARD-005
  it('links back to the route the user came from in this tab', async () => {
    const p = await open({ role: 'program_director', hash: '#/notifications', responders: { [MISSING_ID]: replyError(404, 'NOT_FOUND', 'Recurrence case not found.') } });
    await p.navigateTo(`#/recurrence/${MISSING_ID}`);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(guardLinks()).toContain('#/notifications');
  });

  // @spec UI-NAV-GUARD-006
  it('shows the record guard, not the server message, when the case read returns 403 FORBIDDEN', async () => {
    const forbidden = () => replyError(403, 'FORBIDDEN', 'You cannot read this recurrence case.');
    await open({ role: 'ops_lead', hash: `#/recurrence/${FORBIDDEN_ID}`, responders: { [FORBIDDEN_ID]: [forbidden(), forbidden(), forbidden()] } });
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(squash(mainRegion().textContent)).not.toContain(squash('You cannot read this recurrence case.'));
    expect(guardLinks()).toContain('#/work');
  });

  // @spec UI-NAV-GUARD-007, UI-NAV-FORCED-004
  it('moves through the forced navigation with a reason toast when a revoked ref arrives for the open case', async () => {
    const p = await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    expect(caseSection('summary')).not.toBeNull();
    await p.revoke(CASE_ID);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).toHaveLength(0);
    expect(within(document.body).getAllByRole('button', { name: 'Dismiss notification' }).length).toBeGreaterThan(0);
  });
});

describe('Recent', () => {
  // @spec UI-NAV-RECENT-001, UI-NAV-RECENT-002, UI-NAV-ROUTE-013
  it('adds a { type: "recurrence_case", id } reference when the case route opens', async () => {
    const p = await open({ role: 'program_director', record: caseRecord('routed') });
    const userId = p.authMe.data.user.id;
    expect(readRecent(userId)).toContainEqual({ type: 'recurrence_case', id: CASE_ID });
    const stored = window.localStorage.getItem(`groundline:recent:${userId}`) ?? '';
    expect(stored).not.toContain(CN_NAME);
  });
});
