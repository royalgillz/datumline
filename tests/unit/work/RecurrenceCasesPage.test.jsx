// App-level tests for the Recurrence case list at #/recurrence (sub-slice 8,
// area A7; decision G188): src/work/RecurrenceCasesPage.jsx exporting
// RecurrenceCasesPage, registered in src/shell/RoutedPage.jsx PAGE_COMPONENTS
// as `recurrence`, over the shared DataTable and reading
// GET /api/recurrence-cases with cursor paging. Columns Case (the case label
// linked to #/recurrence/{id}), Required action (tier label with a "held"
// marker), Status, Occurrences, Program and Updated (program calendar zone);
// filters in the hash query mapped one to one to the read, `active` defaulting
// to true; an invalid value dropped from the request and shown as a warning
// chip; stored order with no sort control; a refetch 500 ms after a
// `recurrenceCases` change ref; cards below 768 px; the error state with
// Retry; "No recurrence cases" with the active filters; no MRN; current Care
// Navigator names.
//
// Staged under tests/_pending/slice8/unit/work/; the sub-slice 8 pre-flight
// moves it to tests/unit/work/, so the relative imports below are written for
// that final place.
//
// Expected behavior comes from docs/research/slice8/decisions-8.md (G180 the
// case label; G188 the case list), the recurrence design (Human Actions and
// API: the list read and its filters; Visibility and Access: "Case pages and
// case lists never show MRNs"), the master-data design (a Care Navigator's
// current name on recurrence cases), the work-queues design (Table View and
// List Conventions; Filter Chips and URL State: "Ignored invalid filter: ..."
// warning chips; the 500 ms refetch after a change ref, which later refs do
// not extend) and the design-system display timezone rule (a recurrence
// case's instants in its program's calendar timezone).
//
// Citations: the UI-WORK-CASES specs G188 adds (page, columns, filters and
// URL, invalid values, order, paging, live refetch, cards) are written in the
// sub-slice 8 pre-flight, which adds their IDs to the @spec lines marked
// "pre-flight" below. UI-DS-TZ-004 (slice 9) is cited without a marker change
// (plan forLater). Partial specs closed by this file together with earlier
// tests: RECUR-UI-018 (the list half; the case read half is in
// tests/unit/recurrence/RecurrenceCasePage.test.jsx), RECUR-VIS-009 and
// MDATA-READ-028 (the list halves; the case page halves are cited since 5a).
//
// Assumptions where no design fixes the detail: the page's one h1 reads
// "Recurrence cases" (the route title); the Program cell names the program by
// its code or its bootstrap name; the "held" marker is the word "held" in the
// Required action cell (the context strip's "(held)" form).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { readCaseListUrl } from '../../../src/work/RecurrenceCasesPage.jsx';
import { formatDateTime } from '../../../src/ui/format.js';
import { CASE_STATUS_LABELS, caseLabel, label, REQUIRED_ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  AT,
  CN_ID,
  CN_NAME,
  CN_RECORDED_NAME,
  careNavigator,
  heldCase,
  MRNS,
  PROGRAM_ZONE,
} from '../../helpers/ui/recurrence-case-fixtures.js';
import {
  caseLinks,
  closeCaseList,
  CN2_ID,
  CN2_NAME,
  listItem,
  listPage,
  openCaseList,
} from '../../helpers/ui/recurrence-list-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const READERS = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const HEADERS = ['Case', 'Required action', 'Status', 'Waiting on', 'Occurrences', 'Program', 'Updated'];
// mainText() and the cell texts are squashed (every whitespace removed), so the expected words are too.
const NO_CASES = squash('No recurrence cases');
const INVALID_CHIP = /Ignoredinvalidfilter/i;
const ROW_RANGE = /Rows\d+to\d+/;
const NAVIGATORS = [careNavigator(), { ...careNavigator(CN2_NAME), id: CN2_ID }];

