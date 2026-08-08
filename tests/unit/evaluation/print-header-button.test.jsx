// App-level tests for the evaluation page header's Print button (sub-slice
// 10b, area B11): the header of src/evaluation/EvaluationPage.jsx carries
// Print for every role once the print view ships, and activating it opens
// `#/evaluations/{id}/print` for that evaluation in the same tab, where the
// chrome-less print view (src/evaluation/PrintView.jsx) takes the page.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/, so the imports below are relative to
// that final place. The same pre-flight updates the slice-3 assertion "no
// Print button" in tests/unit/evaluation/EvaluationPage.test.jsx (decision
// G52 ends with slice 10).
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header:
// "The header carries Print, which opens the print view"; Build Slices row
// 10; Decisions row "Header controls before their targets exist") and
// decisions G244 and G250 of docs/research/slice10/decisions-10.md (Print
// navigates in the same tab; the route is guarded and deep-linkable).
//
// DOM contract beyond tests/helpers/ui/evaluation-projections.js:
//   - Print is a control named exactly "Print" in the page header
//     (pageHeader()), a button or a button-styled link, outside the More
//     actions menu;
//   - the print view renders inside main#main-content without the top bar
//     (no `banner` landmark) and its footer carries
//     [data-print-section="footer"] (PrintView.test.jsx).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  careNavigatorRecord,
  closeEvaluationPage,
  closedRecord,
  EVAL_ID,
  openEvaluationPage,
  pageHeader,
  ROLE_KEYS,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

let openSpy;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
  closeEvaluationPage();
  openSpy.mockRestore();
});

/** The header's Print control: a button, or a button-styled link, named exactly "Print". */
function headerPrint() {
  const header = pageHeader();
  expect(header, 'the evaluation page header').not.toBeNull();
  const scope = within(header);
  return scope.queryByRole('button', { name: 'Print' }) ?? scope.queryByRole('link', { name: 'Print' });
}

async function activate(control) {
  await act(async () => {
    fireEvent.click(control);
  });
  await settle(40);
}

describe('the header Print button', () => {
  // @spec UI-PAGE-HEADER-015
  it.each(ROLE_KEYS)('is in the evaluation page header for the %s role', async (role) => {
    await openEvaluationPage({ role, records: [withOperations()], careNavigators: [careNavigatorRecord()] });
    const print = headerPrint();
    expect(print, `Print in the header for ${role}`).not.toBeNull();
    expect(print.closest('[role="menu"]'), 'Print sits in the header, not inside the More actions menu').toBeNull();
  });

  // @spec UI-PAGE-HEADER-015
  it('is in the header of a closed record with no allowed action, where no More actions menu is shown', async () => {
    await openEvaluationPage({ role: 'program_director', records: [closedRecord()], careNavigators: [careNavigatorRecord()] });
    expect(headerPrint()).not.toBeNull();
  });

  // @spec UI-PAGE-HEADER-018
  it.each([
    ['qa_lead', EVAL_ID],
    ['ops_personnel', 'EV-2077'],
  ])('opens #/evaluations/{id}/print for that evaluation in the same tab (%s, %s)', async (role, id) => {
    const page = await openEvaluationPage({ role, records: [withOperations({ id })], careNavigators: [careNavigatorRecord()] });
    expect(screen.queryByRole('banner'), 'the evaluation page has its top bar').not.toBeNull();

    await activate(headerPrint());

    expect(window.location.hash).toBe(`#/evaluations/${id}/print`);
    expect(openSpy, 'the print view opens in the same tab (G250)').not.toHaveBeenCalled();
    // The print view replaced the page: no top bar, and the view shows that evaluation.
    expect(screen.queryByRole('banner')).toBeNull();
    const header = document.querySelector('[data-print-section="header"]');
    expect(header, 'the print view header').not.toBeNull();
    expect(header.textContent).toContain(id);
    expect(page.fake.requests.some((r) => r.path.startsWith('/api/evaluations/') && r.path !== `/api/evaluations/${id}`)).toBe(false);
  });
});
