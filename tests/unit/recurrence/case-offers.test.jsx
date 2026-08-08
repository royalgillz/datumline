// App-level tests of what the recurrence case page offers per status and role
// (build slice 8, sub-slice 8, area A2; decisions G181 and G184): the real
// App at #/recurrence/{id} mounts src/recurrence/CaseActionPanel.jsx in the
// right column above the case timeline while the reader's `allowedActions`
// is non-empty, and leaves it out when it is empty (Program Director,
// Administrator, a resolved case). Each test serves the `allowedActions`
// RECUR's server computes for that role and status
// (src/domain/recurrence.js allowedCaseActions), so the offers follow RECUR's
// States table.
//
// Staged under tests/_pending/slice8/unit/recurrence/; the slice-8 pre-flight
// moves it to tests/unit/recurrence/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from
// docs/intent/recurrence/recurrence-design.md (States the UI Must Represent;
// Human Actions and API: Allowed actions),
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page: the right panel, Program Directors and
// Administrators see the page without it) and decisions G181 and G184 in
// docs/research/slice8/decisions-8.md.
//
// DOM contract (G184, as in CaseActionPanel.test.jsx): the panel is the
// section `case-actions` with the h2 "Actions"; each offer is a radio named
// by its action label. The App is the black box
// (tests/helpers/ui/recurrence-case-fixtures.js openCasePage; the record
// column and right column are those of pageColumns).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { REQUIRED_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { mainRegion, pageColumns, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  AT,
  LOG,
  LOWER,
  NOTES,
  PEOPLE,
  RESOLVE,
  ROUTE,
  caseRecord,
  caseSection,
  closeCasePage,
  heldCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CASE_ACTION_NAMES = ['Log action', 'Log completion evidence', 'Route to leadership', 'Resolve', 'Lower requirement', 'Add note'];
const ROUTING_EXPLANATION = 'This tier requires routing to Operations leadership before it can be resolved.';
const tier = (key) => label(REQUIRED_ACTION_LABELS, key);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
});

/** Render the next page in the same test. */
async function reopen(options) {
  closeCasePage();
  cleanup();
  resetBrowserState();
  setViewportWidth(1280);
  return openCasePage(options);
}

function mainText() {
  return squash(mainRegion()?.textContent);
}

/** The panel's offers are exactly `names`, in that order. */
function expectOffers(names) {
  const section = caseSection('case-actions');
  expect(section, 'the case action panel').not.toBeNull();
  const scope = within(section);
  const radios = scope.queryAllByRole('radio');
  expect(radios, `offers ${names.join(', ')}`).toHaveLength(names.length);
  names.forEach((name, i) => expect(radios[i], `offer ${i + 1} is "${name}"`).toBe(scope.getByRole('radio', { name })));
}

/** No panel and no case action control anywhere on the page. */
function expectNoPanel() {
  expect(caseSection('case-actions'), 'no #case-actions').toBeNull();
  const main = within(mainRegion());
  expect(main.queryByRole('heading', { level: 2, name: 'Actions' })).toBeNull();
  expect(main.queryAllByRole('radio')).toHaveLength(0);
  for (const name of CASE_ACTION_NAMES) {
    expect(main.queryByRole('button', { name }), `no "${name}" button`).toBeNull();
  }
}

/** A routed case on Formal Retraining with completion evidence logged after its routing. */
function routedWithEvidence(allowedActions) {
  const base = caseRecord('routed', { allowedActions });
  return {
    ...base,
    actionLog: [
      ...base.actionLog,
      { id: ulidId('RCE', 950), type: 'completion_evidence', note: NOTES.evidence, byUserId: PEOPLE.ops_lead.id, byRole: 'ops_lead', atIso: AT.evidence, episode: 1 },
    ],
  };
}

describe('the case action panel on the page', () => {
  // @spec UI-PAGE-RECUR-012
  it('sits in the right column above the case timeline', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });

    const panel = caseSection('case-actions');
    expect(panel).not.toBeNull();
    const { record, side } = pageColumns();
    expect(side.contains(panel), 'the panel is in the right column').toBe(true);
    expect(record.contains(panel)).toBe(false);
    expect(panel.compareDocumentPosition(caseSection('timeline')) & Node.DOCUMENT_POSITION_FOLLOWING, 'the timeline follows the panel').toBeTruthy();
  });
});

