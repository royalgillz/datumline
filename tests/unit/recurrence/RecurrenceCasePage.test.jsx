// App-level tests for the read-mode recurrence case page,
// src/recurrence/RecurrenceCasePage.jsx registered for #/recurrence/:id
// (sub-slice 5a, area A7; decisions G100, G101, G104, G105 and G106): the
// evaluation page's record-page pattern with RECUR's data, read-only for
// every reader until slice 8: the header, the requirement and held lines,
// the window start, the tier ladder with the Critical override, the
// occurrences with their evaluation links, score and classification, the
// validated-only statement, the read-only action log, RECUR's status
// explanation, the case timeline on the right, no right panel and no
// placeholder, no MRN anywhere, times in the program's calendar timezone,
// the Care Navigator's current name, a revoked or missing case closing with
// a notice, and a failed read showing an error with Retry. From slice 8 the
// readers with case actions see the case action panel (tests in
// case-offers.test.jsx and the other slice-8 case files); here the breadcrumb
// names the case by its display label (G180), timeline entries read as events
// (G192), and the page-without-actions test keeps the Program Director and
// Administrator.
//
// Staged under tests/_pending/unit/recurrence/; the 5a pre-flight moves it to
// tests/unit/recurrence/, so the relative imports below are written for that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page), docs/intent/recurrence/recurrence-design.md
// (Recurrence Case Record; States the UI Must Represent; Visibility and
// Access: "Case pages and case lists never show MRNs"), the design-system
// design (one h1 per page; the top bar names the page only as the current
// crumb; IDs in monospace; read-only values as text, never in a form control;
// the display timezone rule for a recurrence case), the master-data design
// (a Care Navigator's current name on recurrence cases) and decisions G104
// (read layout until slice 8; GET /api/recurrence-cases/:id and GET
// /api/evaluations?ids=), G105 (`policyRevision` on case reads) and G106
// (the history label maps and CASE_STATUS_EXPLANATIONS).
//
// The App is the black box (tests/helpers/ui/recurrence-case-fixtures.js
// openCasePage, which states the DOM contract: sections `summary`,
// `tier-ladder`, `occurrences`, `action-log` in the record column and
// `timeline` in the right column; instants as `time[datetime]`).
//
// Partial in slice 5 (plan notes): UI-PAGE-RECUR-015 (no panel for any
// reader until slice 8), UI-PAGE-RECUR-022 (no note exists yet, so only the
// forced-navigation branch), RECUR-UI-002 and 004 (the explanation half;
// "offer Log action" and "Route to leadership" are slice 8), RECUR-UI-018
// (the case read; the list is slice 8), MDATA-READ-028 (the case page) and
// RECUR-VIS-009 (the case page; the list is slice 8).
//
// Assumptions where no design fixes the detail:
//   - tier names on the page come from REQUIRED_ACTION_LABELS, so the
//     design's "3 of 4 to Escalation" reads "3 of 4" beside the Escalation
//     tier's label, and "Required: Formal Retraining." reads
//     "Required: Formal Retraining & Performance Review.";
//   - "A {tier} is required." and "Resolved on {date}." take the
//     REQUIRED_ACTION_LABELS label and the "Oct 5, 2026" date form;
//   - the occurrence date is the occurrence's `encounterLocalDate` in the
//     "Sep 14, 2026" form (formatLocalDate).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { isRoutingTier } from '../../../src/domain/recurrence.js';
import { routeFor } from '../../../src/shell/routes.js';
import { formatDateTime, formatLocalDate, formatScore } from '../../../src/ui/format.js';
import {
  ACTION_LOG_TYPE_LABELS,
  CASE_STATUS_EVENT_LABELS,
  CASE_STATUS_LABELS,
  CLASSIFICATION_LABELS,
  REMOVAL_REASON_LABELS,
  REQUIRED_ACTION_LABELS,
  TIER_CHANGE_DIRECTION_LABELS,
  label,
} from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, pageColumns, pageH1s, pageHeader, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  AT,
  CASE_ID,
  CN_NAME,
  CN_RECORDED_NAME,
  DEFAULT_POLICY_REVISION,
  FLAG,
  GUARD_MESSAGE,
  LOG,
  MRNS,
  NOTES,
  OCCURRENCES,
  ORGANIZATION_ZONE,
  PEOPLE,
  PROGRAM_ZONE,
  ROUTE,
  SCORES,
  caseRecord,
  caseSection,
  closeCasePage,
  heldCase,
  historyCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const READERS = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const CASE_ACTION_NAMES = ['Log action', 'Log completion evidence', 'Route to leadership', 'Resolve', 'Lower requirement', 'Add note'];
