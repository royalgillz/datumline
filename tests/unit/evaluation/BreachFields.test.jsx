// Component tests for the shared breach documentation fields (build slice 4,
// sub-slice 4c, area C2): src/evaluation/BreachFields.jsx, the one set of
// breach inputs every stage-closing surface renders (the scoring review
// step's Overdue section and the Delete draft dialog in slice 4; the action
// panels and the Reopen dialog later).
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 4: category `Select` from the program's active categories,
// explanation, other reason when the category's kind is `other`; Results,
// Errors, and Conflicts: BREACH_DOCUMENTATION_REQUIRED shows the fields or
// their messages with the categories from `details`), the SLA design (Breach
// Documentation: the three inputs, the error example with `fields` and
// `details.categories`; Breach categories: active ones in `order`), the
// scoring-form design (Pre-Submission Review, Overdue) and decisions G85 and
// G86 in docs/research/slice4/decisions-4.md.
//
// Module contract under test (G86; the plan notes of 4c area C2):
//   BreachFields({ programCode, categories, value, onChange, errors, notice })
//     programCode  the evaluation's program. Without `categories` the
//                  component offers the bootstrap's `breachCategories` of
//                  that program (read through useShellBoot()), active ones
//                  only, in `order`.
//     categories   [{ id, label, order, kind }] from
//                  `breachRequirement.categories` or `error.details.categories`;
//                  when given, exactly these are offered, in `order`.
//     value        { breachCategoryId, explanation, otherReason } (controlled).
//     onChange     (nextValue) => void, the whole next value.
//     errors       field messages keyed `breach`, `breach.breachCategoryId`,
//                  `breach.explanation`, `breach.otherReason` (the server's
//                  `error.fields` or validateBreachDocumentation's `fields`).
//     notice       true when the fields appeared on their own while the
//                  surface was open: shows "This stage is now overdue.
//                  Breach documentation is required." in place of the
//                  lead line "Document why this stage passed its deadline."
//                  (SLA design, UI States).
//   DOM: a UI-DS Select labelled "Breach category" (combobox role), a
//   Textarea labelled "Explanation", and, only while the chosen category's
//   kind is `other`, a Textarea labelled "Other reason". A message shows at
//   its field with aria-invalid and aria-describedby (UI-DS Field).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { BreachFields } from '../../../src/evaluation/BreachFields.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { BOOTSTRAP } from '../../helpers/server/boot-fake-api.js';
import {
  ACTIVE_CATEGORY_DETAILS,
  BREACH_REQUIRED_MESSAGE,
  CATEGORY,
  SHORT_EXPLANATION_MESSAGE,
} from '../../helpers/server/sla-close-fixtures.js';
import { installShellDomShims } from '../helpers/shell.jsx';

const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
// SLA design, UI States ("Breach fields shown on a stage-closing surface").
const LEAD = 'Document why this stage passed its deadline.';
const EXPLANATION_HINT = 'What happened on this evaluation to delay this stage.';
const OTHER_REASON_HINT = 'Name the cause the category list does not cover.';
const QAS_USER = Object.freeze({ id: BOOTSTRAP.data.users[0].id, name: 'Test QAS', role: 'qas', programCodes: ['HAVEN'] });
const EMPTY = Object.freeze({ breachCategoryId: null, explanation: '', otherReason: '' });

beforeAll(() => {
  installShellDomShims();
});

/** A boot double with the surface useShellBoot() reads; the bootstrap carries `breachCategories`. */
function fakeBoot(breachCategories) {
  const snapshot = Object.freeze({
    state: 'ready',
    user: QAS_USER,
    bootstrap: { ...BOOTSTRAP.data, breachCategories },
    liveStatus: Object.freeze({ state: 'live', serverOffsetMs: 0, storeRev: 42, stale: false }),
  });
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, onLiveEvent: () => () => {}, intents: null, notifications: null };
}

