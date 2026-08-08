// The browser title and breadcrumb of the recurrence case route (build slice
// 8, sub-slice 8, area A8; decision G180): the `recurrenceCase` route title is
// the case label "{Care Navigator current name} · {flag code}" once the page
// has loaded the case, and the route's `{id}` before.
//
// Staged under tests/_pending/slice8/unit/shell/; the sub-slice 8 pre-flight
// moves it to tests/unit/shell/, so the relative imports below are written for
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Routes: `#/recurrence/:id`, route ID `recurrenceCase`; the browser title
// "{title} · Groundline" from the route's title and the record the page hands
// the shell; Breadcrumb "Parent / Current") and decision G180 in
// docs/research/slice8/decisions-8.md, which the pre-flight records as the
// reworded UI-NAV-ROUTE-013 (marker kept) and the UI-DS `caseLabel` spec
// (written in the pre-flight; its ID joins the @spec lines marked
// "pre-flight" below). The label uses the Care Navigator's current MDATA name
// (MDATA-READ-028), never the name recorded on the evaluations. The reader
// here (a QA Lead of HAVEN) holds one program, so no program code is added.
//
// The App is the black box (tests/helpers/ui/recurrence-case-fixtures.js
// openCasePage, fake timers at START_ISO).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeById } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, reply } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  CASE_ID,
  CN_NAME,
  CN_RECORDED_NAME,
  FLAG,
  LOG,
  STORE_EPOCH,
  caseRecord,
  closeCasePage,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CASE_LABEL = `${CN_NAME} · ${FLAG.code}`;
const squash = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
/** The breadcrumb as read: its items joined by " / " (as tests/unit/insights/CareNavigatorProfile.test.jsx reads it). */
const crumbText = () =>
  [...screen.getByRole('navigation', { name: 'Breadcrumb' }).querySelectorAll('li')].map((li) => squash(li.textContent).replace(/^\/\s*/, '')).join(' / ');

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  resetBrowserState();
});

describe('the recurrence case route title', () => {
  // @spec UI-NAV-ROUTE-013
  // @spec UI-DS-LABEL-044
  it('is the case label in the browser title and the breadcrumb once the case is loaded', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });

    expect(document.title).toBe(`${CASE_LABEL} · Groundline`);
    expect(crumbText()).toBe(`Recurrence cases / ${CASE_LABEL}`);
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Recurrence cases' }).getAttribute('href')).toBe('#/recurrence');
    expect(squash(crumbs.textContent)).not.toContain(CASE_ID);
    expect(document.title).not.toContain(CN_RECORDED_NAME);
  });

  // @spec UI-NAV-ROUTE-013, UI-NAV-ROUTE-045
  it('is "Recurrence case" before the case read answers, never the raw ID, then the case label', async () => {
    expect(routeById('recurrenceCase').title({ id: CASE_ID })).toBe('Recurrence case');

    const pending = deferred();
    await openCasePage({ role: 'qa_lead', responders: { [CASE_ID]: pending } });
    expect(document.title).toBe('Recurrence case · Groundline');
    expect(crumbText()).toBe('Recurrence cases / Recurrence case');

    pending.release(reply(200, { data: caseRecord('open', { allowedActions: [LOG] }), meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
    await settle(60);
    expect(document.title).toBe(`${CASE_LABEL} · Groundline`);
    expect(crumbText()).toBe(`Recurrence cases / ${CASE_LABEL}`);
  });
});