const tier = (key) => label(REQUIRED_ACTION_LABELS, key);
/** Every status explanation line, or its fixed part. */
const EXPLANATION_LINES = Object.freeze([
  'is required. Log the action taken.',
  'This tier requires routing to Operations leadership before it can be resolved.',
  'Waiting for completion evidence from an Operational Lead.',
  'Log completion evidence.',
  'Reopens automatically if a new validated occurrence qualifies.',
  'Below threshold after a change to validated evaluations',
]);

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  page = undefined;
});

async function open(options) {
  page = await openCasePage(options);
  return page;
}

/** Close the current page and render the next one in the same test. */
async function reopen(options) {
  closeCasePage();
  cleanup();
  resetBrowserState();
  setViewportWidth(1280);
  return open(options);
}

function mainText() {
  return squash(mainRegion()?.textContent);
}

function expectMainHas(...parts) {
  const text = mainText();
  for (const part of parts) expect(text, `the page shows "${part}"`).toContain(squash(part));
}

/** Case action controls anywhere on the page (buttons or links named as RECUR's actions). */
function caseActionControls() {
  const main = within(mainRegion());
  return CASE_ACTION_NAMES.flatMap((name) => [...main.queryAllByRole('button', { name }), ...main.queryAllByRole('link', { name })]);
}

/** The occurrence row (innermost li or tr) holding the link to `evaluationId`. */
function occurrenceRow(evaluationId) {
  const href = routeFor({ type: 'evaluation', id: evaluationId });
  const link = caseSection('occurrences')?.querySelector(`a[href="${href}"]`);
  return link?.closest('li, tr') ?? null;
}

// ---------------------------------------------------------------------------

