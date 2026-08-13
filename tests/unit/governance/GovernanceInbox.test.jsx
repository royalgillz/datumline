// App-level tests for the governance inbox at #/governance (sub-slice 9, area
// A4; decision G202): src/governance/GovernanceInbox.jsx exporting
// GovernanceInbox, registered in src/shell/RoutedPage.jsx PAGE_COMPONENTS as
// `governance` (area A9), with the lists of src/governance/GovernanceLists.jsx
// (RequestList, ChangeSetList) on the shared src/work/DataTable.jsx. The page
// shows two lists, "SLA configuration requests" and "Breach category change
// sets": open items (`pending_approval`, `scheduled`) first in
// `requestedAtIso` order, then decided items newest first, and for a Program
// Director their own draft change set at the top; columns Status, Subject,
// Program, Requested by, Requested and Activation; each row links to its detail
// page and shows the item ID in the ID font; the only query parameter is
// `program`; "New request" for Program Directors and Administrators opens
// #/sla/settings, where the proposal Sheet lives (G203, G204).
//
// Staged under tests/_pending/slice9/unit/governance/; the sub-slice 9
// pre-flight moves it to tests/unit/governance/, so the relative imports below
// are written for that final place (the helper moves to
// tests/helpers/ui/governance-fixtures.js at the same time).
//
// Expected behavior comes from docs/research/slice9/decisions-9.md (G202 the
// inbox contents and URL, G205 the item zone for `activationAtIso`, G207 the
// governance label maps), the SLA design (SLA Configuration Governance and
// Breach Category Governance: statuses, requester; Read Access: drafts for
// their owner and Administrators), the design-system design (Page patterns:
// administrative pages list first with a "New ..." button; IDs in the ID font
// stack; table headers `th` with `scope`; Display timezone: governance times
// in the program calendar's zone) and the shell route table (`governance`,
// title "SLA governance").
//
// Citations: the inbox specs SLA-SCREEN-001 to 004 (G200, G202: lists,
// columns, order, the draft row, the `program` parameter). Partial in slice 9, markers kept: UI-DS-PAGE-004 (the slice-10
// organization, master data and users halves), UI-DS-STYLE-003 and
// UI-DS-A11Y-004 (slice 11, G148).
//
// Assumptions where no design fixes the detail: the column headers read
// Status, Subject, Program, Requested by, Requested and Activation (compared
// without case); the Program cell names the program by its code or its
// bootstrap name; the row's ID is the text of an element in the row; the
// change set ordering times (`createdAtIso`, `updatedAtIso`) agree with each
// other in every fixture, so any of them may order the list.
//
// Vitest project 'ui' (jsdom). Test data only: every name, reason and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { GOVERNANCE_STATUS_LABELS, GOVERNANCE_SUBJECT_LABELS, label } from '../../../src/ui/labels.js';
import { closestMonospace } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import {
  CHANGE_SET_PATH,
  changeSetRecord,
  closeGovernancePage,
  GOV_AT,
  governanceList,
  ITEM_ZONE,
  OTHER_PROGRAM_CODE,
  openGovernancePage,
  PEOPLE,
  PROGRAM_ZONE,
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
const HEADERS = ['status', 'subject', 'program', 'requested by', 'requested', 'activation'];
const PROPOSERS = ['program_director', 'administrator'];

/** Configuration requests in a stored order that is neither the open-first order nor time order. */
const ACTIVATED = requestRecord('activated', { subject: 'calendar', requestedAtIso: GOV_AT.t1 });
const PENDING = requestRecord('pending_approval', { subject: 'sla_config', requestedAtIso: GOV_AT.t4 });
const REJECTED = requestRecord('rejected', { subject: 'sla_config', requestedAtIso: GOV_AT.t3 });
const SCHEDULED = requestRecord('scheduled', { subject: 'calendar', requestedAtIso: GOV_AT.t2, by: 'administrator' });
const WITHDRAWN = requestRecord('withdrawn', { subject: 'calendar', requestedAtIso: GOV_AT.t5 });
const STORED_REQUESTS = [ACTIVATED, PENDING, REJECTED, SCHEDULED, WITHDRAWN];
/** Open in requestedAtIso order, then decided newest first. */
const REQUEST_ORDER = [SCHEDULED, PENDING, WITHDRAWN, REJECTED, ACTIVATED].map((r) => r.id);

/** Change sets: the Program Director's own draft is the newest record but must lead even among open items. */
const SET_ACTIVATED = changeSetRecord('activated', { requestedAtIso: GOV_AT.t1 });
const SET_PENDING = changeSetRecord('pending_approval', { requestedAtIso: GOV_AT.t2 });
const SET_REJECTED = changeSetRecord('rejected', { requestedAtIso: GOV_AT.t4 });
const OWN_DRAFT = changeSetRecord('draft', { requestedAtIso: GOV_AT.t6 });
const STORED_SETS = [SET_ACTIVATED, SET_REJECTED, OWN_DRAFT, SET_PENDING];

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeGovernancePage();
  page = undefined;
});

