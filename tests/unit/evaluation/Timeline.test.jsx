// App-level tests for the evaluation timeline, src/evaluation/Timeline.jsx,
// rendered by src/evaluation/EvaluationPage.jsx on `#/evaluations/{id}` in
// read mode (sub-slice 3d, area D8): the record's `timeline` rendered as EVAL
// builds it, grouped by day in the evaluation's timezone, newest first with
// an "Oldest first" toggle, each entry's icon, kind label, actor, time,
// reason, stage, version and status after, the highlighted reopening entry,
// the filter chips, and no patient identifier.
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from the evaluation-page design (Timeline; Record
// Column: the timeline region `timeline`), the evaluation workflow design
// (Evaluation Timeline Data: the TimelineEntry shape, sources and sort
// order), decision G17 (no Compare link in slice 3) and G16 (TIMELINE_KINDS
// in src/domain/timeline.js, TIMELINE_KIND_LABELS keyed by it) in
// docs/research/slice3/decisions-3.md.
//
// DOM contract the tests rely on (contract choices where the designs leave
// the detail open):
//   - The timeline is the region with the element ID `timeline`.
//   - Each entry is an `li` of an `ol` holding exactly one entry `time`
//     element (the entry's DateTime); each day group carries a heading
//     naming the day ("Oct 5" with or without weekday and year).
//   - The kind icon is an `svg` outside the entry's StatusPill; the StatusPill
//     keeps the UI-DS token class `bg-neutral-pill-bg`.
//   - The reason sits in a `blockquote`; the reopening's highlighted rule is
//     an `hr` or an element with role "separator".
//   - The order toggle and the filter chips are buttons, switches, checkboxes,
//     radios or tabs named "Oldest first", "All", "Decisions", "SLA" and
//     "Corrections and reopenings"; a filtered-out entry is removed or hidden.
//   - Every fixture entry has its own actor name snapshot, so the tests can
//     find an entry by its actor.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TIMELINE_KINDS } from '../../../src/domain/timeline.js';
import { ROLE_LABELS, STAGE_LABELS, STATUS_LABELS, OUTCOME_LABELS, TIMELINE_KIND_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, QA_LEAD_ID, QAS_ID, STORE_EPOCH, createFakeApi, reply, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { buildVersion, result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { attemptIdOf, buildOpenAttempt } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';

const ADMIN_ID = userId(30);
const MRN = 'TST-0042-7781';
const RETURN_REASON = 'The L3 rating needs evidence.\nSee 04:35 in the recording.';
const REOPEN_REASON = 'Reopened: the encounter type was wrong.\nCheck the recording again.';

// The fixture actors are users the bootstrap directory does not list, so each
// entry shows its own actorNameSnapshot, the fallback of formatUserName
// (identity-access Decisions row "Names on the evaluation timeline and in
// person filters"); "Test Person {letter}" then identifies the entry.
const ACTOR = Object.freeze({
  qas: { actorUserId: userId(71), actorRole: 'qas' },
  lead: { actorUserId: userId(72), actorRole: 'qa_lead' },
  admin: { actorUserId: userId(73), actorRole: 'administrator' },
});

/** A TimelineEntry (EVAL design, Evaluation Timeline Data) with its own actor name `Test Person {letter}`. */
function entry(letter, atIso, kind, actor, fields = {}) {
  return {
    key: `test:${letter}:${kind}`,
    atIso,
    kind,
    ...ACTOR[actor],
    actorNameSnapshot: `Test Person ${letter}`,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: 'draft',
    ...fields,
  };
}

/**
 * The timeline as EVAL returns it (ascending by atIso, then by its fixed
 * kind order). Days in New York time: A to E Oct 2, F and G Oct 3, H Oct 4,
 * I to K Oct 5 (K at 22:30 EDT, already Oct 6 in UTC), L Oct 6.
 */
const TIMELINE = Object.freeze([
  entry('A', '2026-10-02T13:50:00.000Z', 'created', 'qas'),
  entry('B', '2026-10-02T13:50:00.000Z', 'sla_opened', 'qas', { stageType: 'qas_submission', attemptId: attemptIdOf(51) }),
  entry('C', '2026-10-02T15:12:00.000Z', 'submitted', 'qas', { versionNumber: 1, statusAfter: 'submitted' }),
  entry('D', '2026-10-02T15:12:00.000Z', 'sla_closed', 'qas', { stageType: 'qas_submission', attemptId: attemptIdOf(51), outcome: 'compliant', statusAfter: 'submitted' }),
  entry('E', '2026-10-02T15:12:00.000Z', 'sla_opened', 'qas', { stageType: 'qa_lead_review', attemptId: attemptIdOf(52), statusAfter: 'submitted' }),
  entry('F', '2026-10-03T14:00:00.000Z', 'returned_for_rework', 'lead', { reason: RETURN_REASON, versionNumber: 1, statusAfter: 'returned' }),
  entry('G', '2026-10-03T14:00:00.000Z', 'sla_closed', 'lead', {
    stageType: 'qa_lead_review',
    attemptId: attemptIdOf(52),
    outcome: 'noncompliant',
    breachCategoryLabelSnapshot: 'Workload',
    statusAfter: 'returned',
  }),
  entry('H', '2026-10-04T15:00:00.000Z', 'resubmitted', 'qas', { versionNumber: 2, statusAfter: 'submitted' }),
  entry('I', '2026-10-05T14:00:00.000Z', 'assigned_to_operations', 'lead', { versionNumber: 2, statusAfter: 'assigned_ops' }),
  entry('J', '2026-10-05T16:00:00.000Z', 'encounter_corrected', 'lead', { reason: 'Corrected the start time to 09:45.', versionNumber: 3, statusAfter: 'assigned_ops' }),
  entry('K', '2026-10-06T02:30:00.000Z', 'reopened', 'admin', { reason: REOPEN_REASON, versionNumber: 4, statusAfter: 'returned', destination: 'qas_rework' }),
  entry('L', '2026-10-06T14:00:00.000Z', 'sla_reassigned', 'admin', {
    stageType: 'qas_rework',
    attemptId: attemptIdOf(53),
    reason: 'Test QAS is on leave this week.',
    statusAfter: 'returned',
    newOwner: { ownerKind: 'user', ownerUserId: userId(74), ownerRole: null, ownerNameSnapshot: 'Test QAS Two' },
  }),
]);

const LETTERS = TIMELINE.map((e) => e.actorNameSnapshot.slice(-1));

/** EV-1040, returned after an Administrator reopening, with TIMELINE as its `timeline`, read by the QA Lead (read mode). */
function timelineRecord() {
  const content = validContent({ mrn: MRN, results: { L1: result(5), L2: result(3), L3: result(4) } });
  const open = buildOpenAttempt({ id: attemptIdOf(53), stageType: 'qas_rework', startedAtIso: '2026-10-06T02:30:00.000Z' });
  return {
    id: 'EV-1040',
    version: 14,
    createdAtIso: '2026-10-02T13:50:00.000Z',
    createdByUserId: QAS_ID,
    updatedAtIso: '2026-10-06T14:00:00.000Z',
    updatedByUserId: ADMIN_ID,
    deleted: null,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: QAS_ID,
    qasNameSnapshot: 'Test QAS',
    assignedQasUserId: QAS_ID,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'returned',
    currentVersionNumber: 4,
    submittedAtIso: '2026-10-02T15:12:00.000Z',
    closedAtIso: null,
    content,
    score: 84,
    scoreClassification: 'medium',
    effectiveSeverity: 'medium',
    validation: { counted: false, validatedVersionNumber: 3, validatedAtIso: '2026-10-05T16:00:00.000Z', validatedByUserId: QA_LEAD_ID, basis: 'correction' },
    versions: [1, 2, 3, 4].map((n) => buildVersion(n, { content, score: 84, scoreClassification: 'medium', effectiveSeverity: 'medium' })),
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: [open],
    allowedActions: [],
    activeAttempt: null,
    breachRequirement: null,
    timeline: TIMELINE.map((e) => ({ ...e })),
  };
}

// ---------------------------------------------------------------------------
// The scripted server

let live;

/** Sign in as the QA Lead, render the App at `#/evaluations/EV-1040`, confirm the live stream and wait for the timeline. */
async function openTimeline(record = timelineRecord(), { extraUsers = [] } = {}) {
  const authMe = AUTH_ME_QA_LEAD;
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.users = [
    { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] },
    { id: QAS_ID, name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] },
    { id: ADMIN_ID, name: 'Test Administrator', role: 'administrator', status: 'active', programCodes: [] },
    ...extraUsers,
  ];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', `/api/evaluations/${record.id}`, reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: `#/evaluations/${record.id}` });
  await screen.findByRole('heading', { level: 1, name: new RegExp(record.id) }, FIND);
  await waitFor(() => expect(shownEntries()).toHaveLength(record.timeline.length), FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
}

// ---------------------------------------------------------------------------
// DOM helpers

function timeline() {
  const element = document.getElementById('timeline');
  if (!element) throw new Error('No element with ID timeline');
  return element;
}

function text(element) {
  return (element.textContent ?? '').replace(/\s+/g, ' ');
}

function isShown(element) {
  return element.isConnected && !element.closest('[hidden]') && !element.closest('[aria-hidden="true"]');
}

/** The entry `li` elements of the timeline (an `li` with a `time` and no nested entry), shown ones only. */
function shownEntries() {
  const root = document.getElementById('timeline');
  if (!root) return [];
  const items = [...root.querySelectorAll('li')].filter((li) => li.querySelector('time'));
  return items.filter((li) => !items.some((other) => other !== li && li.contains(other))).filter(isShown);
}

/** The letters of the shown entries, in document order. */
function shownLetters() {
  return shownEntries().map((li) => {
    const letter = LETTERS.find((l) => text(li).includes(`Test Person ${l}`));
    if (!letter) throw new Error(`An entry names no fixture actor: ${text(li)}`);
    return letter;
  });
}

function entryOf(letter) {
  const li = shownEntries().find((el) => text(el).includes(`Test Person ${letter}`));
  if (!li) throw new Error(`No shown entry for Test Person ${letter}`);
  return li;
}

function fixtureOf(letter) {
  return TIMELINE[LETTERS.indexOf(letter)];
}

/** A control named `name` in the timeline: a button, switch, checkbox, radio or tab. */
function control(name) {
  const scope = within(timeline());
  for (const role of ['button', 'switch', 'checkbox', 'radio', 'tab']) {
    const found = scope.queryByRole(role, { name });
    if (found) return found;
  }
  throw new Error(`No timeline control named ${name}`);
}

function dayHeading(pattern) {
  const headings = within(timeline())
    .getAllByRole('heading')
    .filter((h) => pattern.test(text(h)));
  expect(headings, `one day heading matching ${pattern}`).toHaveLength(1);
  return headings[0];
}

function follows(a, b) {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

const PRE_CLASS = /\bwhitespace-pre(-line|-wrap)?\b/;

function keepsLineBreaks(container, value) {
  const brText = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return copy.textContent;
  };
  const candidates = [container, ...container.querySelectorAll('*')];
  return candidates.some((el) => {
    if (el.textContent === value) {
      for (let node = el; node && node !== container.parentElement; node = node.parentElement) {
        if (PRE_CLASS.test(node.getAttribute('class') ?? '') || /white-space:\s*pre/.test(node.getAttribute('style') ?? '')) return true;
      }
      return false;
    }
    return el.querySelector('br') !== null && brText(el) === value;
  });
}

/**
 * Newest first as the page shows it: the instants reversed, entries that share an instant kept in EVAL's kind order
 * (UI-PAGE-TIME-017), so a decision still precedes the stage it opens.
 */
function newestFirst(letters) {
  const groups = [];
  for (const letter of letters) {
    const at = TIMELINE[LETTERS.indexOf(letter)].atIso;
    const last = groups.at(-1);
    if (last && last.at === at) last.letters.push(letter);
    else groups.push({ at, letters: [letter] });
  }
  return groups.reverse().flatMap((g) => g.letters);
}
const NEWEST_FIRST = newestFirst(LETTERS);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('order and grouping', () => {
  // @spec UI-PAGE-TIME-001, UI-PAGE-TIME-003, UI-PAGE-TIME-017
  it('renders every entry of the record timeline, unmerged, newest first with the instants reversed and ties in EVAL order', async () => {
    await openTimeline();
    expect(shownLetters()).toEqual(NEWEST_FIRST);
    // Entries with one instant keep EVAL's kind order (C, D, E at 15:12 still read C, D, E newest first).
    expect(NEWEST_FIRST.join('')).toContain('CDE');
    for (const li of shownEntries()) expect(li.querySelectorAll('time')).toHaveLength(1);
  });

  // @spec UI-PAGE-TIME-004, UI-PAGE-TIME-001
  it('renders oldest first, in exactly the given order, after the "Oldest first" toggle', async () => {
    const user = userEvent.setup();
    await openTimeline();
    await user.click(control('Oldest first'));
    await waitFor(() => expect(shownLetters()).toEqual(LETTERS));
  });

  // @spec UI-PAGE-TIME-002
  it('renders an ordered list grouped by day in the evaluation timezone', async () => {
    await openTimeline();
    for (const li of shownEntries()) expect(li.closest('ol')).not.toBeNull();
    const oct6 = dayHeading(/Oct 6\b/);
    const oct5 = dayHeading(/Oct 5\b/);
    const oct4 = dayHeading(/Oct 4\b/);
    expect(follows(oct6, oct5)).toBe(true);
    // K is 22:30 EDT on Oct 5 although 02:30 UTC on Oct 6: it sits under Oct 5.
    expect(follows(oct5, entryOf('K'))).toBe(true);
    expect(follows(entryOf('K'), oct4)).toBe(true);
    // L (10:00 EDT Oct 6) sits under Oct 6, before the Oct 5 heading.
    expect(follows(oct6, entryOf('L'))).toBe(true);
    expect(follows(entryOf('L'), oct5)).toBe(true);
    expect(within(timeline()).getAllByRole('heading').filter((h) => /Oct \d+\b/.test(text(h)))).toHaveLength(5);
  });
});

describe('entry content', () => {
  // @spec UI-PAGE-TIME-005
  it('shows an icon by kind and the kind label from TIMELINE_KIND_LABELS on each entry', async () => {
    await openTimeline();
    const icons = new Set();
    for (const letter of LETTERS) {
      const fixture = fixtureOf(letter);
      expect(TIMELINE_KINDS).toContain(fixture.kind);
      const li = entryOf(letter);
      expect(text(li), letter).toContain(label(TIMELINE_KIND_LABELS, fixture.kind));
      const icon = [...li.querySelectorAll('svg')].find((svg) => !svg.closest('.bg-neutral-pill-bg'));
      expect(icon, `${letter}: a kind icon`).toBeTruthy();
      icons.add(icon.outerHTML);
    }
    expect(icons.size).toBeGreaterThan(1);
  });

  // @spec UI-PAGE-TIME-006
  it('shows the actor name, the role label and a DateTime', async () => {
    await openTimeline();
    for (const letter of LETTERS) {
      const fixture = fixtureOf(letter);
      const li = entryOf(letter);
      expect(text(li)).toContain(fixture.actorNameSnapshot);
      expect(text(li)).toContain(label(ROLE_LABELS, fixture.actorRole));
      expect(li.querySelector('time').getAttribute('datetime')).toBe(fixture.atIso);
    }
    // The DateTime reads in the evaluation timezone with its zone.
    expect(text(entryOf('F'))).toMatch(/10:00\sAM EDT/);
  });

  // @spec UI-PAGE-TIME-015
  it('shows "System" once for an entry with no actor role', async () => {
    const record = timelineRecord();
    record.timeline.push({
      ...entry('M', '2026-10-06T15:00:00.000Z', 'sla_breached', 'lead', { stageType: 'qas_rework', attemptId: attemptIdOf(53), statusAfter: 'returned' }),
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
    });
    await openTimeline(record);
    const li = shownEntries().find((el) => text(el).includes(label(TIMELINE_KIND_LABELS, 'sla_breached')));
    expect(li, 'the system entry').toBeTruthy();
    expect(text(li).match(/System/g)).toHaveLength(1);
    expect(text(li)).not.toContain('(System)');
  });

  // @spec UI-PAGE-TIME-007
  it('shows a reason in a quotation block with line breaks kept', async () => {
    await openTimeline();
    const quote = entryOf('F').querySelector('blockquote');
    expect(quote).not.toBeNull();
    expect(keepsLineBreaks(quote, RETURN_REASON)).toBe(true);
    expect(entryOf('H').querySelector('blockquote')).toBeNull();
  });

  // @spec UI-PAGE-TIME-008
  it('shows the stage label with an outcome chip and the breach category when present', async () => {
    await openTimeline();
    const breached = text(entryOf('G'));
    expect(breached).toContain(label(STAGE_LABELS, 'qa_lead_review'));
    expect(breached).toContain(label(OUTCOME_LABELS, 'noncompliant'));
    expect(breached).toContain('Workload');
    const met = text(entryOf('D'));
    expect(met).toContain(label(STAGE_LABELS, 'qas_submission'));
    expect(met).toContain(label(OUTCOME_LABELS, 'compliant'));
    expect(text(entryOf('E'))).toContain(label(STAGE_LABELS, 'qa_lead_review'));
  });

  // Slice-7 closure finding W7: the reassignment entry could not be read without the SLA attempts table.
  // @spec UI-PAGE-TIME-016
  it('names the new owner of a reassignment entry, "To {owner}", by the directory name with its snapshot as the fallback', async () => {
    await openTimeline();
    expect(text(entryOf('L'))).toContain('To Test QAS Two');
    expect(text(entryOf('E'))).not.toMatch(/\bTo /);
  });

  // @spec UI-PAGE-TIME-016
  it('names a listed new owner of a reassignment entry by the directory name, not the snapshot', async () => {
    const owner = { id: userId(74), name: 'Test Directory QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] };
    await openTimeline(timelineRecord(), { extraUsers: [owner] });
    expect(text(entryOf('L'))).toContain('To Test Directory QAS');
    expect(text(entryOf('L'))).not.toContain('Test QAS Two');
  });

  // @spec UI-PAGE-TIME-016
  it('names a reassignment to a role pool "To QA Lead pool" through poolLabel, never by the stored owner name', async () => {
    const record = timelineRecord();
    record.timeline = record.timeline.map((e) =>
      e.kind === 'sla_reassigned'
        ? { ...e, stageType: 'qa_lead_review', newOwner: { ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'Stored pool name' } }
        : e,
    );
    await openTimeline(record);
    expect(text(entryOf('L'))).toContain('To QA Lead pool');
    expect(text(entryOf('L'))).not.toContain('Stored pool name');
  });

  // Slice-6 finding C24: the bare category after the outcome chip read as part of the outcome.
  // @spec UI-PAGE-RECORD-041
  it('leads the breach category of the entry that closed a missed attempt with "Breach category:"', async () => {
    await openTimeline();
    const breached = entryOf('G');
    expect(text(breached)).toMatch(/Breach category: Workload\b/);
    const leaf = [...breached.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Workload');
    expect(leaf, 'the category label is its own element').toBeTruthy();
    expect(text(entryOf('D'))).not.toContain('Breach category:');
  });

  // The SLA UI States row "Closed attempt": the badge belongs to the entry that closed the attempt.
  // @spec SLA-UI-007
  it('shows a closed attempt\'s outcome badge on the entry that closed it, and none on the entry that opened it', async () => {
    await openTimeline();
    for (const [letter, outcome] of [
      ['D', 'compliant'],
      ['G', 'noncompliant'],
    ]) {
      const badges = entryOf(letter).querySelectorAll('[data-slot="outcome-badge"]');
      expect(badges, letter).toHaveLength(1);
      expect(text(badges[0]).trim()).toBe(label(OUTCOME_LABELS, outcome));
      expect(badges[0].className).toMatch(/\brounded-md\b/);
      expect(badges[0].className).toMatch(/\bborder\b/);
    }
    for (const letter of ['B', 'E']) expect(entryOf(letter).querySelector('[data-slot="outcome-badge"]'), letter).toBeNull();
  });

  // @spec UI-PAGE-TIME-009
  it('shows "Version {n}" on entries with a content version, and "Compare with {n-1}" from version 2 once the page hosts the comparison', async () => {
    await openTimeline();
    expect(text(entryOf('C'))).toMatch(/Version 1\b/);
    expect(text(entryOf('H'))).toMatch(/Version 2\b/);
    expect(text(entryOf('A'))).not.toMatch(/Version \d/);
    // Slice 5 hosts the version comparison in the read layout (evaluation-page design, Timeline and Version Comparison).
    const compareOf = { H: 1, I: 1, J: 2, K: 3 };
    for (const [letter, previous] of Object.entries(compareOf)) {
      expect(within(entryOf(letter)).getAllByRole('link', { name: /Compare/i }).map((a) => a.textContent), letter).toEqual([`Compare with ${previous}`]);
    }
    for (const letter of ['C', 'F']) expect(within(entryOf(letter)).queryAllByRole('link', { name: /Compare/i }), letter).toEqual([]);
    expect(within(timeline()).getAllByRole('link', { name: /Compare/i })).toHaveLength(Object.keys(compareOf).length);
    expect(within(timeline()).queryAllByRole('button', { name: /Compare/i })).toEqual([]);
  });

  // @spec UI-PAGE-TIME-010
  it('shows the status after the event as a StatusPill', async () => {
    await openTimeline();
    for (const letter of LETTERS) {
      const status = fixtureOf(letter).statusAfter;
      const pills = [...entryOf(letter).querySelectorAll('.bg-neutral-pill-bg')].map((pill) => text(pill).trim());
      const accepted = [label(STATUS_LABELS, status), label(STATUS_LABELS, status, { short: true })];
      expect(pills.some((p) => accepted.includes(p)), `${letter}: ${pills.join(', ')}`).toBe(true);
    }
  });

  // @spec UI-PAGE-TIME-011
  it('gives a reopening entry a highlighted rule, its destination and its reason', async () => {
    await openTimeline();
    const reopened = entryOf('K');
    expect(reopened.querySelector('hr, [role="separator"]')).not.toBeNull();
    expect(text(reopened)).toContain(label(STAGE_LABELS, 'qas_rework'));
    expect(keepsLineBreaks(reopened, REOPEN_REASON)).toBe(true);
    for (const letter of ['I', 'J', 'L']) expect(entryOf(letter).querySelector('hr, [role="separator"]'), letter).toBeNull();
  });
});

// Sub-slice 3e residuals: the corrections chip label (evaluation-page design,
// Timeline; Decisions row "Timeline Corrections chip label") and the actor
// names through the directory (IAM-DIR-005, 006).
describe('the corrections chip and actor names', () => {
  // @spec UI-PAGE-TIME-014
  it('reads "Corrections" on the chip, with "Corrections and reopenings" as its accessible name', async () => {
    await openTimeline();
    const chip = control('Corrections and reopenings');
    expect(text(chip).trim()).toBe('Corrections');
    const group = chip.closest('[role="radiogroup"]');
    expect(group, 'the filter radiogroup').not.toBeNull();
    for (const name of ['All', 'Decisions', 'SLA']) expect(within(group).getByRole('radio', { name })).toBeTruthy();
    // The four chips sit in one frame capped at the column's width: one line wherever they fit, wrapping
    // only on a narrower column (320 px), never widening the page.
    expect(group.className).toMatch(/\bmax-w-full\b/);
    expect(group.className).not.toMatch(/\bflex-nowrap\b/);
  });

  // @spec IAM-DIR-005, IAM-DIR-006
  it('names an actor the directory lists by the directory name, marking an inactive one "(inactive)"', async () => {
    const actor = { id: userId(74), name: 'Test Directory Lead', role: 'qa_lead', status: 'inactive', programCodes: ['HAVEN'] };
    const record = timelineRecord();
    record.timeline = record.timeline.map((e) => (e.actorNameSnapshot === 'Test Person F' ? { ...e, actorUserId: actor.id, actorNameSnapshot: 'Test Person F' } : e));
    await openTimeline(record, { extraUsers: [actor] });
    const entryF = shownEntries().find((li) => text(li).includes('Test Directory Lead'));
    expect(entryF, 'the entry of the listed actor').toBeTruthy();
    expect(text(entryF)).toContain('Test Directory Lead (inactive)');
    expect(text(entryF)).not.toContain('Test Person F');
  });
});

describe('filters and privacy', () => {
  // @spec UI-PAGE-TIME-012
  it('offers the chips All, Decisions, SLA and Corrections and reopenings, each showing its entries', async () => {
    const user = userEvent.setup();
    await openTimeline();
    for (const name of ['All', 'Decisions', 'SLA', 'Corrections and reopenings']) expect(control(name)).toBeTruthy();

    await user.click(control('SLA'));
    await waitFor(() => expect(shownLetters()).toEqual(newestFirst(['B', 'D', 'E', 'G', 'L'])));

    await user.click(control('Corrections and reopenings'));
    await waitFor(() => expect(shownLetters()).toEqual(['K', 'J']));

    await user.click(control('Decisions'));
    await waitFor(() => {
      const letters = shownLetters();
      expect(letters).toEqual(expect.arrayContaining(['I', 'F']));
      for (const excluded of ['L', 'G', 'E', 'D', 'B', 'K', 'J']) expect(letters).not.toContain(excluded);
    });

    await user.click(control('All'));
    await waitFor(() => expect(shownLetters()).toEqual(NEWEST_FIRST));
  });

  // @spec UI-PAGE-TIME-013
  it('adds no patient identifier to any timeline label', async () => {
    await openTimeline();
    const all = text(timeline());
    expect(all).not.toContain(MRN);
    expect(all).not.toContain('7781');
    expect(all).not.toMatch(/\bMRN\b/);
  });
});