describe('the case page at #/recurrence/{id}', () => {
  // @spec UI-PAGE-RECUR-001, UI-PAGE-RECUR-017
  it('renders the case from its read: record column left, case timeline right, no placeholder', async () => {
    const record = caseRecord('routed', { allowedActions: [LOG] });
    const p = await open({ role: 'qa_lead', record });

    expect(p.caseRequests().length).toBeGreaterThan(0);
    expect(mainText()).not.toContain(squash('Arrives in slice'));

    const { record: left, side, parent } = pageColumns();
    expect(left, 'the record column').not.toBeNull();
    expect(side, 'the timeline column').not.toBeNull();
    expect(left).not.toBe(side);
    expect([...parent.children].indexOf(left)).toBeLessThan([...parent.children].indexOf(side));
    for (const id of ['summary', 'tier-ladder', 'occurrences', 'action-log']) {
      expect(left.querySelector(`#${id}`), `#${id} in the record column`).not.toBeNull();
      expect(side.querySelector(`#${id}`), `#${id} not in the right column`).toBeNull();
    }

    // The timeline shows every status change of the case as an event with its time.
    const timeline = caseSection('timeline');
    for (const entry of record.statusHistory) {
      expect(timeline.querySelector(`time[datetime="${entry.atIso}"]`), `timeline event at ${entry.atIso}`).not.toBeNull();
    }
    // Each status entry reads as the event that entered it (G192).
    expect(squash(timeline.textContent)).toContain(squash(label(CASE_STATUS_EVENT_LABELS, 'routed')));
  });

  // @spec UI-DS-PAGE-001, UI-DS-PAGE-003, UI-PAGE-RECUR-002
  it('has one h1 naming the Care Navigator and flag, and the top bar names the case only as the current crumb', async () => {
    await open({ role: 'program_director', record: caseRecord('routed') });

    const h1s = pageH1s();
    expect(h1s).toHaveLength(1);
    expect(mainRegion().contains(h1s[0])).toBe(true);
    expect(squash(h1s[0].textContent)).toContain(squash(`${CN_NAME} · ${FLAG.code}`));

    const crumbs = document.querySelector('nav[aria-label="Breadcrumb"]');
    expect(crumbs, 'the breadcrumb trail').not.toBeNull();
    // The current crumb is the case display label once the case is loaded (G180).
    expect(squash(crumbs.textContent)).toBe(squash(`Recurrence cases / ${CN_NAME} · ${FLAG.code}`));
    const bar = document.querySelector('header').cloneNode(true);
    bar.querySelector('nav[aria-label="Breadcrumb"]')?.remove();
    expect(squash(bar.textContent)).not.toContain(CASE_ID);
    expect(squash(bar.textContent)).not.toContain(squash(CN_NAME));
  });

  // Walkthrough S23: the raw ID read as code in the header line; it is reached through "Copy case ID".
  // @spec UI-PAGE-RECUR-002, UI-DS-STYLE-003, MDATA-READ-028
  it('shows in the header a "Copy case ID" button, the status, the required action and the program, and no raw case ID', async () => {
    await open({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });
    const header = pageHeader();
    expect(header, 'the case page header').not.toBeNull();
    const text = squash(header.textContent);
    for (const part of [label(CASE_STATUS_LABELS, 'action_logged'), tier('formal_retraining')]) {
      expect(text, `header holds "${part}"`).toContain(squash(part));
    }
    expect(text).toMatch(/Haven|HAVEN/);
    expect(text).not.toContain(CASE_ID);
    expect(within(header).getAllByRole('button', { name: 'Copy case ID' })).toHaveLength(1);
    const h1 = pageH1s()[0];
    expect(squash(h1.textContent).startsWith(squash(CN_NAME)), 'the name leads the h1').toBe(true);
  });

  // @spec MDATA-READ-028
  it("shows the Care Navigator's current name, never the name recorded on the evaluations", async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    expectMainHas(CN_NAME);
    expect(mainText()).not.toContain(squash(CN_RECORDED_NAME));
  });

  // @spec UI-PAGE-RECUR-003, RECUR-VIS-009
  it('shows no MRN anywhere, for every reader, although the evaluation reads carry them', async () => {
    for (const role of READERS) {
      if (role === 'qa_lead') await open({ role, record: caseRecord('routed', { allowedActions: [LOG] }) });
      else await reopen({ role, record: caseRecord('routed', { allowedActions: role === 'ops_lead' ? [LOG] : [] }) });
      expect(caseSection('occurrences'), `${role}: the occurrences render`).not.toBeNull();
      const text = document.body.textContent ?? '';
      expect(text, role).not.toMatch(/\bMRN\b/i);
      for (const mrn of Object.values(MRNS)) {
        expect(text, `${role}: ${mrn}`).not.toContain(mrn);
        expect(text, `${role}: last four of ${mrn}`).not.toContain(`•••• ${mrn.slice(-4)}`);
      }
    }
  });
});

describe('the requirement', () => {
  // @spec UI-PAGE-RECUR-004
  it('states "Required: {required action}." for every status', async () => {
    const cases = [
      ['open', 'targeted_coaching'],
      ['routed', 'formal_retraining'],
      ['resolved', 'targeted_coaching'],
      ['adjusted_below_threshold', 'targeted_coaching'],
    ];
    for (const [i, [status, key]] of cases.entries()) {
      const options = { role: 'administrator', record: caseRecord(status) };
      if (i === 0) await open(options);
      else await reopen(options);
      expect(squash(caseSection('summary')?.textContent), status).toContain(squash(`Required: ${tier(key)}.`));
    }
  });

  // @spec UI-PAGE-RECUR-005, RECUR-UI-012
  it('shows both tiers while the requirement is held above what the count supports, and only one when it is not', async () => {
    await open({ role: 'program_director', record: heldCase() });
    const summary = squash(caseSection('summary')?.textContent);
    expect(summary).toContain(squash(`Required: ${tier('formal_retraining')}.`));
    expect(summary).toContain(squash(`Current count supports: ${tier('targeted_coaching')}.`));

    await reopen({ role: 'program_director', record: caseRecord('routed') });
    expect(mainText()).not.toContain(squash('Current count supports'));
  });

  // @spec UI-PAGE-RECUR-006, RECUR-UI-013
  it('shows the window start date when the policy has a lookback, and no window start without one', async () => {
    const policyRevision = { ...DEFAULT_POLICY_REVISION, lookbackDays: 180 };
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG], policyRevision, windowStartDate: '2026-04-12' }) });
    expect(squash(caseSection('summary')?.textContent)).toContain(squash(formatLocalDate('2026-04-12')));

    await reopen({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    expect(mainText()).not.toContain(squash(formatLocalDate('2026-04-12')));
    expect(mainRegion().textContent).not.toMatch(/window start/i);
  });
});

