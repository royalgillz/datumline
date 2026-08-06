// Tests for the ways into the evaluation page's version comparison in read
// mode (build slice 5, sub-slice 5a, area A6): Compare versions in the More
// actions menu (src/evaluation/MoreActions.jsx with its optional `extra`
// entry list, appended after the action entries, while MORE_ACTIONS_HOSTED
// stays action-only), choosing it to show the latest version against the
// previous one, the timeline's "Compare with {n-1}" link
// (src/evaluation/Timeline.jsx) and the Rework rounds section's link to each
// round's two versions (src/evaluation/RecordColumn.jsx), both built through
// `routeFor` with `compare` (src/shell/routes.js).
//
// Staged under tests/_pending/unit/evaluation/; the 5a pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Header: Compare versions when the record has two or more versions and the
// page hosts the comparison; Timeline: "Version {n}" with "Compare with
// {n-1}"; Record Column: the Rework rounds link to compare the two versions;
// Version Comparison), and decisions G99 (`MoreActions` `extra`, the
// `versions` section in read mode) and G102 (`routeFor` carries `compare`)
// in docs/research/slice5/decisions-5.md.
//
// DOM contract the tests rely on (contract choices where the designs leave
// the detail open):
//   - The menu trigger is the header button named "More actions"; the menu
//     is a UI-DS DropdownMenu (role menu, entries role menuitem); the entry
//     reads "Compare versions".
//   - Choosing Compare versions moves keyboard focus into the `versions`
//     section (its heading or the diff card).
//   - The comparison labels each version "Version {n}: {reason label}".
//   - The timeline link is named "Compare with {n-1}" and sits in the entry
//     (`li`) that shows "Version {n}"; the rework round link sits in the
//     round's `li` of the `rework-reason` section. Each href is routeFor's
//     evaluation URL whose query holds compare={a}..{b}.
//
// Vitest project 'ui' (jsdom). App tests run under fake timers at START_ISO
// through openEvaluationPage; the MoreActions component test uses real
// timers. Test data only: every name and ID is fictional.

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MORE_ACTIONS_HOSTED, MoreActions } from '../../../src/evaluation/MoreActions.jsx';
import { routeFor } from '../../../src/shell/routes.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { buildVersion, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  closedRecord,
  closeEvaluationPage,
  EVAL_ID,
  fullClosedRecord,
  openEvaluationPage,
  pageHeader,
  PEOPLE,
  reworkInProgress,
  squash,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Testing Library's waitFor (and its act wrapper) drive the clock only when a `jest` global exposes
// advanceTimersByTime; without it they wait on Vitest's fake setTimeout, which never fires, and hang.
globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real routeFor, wrapped so a test can see that the Compare links are built through it (G102).
vi.mock('../../../src/shell/routes.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, routeFor: vi.fn(real.routeFor) };
});

const FIND = { timeout: 15000 };
const COMPARE_VERSIONS = 'Compare versions';
const COMPARE_EXTRA = Object.freeze([{ key: 'compareVersions', label: COMPARE_VERSIONS }]);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
});

// ---------------------------------------------------------------------------
// Records

/** One timeline entry (EVAL's TimelineEntry shape) whose reason text names it. */
function timelineEntry(letter, atIso, kind, versionNumber, statusAfter) {
  const byLead = kind === 'closed_not_escalated';
  return {
    key: `test:${letter}:${kind}`,
    atIso,
    kind,
    actorUserId: byLead ? PEOPLE.qa_lead.id : PEOPLE.qas.id,
    actorRole: byLead ? 'qa_lead' : 'qas',
    actorNameSnapshot: byLead ? PEOPLE.qa_lead.name : PEOPLE.qas.name,
    reason: `Timeline entry ${letter}.`,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber,
    statusAfter,
  };
}