async function open(options) {
  page = await openGovernancePage({ requests: STORED_REQUESTS, changeSets: STORED_SETS, ...options });
  return page;
}

function click(element) {
  return act(async () => {
    fireEvent.click(element);
  });
}

function listTable(title) {
  return governanceList(title)?.querySelector('table') ?? null;
}

function headerTexts(title) {
  return within(listTable(title))
    .getAllByRole('columnheader')
    .map((th) => squash(th.textContent).toLowerCase());
}

function bodyRows(title) {
  return within(listTable(title))
    .getAllByRole('row')
    .filter((row) => within(row).queryAllByRole('cell').length > 0);
}

function cellUnder(title, row, name) {
  const index = headerTexts(title).indexOf(name);
  expect(index, `the column "${name}" of ${title}`).toBeGreaterThanOrEqual(0);
  return within(row).getAllByRole('cell')[index];
}

const requestHref = (id) => routeFor({ type: 'sla_configuration_request', id });
const changeSetHref = (id) => routeFor({ type: 'breach_category_change_set', id });

/** The trimmed text with every whitespace run collapsed to one space (the evaluation helper's squash removes all whitespace, so a multi-word label could never match). */
const squash = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** The href prefix of a detail route: routeFor returns null for an empty ID (UI-NAV-LINK), so the prefix is cut from a real href. */
const hrefPrefix = (hrefOf) => hrefOf('_').slice(0, -1);

/** The IDs of the list's rows in display order, read from each row's detail link. */
function rowIds(title, hrefOf) {
  return bodyRows(title).map((row) => {
    const link = [...row.querySelectorAll('a[href]')].find((a) => a.getAttribute('href').startsWith(hrefPrefix(hrefOf)));
    expect(link, 'each row links to its detail page').toBeTruthy();
    return decodeURIComponent(link.getAttribute('href').slice(hrefPrefix(hrefOf).length));
  });
}

function rowOf(title, hrefOf, id) {
  return bodyRows(title).find((row) => row.querySelector(`a[href="${hrefOf(id)}"]`)) ?? null;
}

/** The `time` element of `cell` for `iso`. */
function timeIn(cell, iso) {
  return cell.querySelector(`time[datetime="${iso}"]`);
}

/** The "New request" control: a button, or a link styled as one. */
function newRequestControl() {
  const main = within(mainRegion());
  return main.queryByRole('button', { name: 'New request' }) ?? main.queryByRole('link', { name: 'New request' });
}

// ---------------------------------------------------------------------------