/** Open, lowest tier: Targeted Coaching on CN 1, RF-04. */
const OPEN_CASE = listItem('open', { id: ulidId('RC', 511) });
/** Action logged, highest tier: Immediate Leadership Review on CN 2, CF-03. */
const CRITICAL_CASE = listItem('action_logged', {
  id: ulidId('RC', 512),
  careNavigatorId: CN2_ID,
  flagCode: 'CF-03',
  requiredActionKey: 'immediate_leadership',
  computedActionKey: 'immediate_leadership',
  updatedAtIso: AT.escalated,
});
/** Routed, Formal Retraining held above the Targeted Coaching two occurrences support, on CN 2, RF-07. */
const HELD_CASE = { ...heldCase({ id: ulidId('RC', 513), careNavigatorId: CN2_ID, flagCode: 'RF-07' }), identityKey: `${CN2_ID}|RF-07|HAVEN` };
/** The served (stored) order: not by tier, not by status. */
const SERVED = [OPEN_CASE, CRITICAL_CASE, HELD_CASE];

const NAME_OF = { [CN_ID]: CN_NAME, [CN2_ID]: CN2_NAME };
const labelOf = (item, name = NAME_OF[item.careNavigatorId]) => caseLabel({ careNavigatorName: name, flagCode: item.flagCode, programCode: item.programCode }, { withProgram: false });
const tier = (key) => label(REQUIRED_ACTION_LABELS, key);
const status = (key) => label(CASE_STATUS_LABELS, key);

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCaseList();
  page = undefined;
});

async function open(options) {
  page = await openCaseList({ careNavigators: NAVIGATORS, ...options });
  return page;
}

/** Close the current page and render the next one in the same test. */
async function reopen(options, width = 1280) {
  closeCaseList();
  cleanup();
  resetBrowserState();
  setViewportWidth(width);
  return open(options);
}

function mainText() {
  return squash(mainRegion()?.textContent);
}

/** The list table in main, or null (cards and error and empty states have none). */
function listTable() {
  return mainRegion()?.querySelector('table') ?? null;
}

