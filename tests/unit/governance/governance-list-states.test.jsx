// App-level tests for the load states of the governance and history lists
// (sub-slice 9, area A4): RequestList, ChangeSetList and HistoryList of
// src/governance/GovernanceLists.jsx on the shared src/work/DataTable.jsx,
// shown by the inbox at #/governance (GovernanceInbox, G202) and by SLA
// settings at #/sla/settings (SlaSettingsPage, area A7, G203: the
// configuration history list and the program's read-only request and change
// set lists). Each list shows the Skeleton only while its first load is
// pending; its empty text ("No open requests", "No change sets", "No
// configuration changes yet") once a load returns no item; and on a failed
// load the error EmptyState with Retry, announced assertively, with no row of
// an earlier read and no empty text.
//
// Staged under tests/_pending/slice9/unit/governance/; the sub-slice 9
// pre-flight moves it to tests/unit/governance/, so the relative imports below
// are written for that final place (the helper moves to
// tests/helpers/ui/governance-fixtures.js at the same time).
//
// Expected behavior comes from the SLA design (UI States: "Governance and
// history lists"), docs/research/slice9/decisions-9.md (G202 the two inbox
// lists and their empty texts, G203 the history list on SLA settings) and the
// design-system design (Feedback: Skeleton only for a first load, never in
// place of an error; failures announced through assertive live regions).
//
// Citations: SLA-UI-010 to 014 close in slice 9 (the history half also needs
// area A7's SLA settings page). Partial in slice 9, markers kept:
// UI-DS-FEED-011, UI-DS-FEED-012 and UI-DS-A11Y-022 (slice 11, G148).
// UI-DS-FEED-011's later-load half is not tested here: whether a `program`
// change starts a new first load is not fixed by any design, and the live
// client's `?ids=` refetches answer from the store.
//
// Assumptions where no design fixes the detail: the inbox lists are the
// sections headed "SLA configuration requests" and "Breach category change
// sets" (the helper's DOM contract); the history list is located on SLA
// settings by its read and its texts, since its heading is not yet named.
//
// Vitest project 'ui' (jsdom). Test data only: every name, reason and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import {
  CHANGE_SET_PATH,
  changeSetRecord,
  closeGovernancePage,
  GOV_AT,
  governanceList,
  HISTORY_PATH,
  historyEntry,
  listPage,
  openGovernancePage,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  REQUEST_PATH,
  requestRecord,
  TWO_PROGRAMS,
} from '../../helpers/ui/governance-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const REQUESTS = 'SLA configuration requests';
const CHANGE_SETS = 'Breach category change sets';
const NO_REQUESTS = 'No open requests';
const NO_SETS = 'No change sets';
const NO_HISTORY = 'No configuration changes yet';
const PROPOSERS = ['program_director', 'administrator'];
const FAILURE = 'The governance items could not be read. Nothing was changed.';
const HISTORY_FAILURE = 'The configuration history could not be read. Nothing was changed.';

const PENDING = requestRecord('pending_approval', { requestedAtIso: GOV_AT.t4 });
const SET_PENDING = changeSetRecord('pending_approval', { requestedAtIso: GOV_AT.t3 });
/** A pending request of the second program, so the earlier read lists two rows. */
const FOREIGN_PENDING = requestRecord('pending_approval', { programCode: OTHER_PROGRAM_CODE, subject: 'sla_config', requestedAtIso: GOV_AT.t5 });
const ENTRY = historyEntry({ activatedAtIso: GOV_AT.t6 });

const LIST_KEY = { [REQUESTS]: `GET ${REQUEST_PATH}`, [CHANGE_SETS]: `GET ${CHANGE_SET_PATH}` };
/** The detail route prefix of a list: routeFor with a one-character ID, that character dropped (an empty ID gives no route). */
const hrefPrefix = (title) => HREF[title]('x').slice(0, -1);
const HREF = {
  [REQUESTS]: (id) => routeFor({ type: 'sla_configuration_request', id }),
  [CHANGE_SETS]: (id) => routeFor({ type: 'breach_category_change_set', id }),
};
const RECORD = { [REQUESTS]: PENDING, [CHANGE_SETS]: SET_PENDING };
const OTHER = { [REQUESTS]: CHANGE_SETS, [CHANGE_SETS]: REQUESTS };
const EMPTY_TEXT = { [REQUESTS]: NO_REQUESTS, [CHANGE_SETS]: NO_SETS };

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeGovernancePage();
  page = undefined;
});

function click(element) {
  return act(async () => {
    fireEvent.click(element);
  });
}