describe('the inbox at #/governance', () => {
  // @spec SLA-SCREEN-001, UI-DS-LABEL-066
  it.each(PROPOSERS)('shows, for a %s, the request and change set lists under one h1 with the Status, Subject, Program, Requested by, Requested and Activation columns', async (role) => {
    await open({ role });

    const h1s = mainRegion().querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe('SLA governance');

    for (const title of [REQUESTS, CHANGE_SETS]) {
      expect(governanceList(title), `the "${title}" list`).not.toBeNull();
      expect(headerTexts(title)).toEqual(HEADERS);
    }
  });

  // @spec SLA-SCREEN-002
  it('lists configuration requests open first in requested order, then decided newest first', async () => {
    await open({ role: 'administrator' });
    expect(rowIds(REQUESTS, requestHref)).toEqual(REQUEST_ORDER);
  });

  // @spec SLA-SCREEN-002
  it("puts the Program Director's own draft change set first, then open sets, then decided sets newest first", async () => {
    await open({ role: 'program_director' });
    expect(rowIds(CHANGE_SETS, changeSetHref)).toEqual([OWN_DRAFT.id, SET_PENDING.id, SET_REJECTED.id, SET_ACTIVATED.id]);
    expect(squash(cellUnder(CHANGE_SETS, rowOf(CHANGE_SETS, changeSetHref, OWN_DRAFT.id), 'status').textContent)).toContain(
      label(GOVERNANCE_STATUS_LABELS, 'draft'),
    );
  });

  // @spec SLA-SCREEN-003
  it('fills each request column: status and subject labels, the program, the requester name, the requested time in the program zone, and "On approval" or the activation time in the item zone', async () => {
    await open({ role: 'administrator' });

    const pending = rowOf(REQUESTS, requestHref, PENDING.id);
    expect(squash(cellUnder(REQUESTS, pending, 'status').textContent)).toContain(label(GOVERNANCE_STATUS_LABELS, 'pending_approval'));
    expect(squash(cellUnder(REQUESTS, pending, 'subject').textContent)).toContain(label(GOVERNANCE_SUBJECT_LABELS, 'sla_config'));
    expect(squash(cellUnder(REQUESTS, pending, 'program').textContent)).toMatch(/haven/i);
    expect(squash(cellUnder(REQUESTS, pending, 'requested by').textContent)).toContain(PEOPLE.program_director.name);
    const requested = timeIn(cellUnder(REQUESTS, pending, 'requested'), PENDING.requestedAtIso);
    expect(requested, 'the requested time').not.toBeNull();
    expect(requested.getAttribute('title')).toBe(formatDateTime(PENDING.requestedAtIso, { timeZone: PROGRAM_ZONE }));
    expect(squash(cellUnder(REQUESTS, pending, 'activation').textContent)).toBe('On approval');

    const scheduled = rowOf(REQUESTS, requestHref, SCHEDULED.id);
    expect(squash(cellUnder(REQUESTS, scheduled, 'subject').textContent)).toContain(label(GOVERNANCE_SUBJECT_LABELS, 'calendar'));
    expect(squash(cellUnder(REQUESTS, scheduled, 'requested by').textContent)).toContain(PEOPLE.administrator.name);
    const activation = timeIn(cellUnder(REQUESTS, scheduled, 'activation'), GOV_AT.ACTIVATION);
    expect(activation, 'the activation time').not.toBeNull();
    expect(activation.getAttribute('title')).toBe(formatDateTime(GOV_AT.ACTIVATION, { timeZone: ITEM_ZONE }));
  });

  // @spec UI-DS-STYLE-003
  it("shows each row's request or change set ID in the ID font", async () => {
    await open({ role: 'program_director' });
    for (const [title, hrefOf, records] of [
      [REQUESTS, requestHref, STORED_REQUESTS],
      [CHANGE_SETS, changeSetHref, STORED_SETS],
    ]) {
      for (const record of records) {
        const row = rowOf(title, hrefOf, record.id);
        expect(row, `${record.id} listed`).not.toBeNull();
        const holder = [...row.querySelectorAll('*')].find((el) => squash(el.textContent) === record.id);
        expect(holder, `${record.id} shown as its own text`).toBeTruthy();
        expect(closestMonospace(holder, row), `${record.id} in the ID font`).not.toBeNull();
      }
    }
  });

  // @spec UI-DS-A11Y-004
  it('renders every header cell of both lists as th with a scope', async () => {
    await open({ role: 'administrator' });
    for (const title of [REQUESTS, CHANGE_SETS]) {
      const headers = within(listTable(title)).getAllByRole('columnheader');
      expect(headers.length).toBe(HEADERS.length);
      for (const th of headers) {
        expect(th.tagName).toBe('TH');
        expect(['col', 'row', 'colgroup', 'rowgroup']).toContain(th.getAttribute('scope'));
      }
    }
  });
});