describe('the status explanation on a page with the panel', () => {
  /** How many times `text` occurs in `whole`. */
  const count = (whole, text) => whole.split(text).length - 1;

  // @spec UI-PAGE-RECUR-034, UI-PAGE-RECUR-016
  it.each([1280, 390])('shows the explanation once, in the Summary, and not again in the panel at %i px', async (width) => {
    setViewportWidth(width);
    const record = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    await openCasePage({ role: 'qa_lead', record });

    const explanation = squash(ROUTING_EXPLANATION);
    expect(squash(caseSection('summary')?.textContent)).toContain(explanation);
    expect(squash(caseSection('case-actions')?.textContent), 'the panel does not repeat it').not.toContain(explanation);
    expect(count(mainText(), explanation), 'once on the page').toBe(1);
  });
});

describe('offers per status for a QA Lead (RECUR States table)', () => {
  // @spec RECUR-UI-002
  it('open: Log action, with the requirement explanation', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });

    expectOffers(['Log action']);
    expect(mainText()).toContain(squash(`${tier('targeted_coaching')} is required. Log the action taken.`));
  });

  // @spec RECUR-UI-003, RECUR-UI-004
  it('action_logged on a routing tier: Add note and Route to leadership, with the routing explanation, and no Resolve', async () => {
    const record = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    expect(record.requiredActionKey, 'the fixture is on a routing tier').toBe('formal_retraining');
    await openCasePage({ role: 'qa_lead', record });

    expectOffers(['Add note', 'Route to leadership']);
    expect(mainText()).toContain(squash(ROUTING_EXPLANATION));
  });

  // @spec RECUR-UI-003, RECUR-UI-005
  it('action_logged on a non-routing tier: Add note and Resolve, no Route to leadership and no routing explanation', async () => {
    const record = caseRecord('action_logged', {
      requiredActionKey: 'targeted_coaching',
      computedActionKey: 'targeted_coaching',
      allowedActions: [LOG, RESOLVE],
    });
    await openCasePage({ role: 'qa_lead', record });

    expectOffers(['Add note', 'Resolve']);
    expect(mainText()).not.toContain(squash(ROUTING_EXPLANATION));
  });

  // @spec RECUR-UI-006, RECUR-UI-020
  it('routed: Add note, and Resolve only while allowedActions includes it', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    expectOffers(['Add note']);

    await reopen({ role: 'qa_lead', record: routedWithEvidence([LOG, RESOLVE]) });
    expectOffers(['Add note', 'Resolve']);
  });

  // @spec RECUR-UI-009
  it('held in open, action_logged or routed: Lower requirement', async () => {
    const held = { requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' };

    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { ...held, allowedActions: [LOG, LOWER] }) });
    expectOffers(['Log action', 'Lower requirement']);

    await reopen({
      role: 'qa_lead',
      record: caseRecord('action_logged', { requiredActionKey: 'escalation_corrective', computedActionKey: 'formal_retraining', allowedActions: [LOG, ROUTE, LOWER] }),
    });
    expectOffers(['Add note', 'Route to leadership', 'Lower requirement']);

    await reopen({ role: 'qa_lead', record: heldCase({ allowedActions: [LOG, LOWER] }) });
    expectOffers(['Add note', 'Lower requirement']);
  });

  // @spec RECUR-UI-020
  it('offers only what the read serves, even where the status table would allow more', async () => {
    // A routing tier in action_logged would offer Route to leadership; the read served only logAction.
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG] }) });
    expectOffers(['Add note']);
    expect(within(caseSection('case-actions')).queryByRole('button', { name: 'Route to leadership' })).toBeNull();
  });
});

describe('offers for an Operational Lead', () => {
  // @spec RECUR-UI-008
  it('routed: Log completion evidence, and nothing a QA Lead is offered', async () => {
    await openCasePage({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });

    expectOffers(['Log completion evidence']);
    const panel = within(caseSection('case-actions'));
    for (const name of ['Log action', 'Add note', 'Resolve', 'Route to leadership', 'Lower requirement']) {
      expect(panel.queryByRole('radio', { name }), `no "${name}"`).toBeNull();
    }
  });
});

describe('no panel for an empty allowedActions', () => {
  // @spec UI-PAGE-RECUR-015
  it('renders the case without the panel for a Program Director and an Administrator', async () => {
    await openCasePage({ role: 'program_director', record: caseRecord('routed', { allowedActions: [] }) });
    expect(caseSection('summary'), 'the case renders').not.toBeNull();
    expect(caseSection('timeline')).not.toBeNull();
    expectNoPanel();

    await reopen({ role: 'administrator', record: caseRecord('routed', { allowedActions: [] }) });
    expect(caseSection('summary')).not.toBeNull();
    expectNoPanel();
  });

  // @spec UI-PAGE-RECUR-015
  it('renders the case without the panel for a QA Lead whose read serves no action', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('resolved', { allowedActions: [] }) });
    expect(caseSection('summary')).not.toBeNull();
    expectNoPanel();
  });
});