/** The text with every whitespace run collapsed to one space, so multi-word texts still match. */
function textOf(element) {
  return String(element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function skeletonsIn(root) {
  return root ? root.querySelectorAll('[data-slot="skeleton"]').length : 0;
}

function spinnersIn(root) {
  return root ? root.querySelectorAll('[data-slot="spinner"]').length : 0;
}

/** The detail links of a list section, one per row (cards or table). */
function itemLinks(title) {
  const section = governanceList(title);
  return section ? [...section.querySelectorAll(`a[href^="${hrefPrefix(title)}"]`)] : [];
}

/** The assertive region inside `root` that holds `text`, or null. */
function assertiveWith(root, text) {
  const regions = [...root.querySelectorAll('[role="alert"], [aria-live="assertive"]')];
  return regions.find((r) => textOf(r).includes(text)) ?? null;
}

async function release(gate, responder) {
  await act(async () => {
    gate.release(responder);
  });
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('loading', () => {
  // @spec SLA-UI-010, UI-DS-FEED-011
  it.each(PROPOSERS)('shows, for a %s, a skeleton in each inbox list only while its first load is pending', async (role) => {
    const requestGate = deferred();
    const setGate = deferred();
    page = await openGovernancePage({
      role,
      // One gate per list: every read of that list waits for it, so a repeated first read cannot slip past.
      responses: { [LIST_KEY[REQUESTS]]: requestGate, [LIST_KEY[CHANGE_SETS]]: setGate },
    });

    for (const title of [REQUESTS, CHANGE_SETS]) {
      const section = governanceList(title);
      expect(section, `the "${title}" list while loading`).not.toBeNull();
      expect(skeletonsIn(section), `${title}: skeleton while the first load is pending`).toBeGreaterThan(0);
      expect(textOf(section)).not.toContain(EMPTY_TEXT[title]);
      expect(itemLinks(title)).toHaveLength(0);
    }

    await release(requestGate, listPage([PENDING]));
    expect(skeletonsIn(governanceList(REQUESTS)), 'no skeleton once the request list has loaded').toBe(0);
    expect(itemLinks(REQUESTS)).toHaveLength(1);
    expect(skeletonsIn(governanceList(CHANGE_SETS)), 'the change set list is still on its first load').toBeGreaterThan(0);

    await release(setGate, listPage([SET_PENDING]));
    expect(skeletonsIn(governanceList(CHANGE_SETS))).toBe(0);
    expect(itemLinks(CHANGE_SETS)).toHaveLength(1);
  });

  // @spec SLA-UI-010, UI-DS-FEED-011
  it('shows a skeleton on SLA settings while the configuration history first loads, and the history once it has', async () => {
    const gate = deferred();
    page = await openGovernancePage({ role: 'qa_lead', path: '#/sla/settings', history: [], responses: { [`GET ${HISTORY_PATH}`]: gate } });

    expect(page.listRequests(HISTORY_PATH).length, 'the history read was sent').toBeGreaterThan(0);
    expect(skeletonsIn(mainRegion()), 'skeleton while the history read is pending').toBeGreaterThan(0);
    expect(textOf(mainRegion())).not.toContain(NO_HISTORY);

    await release(gate, listPage([]));
    expect(skeletonsIn(mainRegion())).toBe(0);
    expect(textOf(mainRegion())).toContain(NO_HISTORY);
  });
});

describe('empty lists', () => {
  // @spec SLA-UI-011
  it.each(PROPOSERS)('shows "No open requests" in the request list of a %s when the read returns no request', async (role) => {
    page = await openGovernancePage({ role, requests: [], changeSets: [SET_PENDING] });
    const section = governanceList(REQUESTS);
    expect(section).not.toBeNull();
    expect(textOf(section)).toContain(NO_REQUESTS);
    expect(section.querySelector('table')).toBeNull();
    expect(itemLinks(CHANGE_SETS)).toHaveLength(1);
  });

  // @spec SLA-UI-012
  it.each(PROPOSERS)('shows "No change sets" in the change set list of a %s when the read returns no change set', async (role) => {
    page = await openGovernancePage({ role, requests: [PENDING], changeSets: [] });
    const section = governanceList(CHANGE_SETS);
    expect(section).not.toBeNull();
    expect(textOf(section)).toContain(NO_SETS);
    expect(section.querySelector('table')).toBeNull();
    expect(itemLinks(REQUESTS)).toHaveLength(1);
  });

  // @spec SLA-UI-012
  it("shows a Program Director \"No change sets\" when the only change set is another user's draft", async () => {
    const othersDraft = changeSetRecord('draft', { by: 'administrator', requestedAtIso: GOV_AT.t5 });
    page = await openGovernancePage({ role: 'program_director', requests: [PENDING], changeSets: [othersDraft] });
    expect(textOf(governanceList(CHANGE_SETS))).toContain(NO_SETS);
  });

  // @spec SLA-UI-013
  it('shows "No configuration changes yet" on SLA settings when the history read returns no entry', async () => {
    page = await openGovernancePage({ role: 'qa_lead', path: '#/sla/settings', history: [] });
    const reads = page.listRequests(HISTORY_PATH);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.at(-1).get('programCode')).toBe(PROGRAM_CODE);
    expect(textOf(mainRegion())).toContain(NO_HISTORY);
  });

  // @spec SLA-UI-013
  it('does not show "No configuration changes yet" when the program has a history entry', async () => {
    page = await openGovernancePage({ role: 'qa_lead', path: '#/sla/settings', history: [ENTRY] });
    expect(page.listRequests(HISTORY_PATH).length).toBeGreaterThan(0);
    expect(textOf(mainRegion())).not.toContain(NO_HISTORY);
  });
});

describe('load failures', () => {
  // @spec SLA-UI-014, UI-DS-FEED-012, UI-DS-A11Y-022
  it.each([REQUESTS, CHANGE_SETS])(
    'shows the "%s" read failure as an assertive error with Retry, no rows, no empty text and no skeleton, beside the other list, and Retry loads it',
    async (title) => {
      page = await openGovernancePage({
        role: 'administrator',
        requests: [PENDING],
        changeSets: [SET_PENDING],
        responses: { [LIST_KEY[title]]: replyError(500, 'INTERNAL_ERROR', FAILURE) },
      });

      const section = governanceList(title);
      expect(section, `the "${title}" list`).not.toBeNull();
      expect(assertiveWith(section, FAILURE), 'the failure message in an assertive region').not.toBeNull();
      const retry = within(section).getByRole('button', { name: 'Retry' });
      expect(itemLinks(title), 'no stale or default rows').toHaveLength(0);
      expect(textOf(section)).not.toContain(EMPTY_TEXT[title]);
      expect(skeletonsIn(section), 'no skeleton in place of the error').toBe(0);
      expect(spinnersIn(section), 'no spinner in place of the error').toBe(0);
      expect(itemLinks(OTHER[title]), 'the other list still loads').toHaveLength(1);

      const reads = page.listRequests(LIST_KEY[title].slice(4)).length;
      page.respond(LIST_KEY[title], null);
      await click(retry);
      await settle(40);
      expect(page.listRequests(LIST_KEY[title].slice(4)).length).toBeGreaterThan(reads);
      expect(itemLinks(title).map((a) => a.getAttribute('href'))).toEqual([HREF[title](RECORD[title].id)]);
      expect(within(governanceList(title)).queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(assertiveWith(governanceList(title), FAILURE)).toBeNull();
    },
  );

  // @spec SLA-UI-014
  it("shows the error, not the earlier read's rows, when the request list read for a new program fails", async () => {
    page = await openGovernancePage({
      role: 'administrator',
      programs: TWO_PROGRAMS,
      requests: [PENDING, FOREIGN_PENDING],
      changeSets: [SET_PENDING],
      responses: { [LIST_KEY[REQUESTS]]: (request, params) => (params.get('programCode') === OTHER_PROGRAM_CODE ? replyError(500, 'INTERNAL_ERROR', FAILURE) : undefined) },
    });
    expect(itemLinks(REQUESTS)).toHaveLength(2);

    await page.navigateTo(`#/governance?program=${OTHER_PROGRAM_CODE}`);
    expect(page.listRequests(REQUEST_PATH).at(-1).get('programCode')).toBe(OTHER_PROGRAM_CODE);
    const section = governanceList(REQUESTS);
    expect(within(section).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(itemLinks(REQUESTS), 'no row of the earlier read').toHaveLength(0);
    expect(textOf(section)).not.toContain(NO_REQUESTS);
  });

  // @spec SLA-UI-014, UI-DS-FEED-012, UI-DS-A11Y-022
  it('shows a failed history read on SLA settings as an assertive error with Retry, never "No configuration changes yet", and Retry loads it', async () => {
    page = await openGovernancePage({
      role: 'qa_lead',
      path: '#/sla/settings',
      history: [ENTRY],
      responses: { [`GET ${HISTORY_PATH}`]: replyError(500, 'INTERNAL_ERROR', HISTORY_FAILURE) },
    });

    const main = mainRegion();
    const alert = assertiveWith(main, HISTORY_FAILURE);
    expect(alert, 'the failure message in an assertive region').not.toBeNull();
    expect(textOf(main)).not.toContain(NO_HISTORY);
    expect(skeletonsIn(main), 'no skeleton in place of the error').toBe(0);
    expect(spinnersIn(main), 'no spinner in place of the error').toBe(0);
    const host = alert.closest('section') ?? alert.parentElement;
    const retry = within(host).getByRole('button', { name: 'Retry' });

    const reads = page.listRequests(HISTORY_PATH).length;
    page.respond(`GET ${HISTORY_PATH}`, null);
    await click(retry);
    await settle(40);
    expect(page.listRequests(HISTORY_PATH).length).toBeGreaterThan(reads);
    expect(assertiveWith(mainRegion(), HISTORY_FAILURE)).toBeNull();
    expect(textOf(mainRegion())).not.toContain(NO_HISTORY);
  });
});