/** A closed record with three versions (submitted, then two rework resubmissions) and their timeline entries. */
function threeVersionRecord() {
  const versions = [1, 2, 3].map((n) =>
    buildVersion(n, {
      reasonKey: n === 1 ? 'submitted' : 'rework_resubmitted',
      content: validContent({ overallComment: `Version ${n} overall comment.` }),
      createdAtIso: `2026-10-0${1 + n}T17:00:00.000Z`,
      createdByUserId: PEOPLE.qas.id,
    }),
  );
  return closedRecord({
    versionCount: 3,
    versions,
    content: versions[2].content,
    timeline: [
      timelineEntry('A', '2026-10-02T17:00:00.000Z', 'submitted', 1, 'submitted'),
      timelineEntry('B', '2026-10-03T17:00:00.000Z', 'resubmitted', 2, 'submitted'),
      timelineEntry('C', '2026-10-04T17:00:00.000Z', 'resubmitted', 3, 'submitted'),
      timelineEntry('D', '2026-10-06T17:00:00.000Z', 'closed_not_escalated', 3, 'closed'),
    ],
  });
}

/**
 * Reopened by an Administrator to QAS Rework (creating version 2),
 * resubmitted as version 3 and closed again: one rework round from version 2
 * to version 3.
 */
function reopenedRoundRecord() {
  const versions = [
    buildVersion(1, { reasonKey: 'submitted', content: validContent() }),
    buildVersion(2, { reasonKey: 'admin_reopened', content: validContent(), createdByUserId: PEOPLE.administrator.id, createdByRole: 'administrator' }),
    buildVersion(3, { reasonKey: 'rework_resubmitted', content: validContent({ overallComment: 'Rework after the reopening.' }) }),
  ];
  return closedRecord({
    versionCount: 3,
    versions,
    content: versions[2].content,
    reworkHistory: [
      {
        id: ulidId('HIS', 22),
        kind: 'returned',
        round: 1,
        source: 'administrator_reopening',
        returnReason: TEXT.reopenReason,
        reworkTargets: [],
        returnedByUserId: PEOPLE.administrator.id,
        returnedAtIso: '2026-10-07T17:00:00.000Z',
        returnedVersionNumber: 2,
        qasReworkAttemptId: ulidId('ATT', 8),
      },
      {
        id: ulidId('HIS', 23),
        kind: 'resubmitted',
        round: 1,
        resubmittedAtIso: '2026-10-08T14:00:00.000Z',
        resubmittedByUserId: PEOPLE.qas.id,
        resubmittedVersionNumber: 3,
        scoreBefore: 76,
        scoreAfter: 76,
        classificationBefore: 'medium',
        classificationAfter: 'medium',
        effectiveSeverityBefore: 'high',
        effectiveSeverityAfter: 'high',
        changedPaths: ['content.overallComment'],
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Page helpers

async function openRecord(record, { role = 'qa_lead', query = '' } = {}) {
  const page = await openEvaluationPage({ role, records: [record], hash: `#/evaluations/${record.id}${query}` });
  await waitFor(() => expect(document.getElementById('summary')).not.toBeNull(), FIND);
  await settle(40);
  return { ...page, user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }) };
}

function moreActionsTrigger() {
  const header = pageHeader();
  return header ? within(header).queryByRole('button', { name: 'More actions' }) : null;
}

/** Open the More actions menu with the keyboard and return it. */
async function openMoreActions(user, trigger = moreActionsTrigger()) {
  expect(trigger, 'the header offers More actions').not.toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  // settle() advances the fake clock; the MoreActions component tests run on real timers.
  if (vi.isFakeTimers()) await settle(20);
  else await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const menu = screen.queryByRole('menu');
  expect(menu, 'the More actions menu opened').not.toBeNull();
  return menu;
}

function menuLabels(menu) {
  return within(menu)
    .getAllByRole('menuitem')
    .map((item) => squash(item.textContent));
}

function versionsText() {
  return squash(document.getElementById('versions')?.textContent);
}

/** The `compare` value of an href's query, or null. */
function compareOf(href) {
  const mark = String(href ?? '').indexOf('?');
  return mark >= 0 ? new URLSearchParams(href.slice(mark + 1)).get('compare') : null;
}

/** The href without its query. */
function pathOf(href) {
  return String(href ?? '').split('?')[0];
}

/** The timeline entry (li) whose reason reads "Timeline entry {letter}.". */
function timelineEntryOf(letter) {
  const timeline = document.getElementById('timeline');
  const li = [...(timeline?.querySelectorAll('li') ?? [])].find((el) => (el.textContent ?? '').includes(`Timeline entry ${letter}.`));
  if (!li) throw new Error(`No timeline entry ${letter}`);
  return li;
}

/** The links of `root` whose href carries a compare value. */
function compareLinks(root) {
  return [...(root?.querySelectorAll('a[href]') ?? [])].filter((a) => compareOf(a.getAttribute('href')) !== null);
}

/** The module instance the App rendered with (renderApp resets modules before importing the App). */
async function renderedRouteFor() {
  const routes = await import('../../../src/shell/routes.js');
  return routes.routeFor;
}

function routeForCalledWithCompare(fn, compare) {
  return fn.mock.calls.some(([ref]) => ref?.type === 'evaluation' && ref?.id === EVAL_ID && ref?.extra?.compare === compare);
}

// ---------------------------------------------------------------------------

describe('MoreActions extra entries', () => {
  // @spec UI-PAGE-HEADER-017
  it('appends the extra Compare versions entry after the action entries and passes its key to onChoose', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(
      <MoreActions
        evaluation={{ allowedActions: [{ action: 'deleteDraft', requires: {}, minLength: null }] }}
        extra={COMPARE_EXTRA}
        onChoose={onChoose}
      />,
    );
    const menu = await openMoreActions(user, screen.getByRole('button', { name: 'More actions' }));
    expect(menuLabels(menu)).toEqual([squash(ACTION_LABELS.deleteDraft), squash(COMPARE_VERSIONS)]);
    await user.click(within(menu).getByRole('menuitem', { name: COMPARE_VERSIONS }));
    expect(onChoose).toHaveBeenCalledWith('compareVersions');
  });

  // @spec UI-PAGE-HEADER-017
  it('shows the menu for an extra entry alone, and MORE_ACTIONS_HOSTED stays action-only', async () => {
    const user = userEvent.setup();
    render(<MoreActions evaluation={{ allowedActions: [] }} extra={COMPARE_EXTRA} onChoose={() => {}} />);
    const menu = await openMoreActions(user, screen.getByRole('button', { name: 'More actions' }));
    expect(menuLabels(menu)).toEqual([squash(COMPARE_VERSIONS)]);
    expect(MORE_ACTIONS_HOSTED).not.toContain('compareVersions');
    expect(MORE_ACTIONS_HOSTED.every((key) => Object.hasOwn(ACTION_LABELS, key))).toBe(true);
  });
});

describe('Compare versions in the page header', () => {
  // @spec UI-PAGE-HEADER-017
  it.each(['qa_lead', 'program_director', 'administrator', 'qas'])('lists Compare versions for a record with two versions read by %s', async (role) => {
    const page = await openRecord(fullClosedRecord(), { role });
    const menu = await openMoreActions(page.user);
    expect(menuLabels(menu)).toContain(squash(COMPARE_VERSIONS));
  });

  // @spec UI-PAGE-HEADER-017
  it('offers no Compare versions for a record with one version (the empty menu is not shown)', async () => {
    await openRecord(closedRecord());
    expect(moreActionsTrigger()).toBeNull();
    expect(screen.queryByRole('menuitem', { name: COMPARE_VERSIONS })).toBeNull();
  });

  // @spec UI-PAGE-HEADER-019
  it('shows the latest version against the previous one when Compare versions is chosen, whatever pair was open', async () => {
    const page = await openRecord(threeVersionRecord(), { query: '?compare=1..3' });
    await waitFor(() => expect(versionsText()).toContain(squash('Version 1:')), FIND);

    const menu = await openMoreActions(page.user);
    await page.user.click(within(menu).getByRole('menuitem', { name: COMPARE_VERSIONS }));
    await settle(40);

    await waitFor(() => {
      expect(versionsText()).toContain(squash('Version 2: Resubmitted after rework'));
      expect(versionsText()).toContain(squash('Version 3: Resubmitted after rework'));
      expect(versionsText()).not.toContain(squash('Version 1:'));
    }, FIND);
    await waitFor(() => expect(document.getElementById('versions').contains(document.activeElement), 'focus moves to the comparison').toBe(true), FIND);
  });
});

describe('the timeline Compare links', () => {
  // @spec UI-PAGE-TIME-009
  it('shows "Version {n}" with a "Compare with {n-1}" link built through routeFor, and no link for version 1', async () => {
    await openRecord(threeVersionRecord());
    await waitFor(() => expect(document.getElementById('timeline')).not.toBeNull(), FIND);
    const base = routeFor({ type: 'evaluation', id: EVAL_ID });

    const first = timelineEntryOf('A');
    expect(squash(first.textContent)).toContain('Version1');
    expect(within(first).queryByRole('link', { name: /Compare with/ })).toBeNull();

    for (const [letter, n] of [['B', 2], ['C', 3], ['D', 3]]) {
      const li = timelineEntryOf(letter);
      expect(squash(li.textContent)).toContain(`Version${n}`);
      const link = within(li).getByRole('link', { name: `Compare with ${n - 1}` });
      expect(pathOf(link.getAttribute('href'))).toBe(base);
      expect(compareOf(link.getAttribute('href'))).toBe(`${n - 1}..${n}`);
    }

    const built = await renderedRouteFor();
    expect(vi.isMockFunction(built)).toBe(true);
    expect(routeForCalledWithCompare(built, '1..2'), 'routeFor({ type: "evaluation", id, extra: { compare: "1..2" } })').toBe(true);
    expect(routeForCalledWithCompare(built, '2..3')).toBe(true);
  });

  // @spec UI-PAGE-TIME-009
  it('opens that comparison when the link is followed', async () => {
    const page = await openRecord(threeVersionRecord());
    await waitFor(() => expect(versionsText()).toContain(squash('Version 3:')), FIND);
    await page.user.click(within(timelineEntryOf('B')).getByRole('link', { name: 'Compare with 1' }));
    await settle(40);
    await waitFor(() => {
      expect(versionsText()).toContain(squash('Version 1: Submitted'));
      expect(versionsText()).toContain(squash('Version 2: Resubmitted after rework'));
      expect(versionsText()).not.toContain(squash('Version 3:'));
    }, FIND);
  });
});

describe('the Rework rounds compare links', () => {
  // @spec UI-PAGE-RECORD-014
  it('links a resubmitted round to the comparison of its returned and resubmitted versions', async () => {
    await openRecord(fullClosedRecord());
    const section = await waitFor(() => {
      const found = document.getElementById('rework-reason');
      expect(found).not.toBeNull();
      return found;
    }, FIND);
    const links = compareLinks(section);
    expect(links).toHaveLength(1);
    expect(pathOf(links[0].getAttribute('href'))).toBe(routeFor({ type: 'evaluation', id: EVAL_ID }));
    expect(compareOf(links[0].getAttribute('href'))).toBe('1..2');
    expect(routeForCalledWithCompare(await renderedRouteFor(), '1..2')).toBe(true);
  });

  // @spec UI-PAGE-RECORD-014
  it('gives a round still in rework no compare link', async () => {
    await openRecord(reworkInProgress());
    const section = await waitFor(() => {
      const found = document.getElementById('rework-reason');
      expect(found).not.toBeNull();
      return found;
    }, FIND);
    const rounds = [...section.querySelectorAll('li')].filter((li) => /Round \d/.test(li.textContent ?? ''));
    expect(rounds).toHaveLength(2);
    expect(compareLinks(rounds[0]).map((a) => compareOf(a.getAttribute('href')))).toEqual(['1..2']);
    expect(compareLinks(rounds[1])).toEqual([]);
  });

  // @spec UI-PAGE-RECORD-014
  it('links a round opened by an Administrator reopening from the version the reopening created', async () => {
    await openRecord(reopenedRoundRecord());
    const section = await waitFor(() => {
      const found = document.getElementById('rework-reason');
      expect(found).not.toBeNull();
      return found;
    }, FIND);
    expect(compareLinks(section).map((a) => compareOf(a.getAttribute('href')))).toEqual(['2..3']);
  });

  // @spec UI-PAGE-RECORD-014
  it('opens the round comparison when the link is followed', async () => {
    const page = await openRecord(reopenedRoundRecord(), { query: '?compare=1..2' });
    await waitFor(() => expect(versionsText()).toContain(squash('Version 1:')), FIND);
    const link = compareLinks(document.getElementById('rework-reason'))[0];
    expect(link).toBeTruthy();
    await page.user.click(link);
    await settle(40);
    await waitFor(() => {
      expect(versionsText()).toContain(squash('Version 2: Administrator reopening to QAS Rework'));
      expect(versionsText()).toContain(squash('Version 3: Resubmitted after rework'));
      expect(versionsText()).not.toContain(squash('Version 1:'));
    }, FIND);
  });
});