/** The header texts of the list table. */
function headerTexts() {
  return within(listTable()).getAllByRole('columnheader').map((th) => (th.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/** The body rows of the list table. */
function bodyRows() {
  return within(listTable())
    .getAllByRole('row')
    .filter((row) => within(row).queryAllByRole('cell').length > 0);
}

/** The cell of `row` under the header `name`. */
function cellUnder(row, name) {
  const index = headerTexts().indexOf(name);
  expect(index, `the column "${name}"`).toBeGreaterThanOrEqual(0);
  return within(row).getAllByRole('cell')[index];
}

/** The body row whose Case link opens `id`. */
function rowOf(id) {
  return bodyRows().find((row) => row.querySelector(`a[href="${routeFor({ type: 'recurrence_case', id })}"]`)) ?? null;
}

function linkIds() {
  return caseLinks().map((a) => decodeURIComponent(a.getAttribute('href').slice('#/recurrence/'.length)));
}

/** Move the fake clock by `ms` inside act, running timers and promise reactions. */
async function wait(ms) {
  await act(async () => {
    await advance(ms);
  });
}

function click(element) {
  return act(async () => {
    fireEvent.click(element);
  });
}

// ---------------------------------------------------------------------------

describe('the list at #/recurrence', () => {
  // @spec RECUR-UI-022, UI-WORK-CASES-001, UI-WORK-CASES-002
  it('reads the active cases and shows one row per case with the Case, Required action, Status, Waiting on, Occurrences, Program and Updated columns', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage(SERVED) });

    const h1s = mainRegion().querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe(squash('Recurrence cases'));

    const reads = p.listRequests();
    expect(reads.length, 'the list read').toBeGreaterThan(0);
    expect(reads.at(-1).get('active'), 'active cases by default').toBe('true');
    for (const name of ['status', 'requiredActionKey', 'flagCode', 'careNavigatorId', 'programCode', 'cursor']) {
      expect(reads.at(-1).has(name), `no ${name} on the default read`).toBe(false);
    }

    expect(listTable(), 'the list table').not.toBeNull();
    expect(headerTexts()).toEqual(HEADERS);
    expect(bodyRows()).toHaveLength(SERVED.length);

    for (const item of SERVED) {
      const row = rowOf(item.id);
      expect(row, `the row of ${item.id}`).not.toBeNull();
      const link = cellUnder(row, 'Case').querySelector('a');
      expect(link.getAttribute('href')).toBe(`#/recurrence/${item.id}`);
      expect(squash(link.textContent)).toBe(squash(labelOf(item)));
      expect(squash(cellUnder(row, 'Required action').textContent)).toContain(squash(tier(item.requiredActionKey)));
      expect(squash(cellUnder(row, 'Status').textContent)).toBe(squash(status(item.status)));
      expect(squash(cellUnder(row, 'Occurrences').textContent)).toBe(String(item.count));
      expect(squash(cellUnder(row, 'Program').textContent)).toMatch(/Haven|HAVEN/);
      expect(cellUnder(row, 'Updated').querySelector(`time[datetime="${item.updatedAtIso}"]`), `${item.id} Updated`).not.toBeNull();
    }

    // The held marker shows only where the required action is held above the computed one.
    expect(squash(cellUnder(rowOf(HELD_CASE.id), 'Required action').textContent)).toMatch(/held/i);
    for (const item of [OPEN_CASE, CRITICAL_CASE]) {
      expect(squash(cellUnder(rowOf(item.id), 'Required action').textContent), item.id).not.toMatch(/held/i);
    }

    // The stored ID is not the name of a case on the list.
    for (const item of SERVED) expect(mainText()).not.toContain(item.id);
  });

  // @spec RECUR-UI-022, UI-WORK-CASES-005
  it('keeps the stored order of the read, never ordering by tier, and offers no sort control', async () => {
    await open({ role: 'qa_lead', server: () => listPage(SERVED) });
    expect(linkIds()).toEqual(SERVED.map((item) => item.id));
    for (const th of within(listTable()).getAllByRole('columnheader')) {
      expect(th.hasAttribute('aria-sort'), squash(th.textContent)).toBe(false);
      expect(th.querySelector('button'), `no sort button in ${squash(th.textContent)}`).toBeNull();
    }
  });

  // @spec UI-DS-TZ-004
  it("shows each Updated instant in the program's calendar timezone from bootstrap", async () => {
    await open({ role: 'qa_lead', server: () => listPage(SERVED) });
    for (const item of SERVED) {
      const time = cellUnder(rowOf(item.id), 'Updated').querySelector('time[datetime]');
      expect(time.getAttribute('title'), item.id).toBe(formatDateTime(item.updatedAtIso, { timeZone: PROGRAM_ZONE, variant: 'datetime' }));
    }
    // Every fixture instant falls on Oct 5 in the program zone and on Oct 6 in New York and UTC.
    expect(mainText()).not.toContain('Oct 6');
  });
});

