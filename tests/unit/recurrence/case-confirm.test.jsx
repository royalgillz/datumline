// The confirmations of the recurrence case action panel (sub-slice 8, area
// A3; decisions G182, G183 and G184 in docs/research/slice8/decisions-8.md):
// Route to leadership, Resolve and Lower requirement each open a
// ConfirmDialog (src/ui/Dialog.jsx) titled with the action label, stating
// who is notified (caseNoticeAudience in src/recurrence/caseActions.js) and
// offering Cancel and the named confirm; nothing is sent before the confirm.
// Log action sends on its primary button with no dialog.
//
// Staged under tests/_pending/slice8/unit/recurrence/; the sub-slice 8
// pre-flight moves it to tests/unit/recurrence/, so the relative imports
// below are written for that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page; Confirmation policy), UI-PAGE-CONFIRM-005 and
// UI-PAGE-RECUR-014 as G182 rewords them (Lower requirement joins Route and
// Resolve), RECUR's Notification Requests table and its action endpoints
// (POST /api/recurrence-cases/:id/actions/<name> with `baseVersion` and
// `note` or `reason`).
//
// DOM contract (G184): the panel is the section `case-actions`, a radio card
// per allowed action named by its label, one Textarea, and a primary button
// named by the chosen action's label.
//
// Assumption where no design fixes the detail: the confirm button of the
// dialog is named by the action label, as the panel's primary button is.
//
// Vitest project 'ui' (jsdom). Test data only: every name, note and ID is
// fictional.

import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { pageH1s } from '../../helpers/ui/evaluation-projections.js';
import {
  CASE_ID,
  LOG,
  LOWER,
  RESOLVE,
  ROUTE,
  STORE_EPOCH,
  caseRecord,
  caseSection,
  closeCasePage,
  heldCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PROGRAM_NAME = 'Haven';
const LEADS = `Operational Leads and Program Directors of ${PROGRAM_NAME} are notified.`;
const QA_ONLY = 'Other QA Leads are notified.';
const QA_AND_LEADS = `Other QA Leads and the Operational Leads and Program Directors of ${PROGRAM_NAME} are notified.`;
const TEXT = 'Reviewed with the Care Navigator and agreed next steps.';

const actionPath = (action, id = CASE_ID) => `/api/recurrence-cases/${id}/actions/${action}`;
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

let page;
let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  page = undefined;
  user = undefined;
});

