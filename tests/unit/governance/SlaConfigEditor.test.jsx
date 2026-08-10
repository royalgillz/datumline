// App-level tests for the SLA configuration proposal Sheet,
// src/governance/SlaConfigEditor.jsx, opened from the SLA settings page
// (#/sla/settings, the SLA configuration subject's "Request change" for a
// Program Director and "Edit" for an Administrator; build slice 9, area A7;
// decisions G204 and G208 in docs/research/slice9/decisions-9.md). Covered
// here:
//   - UI-DS-PAGE-006: the Sheet opens holding the live allowances (one input
//     per stage, and per effective severity for QA Lead Review) and alert
//     policy, a reason and the activation choice of the role;
//   - SLA-GOV-053: the form checks the proposal with the shared
//     validateSlaConfig before it sends: a failing allowance or alert policy
//     value shows the shared message at its field and sends nothing;
//   - G204 and G208 (SLA-SCREEN specs): the create
//     body `{ programCode, subject: 'sla_config', baseRevision,
//     proposedValue: { allowancesBusinessHours, alertPolicy }, requestReason,
//     activationLocal }` with numbers, the untouched alert policy sent
//     unchanged, a 422 at proposedValue.<path> shown at its field, and a 409
//     GOVERNANCE_ITEM_OPEN linking to the open request named by details.id.
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/ (and the A4 helper to
// tests/helpers/ui/governance-fixtures.js), so the relative imports below are
// written for those final places.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Allowances:
// positive numbers in quarter-hour steps, at most 90, qa_lead_review keyed by
// effective severity; Alert thresholds: dueSoonRemainingFraction above 0 up
// to 1, followUpAfterOverdueBusinessHours null or a positive quarter-hour
// number at most 90; SLA Configuration Governance: the create body and the
// 422 paths under `proposedValue`, for example
// `proposedValue.allowancesBusinessHours.qa_lead_review.critical`), the
// design-system design (Page patterns: read-only settings with a Sheet;
// Field errors through aria-invalid and aria-describedby) and decisions G204,
// G207 (governanceFieldLabel, ALERT_POLICY_FIELD_LABELS) and G208.
//
// Fixtures: the A4 helper's LIVE_SLA_CONFIG (revision 1, the design
// defaults: 9 hours per stage, QA Lead Review 2, 9, 18 and 18 by severity;
// due soon at 0.5; follow-up null).
//
// Contract choices where no design fixes the detail:
//   - the SLA configuration's button is the second "Request change" or
//     "Edit" of the page (the G203 order: calendar first); the Sheet is the
//     one open `dialog`;
//   - each allowance input is labelled governanceFieldLabel of its value path
//     ("QA Lead Review, Critical") and holds the hours as a number; each
//     alert policy input is labelled by its ALERT_POLICY_FIELD_LABELS text
//     (how the fraction is entered, as a fraction or a percent, is not
//     asserted; only what is sent);
//   - the reason is the textbox named "Rationale" (design-system copy rules); the send button reads
//     GOVERNANCE_ACTION_LABELS.submit ("Submit for approval").
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultSlaConfig, validateSlaConfig } from '../../../src/domain/sla.js';
import { ALERT_POLICY_FIELD_LABELS, GOVERNANCE_ACTION_LABELS, governanceFieldLabel, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  LIVE_SLA_CONFIG,
  PROGRAM_CODE,
  REQUEST_PATH,
  REQUEST_REASON,
  closeGovernancePage,
  openGovernancePage,
  requestRecord,
  slaConfigValue,
} from '../../helpers/ui/governance-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PATH = '#/sla/settings';
const CREATE = `POST ${REQUEST_PATH}`;
const CRITICAL = 'allowancesBusinessHours.qa_lead_review.critical';
const FOLLOW_UP = 'alertPolicy.followUpAfterOverdueBusinessHours';
const SUBMIT = () => label(GOVERNANCE_ACTION_LABELS, 'submit');

/** Every allowance path of an SLA configuration value with its hours. */
function allowancePaths(allowances) {
  return Object.entries(allowances).flatMap(([stage, value]) =>
    typeof value === 'number'
      ? [[`allowancesBusinessHours.${stage}`, value]]
      : Object.entries(value).map(([severity, hours]) => [`allowancesBusinessHours.${stage}.${severity}`, hours]),
  );
}

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  // Testing Library's async wrapper advances fake timers only through a `jest` global, so an awaited user-event
  // gesture resolves under the harness's fake clock (as the case page tests stub it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
  page = undefined;
});

