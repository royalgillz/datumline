// App-level tests of the governance rows of My Work and the program names of
// its rows (sub-slice 11b; slice-9 critique C8, decision G289): a Decide or
// Awaiting decision row reads "{verb}: {subject label}", then the request or
// change set ID in the ID font, then "Requested by {name}, {requested time}"
// and the rationale line; an evaluation row names its program by name.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Row and keyboard
// behaviour: Governance rows; Decisions & Alternatives "Governance rows in My
// Work", "Program by name in work queues").
//
// Item contract relied on: a governance item's `context` carries `subject`
// (an SLA configuration request's `calendar` or `sla_config`; a change set's
// subject is always `breach_categories`), `requestedByUserId` and
// `requestedAtIso` (a change set has none, so its `createdAtIso` stands in).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GOVERNANCE_SUBJECT_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { closeMyWork, DIRECTORY_USERS, openMyWork, rowFor, textOf, ulidId, workItem } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const REQUEST_ID = ulidId('SCR', 7);
const CHANGE_SET_ID = ulidId('BCS', 8);
const RATIONALE = 'Weekend coverage moves the review allowance.';

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeMyWork();
  resetBrowserState();
});

describe('My Work governance rows', () => {
  // @spec UI-WORK-ROW-020
  it('titles a Decide row "{verb}: {subject label}", then the ID in the ID font, the requester and time, then the rationale', async () => {
    const item = workItem('decide', {
      id: REQUEST_ID,
      reason: RATIONALE,
      context: { programCode: 'HAVEN', subject: 'sla_config', requestedByUserId: DIRECTORY_USERS.qaLead.id, requestedAtIso: '2026-10-06T15:30:00.000Z' },
    });
    await openMyWork({ role: 'administrator', items: [item] });

    const title = `Decide: ${GOVERNANCE_SUBJECT_LABELS.sla_config}`;
    const row = rowFor(title);
    expect(row, `a row titled ${title}`).not.toBeNull();
    const link = [...row.querySelectorAll('a[href]')].find((a) => textOf(a).includes(title));
    // The title leads the link; the ID follows it as secondary text in the ID font (EntityLink, G180).
    expect(textOf(link).startsWith(title)).toBe(true);
    const idText = [...row.querySelectorAll('.font-mono')].find((el) => textOf(el) === REQUEST_ID);
    expect(idText, 'the request ID in the ID font').toBeDefined();
    expect(textOf(link).indexOf(title)).toBeLessThan(textOf(link).indexOf(REQUEST_ID));

    const text = textOf(row);
    expect(text).toMatch(new RegExp(`Requested by ${DIRECTORY_USERS.qaLead.name}, \\S`));
    expect(text.indexOf(REQUEST_ID)).toBeLessThan(text.indexOf('Requested by'));
    expect(text.indexOf('Requested by')).toBeLessThan(text.indexOf(RATIONALE));
    // The verb is part of the title, not repeated before it.
    expect(text.match(/Decide/g)).toHaveLength(1);
  });

  // @spec UI-WORK-ROW-020
  it('titles a change set row by the breach categories subject and dates it by its creation', async () => {
    const item = workItem('decide', {
      id: CHANGE_SET_ID,
      kind: 'breach_category_change_set',
      entity: { type: 'breach_category_change_set', id: CHANGE_SET_ID, focus: null },
      reason: RATIONALE,
      context: { programCode: 'HAVEN', requestedByUserId: DIRECTORY_USERS.qaLeadTwo.id },
    });
    await openMyWork({ role: 'administrator', items: [item] });

    const title = `Decide: ${GOVERNANCE_SUBJECT_LABELS.breach_categories}`;
    const row = rowFor(title);
    expect(row, `a row titled ${title}`).not.toBeNull();
    expect(textOf(row)).toMatch(new RegExp(`Requested by ${DIRECTORY_USERS.qaLeadTwo.name}, \\S`));
  });
});

describe('My Work program names', () => {
  // @spec UI-WORK-TABLE-044
  it('names an evaluation row\'s program by its name, never its bare code', async () => {
    const item = workItem('review', { id: 'EV-1040' });
    await openMyWork({ role: 'qa_lead', items: [item] });
    const row = rowFor('EV-1040');
    expect(row).not.toBeNull();
    expect(textOf(row)).toContain('Haven');
    expect(textOf(row)).not.toMatch(/\bHAVEN\b/);
  });
});
