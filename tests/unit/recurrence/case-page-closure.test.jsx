// App-level tests of the slice-8 closure fixes on the recurrence case page,
// src/recurrence/RecurrenceCasePage.jsx at #/recurrence/:id, from the
// closure walkthrough (docs/research/slice8/slice8-walkthrough.md, W1, W3,
// W7, W9) and design critique (docs/research/slice8/slice8-critique.md, C1,
// C2, C3, C8, C22):
//
//   - awaitingEvidence follows RECUR's evidence rule through
//     hasEvidenceAfterCutoff, so evidence at the cutoff instant appended
//     after the routing ends the wait (W1);
//   - "Waiting on: {role}" and " (held)" on the metadata line (C1, C22);
//   - the tier ladder's "Required now" and "Held" tags only while the case is
//     active, on the override line when no tier line names the required tier,
//     each ladder line one text run (W7, C8, C2, W9);
//   - a held tier change reads "Held at {from}; the count of {n} now supports
//     {to}." (C2);
//   - entries at one instant newest first by descending entry ID, and
//     "Case reopened" for an entry into open from a resting status (W3, C3).
//
// Expected behavior comes from the evaluation-page design (Recurrence Case
// Page, Case page wording, Decisions rows "Same-instant order of case
// history", "Required now on a resting case", "Tier reached only through the
// override", "Held requirement in the case history and header", "Waiting on
// in the case header"), the recurrence design (States the UI Must Represent,
// "Waiting on"; the evidence cutoff) and the design-system design
// (`CASE_REOPENED_EVENT_LABEL`).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { REQUIRED_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { pageHeader, squash } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { AT, LOG, OCCURRENCES, PEOPLE, RESOLVE, caseRecord, caseSection, closeCasePage, heldCase, openCasePage } from '../../helpers/ui/recurrence-case-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
});

const tier = (key) => label(REQUIRED_ACTION_LABELS, key);
const WAITING = 'Waiting for completion evidence from an Operational Lead.';
const ONE_INSTANT = '2026-10-06T06:00:00.000Z';
const id = (n) => ulidId('RCE', n);

const sectionText = (sectionId) => squash(caseSection(sectionId)?.textContent ?? '');
const ladderLines = () => [...(caseSection('tier-ladder')?.querySelectorAll('li') ?? [])];
const ladderLine = (text) => ladderLines().find((li) => squash(li.textContent).includes(squash(text))) ?? null;
const hasTag = (li, text) => [...li.querySelectorAll('span')].some((el) => squash(el.textContent) === squash(text));
/** Close the page and clear the DOM before the next page of the same test. */
function closePage() {
  closeCasePage();
  cleanup();
}
const timelineTexts = () => [...(caseSection('timeline')?.querySelectorAll('li') ?? [])].map((li) => squash(li.textContent));

/**
 * Routed on Escalation, routed at ONE_INSTANT with entry ID id(900), and completion evidence logged at the same
 * instant with entry ID id(901) (appended after the routing) or id(899) (`appended: 'before'`).
 */
function routedWithEvidence({ appended = 'after', allowedActions = [LOG, RESOLVE] } = {}) {
  const base = caseRecord('routed', { allowedActions, requiredActionKey: 'escalation_corrective', computedActionKey: 'escalation_corrective' });
  return {
    ...base,
    routings: [{ ...base.routings[0], id: id(900), routedAtIso: ONE_INSTANT, tierKey: 'escalation_corrective' }],
    actionLog: [
      ...base.actionLog,
      { id: id(appended === 'after' ? 901 : 899), type: 'completion_evidence', note: 'Corrective plan delivered and signed off.', byUserId: PEOPLE.ops_lead.id, byRole: 'ops_lead', atIso: ONE_INSTANT, episode: 1 },
    ],
  };
}

describe('waiting for completion evidence (W1)', () => {
  // @spec UI-PAGE-RECUR-038, RECUR-UI-007, RECUR-STATE-018
  it('ends the wait once evidence at the cutoff instant was appended after the routing, for a QA Lead and an Operational Lead', async () => {
    await openCasePage({ role: 'qa_lead', record: routedWithEvidence() });
    expect(sectionText('summary')).not.toContain(squash(WAITING));
    closePage();

    await openCasePage({ role: 'ops_lead', record: routedWithEvidence({ allowedActions: [LOG] }) });
    expect(sectionText('summary')).not.toContain(squash('Log completion evidence.'));
  });

  // @spec UI-PAGE-RECUR-038, RECUR-UI-007, RECUR-STATE-018
  it('keeps waiting when the evidence at that instant was appended before the routing', async () => {
    await openCasePage({ role: 'qa_lead', record: routedWithEvidence({ appended: 'before', allowedActions: [LOG] }) });
    expect(sectionText('summary')).toContain(squash(WAITING));
  });
});