/** A 201 create answer echoing the sent proposal as a pending request. */
function created(request) {
  const body = request.body ?? {};
  return reply(201, {
    data: requestRecord('pending_approval', { subject: 'sla_config', proposedValue: body.proposedValue, requestReason: body.requestReason }),
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43 },
  });
}

/** Open #/sla/settings as `role` and the SLA configuration's Sheet; returns the Sheet. */
async function openConfigSheet({ role = 'program_director', responses = {}, ...options } = {}) {
  page = await openGovernancePage({ path: PATH, role, responses: { [CREATE]: created, ...responses }, ...options });
  page.user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  const name = role === 'administrator' ? /^Edit\b/ : /^Request change\b/;
  const buttons = within(document.getElementById('main-content')).getAllByRole('button', { name });
  expect(buttons, 'one button per subject').toHaveLength(2);
  await page.user.click(buttons[1]);
  await settle(30);
  return screen.getByRole('dialog');
}

/** The input of the Sheet labelled for the value `path`. */
function inputFor(root, path) {
  const text = path.startsWith('alertPolicy.') ? label(ALERT_POLICY_FIELD_LABELS, path.slice('alertPolicy.'.length)) : governanceFieldLabel(path);
  return within(root).getByLabelText(text);
}

async function setValue(input, value) {
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
  await settle(10);
}

async function typeReason(root, text = REQUEST_REASON) {
  await setValue(within(root).getByRole('textbox', { name: /^Rationale/ }), text);
}

async function send(root) {
  await page.user.click(within(root).getByRole('button', { name: SUBMIT() }));
  await settle(40);
}

const creates = () => page.posts(REQUEST_PATH);

/** The message the control `input` is described by (its Field error included). */
function describedText(input) {
  return (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** The live value with the allowance at `path` set to `hours`. */
function withAllowance(path, hours) {
  const value = slaConfigValue();
  const keys = path.split('.').slice(1);
  let target = value.allowancesBusinessHours;
  for (const key of keys.slice(0, -1)) target = target[key];
  target[keys.at(-1)] = hours;
  return value;
}

// ---------------------------------------------------------------------------

describe('the SLA configuration Sheet opens on the live values', () => {
  // @spec UI-DS-PAGE-006, SLA-SCREEN-009, SLA-SCREEN-011
  it('as a Program Director, holds one input per allowance with its live hours, the alert policy inputs, an empty reason and "On approval" chosen', async () => {
    const root = await openConfigSheet();

    for (const [path, hours] of allowancePaths(LIVE_SLA_CONFIG.allowancesBusinessHours)) {
      expect(Number(inputFor(root, path).value), path).toBe(hours);
    }
    expect(inputFor(root, 'alertPolicy.dueSoonRemainingFraction')).toBeTruthy();
    expect(inputFor(root, FOLLOW_UP)).toBeTruthy();
    expect(within(root).getByRole('textbox', { name: /^Rationale/ }).value).toBe('');
    expect(within(root).getByRole('radio', { name: 'On approval' })).toHaveAttribute('aria-checked', 'true');
    expect(within(root).getByRole('radio', { name: 'At a time' })).toBeTruthy();
    expect(within(root).queryByRole('radio', { name: 'Immediately' })).toBeNull();
  });

  // @spec UI-DS-PAGE-006
  it('as an Administrator, opens from "Edit" with "Immediately" chosen and no "On approval"', async () => {
    const root = await openConfigSheet({ role: 'administrator' });

    expect(Number(inputFor(root, CRITICAL).value)).toBe(2);
    expect(within(root).getByRole('radio', { name: 'Immediately' })).toHaveAttribute('aria-checked', 'true');
    expect(within(root).queryByRole('radio', { name: 'On approval' })).toBeNull();
  });

  // @spec SLA-SCREEN-012, UI-DS-PAGE-006
  it('sends one create with the whole value as numbers, the untouched alert policy unchanged, the reason and the live revision', async () => {
    const root = await openConfigSheet();
    await setValue(inputFor(root, CRITICAL), '3');
    await typeReason(root);
    await send(root);

    expect(creates()).toHaveLength(1);
    expect(creates()[0].body).toEqual({
      programCode: PROGRAM_CODE,
      subject: 'sla_config',
      baseRevision: LIVE_SLA_CONFIG.revision,
      proposedValue: withAllowance(CRITICAL, 3),
      requestReason: REQUEST_REASON,
      activationLocal: null,
    });
    expect(creates()[0].body.proposedValue.alertPolicy).toEqual(defaultSlaConfig().alertPolicy);
    expect(screen.queryByRole('dialog'), 'the Sheet closes on the 201').toBeNull();
  });
});

describe('validation before the send', () => {
  // @spec SLA-GOV-053
  it.each([
    ['0', 0],
    ['91', 91],
    ['2.1', 2.1],
  ])('shows validateSlaConfig\'s message at "QA Lead Review, Critical" for %s hours, and sends nothing', async (typed, hours) => {
    const expected = validateSlaConfig(withAllowance(CRITICAL, hours)).fields[CRITICAL];
    expect(expected, 'the fixture is invalid').toBeTruthy();
    const root = await openConfigSheet();

    await setValue(inputFor(root, CRITICAL), typed);
    await typeReason(root);
    await send(root);

    expect(creates()).toHaveLength(0);
    const input = inputFor(root, CRITICAL);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(input)).toContain(expected);
  });

  // @spec SLA-GOV-053
  it('shows validateSlaConfig\'s message at the follow-up for a value over 90 business hours, and sends nothing', async () => {
    const value = slaConfigValue();
    value.alertPolicy.followUpAfterOverdueBusinessHours = 95;
    const expected = validateSlaConfig(value).fields[FOLLOW_UP];
    expect(expected, 'the fixture is invalid').toBeTruthy();
    const root = await openConfigSheet();

    await setValue(inputFor(root, FOLLOW_UP), '95');
    await typeReason(root);
    await send(root);

    expect(creates()).toHaveLength(0);
    const input = inputFor(root, FOLLOW_UP);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(input)).toContain(expected);
  });
});

