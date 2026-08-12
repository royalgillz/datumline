// App-level tests for opening a governance notification from the bell (build
// slice 9, area A10): a notice whose `link.entityType` is
// `sla_configuration_request` lands on the SLA configuration request detail
// page with its proposed values (NOTIF-LINK-005), and one whose
// `link.entityType` is `breach_category_change_set` lands on the change set
// detail page with its proposed changes (NOTIF-LINK-006). The route
// placeholders these links opened until slice 9 are gone: the pages read the
// record and render the approval view (decisions G200, G204 and G211 in
// docs/research/slice9/decisions-9.md).
//
// Covered for each landing: the bell row's link is the routeFor href of the
// notice's link (focus null, NOTIF-LINK-014), a click sends markRead once and
// no other action (NOTIF-LINK-009), the page reads the record by its ID, the
// page has one h1 and no "Arrives in slice" placeholder, and the DiffCard's
// "Changed fields" table shows the proposed value of every changed field
// (for a request: the after text of governanceDiffRows(record); for a change
// set: the after text of changeSetDiffRows(record), with the operation list
// naming the renamed category's before and after labels). Landings run for
// the notice each role receives (NOTIF-GOV-003 to 006): the Administrator's
// pending_approval notice, the requesting Program Director's activated and
// rejected notices, and the leads' activated notices. A notice whose record
// read answers 404 shows the record-unavailable message and keeps the notice
// in the bell (G216; NOTIF-LINK-012 cited).
//
// The notice reaches the bell live: the page opens at #/work with an empty
// summary, then a `notifications` change ref makes the bell refetch the
// summary (debounced 250 ms, NOTIF-LIVE-008), as in the two-role flows.
//
// Staged under tests/_pending/slice9/unit/shell/; the slice-9 pre-flight
// moves it to tests/unit/shell/, so the relative imports below are written
// for that final place. It replaces the NOTIF-LINK-005 and 006 rows of the
// "deep-link targets of later slices" placeholder test in
// tests/unit/shell/notification-open.test.jsx, which area A9 updates.
//
// Expected behavior comes from the notifications design (Deep Links; the
// governance catalog: recipients, priority and the per-status titles), the
// shell-and-navigation design (Notification Bell and Center: Opening a
// notification), the SLA design (approval view bullets; Breach Category
// Governance approval view) and decisions G204 (approval view), G211 (change
// set rows) and G216 (unavailable records).
//
// DOM contract (shared with tests/unit/shell/notification-open.test.jsx and
// the area A5 and A6 page tests): bell rows are `li`, an available link is an
// `a` with the routeFor href, the entity chip's text is the entity ID, the
// popover is role "dialog"; the DiffCard's changed rows are the `tbody tr` of
// the region "Changed fields", cells [label, before, after]; the change set's
// operation list is an `ol` in main.
//
// The record-unavailable message on the governance detail pages is
// SLA-SCREEN-028 (G216).
//
// Vitest project 'ui' (jsdom), fake timers at the boot clock (the governance
// page harness). Test data only: every name, reason and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { changeSetDiffRows, governanceDiffRows } from '../../../src/governance/diffRows.js';
import { routeFor } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CHANGE_SET_PATH,
  changeSetRecord,
  closeGovernancePage,
  openGovernancePage,
  PEOPLE,
  PREVIEW_PATH,
  REQUEST_PATH,
  requestRecord,
  STORE_EPOCH,
} from '../../helpers/ui/governance-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const UNAVAILABLE = 'This record is not available to you';

let noticeSeq = 0;

/** A governance notice for `recipientUserId` about `record` reaching `status`. */
function governanceNotice(recipientUserId, entityType, record, status) {
  noticeSeq += 1;
  const createdAtIso = '2026-10-08T15:30:00.000Z';
  return {
    id: `NOTIF-01JA9G0V${String(noticeSeq).padStart(18, '0')}`,
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId,
    type: `${entityType}_${status}`,
    category: 'governance',
    priority: status === 'pending_approval' ? 'action' : 'info',
    params: { status },
    link: { entityType, entityId: record.id, focus: null },
    programCode: record.programCode,
    groupKey: `${entityType}:${record.id}`,
    workKey: status === 'pending_approval' ? `${entityType}:${record.id}:pending_approval` : null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
  };
}

function markReadPath(notice) {
  return `${LIST_PATH}/${notice.id}/actions/markRead`;
}

function hrefOf(notice) {
  return routeFor({ type: notice.link.entityType, id: notice.link.entityId, focus: notice.link.focus ?? undefined });
}

/** Run the fake clock by `ms` inside act, then let promise reactions settle. */
async function wait(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle(10);
}

/** Poll `check` on the fake clock until it holds (or fail with `what`). */
async function until(check, what, { step = 50, rounds = 60 } = {}) {
  for (let i = 0; i < rounds; i += 1) {
    if (check()) return;
    await wait(step);
  }
  expect(check(), what).toBe(true);
}

/**
 * Open the App as `role` at #/work over the governance store, then deliver
 * `notice` live: the summary and list answer it, and a `notifications`
 * change ref makes the bell refetch.
 */