/** Bootstrap categories out of order, with an inactive one and one from another program. */
const BOOT_CATEGORIES = [CATEGORY.other, CATEGORY.systemIssueInactive, CATEGORY.awaitingInformation, CATEGORY.foreignWorkload, CATEGORY.workload];

/**
 * Render BreachFields under a session, holding `value` in state as a
 * surface does. Returns the onChange spy and a rerender for new props.
 */
function renderFields({ categories, errors, notice, initial = EMPTY, bootCategories = BOOT_CATEGORIES } = {}) {
  const onChange = vi.fn();
  let setProps = null;
  function Host() {
    const [value, setValue] = useState(initial);
    const [extra, setExtra] = useState({ categories, errors, notice });
    setProps = setExtra;
    return (
      <BreachFields
        programCode="HAVEN"
        categories={extra.categories}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        errors={extra.errors}
        notice={extra.notice}
      />
    );
  }
  const view = render(
    <SessionProvider user={QAS_USER} capabilities={capabilitiesFor('qas')} boot={fakeBoot(bootCategories)} state="ready">
      <TooltipProvider>
        <div data-testid="host">
          <Host />
        </div>
      </TooltipProvider>
    </SessionProvider>,
  );
  return {
    ...view,
    onChange,
    host: screen.getByTestId('host'),
    user: userEvent.setup(),
    update: (patch) => act(() => setProps((prev) => ({ ...prev, ...patch }))),
  };
}

function categoryControl() {
  return screen.getByRole('combobox', { name: /Breach category/i });
}

function explanationField() {
  return screen.getByLabelText(/^Explanation/i);
}

function otherReasonField() {
  return screen.queryByLabelText(/^Other reason/i);
}

/** Open the category Select and read its option labels in DOM order; Escape closes it again. */
async function offeredCategories(user) {
  await user.click(categoryControl());
  const labels = screen.getAllByRole('option').map((option) => option.textContent.trim());
  await user.keyboard('{Escape}');
  return labels;
}

async function chooseCategory(user, label) {
  await user.click(categoryControl());
  await user.click(screen.getByRole('option', { name: label }));
}

/** The text of every element `control` names in aria-describedby. */
function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

// ---------------------------------------------------------------------------

describe('the categories offered', () => {
  // @spec SLA-CATEGORY-010
  it("offers the program's active breach categories from the bootstrap in `order`, without inactive or other programs' categories", async () => {
    const { user } = renderFields();

    expect(await offeredCategories(user)).toEqual(['Workload', 'Awaiting information', 'Other']);
  });

  // @spec SLA-CATEGORY-010, UI-PAGE-ERR-013
  it('offers exactly the categories it is given (from breachRequirement or error.details), in `order`', async () => {
    const given = [
      { id: CATEGORY.other.id, label: 'Other', order: 4, kind: 'other' },
      { id: 'BRC-01JZZZZZZZZZZZZZZZZZZZZZZZ', label: 'Staffing gap', order: 2, kind: 'standard' },
      { id: CATEGORY.workload.id, label: 'Workload', order: 1, kind: 'standard' },
    ];
    const { user } = renderFields({ categories: given });

    expect(await offeredCategories(user)).toEqual(['Workload', 'Staffing gap', 'Other']);
  });
});

