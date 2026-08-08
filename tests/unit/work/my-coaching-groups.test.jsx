// My coaching groups for Operational Personnel (build slice 6, sub-slice 6c,
// area C4): the page shows two groups, Active (the evaluations assigned to
// the user now, in `assigned_ops` or `coaching_delivered`) and Completed (the
// closed evaluations the server still returns to the user, that is, those
// closed on the user's accepted coaching), and offers no export control in
// either group.
//
// Staged under tests/_pending/slice6/unit/work/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/unit/work/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Expected behavior comes from EVAL-VIS-030
// (docs/intent/evaluation-workflow/evaluation-workflow-specs.md), RPT-LIST-045
// (docs/intent/reporting/reporting-specs.md) and the work-queues design (Table
// View and List Conventions, My coaching; Export). The group membership is the
// server's role scope (EVAL-VIS-027, UI-WORK-TABLE-028): the client sends only
// each group's status filter, so the server double here answers as that scope
// does, and the test checks that each group asks for exactly its statuses and
// shows exactly what comes back for them.
//
// Module under test: src/work/MyCoaching.jsx (`MyCoaching`, the #/evaluations
// page for a holder of evaluation.coach), reached through the real App with
// the signed-in harness, as tests/unit/work/MyCoaching.test.jsx does.
//
// DOM contract relied on: each group is a section headed by an h2 "Active" or
// "Completed" holding its own DataTable; the first link of each body row is
// the evaluation ID.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createFakeApi, reply, replyError, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };

const OPS_ID = userId(3);
const CN_ID = 'CN-01JA4M3Z8K0000000000000007';
const CN_NAME = 'Avery Haven';

const AUTH_ME_OPS = Object.freeze({
  data: {
    user: {
      id: OPS_ID,
      name: 'Test Ops Personnel',
      email: 'ops_personnel@test.local',
      role: 'ops_personnel',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('ops_personnel')],
    },
    session: { ...SESSION_INFO },
  },
});

function bootstrapOf(authMe) {
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  bootstrap.data.careNavigators = [
    { id: CN_ID, version: 1, name: CN_NAME, employeeId: null, programCodes: ['HAVEN'], status: 'active', createdAtIso: '2026-01-05T15:00:00.000Z', updatedAtIso: '2026-01-05T15:00:00.000Z' },
  ];
  return bootstrap;
}

/** An EvaluationSummary row of the Operational Personnel user's visible set. */
function row(id, status) {
  return {
    id,
    version: 6,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: CN_NAME,
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: OPS_ID,
    score: 64,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: '•••• 4821',
    encounterTypeId: null,
    encounterLocal: '2026-09-28T10:15',
    encounterAtIso: '2026-09-28T14:15:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-09-28T15:00:00.000Z',
    updatedAtIso: '2026-10-06T15:00:00.000Z',
    allowedActions: [],
    activeAttempt: null,
  };
}

// What the server's role scope returns to the user, by status.
const VISIBLE = Object.freeze({
  assigned_ops: [row('EV-3001', 'assigned_ops')],
  coaching_delivered: [row('EV-3002', 'coaching_delivered')],
  closed: [row('EV-3011', 'closed'), row('EV-3012', 'closed')],
});

function statusesOf(request) {
  return (new URLSearchParams(request.query ?? '').get('status') ?? '').split(',').filter(Boolean).sort();
}

/** A server double answering each status filter with the user's visible rows in those statuses. */
function scopedServer(request) {
  const params = new URLSearchParams(request.query ?? '');
  const statuses = statusesOf(request);
  if (params.has('ids')) {
    const ids = params.get('ids').split(',');
    const rows = Object.values(VISIBLE).flat().filter((r) => ids.includes(r.id));
    return reply(200, { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } });
  }
  if (statuses.length === 0 || statuses.some((s) => !VISIBLE[s])) {
    return replyError(422, 'VALIDATION_FAILED', 'Some values need attention.');
  }
  const rows = statuses.flatMap((s) => VISIBLE[s]).sort((a, b) => a.id.localeCompare(b.id));
  return reply(200, { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } });
}

let live;

async function openMyCoaching() {
  setViewportWidth(1280);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const fake = scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_OPS, bootstrap: reply(200, bootstrapOf(AUTH_ME_OPS)) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('GET', LIST_PATH, scopedServer);
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash: '#/evaluations' });
  await screen.findByRole('heading', { level: 1, name: /^My coaching$/ }, FIND);
  return { fake, user: userEvent.setup() };
}

function main() {
  return screen.getByRole('main');
}

async function findGroup(name) {
  const heading = await within(main()).findByRole('heading', { level: 2, name: new RegExp(`^${name}\\b`) }, FIND);
  return heading.closest('section') ?? heading.parentElement;
}

function rowIds(group) {
  return [...group.querySelectorAll('tbody tr')].map((tr) => within(tr).getAllByRole('link')[0].textContent.trim());
}

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
  vi.restoreAllMocks();
});

describe('My coaching for Operational Personnel', () => {
  // @spec EVAL-VIS-030, RPT-LIST-045
  it('shows exactly two groups, Active with the assigned_ops and coaching_delivered rows and Completed with the closed rows', async () => {
    const { fake } = await openMyCoaching();
    const active = await findGroup('Active');
    const completed = await findGroup('Completed');
    await waitFor(() => expect(rowIds(active)).toEqual(['EV-3001', 'EV-3002']), FIND);
    await waitFor(() => expect(rowIds(completed)).toEqual(['EV-3011', 'EV-3012']), FIND);
    const groups = within(main()).getAllByRole('heading', { level: 2 }).map((h) => h.textContent.trim());
    expect(groups).toEqual(['Active', 'Completed']);

    // Each group asks for exactly its statuses; no request mixes them.
    const requested = fake
      .requestsTo('GET', LIST_PATH)
      .filter((request) => !new URLSearchParams(request.query ?? '').has('ids'))
      .map((request) => statusesOf(request).join(','));
    expect(new Set(requested)).toEqual(new Set(['assigned_ops,coaching_delivered', 'closed']));
  });

  // @spec EVAL-VIS-030, RPT-LIST-045
  it('offers no export control in either group or in any menu on the page', async () => {
    const { user } = await openMyCoaching();
    await waitFor(() => expect(rowIds(main())).toHaveLength(4), FIND);
    const found = [];
    const scan = () => {
      for (const role of ['button', 'link', 'menuitem', 'option']) found.push(...screen.queryAllByRole(role, { name: /export|csv/i }));
    };
    scan();
    for (const trigger of within(main()).queryAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')) {
      await user.click(trigger);
      scan();
      await user.keyboard('{Escape}');
    }
    expect(found).toEqual([]);
    expect(main().querySelector('a[download]')).toBeNull();
    expect(main().textContent).not.toMatch(/Export/i);
  });
});