async function openWithNotice({ role, requests = [], changeSets = [], notice }) {
  const page = await openGovernancePage({
    role,
    path: '#/work',
    requests,
    changeSets,
    responses: {
      [`POST ${PREVIEW_PATH}`]: () => reply(200, { data: { changedFields: [], exampleDeadlines: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
    },
  });
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: page.server.storeRev });
  const state = { read: false };
  const readCopy = { ...notice, version: 2, readAtIso: '2026-10-08T16:00:00.000Z' };
  page.fake.on('POST', SUMMARY_PATH, () =>
    reply(200, {
      data: {
        recipientUserId: page.authMe.data.user.id,
        unreadCount: state.read ? 0 : 1,
        unreadActionCount: !state.read && notice.priority === 'action' ? 1 : 0,
        latest: [state.read ? readCopy : notice],
      },
      meta: meta(),
    }),
  );
  page.fake.on('GET', LIST_PATH, () => reply(200, { data: [state.read ? readCopy : notice], meta: { ...meta(), nextCursor: null } }));
  page.fake.on('POST', markReadPath(notice), () => {
    state.read = true;
    return reply(200, {
      data: readCopy,
      effects: { created: [], changed: [{ collection: 'notifications', id: notice.id, version: 2 }] },
      meta: { ...meta(), auditEventIds: [], idempotentReplay: false },
    });
  });

  await page.emitRefs([{ collection: 'notifications', id: notice.id, version: 1, op: 'created' }]);
  await wait(300);
  await until(() => screen.queryByRole('button', { name: 'Notifications, 1 unread' }) !== null, 'the bell counts the live notice');
  return page;
}

function bellButton() {
  return screen.getByRole('button', { name: /^Notifications/ });
}

async function openPopover() {
  fireEvent.click(bellButton());
  await settle(20);
  await until(() => document.querySelector('[role="dialog"]') !== null, 'the bell popover opens');
  return document.querySelector('[role="dialog"]');
}

/** The innermost `li` row whose text names `entityId`. */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

function main() {
  return document.getElementById('main-content');
}

/** The rendered text of a DiffCard cell value (a string or a React node), whitespace removed. */
function nodeText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return squash(String(value));
  const holder = document.createElement('div');
  holder.innerHTML = renderToStaticMarkup(value);
  return squash(holder.textContent);
}

/** The DiffCard's "Changed fields" rows as [label, before, after] texts, or null. */
function changedRows() {
  const region = main() ? within(main()).queryByRole('region', { name: 'Changed fields' }) : null;
  if (!region) return null;
  return [...region.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => squash(td.textContent)));
}

/** Click the notice's link in the bell and wait for the detail page to read and render the record. */
async function openNotice(page, notice, recordPath) {
  const popover = await openPopover();
  const anchor = rowFor(popover, notice.link.entityId).querySelector('a[href]');
  expect(anchor, 'the governance notice renders as a link').not.toBeNull();
  expect(anchor.getAttribute('href')).toBe(hrefOf(notice));
  const actionsBefore = page.fake.requests.length;

  fireEvent.click(anchor);
  await until(() => window.location.hash === hrefOf(notice), `the link opens ${hrefOf(notice)}`);
  await until(() => page.fake.requestsTo('GET', recordPath).length > 0, `the page reads ${recordPath}`);
  await wait(100);
  return { actionsBefore };
}

