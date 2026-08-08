// App-level tests for the states of the evaluation print view,
// src/evaluation/PrintView.jsx (sub-slice 10b, area B11): the view runs
// inside the shell's boot and session state machine (no record read before
// the bootstrap), shows the record guard message as a plain page for a
// reader without the capability and for a `403` or `404` read, shows IAM's
// re-authentication dialog outside the printed region when the session
// expires, shows "Preparing the print view" with Print disabled while the
// record loads, and a load failure with Retry and nothing to print.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Print
// View: Guards and Loading; Results, Errors, and Conflicts for the read
// failure wording: error.message as written, Retry), the
// shell-and-navigation design (Boot and Session States; the record guard
// message; UI-NAV-SHELL-031's print rule hides everything outside
// main#main-content) and the identity-access design (Client behavior:
// re-authentication).
//
// The signed-out half of the guards (the route captured as `next`, sign-in
// shown, the print view after sign-in) and the print-media half of the
// re-authentication dialog run in a real browser:
// tests/e2e/print-view.spec.js.
//
// Every role holds `evaluation.read` (IAM capability matrix), so the
// missing-capability guard is exercised with a signed-in user whose
// `capabilities` lack it: authMeFor of tests/helpers/ui/work-item-fixtures.js
// is wrapped below to drop one capability while `dropCapability.value` is set.
//
// DOM contract: as tests/unit/evaluation/PrintView.test.jsx (the
// `data-print-section` parts, the "Print" button); the re-authentication
// dialog is IAM's "Sign in again" (src/shell/ReauthDialog.jsx).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name, MRN and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, networkError, reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  careNavigatorRecord,
  closeEvaluationPage,
  closedRecord,
  EVAL_ID,
  GUARD_MESSAGE,
  mainRegion,
  openEvaluationPage,
  squash,
  STORE_EPOCH,
} from '../../helpers/ui/evaluation-projections.js';

vi.setConfig({ testTimeout: 30000 });

const dropCapability = vi.hoisted(() => ({ value: null }));
vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authMeFor: (role) => {
      const body = actual.authMeFor(role);
      if (dropCapability.value) body.data.user.capabilities = body.data.user.capabilities.filter((c) => c !== dropCapability.value);
      return body;
    },
  };
});

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PRINT_HASH = `#/evaluations/${EVAL_ID}/print`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const PREPARING = 'Preparing the print view';
const NOT_PERMITTED = 'This page is not available for your role';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  dropCapability.value = null;
  closeEvaluationPage();
  page = undefined;
});

async function openPrint(options) {
  page = await openEvaluationPage({ careNavigators: [careNavigatorRecord()], hash: PRINT_HASH, ...options });
  return page;
}

function parts() {
  return [...document.querySelectorAll('[data-print-section]')];
}