describe('the inputs', () => {
  // @spec EVAL-ACTIONS-006
  it('collects a category and an explanation, and an other reason only while the chosen category is of kind other', async () => {
    const { user, onChange } = renderFields({ categories: ACTIVE_CATEGORY_DETAILS });

    expect(categoryControl()).toBeInTheDocument();
    expect(explanationField()).toBeInTheDocument();
    expect(otherReasonField(), 'no other reason before a category is chosen').toBeNull();

    await chooseCategory(user, 'Other');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ breachCategoryId: CATEGORY.other.id }));
    expect(otherReasonField(), 'the other reason for kind other').toBeInTheDocument();

    await user.type(otherReasonField(), 'Vendor outage blocked recording access.');
    await user.type(explanationField(), 'Recording access was blocked all morning.');
    expect(onChange).toHaveBeenLastCalledWith({
      breachCategoryId: CATEGORY.other.id,
      explanation: 'Recording access was blocked all morning.',
      otherReason: 'Vendor outage blocked recording access.',
    });

    await chooseCategory(user, 'Workload');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id }));
    expect(otherReasonField(), 'no other reason for a standard category').toBeNull();
    expect(explanationField()).toHaveValue('Recording access was blocked all morning.');
  });
});

describe('messages and the now-overdue notice', () => {
  // @spec SLA-BREACH-017, UI-PAGE-ERR-013
  it('shows each field message at its field and the general breach message, keeping the entered values', async () => {
    const initial = { breachCategoryId: CATEGORY.other.id, explanation: 'Late', otherReason: 'Short' };
    const { host, update } = renderFields({ categories: ACTIVE_CATEGORY_DETAILS, initial });
    expect(explanationField()).not.toHaveAttribute('aria-invalid', 'true');

    update({
      errors: {
        breach: BREACH_REQUIRED_MESSAGE,
        'breach.explanation': SHORT_EXPLANATION_MESSAGE,
        'breach.otherReason': 'Explain the Other reason in at least 10 characters.',
      },
    });

    expect(within(host).getByText(BREACH_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(explanationField()).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(explanationField())).toContain(SHORT_EXPLANATION_MESSAGE);
    expect(otherReasonField()).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(otherReasonField())).toContain('Explain the Other reason in at least 10 characters.');
    expect(explanationField()).toHaveValue('Late');
    expect(otherReasonField()).toHaveValue('Short');
  });

  // @spec SLA-BREACH-017
  it('marks the category control with its message', () => {
    renderFields({ categories: ACTIVE_CATEGORY_DETAILS, errors: { 'breach.breachCategoryId': 'Choose one of the active breach categories.' } });

    expect(categoryControl()).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(categoryControl())).toContain('Choose one of the active breach categories.');
  });

  // @spec SLA-UI-019
  it('leads the fields with "Document why this stage passed its deadline." and leaves it out while the now-overdue notice shows', () => {
    const { host, update } = renderFields({ categories: ACTIVE_CATEGORY_DETAILS });
    const lead = within(host).getByText(LEAD);
    expect(lead.compareDocumentPosition(categoryControl()) & Node.DOCUMENT_POSITION_FOLLOWING, 'the lead line comes before the category').toBeTruthy();

    update({ notice: true });
    expect(within(host).queryByText(LEAD), 'the notice already says why').toBeNull();
    expect(within(host).getByText(NOW_OVERDUE)).toBeInTheDocument();
  });

  // @spec SLA-UI-020
  it('describes Explanation and, while it shows, Other reason with hints that tell them apart', async () => {
    const { user } = renderFields({ categories: ACTIVE_CATEGORY_DETAILS });
    expect(describedText(explanationField())).toContain(EXPLANATION_HINT);

    await chooseCategory(user, 'Other');
    expect(describedText(otherReasonField())).toContain(OTHER_REASON_HINT);
    expect(describedText(otherReasonField())).not.toContain(EXPLANATION_HINT);
    expect(describedText(explanationField())).not.toContain(OTHER_REASON_HINT);
  });

  // @spec SLA-CLOCK-004, UI-PAGE-PANEL-014
  it('shows "This stage is now overdue. Breach documentation is required." only when told the fields appeared on their own', () => {
    const { host, update } = renderFields({ categories: ACTIVE_CATEGORY_DETAILS });
    expect(within(host).queryByText(NOW_OVERDUE)).toBeNull();

    update({ notice: true });
    expect(within(host).getByText(NOW_OVERDUE)).toBeInTheDocument();
  });
});