describe('names and identifiers', () => {
  // @spec MDATA-READ-028
  it("names each case by the Care Navigator's current name, resolved by careNavigatorId, after a rename", async () => {
    // Before the rename the directory holds the name the evaluations recorded.
    await open({ role: 'qa_lead', server: () => listPage([OPEN_CASE]), careNavigators: [careNavigator(CN_RECORDED_NAME)] });
    expect(squash(caseLinks()[0]?.textContent)).toBe(squash(labelOf(OPEN_CASE, CN_RECORDED_NAME)));

    // The same case, still on the same careNavigatorId, after the Care Navigator is renamed.
    await reopen({ role: 'qa_lead', server: () => listPage([OPEN_CASE]), careNavigators: [careNavigator(CN_NAME)] });
    expect(squash(caseLinks()[0]?.textContent)).toBe(squash(labelOf(OPEN_CASE, CN_NAME)));
    expect(mainText()).toContain(squash(CN_NAME));
    expect(mainText()).not.toContain(squash(CN_RECORDED_NAME));
  });

  // @spec RECUR-VIS-009
  it('shows no MRN in any cell or card, for every reader, although the evaluation reads carry them', async () => {
    let first = true;
    for (const width of [1280, 390]) {
      for (const role of READERS) {
        const options = { role, server: () => listPage(SERVED) };
        if (first) {
          setViewportWidth(width);
          await open(options);
          first = false;
        } else {
          await reopen(options, width);
        }
        expect(caseLinks().length, `${role} at ${width}: the list renders`).toBe(SERVED.length);
        const text = document.body.textContent ?? '';
        expect(text, `${role} at ${width}`).not.toMatch(/\bMRN\b/i);
        for (const mrn of Object.values(MRNS)) {
          expect(text, `${role} at ${width}: ${mrn}`).not.toContain(mrn);
          expect(text, `${role} at ${width}: last four of ${mrn}`).not.toContain(`•••• ${mrn.slice(-4)}`);
        }
      }
    }
  });
});

describe('empty and error states', () => {
  // @spec RECUR-UI-019
  it('shows "No recurrence cases" together with the default Active cases filter when the read is empty', async () => {
    await open({ role: 'qa_lead', server: () => listPage([]) });
    expect(listTable()).toBeNull();
    expect(mainText()).toContain(NO_CASES);
    expect(mainText()).toContain(squash('Active cases'));
  });

  // @spec RECUR-UI-019
  it('names the active filters beside "No recurrence cases"', async () => {
    await open({ role: 'qa_lead', query: 'status=routed&flagCode=RF-04', server: () => listPage([]) });
    expect(listTable()).toBeNull();
    const text = mainText();
    expect(text).toContain(NO_CASES);
    expect(text).toContain(squash(status('routed')));
    expect(text).toContain('RF-04');
  });

  // @spec RECUR-UI-018
  it('shows an error with Retry, never empty or cached rows, when the list read fails, and Retry renders the list', async () => {
    const message = 'The recurrence cases could not be read. Nothing was changed.';
    const p = await open({ role: 'program_director', server: () => replyError(500, 'INTERNAL_ERROR', message) });

    const retry = within(mainRegion()).getByRole('button', { name: 'Retry' });
    expect(mainText()).not.toContain(NO_CASES);
    expect(listTable()).toBeNull();
    expect(caseLinks()).toHaveLength(0);
    expect(mainRegion().querySelector('[data-slot="skeleton"]'), 'a load error shows no skeleton').toBeNull();

    const reads = p.listRequests().length;
    p.setServer(() => listPage([HELD_CASE]));
    await click(retry);
    await settle(40);
    expect(p.listRequests().length).toBeGreaterThan(reads);
    expect(linkIds()).toEqual([HELD_CASE.id]);
    expect(within(mainRegion()).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  // @spec RECUR-UI-018
  it("shows the error, not the previous filter's rows, when the read for a new filter fails", async () => {
    const p = await open({
      role: 'qa_lead',
      server: (params) => (params.get('status') === 'routed' ? replyError(500, 'INTERNAL_ERROR', 'The recurrence cases could not be read.') : listPage(SERVED)),
    });
    expect(caseLinks()).toHaveLength(SERVED.length);

    await p.navigateTo('#/recurrence?status=routed');
    expect(p.listRequests().at(-1).get('status')).toBe('routed');
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(caseLinks(), 'no row of the earlier read').toHaveLength(0);
    expect(mainText()).not.toContain(NO_CASES);
  });

  /** The error state for a key the client cache already holds rows for: Retry, no rows, no empty state, no stale marker. */
  function expectErrorNotCachedRows() {
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(caseLinks(), 'no row of the earlier read of this key').toHaveLength(0);
    expect(mainText()).not.toContain(NO_CASES);
    expect(mainText(), 'no stale marker').not.toContain(squash('Not up to date since'));
  }

  const failing = () => replyError(500, 'INTERNAL_ERROR', 'The recurrence cases could not be read.');

  // @spec RECUR-UI-018
  it('shows the error, not the rows of an earlier visit, when the read fails on a return visit', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage(SERVED) });
    expect(caseLinks()).toHaveLength(SERVED.length);

    await p.navigateTo('#/work');
    p.setServer(failing);
    const reads = p.listRequests().length;
    await p.navigateTo('#/recurrence');

    expect(p.listRequests().length, 'the return visit reads again').toBeGreaterThan(reads);
    expectErrorNotCachedRows();
  });

  // @spec RECUR-UI-018
  it('shows the error, not the rows read before, when going back to a filter already read fails', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage(SERVED) });
    expect(caseLinks()).toHaveLength(SERVED.length);
    await p.navigateTo('#/recurrence?status=routed');

    p.setServer(failing);
    await p.navigateTo('#/recurrence');

    expect(p.listRequests().at(-1).has('status'), 'the default filter is read again').toBe(false);
    expectErrorNotCachedRows();
  });

  // @spec RECUR-UI-018
  it('shows the error, not the rows read before, when Previous to a page already read fails', async () => {
    const p = await open({
      role: 'qa_lead',
      server: (params) => (params.get('cursor') === 'CUR-2' ? listPage([HELD_CASE]) : listPage([OPEN_CASE, CRITICAL_CASE], { nextCursor: 'CUR-2' })),
    });
    const main = within(mainRegion());
    await click(main.getByRole('button', { name: 'Next' }));
    await settle(40);
    expect(linkIds()).toEqual([HELD_CASE.id]);

    p.setServer(failing);
    await click(main.getByRole('button', { name: 'Previous' }));
    await settle(40);

    expect(p.listRequests().at(-1).has('cursor'), 'the first page is read again').toBe(false);
    expectErrorNotCachedRows();
  });
});

