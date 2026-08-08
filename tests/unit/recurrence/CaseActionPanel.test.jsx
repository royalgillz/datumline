// Component tests for the recurrence case action panel (build slice 8,
// sub-slice 8, area A2; decisions G181 and G184):
// src/recurrence/CaseActionPanel.jsx, rendered directly over a case read
// body. The panel offers only the entries of the case's `allowedActions`, in
// their order, each through UI-DS's role- and status-aware action label; one
// Textarea takes the note or reason the chosen entry's `requires` names, with
// the minimum from its `minLength`; the primary button, named by the action
// label, is enabled only when the input meets that minimum.
//
// Staged under tests/_pending/slice8/unit/recurrence/; the slice-8 pre-flight
// moves it to tests/unit/recurrence/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page: the right panel), docs/intent/recurrence/
// recurrence-design.md (Human Actions and API: `allowedActions` entries
// `{ action, requires: { note | reason }, minLength: 10 }`, `route` requiring
// neither, its optional note checked against `minLength` when given; States
// the UI Must Represent) and decisions G181 (logAction reads "Log completion
// evidence" for an Operational Lead, "Log action" while the case is `open`,
// "Add note" otherwise) and G184 (panel structure) in
// docs/research/slice8/decisions-8.md.
//
// Module contract (G184): CaseActionPanel({ caseRecord, role, onResult }).
// DOM contract (G184): a section with ID `case-actions` holding the h2
// "Actions"; a RadioGroup whose radios are the action cards, each named by
// its action label (the one-line description, if any, is the accessible
// description), preselected when only one entry is served; one Textarea
// labelled "Note" (logAction, resolve), "Note (optional)" (route) or
// "Reason" (confirmLowerTier), whose minimum shows as UI-DS's
// "At least {n} characters" hint; the primary button named by the chosen
// action's label.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { CaseActionPanel } from '../../../src/recurrence/CaseActionPanel.jsx';
import { LOG, LOWER, RESOLVE, ROUTE, caseRecord, heldCase } from '../../helpers/ui/recurrence-case-fixtures.js';

const NINE_TRIMMED = '   123456789   ';
const TEN = '1234567890';

function renderPanel(record, role = 'qa_lead') {
  return render(<CaseActionPanel caseRecord={record} role={role} onResult={() => {}} />);
}

function panel() {
  const section = document.getElementById('case-actions');
  expect(section, 'the panel section #case-actions').not.toBeNull();
  return section;
}

/** The action cards in DOM order, asserted to be exactly `names` in that order. */
function expectOffers(names) {
  const scope = within(panel());
  const radios = scope.queryAllByRole('radio');
  expect(radios, `offers ${names.join(', ')}`).toHaveLength(names.length);
  names.forEach((name, i) => {
    expect(radios[i], `card ${i + 1} is "${name}"`).toBe(scope.getByRole('radio', { name }));
  });
}

function primary(name) {
  return within(panel()).getByRole('button', { name });
}

async function choose(user, name) {
  await user.click(within(panel()).getByRole('radio', { name }));
}

async function typeInto(user, field, text) {
  await user.clear(field);
  if (text) await user.type(field, text);
}

describe('CaseActionPanel: offers', () => {
  // @spec UI-PAGE-RECUR-012
  it('is a section "Actions" with one card per served entry', () => {
    renderPanel(caseRecord('open', { allowedActions: [LOG] }));

    expect(within(panel()).getByRole('heading', { level: 2, name: 'Actions' })).toBeInTheDocument();
    expectOffers(['Log action']);
  });

  // @spec RECUR-UI-020, UI-PAGE-RECUR-012
  it('offers only the served entries, never an action the status table would allow but the read left out', () => {
    // A routed case on a routing tier: the server serves Resolve only after completion evidence.
    renderPanel(caseRecord('routed', { allowedActions: [LOG] }));

    expectOffers(['Add note']);
    for (const name of ['Resolve', 'Route to leadership', 'Lower requirement', 'Log action', 'Log completion evidence']) {
      expect(within(panel()).queryByRole('radio', { name }), `no "${name}" card`).toBeNull();
      expect(within(panel()).queryByRole('button', { name }), `no "${name}" button`).toBeNull();
    }
  });

  // @spec RECUR-UI-020, UI-PAGE-RECUR-012
  it('lists the cards in the order of allowedActions', () => {
    renderPanel(heldCase({ allowedActions: [LOWER, LOG] }));
    expectOffers(['Lower requirement', 'Add note']);
  });

  // @spec UI-PAGE-RECUR-012
  it('labels logAction by role and status: Log action while open, Add note after, Log completion evidence for an Operational Lead', () => {
    const { unmount } = renderPanel(caseRecord('open', { allowedActions: [LOG] }), 'qa_lead');
    expectOffers(['Log action']);
    unmount();

    const second = renderPanel(caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }), 'qa_lead');
    expectOffers(['Add note', 'Route to leadership']);
    second.unmount();

    const third = renderPanel(caseRecord('routed', { allowedActions: [LOG, RESOLVE, LOWER] }), 'qa_lead');
    expectOffers(['Add note', 'Resolve', 'Lower requirement']);
    third.unmount();

    renderPanel(caseRecord('routed', { allowedActions: [LOG] }), 'ops_lead');
    expectOffers(['Log completion evidence']);
  });

  // @spec UI-PAGE-RECUR-012
  it('preselects the only served action and its primary button carries the action label', () => {
    renderPanel(caseRecord('routed', { allowedActions: [LOG] }), 'ops_lead');

    expect(within(panel()).getByRole('radio', { name: 'Log completion evidence' })).toHaveAttribute('aria-checked', 'true');
    expect(primary('Log completion evidence')).toBeInTheDocument();
  });

  // @spec UI-PAGE-RECUR-012
  it('preselects nothing when more than one action is served', () => {
    renderPanel(caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }));
    expect(within(panel()).queryByRole('radio', { checked: true })).toBeNull();
  });
});