describe('the metadata line: waiting on and held (C1, C22)', () => {
  const header = () => squash(pageHeader()?.textContent ?? '');

  // @spec UI-PAGE-RECUR-035, RECUR-UI-032
  it('names the role the case waits on, and no one on a resting case', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    expect(header()).toContain(squash('Waiting on: QA Lead'));
    closePage();

    await openCasePage({ role: 'program_director', record: routedWithEvidence({ appended: 'before', allowedActions: [] }) });
    expect(header()).toContain(squash('Waiting on: Operational Lead'));
    closePage();

    await openCasePage({ role: 'program_director', record: routedWithEvidence({ allowedActions: [] }) });
    expect(header()).toContain(squash('Waiting on: QA Lead'));
    closePage();

    await openCasePage({ role: 'qa_lead', record: caseRecord('resolved') });
    expect(header()).toContain(squash('Waiting on: No one'));
  });

  // @spec UI-PAGE-RECUR-035
  it('follows the required action with "(held)" while the requirement is held, and not otherwise', async () => {
    await openCasePage({ role: 'qa_lead', record: heldCase({ allowedActions: [LOG] }) });
    expect(header()).toContain(squash(`${tier('formal_retraining')} (held)`));
    closePage();

    await openCasePage({ role: 'qa_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    expect(header()).not.toContain('(held)');
  });
});

describe('the tier ladder tags and lines (W7, C8, C2, W9)', () => {
  // @spec UI-PAGE-RECUR-036, UI-PAGE-RECUR-007
  it('tags the required tier "Required now" while the case is active', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    const line = ladderLine(`${tier('targeted_coaching')}: reached at 2`);
    expect(line).not.toBeNull();
    expect(hasTag(line, 'Required now')).toBe(true);
    expect(ladderLines().filter((li) => hasTag(li, 'Required now'))).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-036
  it('shows no "Required now" or "Held" tag on a resolved or adjusted case', async () => {
    for (const status of ['resolved', 'adjusted_below_threshold']) {
      await openCasePage({ role: 'qa_lead', record: caseRecord(status) });
      expect(ladderLines().length, status).toBeGreaterThan(0);
      expect(sectionText('tier-ladder'), status).not.toContain(squash('Required now'));
      expect(ladderLines().some((li) => hasTag(li, 'Held')), status).toBe(false);
      closePage();
    }
  });

  // @spec UI-PAGE-RECUR-036, UI-PAGE-RECUR-008
  it('puts the tag on the Critical override line when no tier line names the required tier', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG], requiredActionKey: 'immediate_leadership', computedActionKey: 'immediate_leadership' }) });
    const override = ladderLine('Critical override:');
    expect(override).not.toBeNull();
    expect(hasTag(override, 'Required now')).toBe(true);
    expect(ladderLines().filter((li) => hasTag(li, 'Required now'))).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-036, UI-PAGE-RECUR-007
  it('adds a "Held" tag after "Required now" on a held requirement, and reads each line as one text run', async () => {
    await openCasePage({ role: 'qa_lead', record: heldCase({ allowedActions: [LOG] }) });
    const phrase = `2 of 3 occurrences toward ${tier('formal_retraining')}`;
    const line = ladderLine(phrase);
    expect(line).not.toBeNull();
    expect(hasTag(line, 'Required now')).toBe(true);
    expect(hasTag(line, 'Held')).toBe(true);
    const tags = [...line.querySelectorAll('span')].map((el) => squash(el.textContent));
    expect(tags.indexOf('Held'), '"Held" follows "Required now"').toBeGreaterThan(tags.indexOf(squash('Required now')));
    expect([...line.querySelectorAll('span')].some((el) => el.textContent === phrase), 'the line is one text run').toBe(true);
    const override = ladderLine('Critical override:');
    const overrideText = `Critical override: ${tier('immediate_leadership')} from 2 occurrences of Critical severity`;
    expect([...override.querySelectorAll('span')].some((el) => el.textContent === overrideText), 'the override line is one text run').toBe(true);
  });
});

