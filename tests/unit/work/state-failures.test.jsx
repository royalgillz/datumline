// Failure states of the work queue surfaces built in slice 3 (build slice 4,
// sub-slice 4c, area C8; decision G57, the scout recommendation for
// UI-WORK-STATE-020 and 021): a failed refresh of a pipeline board column
// keeps its cards and its count and never shows a zero; a failed first load
// of the evaluation table or of a board column shows its error, never a
// skeleton. The code is slice 3's src/work/PipelineBoard.jsx and
// src/work/EvaluationTable.jsx; the 4c build adds the @spec citations there.
//
// Staged under tests/_pending/unit/work/; the 4c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Loading, Empty,
// Error, and Stale States: a failed refresh keeps the loaded list with the
// stale marker; a failed load shows the error with Retry; skeletons only
// while a first load is pending) and the board's column states (Evaluation
// Pipeline Board: Columns). A `change` ref for an evaluation re-reads every
// shown column in the background (slice 3, UI-WORK-BOARD).
//
// DOM contract (shared with PipelineBoard.test.jsx and
// EvaluationTable.test.jsx): a column is [data-slot="board-column"] with
// data-status, its header [data-slot="board-column-header"]; a card is
// [data-slot="board-card"]; skeletons are [data-slot="skeleton"]; the stale
// marker reads "Not up to date since ...".
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY, PEOPLE } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const FAILURE = 'Groundline hit an unexpected error. Try again.';
const REVIEW_IDS = ['EV-1801', 'EV-1802'];

function summaryRow(id, status = 'submitted') {
  return {
    id,
    version: 3,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: null,
    score: 92,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-70${id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-10-02T14:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions: [],
    activeAttempt: null,
  };
}

function listBody(rows) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } };
}

let live;
let failing;

/** GET /api/evaluations: the QA Lead review column holds REVIEW_IDS, every other list is empty; 500 while `failing` says so. */
function listResponder(request) {
  const query = new URLSearchParams(request.query);
  const status = query.get('status');
  if (failing === 'all' || (failing && failing === status)) return replyError(500, 'INTERNAL', FAILURE, { requestId: 'req-state-0020' });
  if (query.has('ids')) return reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  return reply(200, listBody(status === 'submitted' || !status ? REVIEW_IDS.map((id) => summaryRow(id)) : []));
}

async function openApp(hash) {
  setViewportWidth(1600);
  const authMe = authMeFor('qa_lead');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1 }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake, stream };
}

function main() {
  return document.getElementById('main-content');
}

function column(status) {
  return main().querySelector(`[data-slot="board-column"][data-status="${status}"]`);
}

function cardsIn(status) {
  return [...(column(status)?.querySelectorAll('[data-slot="board-card"]') ?? [])];
}

/** The column header text before the stale marker: the label, the count and the overdue chip. */
function headerCountText(status) {
  return text(column(status).querySelector('[data-slot="board-column-header"]')).split('Not up to date')[0];
}

function text(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

beforeEach(() => {
  resetBrowserState();
  failing = null;
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('a failed refresh', () => {
  // @spec UI-WORK-STATE-020
  it('keeps a board column\'s cards and count, marks it not up to date and never shows a zero', async () => {
    const { fake, stream } = await openApp('#/pipeline');
    await waitFor(() => expect(cardsIn('submitted')).toHaveLength(2), FIND);
    expect(headerCountText('submitted')).toMatch(/\b2\b/);

    failing = 'submitted';
    const reads = () => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === 'submitted').length;
    const before = reads();
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: REVIEW_IDS[0], version: 4, op: 'updated' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(text(column('submitted'))).toContain('Not up to date since'), FIND);

    expect(cardsIn('submitted').map((card) => card.getAttribute('data-evaluation-id'))).toEqual(expect.arrayContaining(REVIEW_IDS));
    expect(cardsIn('submitted')).toHaveLength(2);
    expect(headerCountText('submitted')).toMatch(/\b2\b/);
    expect(headerCountText('submitted')).not.toMatch(/\b0\b/);
    expect(text(column('submitted'))).not.toContain('No evaluations');
  });
});

describe('a failed first load', () => {
  // @spec UI-WORK-STATE-021
  it('shows the evaluation table\'s error with Retry and no skeleton', async () => {
    failing = 'all';
    await openApp('#/evaluations');
    await within(main()).findByText(FAILURE, {}, FIND);
    expect(within(main()).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(main().querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
  });

  // @spec UI-WORK-STATE-021
  it('shows a board column\'s error with Retry and no skeleton in that column', async () => {
    failing = 'submitted';
    await openApp('#/pipeline');
    await waitFor(() => expect(within(column('submitted')).getByText(FAILURE)).toBeTruthy(), FIND);
    expect(within(column('submitted')).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(column('submitted').querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
    expect(headerCountText('submitted')).not.toMatch(/\b0\b/);
  });
});