describe('the tier ladder', () => {
  const POLICY = {
    thresholds: { targeted_coaching: 3, formal_retraining: 5, escalation_corrective: 7 },
    criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
    lookbackDays: null,
  };

  // An Operational Lead reads no recurrence policy (GET /api/recurrence-policies is empty for them), so
  // the thresholds can come only from the case read's policyRevision (decision G105).
  // @spec UI-PAGE-RECUR-007
  it("sets the occurrence count against each tier threshold of the case's policy revision", async () => {
    await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG], policyRevision: POLICY }) });
    const ladder = caseSection('tier-ladder');
    expect(ladder, 'the tier ladder').not.toBeNull();
    const text = squash(ladder.textContent);
    for (const key of ['targeted_coaching', 'formal_retraining', 'escalation_corrective']) {
      expect(text, `the ${key} tier`).toContain(squash(tier(key)));
      expect(text, `the ${key} threshold`).toContain(String(POLICY.thresholds[key]));
    }
    expect(text).toContain(squash('3 of 5'));
    expect(text).toContain(squash('3 of 7'));
    // Not the organization default's thresholds (2, 3 and 4).
    expect(text).not.toContain(squash('3 of 4'));
  });

  // @spec UI-PAGE-RECUR-008
  it('marks the Critical override: its tier, its severity and its minimum count', async () => {
    await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG], policyRevision: POLICY }) });
    const ladder = caseSection('tier-ladder');
    const wanted = squash(tier('immediate_leadership'));
    const entries = [...ladder.querySelectorAll('li, tr, dd, p, div')].filter((el) => squash(el.textContent).includes(wanted));
    const innermost = entries.find((el) => !entries.some((other) => other !== el && el.contains(other)));
    expect(innermost, 'the override entry').toBeTruthy();
    const entry = innermost.closest('li, tr') ?? innermost;
    expect(entry.textContent).toMatch(/Critical/);
    expect(entry.textContent).toContain(String(POLICY.criticalOverride.minCount));
  });

  // Three occurrences against the default thresholds 2, 3 and 4: two tiers met (one passed), one not.
  // @spec UI-PAGE-RECUR-024
  it('reads a met or passed tier as reached at its threshold, never as a count over it', async () => {
    await open({ role: 'qa_lead', record: caseRecord('routed', { count: 3, allowedActions: [LOG] }) });
    const text = squash(caseSection('tier-ladder')?.textContent);
    expect(text).not.toContain(squash('3 of 2'));
    expect(text).not.toContain(squash('3 of 3'));
    expect(text).toContain(squash(`${tier('targeted_coaching')}: reached at 2`));
    expect(text).toContain(squash(`${tier('formal_retraining')}: reached at 3`));
    expect(text).toContain(squash(`3 of 4 occurrences toward ${tier('escalation_corrective')}`));
  });

  // Critique C20: "3 of 4 to Escalation to Ops Leadership ..." stacked two "to"s and named no unit.
  // @spec UI-PAGE-RECUR-007
  it('reads a tier not yet reached as "{count} of {threshold} occurrences toward {tier}"', async () => {
    await open({ role: 'qa_lead', record: caseRecord('routed', { count: 3, allowedActions: [LOG] }) });
    const lines = [...caseSection('tier-ladder').querySelectorAll('li span')].map((el) => el.textContent);
    expect(lines).toContain(`3 of 4 occurrences toward ${tier('escalation_corrective')}`);
    expect(lines.some((line) => / of \d+ to /.test(line))).toBe(false);
  });
});