describe('the held tier change in the Action log (C2)', () => {
  // @spec UI-PAGE-RECUR-037, UI-PAGE-RECUR-011
  it('reads "Held at {from}; the count of {n} now supports {to}."', async () => {
    await openCasePage({ role: 'qa_lead', record: heldCase({ allowedActions: [LOG] }) });
    const log = sectionText('action-log');
    expect(log).toContain(squash(`Held at ${tier('formal_retraining')}; the count of 2 now supports ${tier('targeted_coaching')}.`));
    expect(log).not.toContain(squash(`${tier('formal_retraining')} to ${tier('targeted_coaching')} (2 occurrences)`));
  });
});

describe('same-instant order and the reopened case (W3, C3)', () => {
  const status = (n, fromStatus, toStatus, atIso = ONE_INSTANT) => ({ id: id(n), fromStatus, toStatus, atIso, byUserId: PEOPLE.qa_lead.id, cause: null, episode: 1 });

  // @spec UI-PAGE-RECUR-027, UI-PAGE-RECUR-017
  it('lists Timeline and Action log entries at one instant with the later appended first', async () => {
    const base = caseRecord('resolved');
    const record = {
      ...base,
      statusHistory: [status(910, null, 'open'), status(911, 'open', 'action_logged'), status(912, 'action_logged', 'resolved')],
      actionLog: [
        { id: id(920), type: 'system', note: 'Case opened at Targeted Coaching.', byUserId: null, byRole: null, atIso: ONE_INSTANT, episode: 1 },
        { id: id(921), type: 'action', note: 'Coaching session held on booking.', byUserId: PEOPLE.qa_lead.id, byRole: 'qa_lead', atIso: ONE_INSTANT, episode: 1 },
      ],
      resolutions: [{ ...base.resolutions[0], id: id(922), resolvedAtIso: ONE_INSTANT }],
      tierChanges: [{ ...base.tierChanges[0], id: id(919), atIso: ONE_INSTANT }],
    };
    await openCasePage({ role: 'qa_lead', record });

    const timeline = timelineTexts();
    expect(timeline).toHaveLength(3);
    expect(timeline[0]).toContain('Resolved');
    expect(timeline[1]).toContain(squash('Action logged'));
    expect(timeline[2]).toContain(squash('Case opened'));

    const log = [...caseSection('action-log').querySelectorAll('li')].map((li) => squash(li.textContent));
    expect(log[0]).toContain('Resolved');
    expect(log[1]).toContain(squash('Coaching session held on booking.'));
    expect(log[2]).toContain(squash('Case opened at Targeted Coaching.'));
    expect(log[3]).toContain(squash('New episode'));
  });

  // @spec UI-PAGE-RECUR-027, UI-DS-LABEL-046
  it('phrases an entry into open from a resting status as "Case reopened", and the first opening as "Case opened"', async () => {
    const base = caseRecord('open', { allowedActions: [LOG], occurrences: OCCURRENCES });
    const record = {
      ...base,
      statusHistory: [
        status(930, null, 'open', AT.opened),
        status(931, 'open', 'action_logged', AT.logged),
        status(932, 'action_logged', 'resolved', AT.routed),
        status(933, 'resolved', 'open', AT.adjusted),
      ],
    };
    await openCasePage({ role: 'qa_lead', record });
    const timeline = timelineTexts();
    expect(timeline[0]).toContain(squash('Case reopened'));
    expect(timeline[1]).toContain('Resolved');
    expect(timeline.at(-1)).toContain(squash('Case opened'));
    expect(timeline.filter((text) => text.includes(squash('Case opened')))).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-027, UI-DS-LABEL-046
  it('phrases an entry into open from adjusted below threshold as "Case reopened"', async () => {
    const base = caseRecord('open', { allowedActions: [LOG], occurrences: OCCURRENCES });
    const record = {
      ...base,
      statusHistory: [status(940, null, 'open', AT.opened), status(941, 'open', 'adjusted_below_threshold', AT.logged), status(942, 'adjusted_below_threshold', 'open', AT.adjusted)],
    };
    await openCasePage({ role: 'qa_lead', record });
    const timeline = timelineTexts();
    expect(timeline).toHaveLength(3);
    expect(timeline[0]).toContain(squash('Case reopened'));
    expect(timeline[1]).toContain(squash('Adjusted below threshold'));
    expect(timeline[2]).toContain(squash('Case opened'));
    expect(timeline[2]).not.toContain(squash('Case reopened'));
  });
});