/** Every POST to an /actions/ path since `from`. */
function actionPostsSince(page, from) {
  return page.fake.requests.slice(from).filter((r) => r.method === 'POST' && r.path.includes('/actions/')).map((r) => r.path);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeGovernancePage();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('NOTIF-LINK-005: a notice about an SLA configuration request opens the request detail with its proposed values', () => {
  const cases = [
    { who: 'the Administrator\'s Approval needed notice', role: 'administrator', status: 'pending_approval', subject: 'sla_config' },
    { who: 'the requesting Program Director\'s scheduled notice', role: 'program_director', status: 'scheduled', subject: 'calendar' },
    { who: 'the requesting Program Director\'s activated notice', role: 'program_director', status: 'activated', subject: 'calendar' },
    { who: 'a QA Lead\'s activated notice', role: 'qa_lead', status: 'activated', subject: 'sla_config' },
    { who: 'an Operational Lead\'s activated notice', role: 'ops_lead', status: 'activated', subject: 'calendar' },
  ];

  // @spec NOTIF-LINK-005, NOTIF-LINK-002, NOTIF-LINK-008, NOTIF-LINK-009, NOTIF-LINK-014, NOTIF-GOV-013, SLA-GOV-047
  it.each(cases)('$who lands on the request page with every changed field\'s proposed value', async ({ role, status, subject }) => {
    const record = requestRecord(status, { subject });
    const notice = governanceNotice(PEOPLE[role].id, 'sla_configuration_request', record, status);
    const page = await openWithNotice({ role, requests: [record], notice });

    const { actionsBefore } = await openNotice(page, notice, `${REQUEST_PATH}/${record.id}`);

    expect(window.location.hash).toBe(`#/governance/sla-configuration-requests/${record.id}`);
    expect(document.querySelectorAll('h1'), 'one h1 on the detail page').toHaveLength(1);
    expect(main().textContent).not.toMatch(/Arrives in slice \d+/);
    expect(main().textContent).toContain(record.id);

    const changed = governanceDiffRows(record).filter((row) => row.changed);
    expect(changed.length, 'the fixture changes at least one field').toBeGreaterThan(0);
    const rows = changedRows();
    expect(rows, 'the DiffCard\'s Changed fields table').not.toBeNull();
    expect(rows).toHaveLength(changed.length);
    for (const row of changed) {
      const shown = rows.find(([text]) => text === nodeText(row.label));
      expect(shown, `a changed row for ${row.key}`).toBeTruthy();
      expect(shown[1], `${row.key}: the prior value`).toBe(nodeText(row.before));
      expect(shown[2], `${row.key}: the proposed value`).toBe(nodeText(row.after));
    }

    await until(() => page.fake.requestsTo('POST', markReadPath(notice)).length === 1, 'markRead is sent once');
    expect(actionPostsSince(page, actionsBefore), 'no workflow action besides markRead').toEqual([markReadPath(notice)]);
  });
});

describe('NOTIF-LINK-006: a notice about a breach category change set opens the change set detail with its proposed changes', () => {
  const cases = [
    { who: 'the Administrator\'s Approval needed notice', role: 'administrator', status: 'pending_approval' },
    { who: 'the requesting Program Director\'s rejected notice', role: 'program_director', status: 'rejected' },
    { who: 'a QA Lead\'s activated notice', role: 'qa_lead', status: 'activated' },
    { who: 'an Operational Lead\'s activated notice', role: 'ops_lead', status: 'activated' },
  ];

  // @spec NOTIF-LINK-006, NOTIF-LINK-002, NOTIF-LINK-008, NOTIF-LINK-009, NOTIF-LINK-014, NOTIF-GOV-013, SLA-CHANGESET-026
  it.each(cases)('$who lands on the change set page with the proposed category changes', async ({ role, status }) => {
    const record = changeSetRecord(status);
    const notice = governanceNotice(PEOPLE[role].id, 'breach_category_change_set', record, status);
    const page = await openWithNotice({ role, changeSets: [record], notice });

    const { actionsBefore } = await openNotice(page, notice, `${CHANGE_SET_PATH}/${record.id}`);

    expect(window.location.hash).toBe(`#/governance/breach-category-change-sets/${record.id}`);
    expect(document.querySelectorAll('h1'), 'one h1 on the detail page').toHaveLength(1);
    expect(main().textContent).not.toMatch(/Arrives in slice \d+/);
    expect(main().textContent).toContain(record.id);

    // The DiffCard: one changed row per changed category, its after text the proposed category.
    const changed = changeSetDiffRows(record).filter((row) => row.changed);
    expect(changed.length, 'the fixture renames one category').toBe(1);
    const rows = changedRows();
    expect(rows, 'the DiffCard\'s Changed fields table').not.toBeNull();
    expect(rows).toHaveLength(changed.length);
    expect(rows[0][2], 'the proposed category').toBe(nodeText(changed[0].after));
    expect(rows[0][2]).toContain(squash('Heavy workload'));
    expect(rows[0][1]).not.toContain(squash('Heavy workload'));

    // The ordered operation list names the rename with its before and after labels.
    const list = main().querySelector('ol');
    expect(list, 'the operation list').not.toBeNull();
    const items = [...list.children].filter((el) => el.tagName === 'LI');
    expect(items).toHaveLength(record.changeSummary.length);
    expect(squash(items[0].textContent)).toContain(squash('Workload'));
    expect(squash(items[0].textContent)).toContain(squash('Heavy workload'));

    await until(() => page.fake.requestsTo('POST', markReadPath(notice)).length === 1, 'markRead is sent once');
    expect(actionPostsSince(page, actionsBefore), 'no workflow action besides markRead').toEqual([markReadPath(notice)]);
  });
});

describe('a governance notice whose record is no longer readable', () => {
  // @spec NOTIF-LINK-012, SLA-SCREEN-028
  it.each([
    ['sla_configuration_request', REQUEST_PATH, () => requestRecord('activated')],
    ['breach_category_change_set', CHANGE_SET_PATH, () => changeSetRecord('rejected')],
  ])('%s: shows the record-unavailable message and keeps the notice in the bell', async (entityType, basePath, build) => {
    // The record is not in the store, so its read answers 404 NOT_FOUND.
    const record = build();
    const notice = governanceNotice(PEOPLE.program_director.id, entityType, record, record.status);
    const page = await openWithNotice({ role: 'program_director', notice });

    await openNotice(page, notice, `${basePath}/${record.id}`);

    await until(() => (main()?.textContent ?? '').includes(UNAVAILABLE), 'the record-unavailable message');
    expect(main().textContent).not.toMatch(/Arrives in slice \d+/);

    const popover = await openPopover();
    expect(() => rowFor(popover, record.id), 'the notice stays in the list').not.toThrow();
  });
});