describe('filters and the URL', () => {
  // @spec UI-WORK-CASES-003
  it('sends each hash query filter to the read under the same name and value', async () => {
    const query = `status=routed&requiredActionKey=formal_retraining&flagCode=RF-07&careNavigatorId=${CN2_ID}&programCode=HAVEN`;
    const p = await open({ role: 'qa_lead', query, server: () => listPage([HELD_CASE]) });
    const read = p.listRequests().at(-1);
    expect(read.get('status')).toBe('routed');
    expect(read.get('requiredActionKey')).toBe('formal_retraining');
    expect(read.get('flagCode')).toBe('RF-07');
    expect(read.get('careNavigatorId')).toBe(CN2_ID);
    expect(read.get('programCode')).toBe('HAVEN');
    expect(read.get('active')).toBe('true');
    expect(linkIds()).toEqual([HELD_CASE.id]);
  });

  // @spec UI-WORK-CASES-004
  it('drops an invalid status or required action from the read and shows a warning chip', async () => {
    const p = await open({ role: 'qa_lead', query: 'status=bogus&requiredActionKey=nope&flagCode=RF-04', server: () => listPage([OPEN_CASE]) });
    const read = p.listRequests().at(-1);
    expect(read.has('status'), 'the invalid status is not sent').toBe(false);
    expect(read.has('requiredActionKey'), 'the invalid required action is not sent').toBe(false);
    expect(read.get('flagCode'), 'the valid filter is still sent').toBe('RF-04');
    expect(mainText()).toMatch(INVALID_CHIP);
    expect(linkIds()).toEqual([OPEN_CASE.id]);
  });

  // @spec UI-WORK-CASES-003
  it('reads again with the new filters when the hash query changes', async () => {
    const p = await open({ role: 'qa_lead', server: (params) => listPage(params.get('status') === 'routed' ? [HELD_CASE] : SERVED) });
    expect(linkIds()).toEqual(SERVED.map((item) => item.id));
    await p.navigateTo('#/recurrence?status=routed');
    expect(p.listRequests().at(-1).get('status')).toBe('routed');
    expect(linkIds()).toEqual([HELD_CASE.id]);
  });
});

