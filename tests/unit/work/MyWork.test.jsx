// App-level tests for the My Work screen, src/work/MyWork.jsx registered for
// #/work in src/shell/RoutedPage.jsx (sub-slice 3d, area D1): the heading and
// summary line, the groups and their headers, the all-clear states, each row's
// content, owner and waiting line, the allowance meter, keyboard movement and
// the live recompute at server-adjusted time.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it to
// tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work: Layout,
// Work item read model, Groups and ordering, Row and keyboard behaviour,
// Allowance meter, Waiting on others rows), the design-system design
// (keyboard shortcut rules, SlaChip meter variant), the identity-access design
// (user directory names, "(inactive)"), the SLA design (who must act now comes
// from the open attempt's current owner) and the data-platform design
// (liveStatus.serverOffsetMs: "Client code that compares a stored instant with
// now ... uses browser time plus serverOffsetMs").
//
// The App is the black box (tests/helpers/ui/work-item-fixtures.js
// openMyWork): the myWork route answers WorkItems built by that helper, the
// live stream is the fake EventSource, and server time is moved by heartbeat
// samples (`emitHeartbeat(offsetMs)`). Fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT).
//
// DOM contract the tests rely on:
//   - the page is in main#main-content with an h1 "My Work"; the summary line
//     or the all-clear state is text inside main;
//   - each group header is an h2 starting with the group label (Overdue, Due
//     soon, Due today, Upcoming, No deadline, Waiting on others) and holding
//     the count; the Waiting on others h2 holds a button with aria-expanded;
//     while collapsed its rows are absent or inside an element that is
//     `hidden`, aria-hidden, inert or data-state="closed";
//   - each row is one `li` holding exactly one link (the EntityLink);
//   - the row chip is the SlaChip (data-slot="sla-chip", meter fill
//     data-slot="sla-meter-fill"); the expected chip is the same SlaChip
//     rendered on its own at the expected `now`, so these tests do not depend
//     on the chip's wording.
//
// Not covered here: the KPI rail (ROW-012, ROW-013, sub-slice 3e); live
// updates, stale and boot states (my-work-sync.test.jsx).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { SHORTCUTS_KEY } from '../../../src/shell/preferences.js';
import { CLASSIFICATION_LABELS, ROLE_LABELS, STAGE_LABELS, WORK_VERB_LABELS } from '../../../src/ui/labels.js';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  at,
  CALENDARS,
  closeMyWork,
  DIRECTORY_USERS,
  groupHeading,
  groupHeadings,
  groupOfRow,
  HOUR,
  mainRegion,
  MINUTE,
  openAttempt,
  openMyWork,
  poolAttemptOwner,
  poolOwner,
  rowFor,
  START_ISO,
  textOf,
  ulidId,
  userAttemptOwner,
  userOwner,
  workItem,
  workRows,
} from '../../helpers/ui/work-item-fixtures.js';

const LEAD_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const WORKER_ROLES = ['qas', 'ops_personnel'];
const ALL_ROLES = [...WORKER_ROLES, ...LEAD_ROLES];
const CASE_ID = ulidId('RC', 1);
const SCR_ID = ulidId('SCR', 1);

// ---------------------------------------------------------------------------
// Fixtures (NOW is Thursday 12:00 EDT)