describe('the occurrences', () => {
  // @spec UI-PAGE-RECUR-009, RECUR-VIS-010, UI-DS-STYLE-003
  it('lists each occurrence with its date, evaluation link, score and classification, for an Operational Lead and a Program Director', async () => {
    for (const [i, role] of ['ops_lead', 'program_director'].entries()) {
      const options = { role, record: caseRecord('routed', { allowedActions: role === 'ops_lead' ? [LOG] : [] }) };
      const p = i === 0 ? await open(options) : await reopen(options);

      const asked = p.evaluationIdReads().flat();
      for (const o of OCCURRENCES) expect(asked, `${role}: ${o.evaluationId} read through ?ids=`).toContain(o.evaluationId);

      for (const o of OCCURRENCES) {
        const row = occurrenceRow(o.evaluationId);
        expect(row, `${role}: the row of ${o.evaluationId}`).not.toBeNull();
        const text = squash(row.textContent);
        expect(text).toContain(squash(formatLocalDate(o.encounterLocalDate)));
        expect(text).toContain(squash(formatScore(SCORES[o.evaluationId].score)));
        expect(text).toContain(squash(label(CLASSIFICATION_LABELS, SCORES[o.evaluationId].scoreClassification)));
        const link = row.querySelector(`a[href="${routeFor({ type: 'evaluation', id: o.evaluationId })}"]`);
        expect(link.closest('.font-mono') ?? link.querySelector('.font-mono'), `${o.evaluationId} in monospace`).not.toBeNull();
      }

      // The duplicate evaluation of the same call is named by the case, so it is a link too.
      const duplicate = caseSection('occurrences').querySelector(`a[href="${routeFor({ type: 'evaluation', id: 'EV-2104' })}"]`);
      expect(duplicate, `${role}: EV-2104 linked`).not.toBeNull();
    }
  });

  // @spec UI-PAGE-RECUR-010
  it('states that only evaluations a QA Lead has validated count as occurrences', async () => {
    await open({ role: 'program_director', record: caseRecord('routed') });
    const text = caseSection('occurrences')?.textContent ?? '';
    expect(text).toMatch(/validated/i);
    expect(text).toMatch(/QA Lead/);
  });
});

describe('the action log', () => {
  // @spec UI-PAGE-RECUR-011, RECUR-VIS-010
  it('shows evidence, routings, resolutions, tier changes and adjustments, read-only', async () => {
    await open({ role: 'program_director', record: historyCase() });
    const log = caseSection('action-log');
    expect(log, 'the action log').not.toBeNull();
    const text = squash(log.textContent);
    for (const note of [NOTES.action, NOTES.evidence, NOTES.route, NOTES.resolve, NOTES.lowered]) {
      expect(text, `holds "${note}"`).toContain(squash(note));
    }
    expect(text).toContain(squash(label(ACTION_LOG_TYPE_LABELS, 'completion_evidence')));
    for (const direction of ['up', 'held', 'down_confirmed']) {
      expect(text, `tier change ${direction}`).toContain(squash(label(TIER_CHANGE_DIRECTION_LABELS, direction)));
    }
    expect(text).toContain(squash(label(REMOVAL_REASON_LABELS, 'flag_removed')));
    expect(log.querySelector(`a[href="${routeFor({ type: 'evaluation', id: 'EV-2105' })}"]`), 'the removed evaluation is a link').not.toBeNull();
    expect(log.querySelector('button, input, textarea, select, [role="combobox"]'), 'no control in the log').toBeNull();
  });

  // RECUR stores the tier key in its system notes ("Escalated to formal_retraining."); the page shows the label.
  // @spec UI-PAGE-RECUR-025
  it('shows the tier keys a system note names through the required action labels', async () => {
    await open({ role: 'program_director', record: historyCase() });
    const text = squash(caseSection('action-log')?.textContent);
    expect(text).not.toContain('formal_retraining');
    expect(text).toContain(squash(`Escalated to ${tier('formal_retraining')}.`));
  });
});

