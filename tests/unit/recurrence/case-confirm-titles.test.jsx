// The recurrence case confirmations and the reader explanations (build slice
// 11, sub-slice 11b, area B9; decisions-11 G298 C5 and C7).
//
// G298 C7: Route to leadership, Resolve and Lower requirement open a
// ConfirmDialog titled by the action and the case label ("Route {case label}
// to leadership?", "Resolve {case label}?", "Lower the requirement for {case
// label}?") with one consequence line per action above the notice sentence.
// G298 C5: a viewer who holds no allowed action reads who acts ("Waiting for a
// QA Lead to log the action taken.") instead of an instruction.
//
// Spec citations: UI-PAGE-RECUR-040 (evaluation-page design, Recurrence Case
// Page, Confirmations) and RECUR-UI-033 (recurrence design, Reader
// explanations of case status).
//
// DOM contract: the confirmation is the one `alertdialog`; its accessible
// name is the title; the case label is the page h1's text.
//
// Vitest project 'ui' (jsdom), fake timers through openCasePage. Test data
// only: every name and ID is fictional.

import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { label, REQUIRED_ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, pageH1s } from '../../helpers/ui/evaluation-projections.js';
import { LOG, LOWER, RESOLVE, ROUTE, caseRecord, caseSection, closeCasePage, heldCase, openCasePage } from '../../helpers/ui/recurrence-case-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const TEXT = 'Reviewed with the Care Navigator and agreed next steps.';
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  user = undefined;
});

async function open(role, record) {
  const page = await openCasePage({ role, record });
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

async function click(element) {
  await user.click(element);
  await settle(20);
}

/** Choose `name`'s card when several are offered, fill the Textarea and press the primary button. */
async function startAction(name) {
  const panel = caseSection('case-actions');
  const radio = within(panel).queryByRole('radio', { name: new RegExp(`^${name}`) });
  if (radio && radio.getAttribute('aria-checked') !== 'true') await click(radio);
  const box = within(panel).getByRole('textbox');
  await user.click(box);
  await user.paste(TEXT);
  await settle(10);
  await click(within(panel).getByRole('button', { name }));
}

const CASES = [
  {
    name: 'Route to leadership',
    build: () => caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }),
    title: (caseLabel) => `Route ${caseLabel} to leadership?`,
    consequence: () => 'An Operational Lead then logs completion evidence before it can be resolved.',
  },
  {
    name: 'Resolve',
    build: () => caseRecord('routed', { allowedActions: [LOG, RESOLVE] }),
    title: (caseLabel) => `Resolve ${caseLabel}?`,
    consequence: () => 'The case rests until a new validated occurrence qualifies.',
  },
  {
    name: 'Lower requirement',
    build: () => heldCase({ allowedActions: [LOG, RESOLVE, LOWER] }),
    title: (caseLabel) => `Lower the requirement for ${caseLabel}?`,
    consequence: (record) => `Required action becomes ${label(REQUIRED_ACTION_LABELS, record.computedActionKey)}.`,
  },
];

describe('case action confirmations', () => {
  // @spec UI-PAGE-RECUR-040
  it.each(CASES)('$name is titled by the action and the case label, with its consequence above the notice sentence', async ({ name, build, title, consequence }) => {
    const record = build();
    await open('qa_lead', record);
    const caseLabel = squash(pageH1s()[0]?.textContent);
    expect(caseLabel).not.toBe('');

    await startAction(name);
    const dialogs = [...document.querySelectorAll('[role="alertdialog"]')];
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0];
    expect(within(document.body).getByRole('alertdialog', { name: title(caseLabel) })).toBe(dialog);

    const text = squash(dialog.textContent);
    const line = consequence(record);
    expect(text).toContain(line);
    // The consequence comes before the notice sentence ("... are notified.").
    expect(text.indexOf(line)).toBeLessThan(text.indexOf('are notified.'));
    expect(within(dialog).getAllByRole('button').map((b) => squash(b.textContent))).toEqual(['Cancel', name]);
  });
});

describe('the status explanation for a reader', () => {
  // @spec RECUR-UI-033
  it('states who acts, not an instruction, when the viewer holds no allowed action', async () => {
    await open('program_director', caseRecord('open', { allowedActions: [] }));
    const text = squash(mainRegion().textContent);
    expect(text).toContain('Waiting for a QA Lead to log the action taken.');
    expect(text).not.toContain('Log the action taken.');
  });

  // @spec RECUR-UI-033
  it('keeps the instruction for a viewer who can act', async () => {
    await open('qa_lead', caseRecord('open', { allowedActions: [LOG] }));
    const text = squash(mainRegion().textContent);
    expect(text).toContain('Log the action taken.');
    expect(text).not.toContain('Waiting for a QA Lead');
  });
});
