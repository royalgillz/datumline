// App-level tests for the SLA settings page, src/governance/SlaSettingsPage.jsx
// registered for #/sla/settings (route sla.settings; build slice 9, area A7;
// decisions G203, G204 and G214 in docs/research/slice9/decisions-9.md).
// Covered here:
//   - UI-DS-PAGE-006 (slice-9 half): the live calendar, allowances and alert
//     policy of the program read as definition lists ("QA Lead Review,
//     Critical: 2 business hours"), with no form control inside them; "Edit"
//     per subject for an Administrator (direct change) and "Request change"
//     for a Program Director (proposal), each opening a Sheet; neither for
//     the read-only governance roles (QA Lead, Operational Lead);
//   - G203: the subject's button is replaced by a link to the open item
//     (pending_approval or scheduled) of that subject, so the page never
//     offers a create the server refuses with 409 GOVERNANCE_ITEM_OPEN; the
//     history list and the program's request and change set lists for every
//     governance.read role; a program Select only when the reader holds more
//     than one program;
//   - G214: the page shows the subject records it reads from
//     GET /api/program-calendars and GET /api/program-sla-configs, not the
//     bootstrap copy.
// The proposal Sheets themselves are tested in CalendarEditor.test.jsx and
// SlaConfigEditor.test.jsx; the list states (skeleton, empty, error) in A4's
// governance-list-states.test.jsx.
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/ (and the A4 helper to
// tests/helpers/ui/governance-fixtures.js), so the relative imports below are
// written for those final places.
//
// Expected behavior comes from docs/intent/workspace-ui/design-system/
// design-system-design.md (Page patterns: "Read-only settings as a definition
// list, with Request change or Edit opening a sheet ... Values that look
// editable but are not are prohibited"; UI-DS-PAGE-006), docs/intent/sla/
// sla-design.md (Allowances and Alert Thresholds; the role table of SLA
// Configuration Governance: Administrator direct change, Program Director
// propose, QA Lead and Operational Lead read; one open item per subject) and
// decisions G203, G207 (governanceFieldLabel, WEEKDAY_LABELS,
// ALERT_POLICY_FIELD_LABELS) and G214.
//
// Citations: UI-DS-PAGE-006 is [x] (its slice-10 half: organization, master
// data and user settings). The settings page specs are SLA-SCREEN-005 to 008.
//
// Contract choices where no design fixes the detail:
//   - the page's one h1 reads "SLA settings" (the route title);
//   - an allowance term is governanceFieldLabel of its value path
//     ("QA Lead Review, Critical" for qa_lead_review.critical) and its value
//     reads "{n} business hours", the form of the design's example;
//   - the due-soon fraction reads as a percent ("50%"), as the approval rows
//     show it (G204);
//   - the calendar comes first in the page and the SLA configuration second
//     (the G203 order), so the first "Edit" or "Request change" button is the
//     calendar's; each button's accessible name starts with "Edit" or
//     "Request change";
//   - the coverage date reads in the formatLocalDate form ("Dec 31, 2027");
//   - the history, request and change set lists are sections headed by their
//     titles (the A4 DOM contract, governanceList): "SLA configuration
//     requests", "Breach category change sets", the history empty text "No
//     configuration changes yet".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatLocalDate, formatTimeOfDay } from '../../../src/ui/format.js';
import { TERM_COLUMNS } from '../../../src/ui/layout.js';
import { ALERT_POLICY_FIELD_LABELS, WEEKDAY_LABELS, governanceFieldLabel, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CALENDAR_PATH,
  LIVE_CALENDAR,
  LIVE_SLA_CONFIG,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  SLA_CONFIG_PATH,
  TWO_PROGRAMS,
  changeSetRecord,
  closeGovernancePage,
  governanceList,
  historyEntry,
  openGovernancePage,
  requestRecord,
} from '../../helpers/ui/governance-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PATH = '#/sla/settings';
const READERS = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const READ_ONLY = ['qa_lead', 'ops_lead'];
const REQUEST_CHANGE = /^Request change\b/;
const EDIT = /^Edit\b/;

/** Every allowance path of an SLA configuration value with its hours. */
function allowancePaths(allowances) {
  return Object.entries(allowances).flatMap(([stage, value]) =>
    typeof value === 'number'
      ? [[`allowancesBusinessHours.${stage}`, value]]
      : Object.entries(value).map(([severity, hours]) => [`allowancesBusinessHours.${stage}.${severity}`, hours]),
  );
}

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  // Testing Library's async wrapper advances fake timers only through a `jest` global, so an awaited user-event
  // gesture resolves under the harness's fake clock (as the case page tests stub it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
  page = undefined;
});