describe('the server\'s answers', () => {
  // @spec SLA-SCREEN-014
  it('shows a 422 at proposedValue.allowancesBusinessHours.qa_lead_review.critical at that input and keeps the Sheet open with the typed value', async () => {
    const message = 'Test server message: this deadline would fall past the two-year bound.';
    const root = await openConfigSheet({
      responses: {
        [CREATE]: reply(422, {
          error: { code: 'VALIDATION_FAILED', message: 'Some fields need attention.', fields: { [`proposedValue.${CRITICAL}`]: message }, details: { requestId: 'req-validation-failed' } },
        }),
      },
    });
    await setValue(inputFor(root, CRITICAL), '90');
    await typeReason(root);
    await send(root);

    expect(creates()).toHaveLength(1);
    const kept = screen.getByRole('dialog');
    const input = inputFor(kept, CRITICAL);
    expect(Number(input.value)).toBe(90);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(input)).toContain(message);
  });

  // @spec SLA-SCREEN-016
  it('on 409 GOVERNANCE_ITEM_OPEN keeps the Sheet and the typed value and links to the open request', async () => {
    // An item opened by another user after this page loaded (SLA design: One open item per subject).
    const openId = requestRecord('pending_approval', { subject: 'sla_config' }).id;
    const root = await openConfigSheet({
      responses: {
        [CREATE]: reply(409, {
          error: {
            code: 'GOVERNANCE_ITEM_OPEN',
            message: 'Another request is open for this program and subject.',
            fields: {},
            details: { requestId: 'req-governance-item-open', collection: 'slaConfigurationRequests', id: openId },
          },
        }),
      },
    });
    await setValue(inputFor(root, CRITICAL), '3');
    await typeReason(root);
    await send(root);

    expect(creates()).toHaveLength(1);
    const kept = screen.getByRole('dialog');
    expect(Number(inputFor(kept, CRITICAL).value)).toBe(3);
    const links = [...document.querySelectorAll('a[href]')].filter((a) => a.getAttribute('href').endsWith(`#/governance/sla-configuration-requests/${openId}`));
    expect(links, 'one link to the open request').toHaveLength(1);
  });
});