function sla(n, dueSoonAtIso, deadlineIso, followUpAtIso, extra = {}) {
  return openAttempt({ n, startedAtIso: '2026-10-08T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso, ...extra });
}

const OVERDUE_SLA = (n, extra) => sla(n, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z', { startedAtIso: '2026-10-06T13:00:00.000Z', ...extra });
const FOLLOW_UP_SLA = (n, extra) => sla(n, '2026-10-06T13:00:00.000Z', '2026-10-06T14:00:00.000Z', '2026-10-07T14:00:00.000Z', { startedAtIso: '2026-10-05T13:00:00.000Z', ...extra });
/** Due soon since 11:00, deadline 14:00 EDT today. */
const DUE_SOON_SLA = (n, extra) => sla(n, '2026-10-08T15:00:00.000Z', '2026-10-08T18:00:00.000Z', '2026-10-09T18:00:00.000Z', extra);
/** On track, deadline 17:00 EDT today. */
const TODAY_SLA = (n, extra) => sla(n, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z', extra);
/** On track, deadline Friday 10:00 EDT. */
const TOMORROW_SLA = (n, extra) => sla(n, '2026-10-09T13:00:00.000Z', '2026-10-09T14:00:00.000Z', '2026-10-12T14:00:00.000Z', extra);

const MISSING_OWNER_SLA = sla(9, '2026-10-12T13:00:00.000Z', '2026-10-12T15:00:00.000Z', '2026-10-13T15:00:00.000Z', {
  currentOwner: userAttemptOwner(DIRECTORY_USERS.inactiveQas, 9),
  missingOwnerReason: 'user_inactive',
});

/** A QA Lead's list: 2 overdue, 1 due soon, 2 due today, 2 upcoming, 1 no deadline, 3 waiting. */
function leadItems() {
  return [
    workItem('follow_up', {
      id: 'EV-1039',
      sla: FOLLOW_UP_SLA(1, { stageType: 'qas_submission', currentOwner: userAttemptOwner(DIRECTORY_USERS.inactiveQas, 1) }),
      owner: userOwner(DIRECTORY_USERS.inactiveQas),
    }),
    workItem('review', { id: 'EV-1040', sla: OVERDUE_SLA(2), owner: poolOwner('qa_lead') }),
    workItem('review', { id: 'EV-1041', sla: DUE_SOON_SLA(3), owner: poolOwner('qa_lead') }),
    workItem('review', { id: 'EV-1042', sla: TODAY_SLA(4, { currentOwner: userAttemptOwner(DIRECTORY_USERS.qaLead, 4) }), owner: userOwner(DIRECTORY_USERS.qaLead) }),
    workItem('verify_coaching', {
      id: 'EV-1044',
      sla: sla(5, '2026-10-08T20:00:00.000Z', '2026-10-08T21:30:00.000Z', '2026-10-09T21:30:00.000Z', { stageType: 'qa_lead_verification' }),
      owner: poolOwner('qa_lead'),
    }),
    workItem('review', { id: 'EV-1045', sla: TOMORROW_SLA(6), owner: poolOwner('qa_lead') }),
    workItem('assign_owner', { id: 'EV-1047', sla: MISSING_OWNER_SLA, owner: null }),
    workItem('act_on_case', { id: CASE_ID, createdAtIso: '2026-10-05T14:00:00.000Z' }),
    workItem('with_operations', {
      id: 'EV-1048',
      sla: TOMORROW_SLA(7, { stageType: 'ops_coaching', currentOwner: userAttemptOwner(DIRECTORY_USERS.opsPersonnel, 7) }),
      owner: userOwner(DIRECTORY_USERS.opsPersonnel, 'Old Ops Name'),
      updatedAtIso: '2026-10-08T10:00:00.000Z',
    }),
    workItem('with_operations', { id: 'EV-1043', sla: OVERDUE_SLA(8, { stageType: 'ops_coaching' }), owner: userOwner(DIRECTORY_USERS.opsPersonnel), updatedAtIso: '2026-10-08T11:00:00.000Z' }),
    workItem('with_operations', { id: 'EV-1051', sla: TODAY_SLA(10, { stageType: 'ops_coaching' }), owner: userOwner(DIRECTORY_USERS.opsPersonnel), updatedAtIso: '2026-10-08T09:00:00.000Z' }),
  ];
}

/** A QAS list: 1 due soon (rework), 1 no deadline (draft), 1 waiting. */
function qasItems() {
  return [
    workItem('rework', {
      id: 'EV-1041',
      sla: DUE_SOON_SLA(3, { stageType: 'qas_rework', currentOwner: userAttemptOwner(DIRECTORY_USERS.qas, 3) }),
      owner: userOwner(DIRECTORY_USERS.qas),
      reason: 'Returned: missing evidence on L6',
    }),
    workItem('continue_draft', { id: 'EV-1046', owner: userOwner(DIRECTORY_USERS.qas) }),
    workItem('awaiting_qa_review', { id: 'EV-1043', sla: TOMORROW_SLA(11, { currentOwner: userAttemptOwner(DIRECTORY_USERS.qaLeadTwo, 11) }), owner: userOwner(DIRECTORY_USERS.qaLeadTwo) }),
  ];
}

/** An Operational Personnel list: a saved coaching draft and a waiting verification. */
function opsItems() {
  return [
    workItem('coaching_draft_in_progress', {
      id: 'EV-1053',
      sla: TOMORROW_SLA(12, { stageType: 'ops_coaching', currentOwner: userAttemptOwner(DIRECTORY_USERS.opsPersonnel, 12) }),
      owner: userOwner(DIRECTORY_USERS.opsPersonnel),
      reason: 'Coach the call opening and the closing summary.',
    }),
    workItem('awaiting_verification', {
      id: 'EV-1054',
      sla: TOMORROW_SLA(13, { stageType: 'qa_lead_verification', currentOwner: poolAttemptOwner('qa_lead', 13) }),
      owner: poolOwner('qa_lead'),
    }),
  ];
}

// ---------------------------------------------------------------------------
// Helpers

function mainText() {
  return textOf(mainRegion());
}

/** The SlaChip on its own at `now`: its folded text and its meter fill style. */
function standaloneChip(attempt, now) {
  const { container, unmount } = render(
    <TooltipProvider delayDuration={0}>
      <SlaChip attempt={attempt} now={now} variant="meter" />
    </TooltipProvider>,
  );
  const chip = container.querySelector('[data-slot="sla-chip"]');
  const out = { text: textOf(chip), fill: chip?.querySelector('[data-slot="sla-meter-fill"]')?.getAttribute('style') ?? null };
  unmount();
  container.remove();
  return out;
}

function rowChip(title) {
  const row = rowFor(title);
  expect(row, `${title} is shown`).not.toBeNull();
  const chip = row.querySelector('[data-slot="sla-chip"]');
  expect(chip, `${title} has an SlaChip`).not.toBeNull();
  return { text: textOf(chip), fill: chip.querySelector('[data-slot="sla-meter-fill"]')?.getAttribute('style') ?? null, chip };
}

function linksIn(row) {
  return [...row.querySelectorAll('a[href]')];
}

function waitingToggle() {
  const heading = groupHeading('Waiting on others');
  expect(heading, 'the Waiting on others header is shown').not.toBeNull();
  return within(heading).getByRole('button');
}

async function expandWaiting() {
  const toggle = waitingToggle();
  if (toggle.getAttribute('aria-expanded') !== 'true') {
    await act(async () => {
      toggle.click();
    });
    await settle();
  }
}

function isCollapsedAway(title) {
  const row = rowFor(title);
  return row === null || row.closest('[hidden], [aria-hidden="true"], [inert], [data-state="closed"]') !== null;
}

function focusedRow() {
  const active = document.activeElement;
  return workRows().find((li) => li === active || li.contains(active)) ?? null;
}

async function focusRow(title) {
  await act(async () => {
    linksIn(rowFor(title))[0].focus();
  });
}

// Testing Library's async wrapper waits on setTimeout(0) after every user-event
// call and advances it only through a `jest` global; under Vitest fake timers
// that timeout never fires, so the wrapper is given vi's clock (removed by
// vi.unstubAllGlobals in resetAppGlobals).
function keyboardUser() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeMyWork();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('heading, header button and summary line', () => {
  // @spec UI-WORK-ROW-001
  it.each(ALL_ROLES)('shows an h1 reading "My Work" for %s', async (role) => {
    await openMyWork({ role, items: [] });
    const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
    expect(textOf(h1)).toBe('My Work');
  });

  // @spec UI-WORK-ROW-002, UI-NAV-SHELL-004
  it('shows no "+ New evaluation" in the My Work header for the QAS, whose one entry is the top bar control', async () => {
    await openMyWork({ role: 'qas', items: qasItems() });
    const main = within(mainRegion());
    expect(main.queryByRole('link', { name: /New evaluation/ })).toBeNull();
    expect(main.queryByRole('button', { name: /New evaluation/ })).toBeNull();
    const entries = [...document.querySelectorAll('a, button')].filter((el) => /New evaluation/.test(el.textContent ?? ''));
    expect(entries, 'one "+ New evaluation" on the screen').toHaveLength(1);
    expect(entries[0].closest('header, [role="banner"]'), 'the one control sits in the top bar').not.toBeNull();
  });

  // @spec UI-WORK-ROW-002
  it.each(['qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'])('shows no "+ New evaluation" in the My Work header for %s', async (role) => {
    await openMyWork({ role, items: [] });
    expect(within(mainRegion()).queryByRole('link', { name: /New evaluation/ })).toBeNull();
    expect(within(mainRegion()).queryByRole('button', { name: /New evaluation/ })).toBeNull();
  });

  // @spec UI-WORK-GROUP-015, UI-WORK-GROUP-016, UI-WORK-GROUP-017
  it('counts the non-waiting items per group and names the next deadline, leaving waiting items out', async () => {
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    const text = mainText();
    // Waiting items include one overdue (EV-1043) and one due today (EV-1051): not counted.
    expect(text).toMatch(/\b2 overdue\b/);
    expect(text).toMatch(/\b1 due soon\b/);
    expect(text).toMatch(/\b2 due today\b/);
    expect(text).not.toMatch(/\b3 overdue\b/);
    expect(text).not.toMatch(/\b3 due today\b/);
    // The next deadline ahead among non-waiting items: EV-1041 at 14:00 EDT today.
    expect(text).toMatch(/Next deadline: EV-1041, (?:Oct 8, )?2:00\s?PM EDT\./);
  });

  // @spec UI-WORK-GROUP-016, UI-WORK-GROUP-018
  it('judges due today in each item calendar timezone and states the count per timezone when they differ', async () => {
    const items = [
      workItem('review', { id: 'EV-1060', sla: TODAY_SLA(20), owner: poolOwner('qa_lead') }),
      workItem('review', { id: 'EV-1061', sla: sla(21, '2026-10-08T20:00:00.000Z', '2026-10-08T21:30:00.000Z', '2026-10-09T21:30:00.000Z'), owner: poolOwner('qa_lead') }),
      // 17:00 CDT today.
      workItem('review', {
        id: 'EV-1062',
        sla: sla(22, '2026-10-08T20:30:00.000Z', '2026-10-08T22:00:00.000Z', '2026-10-09T22:00:00.000Z', { calendar: CALENDARS.CT }),
        owner: poolOwner('qa_lead'),
      }),
    ];
    await openMyWork({ role: 'qa_lead', items });
    expect(mainText()).toMatch(/2 due today \(ET\), 1 due today \(CT\)/);
  });

  // @spec UI-WORK-GROUP-016, UI-WORK-GROUP-018
  it('counts an item due before midnight in its own zone as due today, although that instant is tomorrow in the display zone', async () => {
    const items = [
      workItem('review', { id: 'EV-1060', sla: TODAY_SLA(20), owner: poolOwner('qa_lead') }),
      // Thursday 23:30 PDT, Friday 02:30 EDT.
      workItem('review', {
        id: 'EV-1063',
        sla: sla(23, '2026-10-09T04:00:00.000Z', '2026-10-09T06:30:00.000Z', '2026-10-10T06:30:00.000Z', { calendar: CALENDARS.PT }),
        owner: poolOwner('qa_lead'),
      }),
    ];
    await openMyWork({ role: 'qa_lead', items });
    expect(mainText()).toMatch(/1 due today \(ET\), 1 due today \(PT\)/);
    expect(groupOfRow(rowFor('EV-1063'))).toMatch(/^Due today/i);
  });

  // @spec UI-WORK-GROUP-021
  it('omits the Next deadline clause when no non-waiting item has an SLA deadline', async () => {
    const items = [
      workItem('continue_draft', { id: 'EV-1046' }),
      workItem('awaiting_qa_review', { id: 'EV-1043', sla: TOMORROW_SLA(11), owner: poolOwner('qa_lead') }),
    ];
    await openMyWork({ role: 'qas', items });
    const text = mainText();
    expect(text).not.toMatch(/Next deadline/);
    expect(text).not.toMatch(/Nothing assigned to you/);
    expect(rowFor('EV-1046')).not.toBeNull();
  });
});

describe('groups', () => {
  // @spec UI-WORK-GROUP-013, UI-WORK-ROW-011
  it('shows the group headers as h2 elements with counts, in the order Overdue, Due soon, Due today, Upcoming, No deadline, Waiting on others', async () => {
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    const headings = groupHeadings().map(textOf);
    const expected = [
      ['Overdue', 2],
      ['Due soon', 1],
      ['Due today', 2],
      ['Upcoming', 2],
      ['No deadline', 1],
      ['Waiting on others', 3],
    ];
    expect(headings).toHaveLength(expected.length);
    expected.forEach(([label, count], i) => {
      expect(headings[i].toLowerCase().startsWith(label.toLowerCase()), `${headings[i]} is ${label}`).toBe(true);
      expect(headings[i]).toMatch(new RegExp(`\\b${count}\\b`));
    });
  });

  // @spec UI-WORK-GROUP-014
  it('renders no header for a group that has no items', async () => {
    await openMyWork({ role: 'qas', items: qasItems() });
    expect(groupHeadings().map((h) => textOf(h).toLowerCase())).toEqual([
      expect.stringMatching(/^due soon/),
      expect.stringMatching(/^no deadline/),
      expect.stringMatching(/^waiting on others/),
    ]);
    for (const label of ['Overdue', 'Due today', 'Upcoming']) expect(groupHeading(label)).toBeNull();
  });

  // @spec UI-WORK-GROUP-012
  it('renders the Waiting on others group collapsed by default, and the header opens it', async () => {
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    expect(waitingToggle()).toHaveAttribute('aria-expanded', 'false');
    for (const title of ['EV-1048', 'EV-1043', 'EV-1051']) expect(isCollapsedAway(title), `${title} is collapsed away`).toBe(true);
    expect(rowFor('EV-1040')).not.toBeNull();

    await expandWaiting();
    expect(waitingToggle()).toHaveAttribute('aria-expanded', 'true');
    for (const title of ['EV-1048', 'EV-1043', 'EV-1051']) expect(isCollapsedAway(title), `${title} is shown`).toBe(false);
  });

  // @spec UI-WORK-GROUP-001, UI-WORK-GROUP-008, UI-WORK-GROUP-009, UI-WORK-GROUP-010, UI-WORK-GROUP-011
  it('lists each row once under its group in the group order', async () => {
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await expandWaiting();
    const ids = leadItems().map((item) => item.entity.id);
    const idOf = (row) => ids.find((id) => textOf(linksIn(row)[0]).includes(id));
    const placed = workRows().map((row) => [idOf(row), groupOfRow(row).replace(/\s*\(?\d+\)?\s*$/, '').toLowerCase()]);
    expect(placed).toEqual([
      ['EV-1039', 'overdue'],
      ['EV-1040', 'overdue'],
      ['EV-1041', 'due soon'],
      ['EV-1042', 'due today'],
      ['EV-1044', 'due today'],
      ['EV-1045', 'upcoming'],
      ['EV-1047', 'upcoming'],
      [CASE_ID, 'no deadline'],
      ['EV-1043', 'waiting on others'],
      ['EV-1048', 'waiting on others'],
      ['EV-1051', 'waiting on others'],
    ]);
  });

  // @spec UI-WORK-GROUP-019
  it('shows the all-clear state naming the next deadline among waiting items when nothing needs action', async () => {
    const items = [
      workItem('awaiting_qa_review', { id: 'EV-1055', sla: sla(30, '2026-10-12T13:00:00.000Z', '2026-10-12T14:00:00.000Z', '2026-10-13T14:00:00.000Z'), owner: poolOwner('qa_lead') }),
      workItem('awaiting_qa_review', { id: 'EV-1043', sla: TOMORROW_SLA(31), owner: poolOwner('qa_lead') }),
    ];
    await openMyWork({ role: 'qas', items });
    expect(mainText()).toMatch(new RegExp(`Nothing assigned to you\\. Next deadline: EV-1043 ${STAGE_LABELS.qa_lead_review}, Oct 9, 10:00\\s?AM EDT`));
  });

  // @spec UI-WORK-GROUP-020
  it.each([
    ['no items at all', []],
    ['only waiting items without an SLA', [workItem('awaiting_decision', { id: SCR_ID })]],
  ])('shows "Nothing assigned to you." without a next-deadline clause with %s', async (_label, items) => {
    await openMyWork({ role: 'program_director', items });
    const text = mainText();
    expect(text).toContain('Nothing assigned to you.');
    expect(text).not.toMatch(/Next deadline/);
  });
});

describe('rows', () => {
  // @spec UI-WORK-ROW-003, UI-WORK-ROW-005
  it('renders an item as one list item with the verb, the EntityLink, the context, the SlaChip and the reason, the link being its only focusable element', async () => {
    await openMyWork({ role: 'qas', items: qasItems() });
    const row = rowFor('EV-1041');
    expect(row.tagName).toBe('LI');
    const text = textOf(row);
    expect(text).toContain(WORK_VERB_LABELS.rework);
    expect(text).toContain('Test CN One');
    // The program by its name (UI-WORK-TABLE-044).
    expect(text).toContain('Haven');
    expect(text).not.toContain('HAVEN');
    expect(text).toContain(CLASSIFICATION_LABELS.high);
    expect(text).toContain('Returned: missing evidence on L6');
    expect(row.querySelector('[data-slot="sla-chip"]')).not.toBeNull();

    const links = linksIn(row);
    expect(links).toHaveLength(1);
    expect(textOf(links[0])).toContain('EV-1041');
    const focusable = [...row.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter((el) => el.getAttribute('tabindex') !== '-1' || el === links[0]);
    expect(focusable).toEqual([links[0]]);
  });

  // @spec UI-WORK-ROW-018
  it('says why an evaluation row has no Care Navigator: not shown on a withheld draft, not recorded otherwise; a case row says nothing', async () => {
    const items = [
      workItem('follow_up', { id: 'EV-1142', sla: FOLLOW_UP_SLA(1, { stageType: 'qas_submission' }), context: { programCode: 'HAVEN', contentWithheld: true } }),
      workItem('follow_up', { id: 'EV-1144', sla: FOLLOW_UP_SLA(2, { stageType: 'qas_submission' }), context: { programCode: 'HAVEN' } }),
      workItem('review', { id: 'EV-1040', sla: OVERDUE_SLA(3), owner: poolOwner('qa_lead') }),
      workItem('act_on_case', { id: CASE_ID, context: { programCode: 'HAVEN' } }),
    ];
    await openMyWork({ role: 'qa_lead', items });
    const slot = (id) => [...rowFor(id).querySelectorAll('span')].find((el) => /Care Navigator (not|hidden)|Haven/.test(textOf(el)) && el.children.length <= 1);

    // Critique C20: "Care Navigator not shown · Haven" read as missing data; the words say why and until when.
    expect(textOf(rowFor('EV-1142'))).toContain('Care Navigator hidden until submitted');
    expect(textOf(rowFor('EV-1142'))).not.toContain('not shown');
    expect(textOf(rowFor('EV-1142'))).not.toContain('not recorded');
    expect(textOf(rowFor('EV-1144'))).toContain('Care Navigator not recorded');
    // Muted, beside the program.
    expect(slot('EV-1142').className).toMatch(/\btext-muted\b/);
    expect(textOf(rowFor('EV-1142'))).toMatch(/Care Navigator hidden until submitted · Haven/);
    // A named Care Navigator stays as it is; a case row with no name has no placeholder.
    expect(textOf(rowFor('EV-1040'))).toContain('Test CN One');
    expect(textOf(rowFor('EV-1040'))).not.toMatch(/Care Navigator not/);
    expect(textOf(rowFor(CASE_ID))).not.toMatch(/Care Navigator not/);
  });

  // @spec UI-WORK-ROW-006
  it('opens each record at the place where the work happens, from the entity reference and focus', async () => {
    const user = keyboardUser();
    const items = leadItems();
    await openMyWork({ role: 'qa_lead', items });
    for (const title of ['EV-1040', 'EV-1044', 'EV-1039', 'EV-1047', CASE_ID]) {
      const item = items.find((i) => i.title === title);
      const expected = routeFor(item.entity);
      const link = linksIn(rowFor(title))[0];
      expect(link.getAttribute('href'), title).toBe(expected);
    }
    expect(linksIn(rowFor('EV-1040'))[0].getAttribute('href')).toBe('#/evaluations/EV-1040?focus=decision');
    expect(linksIn(rowFor('EV-1044'))[0].getAttribute('href')).toBe('#/evaluations/EV-1044?focus=verification');
    expect(linksIn(rowFor('EV-1039'))[0].getAttribute('href')).toBe('#/evaluations/EV-1039?focus=sla');

    await user.click(linksIn(rowFor('EV-1040'))[0]);
    await settle();
    expect(window.location.hash).toBe('#/evaluations/EV-1040?focus=decision');
  });

  // @spec UI-WORK-ROW-006
  it('opens a draft and a rework item without a focus, in the scoring workspace route', async () => {
    await openMyWork({ role: 'qas', items: qasItems() });
    expect(linksIn(rowFor('EV-1041'))[0].getAttribute('href')).toBe('#/evaluations/EV-1041');
    expect(linksIn(rowFor('EV-1046'))[0].getAttribute('href')).toBe('#/evaluations/EV-1046');
  });

  // @spec UI-WORK-ROW-004, SLA-OWNER-028, IAM-DIR-005, IAM-DIR-006
  it.each(LEAD_ROLES)('shows %s the stage owner: the pool, the directory name, "(inactive)" and "Unassigned"', async (role) => {
    await openMyWork({ role, items: leadItems() });
    await expandWaiting();
    // Role pool owner of the open attempt.
    expect(textOf(rowFor('EV-1040'))).toContain(`${ROLE_LABELS.qa_lead} pool`);
    // Named owner, resolved through the user directory.
    expect(textOf(rowFor('EV-1042'))).toContain('Test QA Lead');
    // The directory name wins over the stored name snapshot.
    expect(textOf(rowFor('EV-1048'))).toContain('Test Ops Personnel');
    expect(textOf(rowFor('EV-1048'))).not.toContain('Old Ops Name');
    // An inactive user is marked.
    expect(textOf(rowFor('EV-1039'))).toContain('Test QAS Former (inactive)');
    // An attempt with a missing-owner reason.
    expect(textOf(rowFor('EV-1047'))).toContain('Unassigned');
  });

  // @spec UI-WORK-ROW-017
  it.each([
    ['qas', qasItems, ['Test QA Lead Two', 'Test QAS']],
    ['ops_personnel', opsItems, ['Test Ops Personnel', `${ROLE_LABELS.qa_lead} pool`]],
  ])('shows %s no stage owner name on any row, waiting rows included', async (role, items, names) => {
    await openMyWork({ role, items: items() });
    await expandWaiting();
    const rows = workRows();
    expect(rows.length).toBe(items().length);
    for (const row of rows) {
      const text = textOf(row);
      for (const name of names) expect(text, `${textOf(linksIn(row)[0])} names no owner`).not.toContain(name);
      expect(text).not.toMatch(/\bpool\b|Unassigned/);
    }
  });

  // @spec EVAL-COACH-006
  it('labels a saved coaching draft "Draft in progress" and never "Returned"', async () => {
    await openMyWork({ role: 'ops_personnel', items: opsItems() });
    const text = textOf(rowFor('EV-1053'));
    expect(text).toContain('Draft in progress');
    expect(text).not.toMatch(/Returned/);
  });

  // @spec UI-WORK-ROW-015, DATA-BUILD-021
  it('shows on a waiting row the open stage label and "expected by" the deadline in the attempt timezone, followed by the SlaChip', async () => {
    await openMyWork({ role: 'qas', items: qasItems() });
    await expandWaiting();
    const row = rowFor('EV-1043');
    const text = textOf(row);
    const line = new RegExp(`${STAGE_LABELS.qa_lead_review}, expected by Oct 9, 10:00\\s?AM EDT`);
    expect(text).toMatch(line);
    const chip = row.querySelector('[data-slot="sla-chip"]');
    expect(chip).not.toBeNull();
    expect(text.indexOf(textOf(chip))).toBeGreaterThan(text.search(line));
  });

  // @spec UI-WORK-ROW-016
  it('shows "No deadline" on a waiting row whose item has no SLA', async () => {
    await openMyWork({ role: 'program_director', items: [workItem('awaiting_decision', { id: SCR_ID })] });
    await expandWaiting();
    const row = rowFor(SCR_ID);
    expect(textOf(row)).toContain('No deadline');
    expect(textOf(row)).not.toMatch(/expected by/);
    expect(row.querySelector('[data-slot="sla-chip"]')).toBeNull();
  });

  // @spec UI-WORK-ROW-014
  it('renders the SlaChip in the allowance meter variant on waiting and non-waiting rows, recomputed with the live state', async () => {
    const items = leadItems();
    await openMyWork({ role: 'qa_lead', items });
    await expandWaiting();
    for (const title of ['EV-1042', 'EV-1048']) {
      const item = items.find((i) => i.title === title);
      const shown = rowChip(title);
      expect(shown.chip.querySelector('[data-slot="sla-meter"]'), `${title} has a meter`).not.toBeNull();
      expect(shown.fill).toBe(standaloneChip(item.sla, START_ISO).fill);
    }

    await advance(MINUTE);
    await settle();
    const item = items.find((i) => i.title === 'EV-1042');
    expect(rowChip('EV-1042').fill).toBe(standaloneChip(item.sla, at(MINUTE)).fill);
  });
});

describe('keyboard', () => {
  const VISIBLE_ORDER = ['EV-1039', 'EV-1040', 'EV-1041', 'EV-1042', 'EV-1044', 'EV-1045', 'EV-1047', CASE_ID];

  // @spec UI-WORK-ROW-007
  it('moves between rows with Up and Down, across groups', async () => {
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    // Roving focus: the visible list is one Tab stop, on the first row.
    const rowLinks = () => workRows().flatMap(linksIn);
    const tabStops = () => rowLinks().filter((a) => a.getAttribute('tabindex') !== '-1');
    expect(tabStops()).toEqual([linksIn(rowFor(VISIBLE_ORDER[0]))[0]]);
    expect(tabStops()[0]).toHaveAttribute('tabindex', '0');
    await focusRow('EV-1039');
    await user.keyboard('{ArrowDown}');
    expect(focusedRow()).toBe(rowFor('EV-1040'));
    expect(document.activeElement).toHaveAttribute('tabindex', '0');
    for (const link of rowLinks()) if (link !== document.activeElement) expect(link).toHaveAttribute('tabindex', '-1');
    await user.keyboard('{ArrowDown}');
    expect(focusedRow()).toBe(rowFor('EV-1041'));
    await user.keyboard('{ArrowUp}');
    expect(focusedRow()).toBe(rowFor('EV-1040'));
  });

  // @spec UI-WORK-ROW-010
  it('moves to the first or last row with Home and End', async () => {
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await focusRow('EV-1042');
    await user.keyboard('{End}');
    expect(focusedRow()).toBe(rowFor(VISIBLE_ORDER.at(-1)));
    await user.keyboard('{Home}');
    expect(focusedRow()).toBe(rowFor(VISIBLE_ORDER[0]));
  });

  // @spec UI-WORK-ROW-009
  it('opens the focused row record on Enter', async () => {
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await focusRow('EV-1040');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    await settle();
    expect(window.location.hash).toBe('#/evaluations/EV-1041?focus=decision');
  });

  // @spec UI-WORK-ROW-008, UI-DS-A11Y-009
  it('takes J and K as Down and Up while shortcuts are on and focus is in the list', async () => {
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await focusRow('EV-1040');
    await user.keyboard('j');
    expect(focusedRow()).toBe(rowFor('EV-1041'));
    await user.keyboard('k');
    await user.keyboard('k');
    expect(focusedRow()).toBe(rowFor('EV-1039'));
  });

  // @spec UI-DS-A11Y-009
  it('ignores J and K while focus is outside the list', async () => {
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await act(async () => {
      document.activeElement?.blur?.();
      document.body.focus();
    });
    await user.keyboard('j');
    expect(focusedRow()).toBeNull();

    const sidebarLink = within(screen.getByRole('navigation', { name: 'Primary' })).getAllByRole('link')[0];
    await act(async () => {
      sidebarLink.focus();
    });
    await user.keyboard('j');
    expect(document.activeElement).toBe(sidebarLink);
    expect(focusedRow()).toBeNull();
  });

  // @spec UI-DS-A11Y-011, UI-WORK-ROW-008
  it('ignores J and K while the Keyboard shortcuts switch is off, and arrows still move', async () => {
    window.localStorage.setItem(SHORTCUTS_KEY, 'off');
    const user = keyboardUser();
    await openMyWork({ role: 'qa_lead', items: leadItems() });
    await focusRow('EV-1040');
    await user.keyboard('j');
    expect(focusedRow()).toBe(rowFor('EV-1040'));
    await user.keyboard('k');
    expect(focusedRow()).toBe(rowFor('EV-1040'));
    await user.keyboard('{ArrowDown}');
    expect(focusedRow()).toBe(rowFor('EV-1041'));
  });
});

describe('live recompute', () => {
  // @spec UI-WORK-LIVE-001, UI-WORK-LIVE-005
  it('judges the live state at browser time plus the server time offset and moves the row without refetching', async () => {
    // Due soon at 13:30 EDT, deadline 15:00 EDT: on track at browser time (12:00).
    const item = workItem('review', { id: 'EV-1057', sla: sla(40, at(90 * MINUTE), at(3 * HOUR), at(27 * HOUR)), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [item] });
    expect(groupOfRow(rowFor('EV-1057'))).toMatch(/^Due today/i);
    const requests = page.myWorkRequests().length;

    // The server clock is two hours ahead of the browser: 14:00 EDT after the next minute.
    await page.emitHeartbeat(2 * HOUR - MINUTE);
    await advance(MINUTE);
    await settle();

    expect(groupOfRow(rowFor('EV-1057'))).toMatch(/^Due soon/i);
    expect(page.myWorkRequests()).toHaveLength(requests);
  });

  // @spec UI-WORK-LIVE-002, UI-WORK-LIVE-001
  it('counts down in business hours with businessHoursBetween at server-adjusted time', async () => {
    // Deadline Friday 10:00 EDT. At server time Thursday 17:00 EDT, 2 business hours remain
    // (Thursday 17:00 to 18:00, Friday 09:00 to 10:00); at browser time (12:00), 7.
    const item = workItem('review', { id: 'EV-1056', sla: TOMORROW_SLA(41), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [item] });

    await page.emitHeartbeat(5 * HOUR - MINUTE);
    await advance(MINUTE);
    await settle();

    const expected = standaloneChip(item.sla, at(5 * HOUR));
    const unadjusted = standaloneChip(item.sla, at(MINUTE));
    expect(expected.text).not.toBe(unadjusted.text);
    expect(rowChip('EV-1056').text).toBe(expected.text);
  });

  // @spec UI-WORK-LIVE-003
  it('recomputes the countdown every 60 seconds', async () => {
    // Deadline 14:30 EDT: 2h 30m left at 12:00, 2h 29m one minute later.
    const item = workItem('review', { id: 'EV-1059', sla: sla(42, at(2 * HOUR), at(150 * MINUTE), at(26 * HOUR)), owner: poolOwner('qa_lead') });
    await openMyWork({ role: 'qa_lead', items: [item] });
    const first = standaloneChip(item.sla, START_ISO);
    const minuteLater = standaloneChip(item.sla, at(MINUTE));
    expect(first.text).not.toBe(minuteLater.text);
    expect(rowChip('EV-1059').text).toBe(first.text);

    await advance(59_000);
    await settle();
    expect(rowChip('EV-1059').text).toBe(first.text);

    await advance(1_000);
    await settle();
    expect(rowChip('EV-1059').text).toBe(minuteLater.text);
  });

  // @spec UI-WORK-LIVE-004, UI-WORK-LIVE-005
  it('also recomputes at the earliest upcoming dueSoonAtIso among the items, between the 60-second ticks, without a refetch', async () => {
    // Due soon 90 seconds from now, deadline 14:00 EDT.
    const item = workItem('review', { id: 'EV-1058', sla: sla(43, at(90_000), at(2 * HOUR), at(26 * HOUR)), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [item] });
    const requests = page.myWorkRequests().length;

    await advance(61_000);
    await settle();
    expect(groupOfRow(rowFor('EV-1058'))).toMatch(/^Due today/i);

    await advance(30_000);
    await settle();
    expect(groupOfRow(rowFor('EV-1058'))).toMatch(/^Due soon/i);
    expect(page.myWorkRequests()).toHaveLength(requests);
  });

  // @spec UI-WORK-LIVE-004, UI-WORK-LIVE-005
  it('also recomputes at the earliest upcoming followUpAtIso among the items, between the 60-second ticks, without a refetch', async () => {
    // Overdue since 11:00 EDT; the follow-up point is 90 seconds from now.
    const item = workItem('review', { id: 'EV-1066', sla: sla(45, at(-2 * HOUR), at(-HOUR), at(90_000)), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [item] });
    const requests = page.myWorkRequests().length;
    const beforeFollowUp = standaloneChip(item.sla, at(61_000));
    const afterFollowUp = standaloneChip(item.sla, at(91_000));
    expect(afterFollowUp.text, 'the follow-up point changes the chip').not.toBe(beforeFollowUp.text);

    await advance(61_000);
    await settle();
    expect(rowChip('EV-1066').text).toBe(beforeFollowUp.text);

    // 91 s: before the next 60-second tick at 120 s.
    await advance(30_000);
    await settle();
    expect(rowChip('EV-1066').text).toBe(afterFollowUp.text);
    expect(page.myWorkRequests()).toHaveLength(requests);
  });

  // @spec UI-WORK-LIVE-004, UI-WORK-LIVE-005
  it('moves a due-soon row to Overdue at its deadline without a refetch', async () => {
    // Due soon now, deadline 100 seconds from now.
    const item = workItem('review', { id: 'EV-1065', sla: sla(44, at(-HOUR), at(100_000), at(25 * HOUR)), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [item] });
    const requests = page.myWorkRequests().length;
    expect(groupOfRow(rowFor('EV-1065'))).toMatch(/^Due soon/i);

    await advance(101_000);
    await settle();
    expect(groupOfRow(rowFor('EV-1065'))).toMatch(/^Overdue/i);
    expect(mainText()).toMatch(/\b1 overdue\b/);
    expect(page.myWorkRequests()).toHaveLength(requests);
  });
});