async function open(options) {
  page = await openGovernancePage({ path: PATH, ...options });
  page.user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

/** Close the current page and render the next one in the same test. */
async function reopen(options) {
  closeGovernancePage();
  cleanup();
  resetBrowserState();
  setViewportWidth(1440);
  return open(options);
}

/** The definition lists of main. */
function definitionLists() {
  return [...(mainRegion()?.querySelectorAll('dl') ?? [])];
}

/** The `dd` of the `dt` in main whose text is `term` (whitespace ignored), or null. */
function definition(term) {
  const want = squash(term);
  for (const dt of mainRegion()?.querySelectorAll('dl dt') ?? []) {
    if (squash(dt.textContent) !== want) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName !== 'DD') next = next.nextElementSibling;
    return next ?? dt.parentElement?.querySelector('dd') ?? null;
  }
  return null;
}

/** The definition list in main whose text holds every one of `texts`. */
function listHolding(...texts) {
  return definitionLists().find((dl) => texts.every((text) => squash(dl.textContent).includes(squash(text)))) ?? null;
}

function mainButtons(name) {
  return within(mainRegion()).queryAllByRole('button', { name });
}

/**
 * The links to a request page that stand in place of a subject's control. The
 * read-only request and history lists below link every request too
 * (SLA-SCREEN-007), so their links are left out.
 */
function openItemLinks() {
  const lists = ['SLA configuration requests', 'Configuration history'].map(governanceList).filter(Boolean);
  return [...(mainRegion()?.querySelectorAll('a[href^="#/governance/sla-configuration-requests/"]') ?? [])].filter(
    (a) => !lists.some((list) => list.contains(a)),
  );
}

function proposalSheet() {
  return screen.queryByRole('dialog');
}

async function click(element) {
  await page.user.click(element);
  await settle(30);
}

// ---------------------------------------------------------------------------

