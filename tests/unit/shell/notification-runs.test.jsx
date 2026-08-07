// App-level tests for the notification center's collapse of a groupKey run,
// src/shell/pages/NotificationsPage.jsx (build slice 7, sub-slice 7c, area
// C4; decision G170): consecutive items of one groupKey show as one row,
// and that row is the newest item of the run, with "Show {n} earlier"
// listing the earlier items below it, newest first. The run here is the one
// a reassignment of an overdue stage produces on one evaluation: the
// `sla_owner_reassigned` action item over the earlier SLA notices of the same
// evaluation (groupKey `evaluation:<id>`, notificationRules.js
// `groupKeyFor`).
//
// tests/unit/shell/NotificationCenter.test.jsx already proves the toggle
// name and the expansion; this file adds that the collapsed row is the
// newest item of the run, whatever the types in the run.
//
// Staged under tests/_pending/slice7/unit/shell/; the 7c pre-flight moves it
// to tests/unit/shell/ by removing the `_pending/slice7/` segment (G173), so
// the imports below are relative to that final place.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center: Center) and the notifications design (the groupKey
// collapse: "the newest item of the run, with a 'Show {n} earlier' toggle
// that lists the earlier ones"; Type Catalog `sla_owner_reassigned` params
// `liveState`).
//
// DOM contract, shared with NotificationCenter.test.jsx: rows are `li`; each
// item shows its title and one `<time dateTime>`; a collapsed row is the
// `li` holding the control with aria-expanded.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { groupKeyFor } from '../../../src/domain/notificationRules.js';
import { notificationTitle } from '../../../src/shell/NotificationBell.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, createFakeApi, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const SUMMARY_PATH = '/api/notifications/queries/summary';
const LIST_PATH = '/api/notifications';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const QA_LEAD = AUTH_ME_QA_LEAD.data.user.id;
const EVALUATION = 'EV-1050';
const GROUP = groupKeyFor({ entityType: 'evaluation', entityId: EVALUATION });
const SLA_PARAMS = Object.freeze({ evaluationId: EVALUATION, stageType: 'qa_lead_review', dueAtIso: '2026-10-08T14:00:00.000Z', timezone: 'America/New_York' });

/** A notification created `n` minutes after 15:00, on EV-1050 unless `extra` says otherwise. */
function notification(n, extra = {}) {
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId: QA_LEAD,
    type: 'sla_overdue',
    category: 'sla',
    priority: 'action',
    params: { ...SLA_PARAMS },
    link: { entityType: 'evaluation', entityId: EVALUATION, focus: 'sla' },
    programCode: 'HAVEN',
    groupKey: GROUP,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

const reassignedToYou = (n, liveState = 'overdue') =>
  notification(n, { type: 'sla_owner_reassigned', params: { evaluationId: EVALUATION, stageType: 'qa_lead_review', liveState } });
const noLongerYours = (n) =>
  notification(n, { type: 'sla_owner_reassigned', priority: 'info', params: { evaluationId: EVALUATION, stageType: 'qa_lead_review' } });
const followUp = (n) => notification(n, { type: 'sla_overdue_follow_up', priority: 'escalation' });

/** An item on another evaluation, which ends a run. */
function other(n) {
  const id = `EV-${1000 + n}`;
  return notification(n, {
    type: 'evaluation_submitted',
    category: 'workflow',
    params: { evaluationId: id, severity: 'high' },
    link: { entityType: 'evaluation', entityId: id, focus: 'decision' },
    groupKey: groupKeyFor({ entityType: 'evaluation', entityId: id }),
  });
}

let items = [];
let live;

function listResponder(request) {
  const query = new URLSearchParams(request.query);
  const ids = query.get('ids');
  const data = ids === null ? items : items.filter((item) => ids.split(',').includes(item.id));
  return reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
}

/** Sign in as the QA Lead, render the App at #/notifications and wait for the rows. */
async function openCenter() {
  const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_QA_LEAD, bootstrap: reply(200, bootstrapFor(AUTH_ME_QA_LEAD)) });
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: QA_LEAD, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/notifications' });
  await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await waitFor(() => expect(fake.requestsTo('GET', LIST_PATH).length).toBeGreaterThan(0), FIND);
}

function main() {
  return document.getElementById('main-content');
}

/** The collapsed row of the EV-1050 run: the `li` holding its expand control. */
async function runRow() {
  return waitFor(() => {
    const toggle = [...main().querySelectorAll('[aria-expanded]')].find((el) => (el.closest('li')?.textContent ?? '').includes(EVALUATION));
    if (!toggle) throw new Error(`No collapsed row for ${EVALUATION}`);
    return { row: toggle.closest('li'), toggle };
  }, FIND);
}

const timesIn = (element) => [...element.querySelectorAll('time')].map((t) => t.getAttribute('datetime'));

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  items = [];
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

describe('a collapsed groupKey run in the center', () => {
  // @spec NOTIF-BELL-009, UI-NAV-CENTER-003
  it('shows the newest item of the run, the reassignment saying it is already overdue, with "Show {n} earlier"', async () => {
    const run = [reassignedToYou(5), followUp(4), notification(3)];
    items = [...run, other(2)];
    await openCenter();

    const { row, toggle } = await runRow();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAccessibleName('Show 2 earlier');

    // Only the newest item renders while collapsed: its title and its time, none of the earlier ones.
    expect(timesIn(row)).toEqual([run[0].createdAtIso]);
    const newestTitle = notificationTitle(run[0]);
    expect(newestTitle).toMatch(/^Reassigned to you: .*, already overdue$/);
    expect(row.textContent).toContain(newestTitle);
    for (const earlier of run.slice(1)) expect(row.textContent).not.toContain(notificationTitle(earlier));

    // The item on the other evaluation stays its own row.
    expect(within(main()).getAllByText('EV-1002', { exact: true })).toHaveLength(1);
  });

  // @spec NOTIF-BELL-009, UI-NAV-CENTER-003
  it('lists the earlier items of the run newest first below the newest one when expanded', async () => {
    const user = userEvent.setup();
    const run = [reassignedToYou(6), noLongerYours(5), reassignedToYou(4, 'due_soon'), notification(3)];
    items = [other(7), ...run];
    await openCenter();

    const { row, toggle } = await runRow();
    expect(toggle).toHaveAccessibleName('Show 3 earlier');
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    expect(toggle).toHaveAccessibleName('Hide 3 earlier');

    // The newest first, then the earlier ones in the server's newest-first order.
    expect(timesIn(row)).toEqual(run.map((item) => item.createdAtIso));
    const text = row.textContent;
    const positions = run.map((item) => text.indexOf(notificationTitle(item)));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  // @spec NOTIF-BELL-009, UI-NAV-CENTER-003
  it('starts a new run when an item of another groupKey sits between two items of the evaluation', async () => {
    items = [reassignedToYou(4), other(3), notification(2)];
    await openCenter();

    await waitFor(() => expect(within(main()).getAllByText(EVALUATION, { exact: true })).toHaveLength(2), FIND);
    expect(within(main()).queryAllByRole('button', { name: /^Show \d+ earlier$/ })).toHaveLength(0);
  });
});
