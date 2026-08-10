// The slice-9 closure fixes on the governance detail pages and lists
// (walkthrough W6, W7; critique C5, C7, C15, C17, C25), from
// docs/intent/sla/sla-design.md (Governance Screens: Governance inbox and
// Detail pages, and their Decisions rows):
//   - SLA-SCREEN-038: the status as a neutral pill with a border and an icon,
//     in the detail header and in the list Status cells;
//   - SLA-SCREEN-024: the frozen sentence of an allowances and alerts request;
//   - SLA-SCREEN-039: a draft's time labelled "Created" and its activation
//     "Not submitted", on its page and in the inbox;
//   - SLA-SCREEN-040: "Activated" and "Effective from" on an activated item,
//     in the program calendar zone;
//   - SLA-SCREEN-041: the change set card "Changed categories" with its
//     "Category" column, and a rename with both labels quoted.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import { cleanup, render } from '@testing-library/react';
import { Ban, CalendarClock, Check, Clock, Pencil, Trash2, TriangleAlert, Undo2, X } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GovernanceStatusPill } from '../../../src/governance/SlaConfigurationRequestPage.jsx';
import { formatDateTime } from '../../../src/ui/format.js';
import { GOVERNANCE_STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  GOV_AT,
  PROGRAM_ZONE,
  changeSetRecord,
  closeGovernancePage,
  governanceList,
  openGovernancePage,
  requestRecord,
} from '../../helpers/ui/governance-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
});

const main = () => document.getElementById('main-content');
const mainText = () => squash(main()?.textContent ?? '');
const requestPath = (id) => `#/governance/sla-configuration-requests/${id}`;
const changeSetPath = (id) => `#/governance/breach-category-change-sets/${id}`;

/** The status pill holding `text` inside `root`: a bordered element with an icon. */
function pillOf(root, text) {
  return [...root.querySelectorAll('span')].find((el) => squash(el.textContent) === squash(text) && el.querySelector('svg')) ?? null;
}

/** The definition value of the term `term` on the page, or null. */
function factOf(term) {
  const dt = [...main().querySelectorAll('dt')].find((el) => squash(el.textContent) === squash(term));
  return dt ? dt.nextElementSibling : null;
}

describe('the governance status pill', () => {
  // @spec SLA-SCREEN-038
  it('shows the detail page status as a bordered pill with an icon', async () => {
    const record = requestRecord('pending_approval');
    await openGovernancePage({ role: 'administrator', path: requestPath(record.id), requests: [record] });
    await settle(40);
    const pill = pillOf(main(), 'Pending approval');
    expect(pill, 'the pill with its icon').not.toBeNull();
    expect(pill.className).toMatch(/\bborder\b/);
  });

  // @spec SLA-SCREEN-038
  it('shows each list Status cell as the pill with its icon', async () => {
    const pending = requestRecord('pending_approval');
    const rejected = requestRecord('rejected', { subject: 'sla_config' });
    await openGovernancePage({ role: 'administrator', path: '#/governance', requests: [pending, rejected] });
    await settle(40);
    const list = governanceList('SLA configuration requests');
    expect(pillOf(list, 'Pending approval'), 'the pending pill').not.toBeNull();
    expect(pillOf(list, 'Rejected'), 'the rejected pill').not.toBeNull();
  });
});

describe('the frozen sentence by subject', () => {
  // @spec SLA-SCREEN-024
  it('says an allowances and alerts request leaves open attempts on their allowances, not their calendar', async () => {
    const record = requestRecord('pending_approval', { subject: 'sla_config' });
    await openGovernancePage({ role: 'qa_lead', path: requestPath(record.id), requests: [record] });
    await settle(40);
    expect(mainText()).toContain(squash('Open attempts keep the allowances and alert thresholds they started with; the change applies to attempts that open after it activates.'));
    expect(mainText()).not.toContain(squash('Open attempts keep their frozen calendar'));
  });

  // @spec SLA-SCREEN-024
  it('keeps the frozen-calendar sentence on a calendar request', async () => {
    const record = requestRecord('pending_approval', { subject: 'calendar' });
    await openGovernancePage({ role: 'qa_lead', path: requestPath(record.id), requests: [record] });
    await settle(40);
    expect(mainText()).toContain(squash('Open attempts keep their frozen calendar; the change applies to attempts that open after it activates.'));
  });
});