describe('paging', () => {
  // @spec UI-WORK-CASES-006
  it('pages with Previous and Next over the read cursor and shows no row range', async () => {
    const p = await open({
      role: 'qa_lead',
      server: (params) => (params.get('cursor') === 'CUR-2' ? listPage([HELD_CASE]) : listPage([OPEN_CASE, CRITICAL_CASE], { nextCursor: 'CUR-2' })),
    });
    const main = within(mainRegion());
    expect(linkIds()).toEqual([OPEN_CASE.id, CRITICAL_CASE.id]);
    expect(main.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(main.getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(mainText()).not.toMatch(ROW_RANGE);

    await click(main.getByRole('button', { name: 'Next' }));
    await settle(40);
    expect(p.listRequests().at(-1).get('cursor')).toBe('CUR-2');
    expect(linkIds()).toEqual([HELD_CASE.id]);
    expect(main.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(main.getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(mainText()).not.toMatch(ROW_RANGE);

    await click(main.getByRole('button', { name: 'Previous' }));
    await settle(40);
    expect(p.listRequests().at(-1).has('cursor'), 'the first page reads with no cursor').toBe(false);
    expect(linkIds()).toEqual([OPEN_CASE.id, CRITICAL_CASE.id]);
  });
});

describe('live updates', () => {
  // @spec UI-WORK-CASES-007
  it('reads the list again 500 ms after a recurrenceCases change ref, once for refs inside that window', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage([OPEN_CASE]) });
    const before = p.listRequests().length;
    p.setServer(() => listPage([OPEN_CASE, HELD_CASE]));

    await p.emitRefs([{ collection: 'recurrenceCases', id: HELD_CASE.id, version: 6, op: 'updated' }]);
    await wait(200);
    await p.emitRefs([{ collection: 'recurrenceCases', id: OPEN_CASE.id, version: 6, op: 'updated' }]);
    await wait(200);
    expect(p.listRequests().length, 'no read before 500 ms').toBe(before);

    await wait(800);
    expect(p.listRequests().length, 'one read for both refs').toBe(before + 1);
    expect(linkIds()).toEqual([OPEN_CASE.id, HELD_CASE.id]);
  });

  // @spec UI-WORK-CASES-007
  it('does not read the list again for a change ref of another collection', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage([OPEN_CASE]) });
    const before = p.listRequests().length;
    await p.emitRefs([{ collection: 'evaluations', id: 'EV-2101', version: 9, op: 'updated' }]);
    await wait(1500);
    expect(p.listRequests().length).toBe(before);
  });

  // @spec RECUR-UI-018, UI-WORK-CASES-007
  it('keeps the rows read in this visit under the stale marker when the live re-read fails', async () => {
    const p = await open({ role: 'qa_lead', server: () => listPage([OPEN_CASE]) });
    p.setServer(() => replyError(500, 'INTERNAL_ERROR', 'The recurrence cases could not be read.'));

    await p.emitRefs([{ collection: 'recurrenceCases', id: OPEN_CASE.id, version: 6, op: 'updated' }]);
    await wait(800);

    expect(linkIds(), 'the rows of this visit stay').toEqual([OPEN_CASE.id]);
    expect(mainText(), 'the stale marker').toContain(squash('Not up to date since'));
  });
});