describe('status explanations', () => {
  // @spec UI-PAGE-RECUR-016, RECUR-UI-002
  it('explains an open case to a QA Lead: "{tier} is required. Log the action taken."', async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    expectMainHas(`${tier('targeted_coaching')} is required. Log the action taken.`);
    expect(squash(document.getElementById('main-content').textContent)).not.toContain(squash(`A ${tier('targeted_coaching')} is required`));
  });

  // @spec UI-PAGE-RECUR-016, RECUR-UI-004
  it('explains an action-logged case on a routing tier to a QA Lead', async () => {
    await open({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });
    expectMainHas('This tier requires routing to Operations leadership before it can be resolved.');
  });

  // @spec UI-PAGE-RECUR-016, RECUR-UI-007
  it('tells a QA Lead and a Program Director that a routed case waits for completion evidence', async () => {
    await open({ role: 'qa_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    expectMainHas('Waiting for completion evidence from an Operational Lead.');
    await reopen({ role: 'program_director', record: caseRecord('routed') });
    expectMainHas('Waiting for completion evidence from an Operational Lead.');
  });

  // @spec UI-PAGE-RECUR-016
  it("gives an Operational Lead RECUR's own line for a routed case, and shows no line where the status has none", async () => {
    await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    const routed = squash(caseSection('summary')?.textContent);
    expect(routed).toContain(squash('Log completion evidence.'));
    expect(routed).not.toContain(squash('Waiting for completion evidence'));

    expect(isRoutingTier('targeted_coaching')).toBe(false);
    await reopen({ role: 'qa_lead', record: caseRecord('action_logged', { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', allowedActions: [LOG] }) });
    const logged = squash(caseSection('summary')?.textContent);
    expect(logged).not.toBe('');
    for (const line of EXPLANATION_LINES) expect(logged, line).not.toContain(squash(line));
  });

  // @spec RECUR-UI-007, UI-PAGE-RECUR-016
  it('drops the waiting line once completion evidence follows the evidence cutoff, and keeps it when the evidence precedes a later up tier change', async () => {
    const routed = caseRecord('routed');
    const evidence = { id: 'RCE-EVIDENCE-TEST', type: 'completion_evidence', note: NOTES.evidence, byUserId: PEOPLE.ops_lead.id, byRole: 'ops_lead', atIso: AT.evidence, episode: 1 };
    expect(Date.parse(AT.evidence)).toBeGreaterThan(Date.parse(AT.routed));
    const withEvidence = { actionLog: [...routed.actionLog, evidence] };

    for (const role of ['qa_lead', 'program_director', 'ops_lead']) {
      await reopen({ role, record: caseRecord('routed', withEvidence) });
      const text = squash(caseSection('summary')?.textContent);
      expect(text, role).not.toContain(squash('Waiting for completion evidence from an Operational Lead.'));
      expect(text, role).not.toContain(squash('Log completion evidence.'));
    }

    // The escalation moves after the evidence: the cutoff is now later than the evidence.
    const LATER_UP = '2026-10-06T04:55:00.000Z';
    const tierChanges = routed.tierChanges.map((t) => (t.direction === 'up' ? { ...t, atIso: LATER_UP } : t));
    for (const role of ['qa_lead', 'program_director']) {
      await reopen({ role, record: caseRecord('routed', { ...withEvidence, tierChanges }) });
      expect(squash(caseSection('summary')?.textContent), role).toContain(squash('Waiting for completion evidence from an Operational Lead.'));
    }
  });

  // @spec UI-PAGE-RECUR-016, RECUR-UI-010, UI-DS-TZ-004
  it("explains a resolved case with its resolution date in the program's calendar timezone, and offers no action", async () => {
    await open({ role: 'qa_lead', record: caseRecord('resolved') });
    const date = formatDateTime(AT.resolved, { timeZone: PROGRAM_ZONE, variant: 'date' });
    const elsewhere = formatDateTime(AT.resolved, { timeZone: ORGANIZATION_ZONE, variant: 'date' });
    expect(date).not.toBe(elsewhere);
    expectMainHas(`Resolved on ${date}. Reopens automatically if a new validated occurrence qualifies.`);
    expect(mainText()).not.toContain(squash(`Resolved on ${elsewhere}`));
    expect(caseActionControls()).toEqual([]);
  });

  // @spec UI-PAGE-RECUR-016, RECUR-UI-011
  it('explains a case adjusted below threshold, and offers no action', async () => {
    await open({ role: 'qa_lead', record: caseRecord('adjusted_below_threshold') });
    expectMainHas('Below threshold after a change to validated evaluations; no action is required. Reopens automatically if the pattern recurs.');
    expect(caseActionControls()).toEqual([]);
  });

  // @spec RECUR-UI-025, UI-PAGE-RECUR-016, RECUR-UI-033
  it('shows a Program Director and an Administrator the explanation for the status with no action controls', async () => {
    await open({ role: 'program_director', record: caseRecord('routed') });
    expectMainHas('Waiting for completion evidence from an Operational Lead.');
    expect(caseActionControls()).toEqual([]);

    // A viewer with no allowed action reads who acts, not an instruction (RECUR-UI-033).
    await reopen({ role: 'administrator', record: caseRecord('open') });
    expectMainHas('Waiting for a QA Lead to log the action taken.');
    expect(squash(mainRegion().textContent)).not.toContain(squash(`${tier('targeted_coaching')} is required. Log the action taken.`));
    expect(caseActionControls()).toEqual([]);
  });
});

describe('the page without actions', () => {
  // A reader whose allowedActions is empty sees the read layout; the panel the other readers see is proven in
  // tests/unit/recurrence/case-offers.test.jsx (slice 8).
  // @spec UI-PAGE-RECUR-015, UI-DS-PAGE-007
  it('renders a Program Director and an Administrator without an action panel or placeholder, and no value in a form control', async () => {
    const readers = [
      ['program_director', caseRecord('routed')],
      ['administrator', caseRecord('open')],
      ['program_director', heldCase()],
      ['administrator', caseRecord('action_logged')],
    ];
    for (const [i, [role, record]] of readers.entries()) {
      if (i === 0) await open({ role, record });
      else await reopen({ role, record });
      expect(caseActionControls(), role).toEqual([]);
      const main = mainRegion();
      expect(main.querySelector('input, textarea, select, [role="combobox"], [contenteditable="true"]'), `${role}: no form control`).toBeNull();
      expect(mainText(), role).not.toContain(squash('Arrives in slice'));
      const { side } = pageColumns();
      expect(side, `${role}: the right column`).not.toBeNull();
      // The right column is the case timeline alone.
      expect([...side.querySelectorAll('section[id], [role="region"][id]')].map((el) => el.id).filter((id) => id !== 'timeline'), role).toEqual([]);
    }
  });
});

describe('times', () => {
  // @spec UI-DS-TZ-004
  it("shows every case instant in the program's calendar timezone from bootstrap", async () => {
    const record = historyCase();
    await open({ role: 'qa_lead', record });
    const instants = new Set(Object.values(AT));
    const shown = [...mainRegion().querySelectorAll('time[datetime]')].filter((el) => instants.has(el.getAttribute('datetime')));
    expect(shown.length, 'case instants on the page').toBeGreaterThan(0);
    for (const el of shown) {
      const iso = el.getAttribute('datetime');
      expect(el.getAttribute('title'), iso).toBe(formatDateTime(iso, { timeZone: PROGRAM_ZONE, variant: 'datetime' }));
    }
    // Every case instant falls on Oct 5 in the program zone and on Oct 6 in New York and UTC.
    const log = squash(caseSection('action-log')?.textContent);
    const timeline = squash(caseSection('timeline')?.textContent);
    for (const text of [log, timeline]) expect(text).not.toContain(squash('Oct 6'));
  });
});

describe('a case that goes away or fails to load', () => {
  // @spec RECUR-UI-017, UI-PAGE-RECUR-022
  it('closes the case view with a notice when a revoked change ref arrives', async () => {
    const p = await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    expect(caseSection('summary')).not.toBeNull();

    await p.revoke();
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    expect(pageH1s().some((h) => squash(h.textContent).includes(squash(CN_NAME)))).toBe(false);
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).toHaveLength(0);
    expect(within(document.body).getAllByRole('button', { name: 'Dismiss notification' }).length).toBeGreaterThan(0);
  });

  // @spec UI-PAGE-RECUR-022
  it('closes the case view through the forced navigation when a re-read returns 404 NOT_FOUND', async () => {
    const record = caseRecord('routed');
    const p = await open({ role: 'program_director', record });
    expect(caseSection('summary')).not.toBeNull();

    const gone = () => replyError(404, 'NOT_FOUND', 'Recurrence case not found.');
    p.server.queues.set(CASE_ID, [gone(), gone(), gone()]);
    await p.touchCase(CASE_ID, record.version + 1);
    await settle(40);

    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    const toast = screen
      .queryAllByText(GUARD_MESSAGE, { exact: false })
      .find((el) => el.closest('[role="status"], [role="alert"]') && !mainRegion().contains(el));
    expect(toast, 'the reason toast').toBeDefined();
  });

  // @spec UI-NAV-GUARD-012, UI-NAV-GUARD-005
  it('shows the record guard with no reason line to a reader the case read answers 404', async () => {
    const gone = () => replyError(404, 'NOT_FOUND', 'Recurrence case not found.');
    await open({ role: 'ops_lead', record: caseRecord('open'), responders: { [CASE_ID]: [gone(), gone(), gone()] } });
    await settle(40);
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    const back = within(mainRegion()).getByRole('link', { name: 'Go back' });
    expect(back.getAttribute('href'), 'first route of the tab: back to My Work').toBe('#/work');
    expect(back.querySelector('svg'), 'Go back carries no home icon').toBeNull();
    expect(mainText()).not.toMatch(/reassigned|deleted|moved out/i);
  });

  // @spec RECUR-UI-018
  it('shows an error with Retry, never cached or empty case data, when the case read fails, and Retry renders the case', async () => {
    const message = 'The recurrence case could not be read. Nothing was changed.';
    const failure = () => replyError(500, 'INTERNAL_ERROR', message);
    const record = caseRecord('routed');
    const p = await open({ role: 'program_director', record, responders: { [CASE_ID]: [failure(), failure(), failure()] } });

    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(caseSection('summary')).toBeNull();
    expect(caseSection('occurrences')).toBeNull();
    expect(mainRegion().querySelector('[data-slot="skeleton"]'), 'a load error shows no skeleton').toBeNull();
    expect(mainText()).not.toContain(squash(CN_NAME));

    const reads = p.caseRequests().length;
    p.server.queues.set(CASE_ID, []);
    await act(async () => {
      fireEvent.click(within(mainRegion()).getByRole('button', { name: 'Retry' }));
    });
    await settle(40);
    expect(p.caseRequests().length).toBeGreaterThan(reads);
    expect(caseSection('summary'), 'the case after Retry').not.toBeNull();
    expect(within(mainRegion()).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  // @spec RECUR-UI-018
  it('shows the error state, not the copy cached from an earlier visit, when the case fails to load on a return visit', async () => {
    const message = 'The recurrence case could not be read. Nothing was changed.';
    const failure = () => replyError(500, 'INTERNAL_ERROR', message);
    const p = await open({ role: 'program_director', record: caseRecord('routed') });
    expect(caseSection('summary'), 'the first visit shows the case').not.toBeNull();
    expect(mainText()).toContain(squash(CN_NAME));

    await p.navigateTo('#/work');
    expect(caseSection('summary')).toBeNull();
    p.server.queues.set(CASE_ID, [failure(), failure(), failure()]);
    const reads = p.caseRequests().length;
    await p.navigateTo(`#/recurrence/${CASE_ID}`);

    expect(p.caseRequests().length, 'the return visit reads the case again').toBeGreaterThan(reads);
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(mainText()).toContain(squash(message));
    expect(caseSection('summary'), 'no cached summary').toBeNull();
    expect(caseSection('occurrences'), 'no cached occurrences').toBeNull();
    expect(caseSection('case-actions')).toBeNull();
    expect(mainText(), 'no cached case label').not.toContain(squash(CN_NAME));
  });
});