describe('SLA settings: the live values as definition lists', () => {
  // @spec SLA-SCREEN-005, UI-DS-PAGE-006
  it.each(READERS)('as %s, shows every allowance as a term and its business hours, the design example reading "QA Lead Review, Critical: 2 business hours"', async (role) => {
    await open({ role });

    const h1s = mainRegion().querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe(squash('SLA settings'));

    const critical = definition('QA Lead Review, Critical');
    expect(critical, 'the term "QA Lead Review, Critical"').not.toBeNull();
    expect(squash(critical.textContent)).toBe(squash('2 business hours'));

    for (const [path, hours] of allowancePaths(LIVE_SLA_CONFIG.allowancesBusinessHours)) {
      const dd = definition(governanceFieldLabel(path));
      expect(dd, path).not.toBeNull();
      expect(squash(dd.textContent), path).toBe(squash(`${hours} business hours`));
    }
  });

  // @spec SLA-SCREEN-005, UI-DS-PAGE-006
  it('shows the alert policy as a definition list: the due-soon fraction as a percent and the follow-up, never a raw null', async () => {
    await open({ role: 'qa_lead' });

    const dueSoon = definition(label(ALERT_POLICY_FIELD_LABELS, 'dueSoonRemainingFraction'));
    expect(dueSoon, 'the due-soon term').not.toBeNull();
    expect(squash(dueSoon.textContent)).toContain('50%');

    const followUp = definition(label(ALERT_POLICY_FIELD_LABELS, 'followUpAfterOverdueBusinessHours'));
    expect(followUp, 'the follow-up term').not.toBeNull();
    expect(squash(followUp.textContent)).not.toBe('');
    expect(followUp.textContent).not.toMatch(/null|undefined/i);
    expect(LIVE_SLA_CONFIG.alertPolicy.followUpAfterOverdueBusinessHours, 'the fixture follow-up is null').toBeNull();
    expect(squash(followUp.textContent)).toBe(squash('One business day after the deadline'));
  });

  // @spec SLA-SCREEN-037
  it('lists the live holidays in date order when the calendar stores them out of order', async () => {
    const reversed = { ...LIVE_CALENDAR, holidays: [...LIVE_CALENDAR.holidays].reverse() };
    await open({ role: 'qa_lead', calendars: [reversed] });

    const holidays = definition(governanceFieldLabel('holidays'));
    expect(holidays, 'the holidays term').not.toBeNull();
    // Each list (the coming year, and the folded rest: SLA-SCREEN-050) runs in date order, and together they hold every holiday.
    const lists = [...holidays.querySelectorAll('ul')];
    expect(lists.length).toBeGreaterThan(0);
    const all = [];
    for (const list of lists) {
      const shown = [...list.querySelectorAll(':scope > li')].map((li) => squash(li.textContent));
      const ordered = LIVE_CALENDAR.holidays.filter((h) => shown.includes(squash(`${formatLocalDate(h.holidayDate)} ${h.label}`))).sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : 1));
      expect(shown).toEqual(ordered.map((h) => squash(`${formatLocalDate(h.holidayDate)} ${h.label}`)));
      all.push(...shown);
    }
    expect(all).toHaveLength(LIVE_CALENDAR.holidays.length);
  });

  // Walkthrough S24: 35 holidays, all of 2025 included, in one column.
  // @spec SLA-SCREEN-050
  it('lists the holidays of the coming year and folds the rest under "{n} other holidays"', async () => {
    await open({ role: 'qa_lead' });
    const holidays = definition(governanceFieldLabel('holidays'));
    const today = '2026-10-08';
    const yearOn = '2027-10-08';
    const coming = LIVE_CALENDAR.holidays.filter((h) => h.holidayDate >= today && h.holidayDate <= yearOn);
    const others = LIVE_CALENDAR.holidays.filter((h) => !coming.includes(h));
    expect(coming.length).toBeGreaterThan(0);
    expect(others.some((h) => h.holidayDate < today) && others.some((h) => h.holidayDate > yearOn), 'the fixture has past and later holidays').toBe(true);
    const words = (h) => squash(`${formatLocalDate(h.holidayDate)} ${h.label}`);

    const fold = holidays.querySelector('details');
    expect(fold, 'one disclosure for the rest').not.toBeNull();
    expect(holidays.querySelectorAll('details')).toHaveLength(1);
    expect(squash(fold.querySelector('summary').textContent)).toBe(squash(`${others.length} other holidays`));
    expect(fold.open).toBe(false);
    const listed = [...holidays.querySelectorAll(':scope ul > li')].filter((li) => !fold.contains(li)).map((li) => squash(li.textContent));
    expect(listed).toEqual([...coming].sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : 1)).map(words));
    const folded = [...fold.querySelectorAll('li')].map((li) => squash(li.textContent));
    expect(folded).toEqual([...others].sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : 1)).map(words));
  });

  // @spec SLA-SCREEN-005, UI-DS-PAGE-006
  it('shows the calendar as a definition list: the working days by their labels and the holiday coverage date', async () => {
    await open({ role: 'ops_lead' });

    const workDays = LIVE_CALENDAR.workingDays.map((day) => label(WEEKDAY_LABELS, day));
    const calendarList = listHolding(...workDays);
    expect(calendarList, 'a definition list naming the working days').not.toBeNull();
    const text = squash(calendarList.textContent);
    for (const day of ['sat', 'sun'].filter((d) => !LIVE_CALENDAR.workingDays.includes(d))) {
      expect(text, day).not.toContain(squash(label(WEEKDAY_LABELS, day)));
    }
    expect(text).toContain(squash(formatLocalDate(LIVE_CALENDAR.holidaysCoveredThroughDate)));
  });

  // @spec UI-DS-FMT-034, UI-DS-FMT-035
  it('shows the business day start and end in the 12-hour form and the time zone by its name with its ID', async () => {
    await open({ role: 'ops_lead' });

    const calendarList = listHolding(label(WEEKDAY_LABELS, LIVE_CALENDAR.workingDays[0]));
    const valueOf = (term) => squash([...calendarList.querySelectorAll('dt')].find((dt) => squash(dt.textContent) === squash(term))?.nextElementSibling?.textContent);
    expect(valueOf(governanceFieldLabel('timezone'))).toBe(squash('Pacific Time (America/Los_Angeles)'));
    expect(valueOf(governanceFieldLabel('businessStartLocal'))).toBe(squash(formatTimeOfDay(LIVE_CALENDAR.businessStartLocal)));
    expect(valueOf(governanceFieldLabel('businessEndLocal'))).toBe(squash(formatTimeOfDay(LIVE_CALENDAR.businessEndLocal)));
    expect(squash(calendarList.textContent), 'no stored 24-hour time').not.toContain(LIVE_CALENDAR.businessEndLocal);
  });

  // @spec UI-DS-PAGE-021
  it('gives the calendar, allowances and alert policy lists one term column width, so their values start at one position', async () => {
    await open({ role: 'program_director' });
    const lists = definitionLists();
    expect(lists.length).toBeGreaterThanOrEqual(3);
    for (const dl of lists) for (const c of TERM_COLUMNS.split(' ')) expect(dl.classList.contains(c), `${dl.getAttribute('aria-label')}: ${c}`).toBe(true);
  });

  // @spec UI-DS-PAGE-006
  it.each(READERS)('as %s, puts no form control inside a definition list: read-only values never look editable', async (role) => {
    await open({ role });

    expect(definitionLists().length, 'the calendar, allowances and alert policy lists').toBeGreaterThanOrEqual(2);
    for (const dl of definitionLists()) {
      expect(dl.querySelectorAll('input, select, textarea, [role="checkbox"], [role="combobox"], [role="switch"], [role="spinbutton"], [contenteditable="true"]')).toHaveLength(0);
    }
  });

  // @spec SLA-SCREEN-005, UI-DS-PAGE-006
  it('shows the subject records it reads from the program calendar and SLA configuration endpoints, not the bootstrap copy', async () => {
    const config = structuredClone(LIVE_SLA_CONFIG);
    config.allowancesBusinessHours.qa_lead_review.critical = 3;
    config.revision = 2;
    const p = await open({ role: 'program_director', slaConfigs: [config] });

    expect(p.listRequests(SLA_CONFIG_PATH).length + p.fake.requestsTo('GET', `${SLA_CONFIG_PATH}/${config.id}`).length).toBeGreaterThan(0);
    expect(p.listRequests(CALENDAR_PATH).length + p.fake.requestsTo('GET', `${CALENDAR_PATH}/${LIVE_CALENDAR.id}`).length).toBeGreaterThan(0);
    expect(squash(definition('QA Lead Review, Critical')?.textContent)).toBe(squash('3 business hours'));
  });
});