describe('CaseActionPanel: the note or reason', () => {
  // @spec UI-PAGE-RECUR-013
  it('takes a required note for Log action, enabled only at 10 trimmed characters', async () => {
    const user = userEvent.setup();
    renderPanel(caseRecord('open', { allowedActions: [LOG] }));

    const note = within(panel()).getByRole('textbox', { name: 'Note' });
    expect(note.tagName).toBe('TEXTAREA');
    expect(panel().textContent).toContain('At least 10 characters');
    expect(primary('Log action')).toBeDisabled();

    await typeInto(user, note, NINE_TRIMMED);
    expect(primary('Log action'), '9 characters after trimming').toBeDisabled();

    await typeInto(user, note, TEN);
    expect(primary('Log action')).toBeEnabled();
  });

  // @spec UI-PAGE-RECUR-013
  it('takes a required note for Resolve', async () => {
    const user = userEvent.setup();
    renderPanel(caseRecord('action_logged', { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', allowedActions: [LOG, RESOLVE] }));
    await choose(user, 'Resolve');

    const note = within(panel()).getByRole('textbox', { name: 'Note' });
    expect(note.tagName).toBe('TEXTAREA');
    expect(primary('Resolve')).toBeDisabled();
    await typeInto(user, note, NINE_TRIMMED);
    expect(primary('Resolve')).toBeDisabled();
    await typeInto(user, note, TEN);
    expect(primary('Resolve')).toBeEnabled();
  });

  // @spec UI-PAGE-RECUR-013
  it('takes an optional note for Route to leadership, checked against the minimum only when given', async () => {
    const user = userEvent.setup();
    renderPanel(caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }));
    await choose(user, 'Route to leadership');

    const note = within(panel()).getByRole('textbox', { name: 'Note (optional)' });
    expect(note.tagName).toBe('TEXTAREA');
    expect(primary('Route to leadership'), 'no note given').toBeEnabled();

    await typeInto(user, note, NINE_TRIMMED);
    expect(primary('Route to leadership'), 'a note shorter than the minimum').toBeDisabled();

    await typeInto(user, note, TEN);
    expect(primary('Route to leadership')).toBeEnabled();
  });

  // @spec UI-PAGE-RECUR-013
  it('takes a required reason for Lower requirement', async () => {
    const user = userEvent.setup();
    renderPanel(heldCase({ allowedActions: [LOG, LOWER] }));
    await choose(user, 'Lower requirement');

    const reason = within(panel()).getByRole('textbox', { name: 'Reason' });
    expect(reason.tagName).toBe('TEXTAREA');
    expect(within(panel()).queryByRole('textbox', { name: 'Note' })).toBeNull();
    expect(primary('Lower requirement')).toBeDisabled();
    await typeInto(user, reason, NINE_TRIMMED);
    expect(primary('Lower requirement')).toBeDisabled();
    await typeInto(user, reason, TEN);
    expect(primary('Lower requirement')).toBeEnabled();
  });

  // @spec UI-PAGE-RECUR-013
  it('takes the minimum from the entry minLength, not a constant', async () => {
    const user = userEvent.setup();
    renderPanel(caseRecord('open', { allowedActions: [{ ...LOG, minLength: 12 }] }));

    const note = within(panel()).getByRole('textbox', { name: 'Note' });
    expect(panel().textContent).toContain('At least 12 characters');
    await typeInto(user, note, '12345678901');
    expect(primary('Log action'), '11 characters').toBeDisabled();
    await typeInto(user, note, '123456789012');
    expect(primary('Log action')).toBeEnabled();
  });

  // @spec UI-PAGE-RECUR-013
  it('shows one Textarea, switching its label with the chosen action', async () => {
    const user = userEvent.setup();
    renderPanel(heldCase({ allowedActions: [LOG, RESOLVE, LOWER] }));

    await choose(user, 'Add note');
    expect(within(panel()).getAllByRole('textbox')).toHaveLength(1);
    expect(within(panel()).getByRole('textbox', { name: 'Note' })).toBeInTheDocument();

    await choose(user, 'Lower requirement');
    expect(within(panel()).getAllByRole('textbox')).toHaveLength(1);
    expect(within(panel()).getByRole('textbox', { name: 'Reason' })).toBeInTheDocument();
  });
});