/** Open the case page as a QA Lead, every action answering 200 with the case at the next version. */
async function open(record) {
  page = await openCasePage({ role: 'qa_lead', record });
  for (const action of ['logAction', 'route', 'resolve', 'confirmLowerTier']) {
    page.fake.on('POST', actionPath(action, record.id), () =>
      reply(200, {
        data: { ...record, version: record.version + 1, allowedActions: [] },
        effects: { created: [], changed: [] },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
      }),
    );
  }
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global; without it every user event waits forever.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

function panel() {
  const section = caseSection('case-actions');
  expect(section, 'the case action panel').not.toBeNull();
  return section;
}

/** Every POST the page has sent to a recurrence case path. */
function caseWrites() {
  return page.fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/api/recurrence-cases/'));
}

function confirmDialogs() {
  return [...document.querySelectorAll('[role="alertdialog"]')];
}

async function click(element) {
  await user.click(element);
  await settle(20);
}

/** Choose `name`'s card (when more than one is offered), fill the Textarea and press the primary button. */
async function startAction(name) {
  const radio = within(panel()).queryByRole('radio', { name: new RegExp(`^${name}`) });
  if (radio && radio.getAttribute('aria-checked') !== 'true') await click(radio);
  const box = within(panel()).getByRole('textbox');
  await user.click(box);
  await user.paste(TEXT);
  await settle(10);
  await click(within(panel()).getByRole('button', { name }));
}

const CONFIRMED = [
  {
    what: 'Route to leadership on a case never routed',
    name: 'Route to leadership',
    action: 'route',
    field: 'note',
    build: () => caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }),
    sentence: LEADS,
  },
  {
    what: 'Resolve on a case never routed',
    name: 'Resolve',
    action: 'resolve',
    field: 'note',
    build: () => caseRecord('action_logged', { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', allowedActions: [LOG, RESOLVE] }),
    sentence: QA_ONLY,
  },
  {
    what: 'Resolve on a routed case',
    name: 'Resolve',
    action: 'resolve',
    field: 'note',
    build: () => caseRecord('routed', { allowedActions: [LOG, RESOLVE] }),
    sentence: QA_AND_LEADS,
  },
  {
    what: 'Lower requirement on a held, never-routed case',
    name: 'Lower requirement',
    action: 'confirmLowerTier',
    field: 'reason',
    build: () => heldCase({ status: 'action_logged', routings: [], allowedActions: [LOG, LOWER] }),
    sentence: QA_ONLY,
  },
  {
    what: 'Lower requirement on a held, routed case',
    name: 'Lower requirement',
    action: 'confirmLowerTier',
    field: 'reason',
    build: () => heldCase({ allowedActions: [LOG, RESOLVE, LOWER] }),
    sentence: QA_AND_LEADS,
  },
];

/** The confirmation title of each confirmed action, by the case label (UI-PAGE-RECUR-040). */
const CONFIRM_TITLES = Object.freeze({
  'Route to leadership': (caseLabel) => `Route ${caseLabel} to leadership?`,
  Resolve: (caseLabel) => `Resolve ${caseLabel}?`,
  'Lower requirement': (caseLabel) => `Lower the requirement for ${caseLabel}?`,
});

describe('case action confirmations (QA Lead)', () => {
  // @spec UI-PAGE-CONFIRM-005, UI-PAGE-RECUR-014
  it.each(CONFIRMED)('$what opens a ConfirmDialog naming who is notified, and sends only on its confirm', async ({ name, action, field, build, sentence }) => {
    const record = build();
    await open(record);
    const caseLabel = squash(pageH1s()[0]?.textContent);
    expect(caseLabel, 'the case label').not.toBe('');

    await startAction(name);

    // The dialog: titled with the action and the case label, the audience sentence, Cancel and the named confirm.
    const dialog = confirmDialogs().at(0);
    expect(confirmDialogs(), 'one confirmation dialog').toHaveLength(1);
    expect(within(document.body).getByRole('alertdialog', { name: CONFIRM_TITLES[name](caseLabel) })).toBe(dialog);
    expect(squash(dialog.textContent)).toContain(sentence);
    expect(within(dialog).getAllByRole('button').map((b) => squash(b.textContent))).toEqual(['Cancel', name]);
    expect(caseWrites(), 'nothing is sent before the confirm').toEqual([]);

    // Cancel closes the dialog and sends nothing.
    await click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(confirmDialogs()).toEqual([]);
    expect(caseWrites(), 'nothing is sent on Cancel').toEqual([]);

    // Starting again and confirming sends the action once, with the bound version and the typed text.
    await click(within(panel()).getByRole('button', { name }));
    const again = confirmDialogs().at(0);
    expect(again, 'the dialog opens again').toBeTruthy();
    expect(caseWrites()).toEqual([]);
    await click(within(again).getByRole('button', { name }));

    const writes = caseWrites();
    expect(writes.map((r) => r.path)).toEqual([actionPath(action)]);
    expect(writes[0].body).toMatchObject({ baseVersion: record.version, [field]: TEXT });
    expect(confirmDialogs(), 'the dialog closes after the 2xx').toEqual([]);
  });

  // @spec UI-PAGE-CONFIRM-005
  it('Log action sends on its primary button with no confirmation dialog', async () => {
    const record = caseRecord('open', { allowedActions: [LOG] });
    await open(record);

    await startAction('Log action');

    expect(confirmDialogs(), 'no ConfirmDialog for Log action').toEqual([]);
    const writes = caseWrites();
    expect(writes.map((r) => r.path)).toEqual([actionPath('logAction')]);
    expect(writes[0].body).toMatchObject({ baseVersion: record.version, note: TEXT });
  });
});