describe('below 768 px', () => {
  // @spec UI-WORK-CASES-008
  it('renders each case as a card with its label link and status instead of a table', async () => {
    setViewportWidth(390);
    await open({ role: 'ops_lead', server: () => listPage([CRITICAL_CASE, HELD_CASE]) });
    expect(listTable()).toBeNull();
    expect(linkIds()).toEqual([CRITICAL_CASE.id, HELD_CASE.id]);
    for (const item of [CRITICAL_CASE, HELD_CASE]) {
      const link = caseLinks().find((a) => a.getAttribute('href') === `#/recurrence/${item.id}`);
      expect(squash(link.textContent)).toBe(squash(labelOf(item)));
      const card = link.closest('li');
      expect(card, `${item.id} is a card`).not.toBeNull();
      expect(squash(card.textContent)).toContain(squash(status(item.status)));
    }
  });
});

describe('Waiting on (C1)', () => {
  /** Routed on Escalation with no completion evidence after the routing: it waits on an Operational Lead. */
  const AWAITING = listItem('routed', { id: ulidId('RC', 514), flagCode: 'RF-09', requiredActionKey: 'escalation_corrective', computedActionKey: 'escalation_corrective' });
  const RESOLVED = listItem('resolved', { id: ulidId('RC', 515), flagCode: 'RF-11' });

  // @spec UI-WORK-CASES-009, RECUR-UI-032
  it('shows a Waiting on column after Status with the role each case waits on, and "No one" on a resting case', async () => {
    await open({ role: 'qa_lead', server: () => listPage([OPEN_CASE, CRITICAL_CASE, HELD_CASE, AWAITING, RESOLVED]) });
    const headers = headerTexts();
    expect(headers.indexOf('Waiting on')).toBe(headers.indexOf('Status') + 1);
    for (const item of [OPEN_CASE, CRITICAL_CASE]) expect(squash(cellUnder(rowOf(item.id), 'Waiting on').textContent), item.id).toBe(squash('QA Lead'));
    // Formal Retraining is a routing tier: the routed held case waits on an Operational Lead's evidence too.
    for (const item of [AWAITING, HELD_CASE]) expect(squash(cellUnder(rowOf(item.id), 'Waiting on').textContent), item.id).toBe(squash('Operational Lead'));
    expect(squash(cellUnder(rowOf(RESOLVED.id), 'Waiting on').textContent)).toBe(squash('No one'));
  });

  // @spec UI-WORK-CASES-009
  it('adds "Waiting on: {role}" to each card below 768 px', async () => {
    setViewportWidth(390);
    const LOWERED = listItem('routed', { id: ulidId('RC', 516), flagCode: 'RF-12', requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' });
    await open({ role: 'ops_lead', server: () => listPage([AWAITING, LOWERED]) });
    const cardOf = (item) => caseLinks().find((a) => a.getAttribute('href') === `#/recurrence/${item.id}`).closest('li');
    expect(squash(cardOf(AWAITING).textContent)).toContain(squash('Waiting on: Operational Lead'));
    expect(squash(cardOf(LOWERED).textContent)).toContain(squash('Waiting on: QA Lead'));
  });
});

describe('readCaseListUrl', () => {
  // @spec UI-WORK-CASES-003, UI-WORK-CASES-004
  it('reads active (default true, "false" for all cases) and reports an active, status or required action the read does not accept', () => {
    expect(readCaseListUrl({})).toEqual({ filters: { active: true }, invalid: [] });
    expect(readCaseListUrl({ active: 'false', status: 'resolved', flagCode: '' })).toEqual({ filters: { active: false, status: 'resolved' }, invalid: [] });
    expect(readCaseListUrl({ active: 'yes', status: 'bogus', requiredActionKey: 'targeted_coaching', programCode: 'HAVEN' })).toEqual({
      filters: { active: true, requiredActionKey: 'targeted_coaching', programCode: 'HAVEN' },
      invalid: [
        { name: 'active', value: 'yes' },
        { name: 'status', value: 'bogus' },
      ],
    });
  });
});