describe('a draft and an activated item', () => {
  // @spec SLA-SCREEN-039
  it('labels a draft\'s time "Created" and its activation "Not submitted" on its page', async () => {
    const draft = changeSetRecord('draft');
    await openGovernancePage({ role: 'program_director', path: changeSetPath(draft.id), changeSets: [draft] });
    await settle(40);
    expect(factOf('Created'), 'the Created term').not.toBeNull();
    expect(factOf('Requested'), 'no Requested term').toBeNull();
    expect(squash(factOf('Activation').textContent)).toBe(squash('Not submitted'));
  });

  // @spec SLA-SCREEN-039
  it('shows "Not submitted" in the inbox Activation cell of a draft and of a discarded set', async () => {
    const draft = changeSetRecord('draft', { by: 'program_director' });
    const discarded = changeSetRecord('discarded');
    await openGovernancePage({ role: 'administrator', path: '#/governance', changeSets: [draft, discarded] });
    await settle(40);
    const list = governanceList('Breach category change sets');
    const rows = [...list.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(squash(row.textContent)).toContain(squash('Not submitted'));
      expect(squash(row.textContent)).not.toContain(squash('On approval'));
    }
  });

  // @spec SLA-SCREEN-040
  it('shows "Activated" and "Effective from" on an activated request in the program zone', async () => {
    const record = requestRecord('activated', { effectiveFromIso: GOV_AT.t7 });
    await openGovernancePage({ role: 'program_director', path: requestPath(record.id), requests: [record] });
    await settle(40);
    const activated = factOf('Activated');
    const effective = factOf('Effective from');
    expect(activated, 'the Activated term').not.toBeNull();
    expect(effective, 'the Effective from term').not.toBeNull();
    expect(squash(activated.textContent)).toContain(squash(formatDateTime(record.activatedAtIso, { timeZone: PROGRAM_ZONE })));
    expect(squash(effective.textContent)).toContain(squash(formatDateTime(GOV_AT.t7, { timeZone: PROGRAM_ZONE })));
  });

  // @spec SLA-SCREEN-040
  it('shows no activation facts while an item is pending', async () => {
    const record = requestRecord('pending_approval');
    await openGovernancePage({ role: 'program_director', path: requestPath(record.id), requests: [record] });
    await settle(40);
    expect(factOf('Activated')).toBeNull();
    expect(factOf('Effective from')).toBeNull();
  });
});

describe('the change set approval card', () => {
  // @spec SLA-SCREEN-041
  it('titles the card "Changed categories" with a "Category" column and quotes both labels of a rename', async () => {
    const record = changeSetRecord('pending_approval');
    await openGovernancePage({ role: 'administrator', path: changeSetPath(record.id), changeSets: [record] });
    await settle(40);
    const card = main().querySelector('[data-slot="diff-card"]');
    expect(card, 'the DiffCard').not.toBeNull();
    expect(squash(card.querySelector('h3')?.textContent ?? '')).toBe(squash('Changed categories'));
    const headers = [...card.querySelectorAll('th')].map((th) => squash(th.textContent));
    expect(headers[0]).toBe(squash('Category'));
    expect(mainText()).toContain(squash('Rename: "Workload" to "Heavy workload"'));
  });
});

// Slice 9 closure, marker pass: the icon each status draws (SLA-SCREEN-038) and
// the reporting sentence of a calendar request (SLA-SCREEN-024).
describe('the icon of each governance status', () => {
  // @spec SLA-SCREEN-038
  it.each([
    ['pending_approval', Clock],
    ['scheduled', CalendarClock],
    ['activated', Check],
    ['rejected', X],
    ['withdrawn', Undo2],
    ['canceled', Ban],
    ['activation_failed', TriangleAlert],
    ['draft', Pencil],
    ['discarded', Trash2],
  ])('draws %s as a bordered pill with its own icon beside its label', (status, Icon) => {
    const pill = render(<GovernanceStatusPill status={status} />).container.firstElementChild;
    const expected = render(<Icon />).container.querySelector('svg');
    expect(pill.className).toMatch(/\bborder\b/);
    expect(pill.querySelector('svg')?.innerHTML, `${status} icon`).toBe(expected.innerHTML);
    expect(squash(pill.textContent)).toBe(squash(label(GOVERNANCE_STATUS_LABELS, status)));
  });
});

describe('the reporting sentence of a calendar request', () => {
  const REPORTING = 'Reports date past events and show business days by the new calendar.';

  // @spec SLA-SCREEN-024
  it('says reports follow the new calendar when a calendar request changes the business window', async () => {
    const record = requestRecord('pending_approval', { subject: 'calendar' });
    expect(record.changedFields.map((c) => c.field)).toEqual(['businessEndLocal']);
    await openGovernancePage({ role: 'qa_lead', path: requestPath(record.id), requests: [record] });
    await settle(40);
    expect(mainText()).toContain(squash(REPORTING));
  });

  // @spec SLA-SCREEN-024
  it('leaves the sentence out of a holiday-only calendar request and of an allowances and alerts request', async () => {
    const calendar = requestRecord('pending_approval', { subject: 'calendar' });
    const holidays = [...calendar.priorValue.holidays, { holidayDate: '2027-03-15', label: 'Test founders day' }];
    const holidayOnly = {
      ...calendar,
      proposedValue: { ...calendar.priorValue, holidays },
      changedFields: [{ field: 'holidays', from: calendar.priorValue.holidays, to: holidays }],
    };
    const slaConfig = requestRecord('pending_approval', { subject: 'sla_config' });
    await openGovernancePage({ role: 'qa_lead', path: requestPath(holidayOnly.id), requests: [holidayOnly, slaConfig] });
    await settle(40);
    expect(mainText()).toContain(squash('Open attempts keep their frozen calendar'));
    expect(mainText()).not.toContain(squash(REPORTING));
    closeGovernancePage();
    cleanup();
    resetBrowserState();
    setViewportWidth(1440);
    await openGovernancePage({ role: 'qa_lead', path: requestPath(slaConfig.id), requests: [holidayOnly, slaConfig] });
    await settle(40);
    expect(mainText()).toContain(squash('Open attempts keep the allowances and alert thresholds'));
    expect(mainText()).not.toContain(squash(REPORTING));
  });
});