describe('list first, with "New request"', () => {
  // @spec UI-DS-PAGE-004, SLA-SCREEN-001
  it.each(PROPOSERS)('shows a %s the lists first, with no form open, and a "New request" control that opens SLA settings', async (role) => {
    await open({ role });

    expect(listTable(REQUESTS)).not.toBeNull();
    const main = within(mainRegion());
    expect(main.queryAllByRole('textbox'), 'no form is open on arrival').toHaveLength(0);
    expect(main.queryByRole('dialog')).toBeNull();

    const control = newRequestControl();
    expect(control, '"New request"').not.toBeNull();
    await click(control);
    expect(window.location.hash.startsWith('#/sla/settings')).toBe(true);
  });
});

describe('the program parameter', () => {
  // @spec SLA-SCREEN-004
  it('sends ?program= to both list reads as programCode and lists only that program', async () => {
    const foreign = requestRecord('pending_approval', { programCode: OTHER_PROGRAM_CODE, requestedAtIso: GOV_AT.t6 });
    const p = await open({
      role: 'administrator',
      programs: TWO_PROGRAMS,
      path: `#/governance?program=${OTHER_PROGRAM_CODE}`,
      requests: [...STORED_REQUESTS, foreign],
    });

    const requestReads = p.listRequests(REQUEST_PATH);
    const setReads = p.listRequests(CHANGE_SET_PATH);
    expect(requestReads.length).toBeGreaterThan(0);
    expect(setReads.length).toBeGreaterThan(0);
    for (const params of [...requestReads, ...setReads]) expect(params.get('programCode')).toBe(OTHER_PROGRAM_CODE);
    expect(rowIds(REQUESTS, requestHref)).toEqual([foreign.id]);
  });
});

// Slice 9 closure, marker pass: the parameter's absence and the program choice
// as a history replace (SLA-SCREEN-004).
describe('the program choice', () => {
  // @spec SLA-SCREEN-004
  it('sends no programCode without the parameter, and choosing a program replaces the history entry with ?program=', async () => {
    vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const p = await open({ role: 'administrator', programs: TWO_PROGRAMS });
    const reads = () => [...p.listRequests(REQUEST_PATH), ...p.listRequests(CHANGE_SET_PATH)];
    expect(reads().length).toBeGreaterThan(0);
    for (const params of reads()) expect(params.has('programCode'), 'no programCode without ?program=').toBe(false);

    const entries = window.history.length;
    await user.click(within(mainRegion()).getByRole('combobox', { name: /Program/ }));
    await user.click(screen.getByRole('option', { name: OTHER_PROGRAM_CODE }));
    await settle(40);

    expect(window.location.hash).toBe(`#/governance?program=${OTHER_PROGRAM_CODE}`);
    expect(window.history.length, 'a history replace, not a new entry').toBe(entries);
    expect(p.listRequests(REQUEST_PATH).at(-1).get('programCode')).toBe(OTHER_PROGRAM_CODE);
    expect(p.listRequests(CHANGE_SET_PATH).at(-1).get('programCode')).toBe(OTHER_PROGRAM_CODE);
  });
});