describe('SLA settings: Edit, Request change and the open item', () => {
  // @spec UI-DS-PAGE-006, SLA-SCREEN-006
  it('offers a Program Director "Request change" once per subject and no "Edit"; each opens a proposal Sheet', async () => {
    await open({ role: 'program_director' });

    expect(mainButtons(EDIT)).toHaveLength(0);
    const buttons = mainButtons(REQUEST_CHANGE);
    expect(buttons, 'one per subject: calendar and SLA configuration').toHaveLength(2);

    await click(buttons[0]);
    const calendarSheet = proposalSheet();
    expect(calendarSheet, 'the calendar proposal Sheet').not.toBeNull();
    expect(calendarSheet.querySelectorAll('input[type="time"]'), 'the business window inputs').toHaveLength(2);

    await page.user.keyboard('{Escape}');
    await settle(30);
    expect(proposalSheet()).toBeNull();

    await click(mainButtons(REQUEST_CHANGE)[1]);
    const configSheet = proposalSheet();
    expect(configSheet, 'the SLA configuration proposal Sheet').not.toBeNull();
    expect(within(configSheet).getByLabelText(governanceFieldLabel('allowancesBusinessHours.qa_lead_review.critical'))).toBeTruthy();
  });

  // @spec UI-DS-PAGE-006, SLA-SCREEN-006
  it('offers an Administrator "Edit" once per subject and no "Request change"; each opens a Sheet for a direct change', async () => {
    await open({ role: 'administrator' });

    expect(mainButtons(REQUEST_CHANGE)).toHaveLength(0);
    const buttons = mainButtons(EDIT);
    expect(buttons, 'one per subject: calendar and SLA configuration').toHaveLength(2);

    await click(buttons[0]);
    const sheet = proposalSheet();
    expect(sheet, 'the calendar Sheet').not.toBeNull();
    expect(within(sheet).getByRole('radio', { name: 'Immediately' })).toBeTruthy();
    expect(within(sheet).queryByRole('radio', { name: 'On approval' })).toBeNull();
  });

  // @spec UI-DS-PAGE-006, SLA-SCREEN-006
  it.each(READ_ONLY)('as %s, offers neither "Edit" nor "Request change"', async (role) => {
    await open({ role });

    expect(mainButtons(EDIT)).toHaveLength(0);
    expect(mainButtons(REQUEST_CHANGE)).toHaveLength(0);
    expect(definition('QA Lead Review, Critical'), 'the values still show').not.toBeNull();
  });

  // @spec SLA-SCREEN-006, UI-DS-PAGE-006
  it.each([
    ['program_director', REQUEST_CHANGE, 'pending_approval'],
    ['administrator', EDIT, 'pending_approval'],
    ['administrator', EDIT, 'scheduled'],
  ])('as %s, replaces the subject\'s %s with a link to its open %s request and keeps the other subject\'s button', async (role, name, status) => {
    const openCalendar = requestRecord(status, { subject: 'calendar' });
    await open({ role, requests: [openCalendar] });

    expect(mainButtons(name), 'only the SLA configuration keeps its button').toHaveLength(1);
    const links = openItemLinks();
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`#/governance/sla-configuration-requests/${openCalendar.id}`]);

    await reopen({ role, requests: [requestRecord(status, { subject: 'sla_config' })] });
    expect(mainButtons(name), 'only the calendar keeps its button').toHaveLength(1);
    expect(openItemLinks()).toHaveLength(1);
  });

  // @spec SLA-SCREEN-006
  it.each(['rejected', 'activated', 'withdrawn'])('keeps both buttons when the subject\'s only request is %s', async (status) => {
    await open({ role: 'program_director', requests: [requestRecord(status, { subject: 'calendar' }), requestRecord(status, { subject: 'sla_config' })] });

    expect(mainButtons(REQUEST_CHANGE)).toHaveLength(2);
  });

  // @spec SLA-SCREEN-051
  it.each([
    ['program_director', 'pending_approval', 'calendar', 'Pending approval: Business calendar change'],
    ['qa_lead', 'scheduled', 'sla_config', 'Scheduled: Allowances and alerts change'],
  ])('as %s, names the open %s %s item by status and subject with its whole ID beneath in the ID font', async (role, status, subject, text) => {
    const item = requestRecord(status, { subject });
    await open({ role, requests: [item] });

    const [link] = openItemLinks();
    expect(squash(link.textContent)).toBe(squash(text));
    expect(link.textContent).not.toContain(item.id);
    const id = [...link.parentElement.querySelectorAll('span')].find((span) => span.textContent === item.id);
    expect(id, 'the whole ID beneath the link').toBeTruthy();
    expect(link.contains(id)).toBe(false);
    // Beneath: the ID comes after the link in a column, not beside it in a row.
    expect(link.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(id.parentElement).toBe(link.parentElement);
    expect(link.parentElement.className).toMatch(/\bflex-col\b/);
    expect(id.className).toMatch(/\bfont-mono\b/);
    expect(id.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(id.className).toMatch(/\btext-muted\b/);
  });
});