/** The view's Print button, or null. */
function printControl() {
  return within(mainRegion()).queryByRole('button', { name: 'Print' });
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

function mainText() {
  return squash(mainRegion()?.textContent);
}

function dialogWith(text) {
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => (d.textContent ?? '').includes(text));
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

function expectPlainPage() {
  expect(screen.queryByRole('banner'), 'no top bar').toBeNull();
  expect(screen.queryAllByRole('navigation'), 'no navigation').toEqual([]);
}

// ---------------------------------------------------------------------------

describe('inside the shell', () => {
  // @spec UI-PAGE-PRINT-001
  it('serves #/evaluations/{id}/print after the boot: the record is read only once the bootstrap has loaded', async () => {
    await openPrint({ role: 'qa_lead', records: [closedRecord()] });
    expect(window.location.hash).toBe(PRINT_HASH);
    expect(document.querySelector('[data-print-section="header"]'), 'the print view').not.toBeNull();
    const paths = page.fake.paths();
    const bootstrapAt = paths.indexOf('GET /api/bootstrap');
    const recordAt = paths.indexOf(`GET ${RECORD_PATH}`);
    expect(bootstrapAt, 'the bootstrap was read').toBeGreaterThanOrEqual(0);
    expect(recordAt, 'the record was read').toBeGreaterThan(bootstrapAt);
  });
});

describe('guards', () => {
  // @spec UI-PAGE-PRINT-004
  it('shows the record guard message as a plain page when the reader lacks the capability, and reads no record', async () => {
    dropCapability.value = 'evaluation.read';
    await openPrint({ role: 'qa_lead', records: [closedRecord()] });
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(mainText()).not.toContain(squash(NOT_PERMITTED));
    expect(parts(), 'nothing to print').toEqual([]);
    expect(page.fake.requestsTo('GET', RECORD_PATH)).toEqual([]);
    expectPlainPage();
  });

  // @spec UI-PAGE-PRINT-004
  it.each([
    [404, 'NOT_FOUND', 'Evaluation not found.'],
    [403, 'FORBIDDEN', 'You cannot read this evaluation.'],
  ])('shows the record guard message as a plain page when the read returns %s', async (status, code, message) => {
    const refusal = () => replyError(status, code, message);
    await openPrint({ role: 'ops_personnel', responders: { [EVAL_ID]: [refusal(), refusal(), refusal()] } });
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(mainText()).not.toContain(squash(message));
    expect(parts(), 'nothing to print').toEqual([]);
    expect(printControl(), 'no Print on the guard page').toBeNull();
    expectPlainPage();
  });

  // @spec UI-PAGE-PRINT-005
  it("shows IAM's re-authentication dialog when the session expires, outside the printed main region", async () => {
    await openPrint({
      role: 'qa_lead',
      records: [closedRecord()],
      responders: { [EVAL_ID]: [replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' })] },
    });
    const dialog = dialogWith('Sign in again');
    expect(dialog, 'the "Sign in again" dialog').not.toBeNull();
    // UI-NAV-SHELL-031's print rule paints nothing outside main#main-content, so the dialog never prints.
    expect(mainRegion().contains(dialog)).toBe(false);
    expect(dialog.contains(mainRegion())).toBe(false);
  });
});

describe('loading and failure', () => {
  // @spec UI-PAGE-PRINT-006
  it('shows "Preparing the print view" with the Print button disabled until the record and its timeline have loaded', async () => {
    const record = closedRecord();
    const pending = deferred();
    await openPrint({ role: 'qa_lead', records: [record], responders: { [EVAL_ID]: pending } });
    expect(mainText()).toContain(squash(PREPARING));
    const waiting = printControl();
    expect(waiting, 'Print is shown while loading').not.toBeNull();
    expect(isDisabled(waiting), 'Print is disabled while loading').toBe(true);
    expect(parts(), 'no content before the record arrives').toEqual([]);

    await act(async () => {
      pending.release(reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
    });
    await settle(40);
    expect(mainText()).not.toContain(squash(PREPARING));
    expect(isDisabled(printControl()), 'Print is enabled once loaded').toBe(false);
    expect(document.querySelector('[data-print-section="timeline"]')).not.toBeNull();
  });

  // @spec UI-PAGE-PRINT-007
  it('shows the load error with Retry and nothing to print, and Retry reads the record again', async () => {
    const message = 'The evaluation could not be read. Nothing was changed.';
    const failure = () => replyError(500, 'INTERNAL_ERROR', message);
    await openPrint({ role: 'qa_lead', records: [closedRecord()], responders: { [EVAL_ID]: [failure(), failure(), failure()] } });
    expect(within(mainRegion()).getByText(message, { exact: true })).toBeInTheDocument();
    const print = printControl();
    expect(print === null || isDisabled(print), 'nothing to print').toBe(true);
    expect(parts()).toEqual([]);

    const reads = page.fake.requestsTo('GET', RECORD_PATH).length;
    page.server.queues.set(EVAL_ID, []);
    await act(async () => {
      fireEvent.click(within(mainRegion()).getByRole('button', { name: 'Retry' }));
    });
    await settle(40);
    expect(page.fake.requestsTo('GET', RECORD_PATH).length).toBeGreaterThan(reads);
    expect(document.querySelector('[data-print-section="header"]'), 'the print view after Retry').not.toBeNull();
    expect(within(mainRegion()).queryByText(message, { exact: true })).toBeNull();
  });

  // @spec UI-PAGE-PRINT-007
  it('shows the error with Retry, not the record guard, when the read fails at the network level', async () => {
    await openPrint({ role: 'program_director', responders: { [EVAL_ID]: [networkError(), networkError(), networkError()] } });
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(mainText()).not.toContain(squash(GUARD_MESSAGE));
    expect(parts()).toEqual([]);
  });
});