describe('SLA settings: history, the read-only lists and the program choice', () => {
  // @spec SLA-SCREEN-007
  it.each(READERS)('as %s, shows the program\'s requests and change sets read-only and the configuration history', async (role) => {
    const request = requestRecord('pending_approval', { subject: 'sla_config' });
    const changeSet = changeSetRecord('pending_approval');
    const entry = historyEntry();
    await open({ role, requests: [request], changeSets: [changeSet], history: [entry] });

    const requests = governanceList('SLA configuration requests');
    expect(requests, 'the request list').not.toBeNull();
    expect(requests.querySelector(`a[href="#/governance/sla-configuration-requests/${request.id}"]`), 'the request row links to its page').not.toBeNull();

    const changeSets = governanceList('Breach category change sets');
    expect(changeSets, 'the change set list').not.toBeNull();
    expect(changeSets.querySelector(`a[href="#/governance/breach-category-change-sets/${changeSet.id}"]`), 'the change set row links to its page').not.toBeNull();

    for (const list of [requests, changeSets]) {
      expect(within(list).queryAllByRole('button', { name: /^(Approve|Reject|Withdraw|Cancel activation|Discard draft)$/ }), 'no decision in a list').toHaveLength(0);
    }
    expect(squash(mainRegion().textContent)).not.toContain(squash('No configuration changes yet'));
  });

  // @spec SLA-SCREEN-007
  it('shows the history list\'s empty text to a QA Lead when no change has activated', async () => {
    await open({ role: 'qa_lead', history: [] });

    expect(squash(mainRegion().textContent)).toContain(squash('No configuration changes yet'));
  });

  // @spec SLA-SCREEN-008
  it('offers a program Select only to a reader holding more than one program', async () => {
    await open({ role: 'qa_lead' });
    expect(within(mainRegion()).queryByRole('combobox', { name: /Program/ })).toBeNull();

    const otherCalendar = { ...LIVE_CALENDAR, id: ulidId('CAL', 902), programCode: OTHER_PROGRAM_CODE, timezone: 'UTC' };
    const otherConfig = { ...LIVE_SLA_CONFIG, id: ulidId('SLC', 903), programCode: OTHER_PROGRAM_CODE };
    await reopen({
      role: 'administrator',
      programs: TWO_PROGRAMS,
      calendars: [LIVE_CALENDAR, otherCalendar],
      slaConfigs: [LIVE_SLA_CONFIG, otherConfig],
    });
    const select = within(mainRegion()).getByRole('combobox', { name: /Program/ });
    expect(select.textContent).toMatch(new RegExp(`${PROGRAM_CODE}|Haven|${OTHER_PROGRAM_CODE}|Nova`));
    expect(definition('QA Lead Review, Critical'), 'one program\'s values show').not.toBeNull();
  });
});
