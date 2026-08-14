// The evaluation pipeline board, src/work/PipelineBoard.jsx registered for the
// `pipeline` route in src/shell/RoutedPage.jsx (sub-slice 3d, area D2): who
// may open #/pipeline, the columns and their per-column list requests, column
// headers, counts and overdue chips, card order and the 50-card cap, Draft
// and non-draft cards, the allowance meter variant, the column health bars,
// the live recompute without refetch, swimlanes and the Team board preset,
// the small-screen table default and the per-column load states.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it
// unchanged to tests/unit/work/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Columns, Column health bar, Card, Swimlanes and presets,
// Small screens; Load and Error States: the Board column row) and its specs
// UI-WORK-BOARD-*, UI-WORK-CARD-*, UI-WORK-LANE-* and UI-WORK-STATE-011 to
// 014; decision G5 in docs/research/slice3/decisions-3.md (no card actions
// button in slice 3); EVAL's EvaluationSummary row and the QA Lead draft
// summary projection (evaluation-workflow and identity-access designs); the
// SlaChip contract of tests/_pending/unit/status/SlaChip.test.jsx (area B10:
// data-slot="sla-chip", data-slot="sla-meter", LIVE_STATE_FILLS).
//
// DOM contract the tests rely on (data-slot convention of src/ui):
//   - each column is [data-slot="board-column"] with data-status="<status
//     key>" (draft, submitted, returned, assigned_ops, coaching_delivered,
//     closed), in the order Draft, QA Lead review, Rework, With Operations,
//     Coaching to verify, Closed (last 7 days);
//   - its header is [data-slot="board-column-header"], holding the label,
//     the count, the overdue chip "{n} overdue", the stale note and, for a
//     collapsible column, a toggle button carrying aria-expanded;
//   - cards sit in a role="list" element named by the column label, each card
//     an element with role="button" and data-slot="board-card";
//   - a card's left edge is [data-slot="card-edge"] with data-tone="neutral",
//     "warning" or "danger";
//   - the health bar is role="img" with data-slot="column-health"; its
//     segments are [data-slot="health-segment"] with data-state="overdue",
//     "due_soon", "on_track" or "not_started", sized by an inline flex-grow
//     (the count) or an inline width (a percentage);
//   - a swimlane is [data-slot="board-lane"] named by aria-label (or by its
//     heading);
//   - the pipeline view switch offers controls named "Board" and "Table"
//     (buttons, tabs or radios); skeletons are the UI-DS Skeleton
//     (data-slot="skeleton").
//
// Time: fake timers from boot-fake-api.js (useBootClock) put the browser
// clock at START_ISO, Thursday 2026-10-08 12:00 in New York (EDT), inside the
// 09:00 to 18:00 business day of the HAVEN calendar snapshot; the heartbeat
// confirms the same server time, so the server-adjusted now is START_ISO
// unless a test says otherwise. Every attempt below is placed relative to it.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor, ROLE_KEYS } from '@/domain/capabilities.js';
import { attemptLiveState } from '@/domain/sla.js';
import { LIVE_STATE_FILLS } from '@/ui/SlaChip.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  advance,
  bootstrapWith,
  createFakeApi,
  deferred,
  reply,
  replyError,
  SESSION_INFO,
  START_ISO,
  STORE_EPOCH,
  useBootClock,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { CALENDAR_SNAPSHOT } from '../../helpers/server/sla-close-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

// ---------------------------------------------------------------------------
// Constants

const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SLOW = { timeout: 30000 };

const LABELS = Object.freeze({
  draft: 'Draft',
  submitted: 'QA Lead Review',
  returned: 'Rework',
  assigned_ops: 'With Operations',
  coaching_delivered: 'Coaching to verify',
  closed: 'Closed (last 7 days)',
});
const OPEN_COLUMNS = Object.freeze(['submitted', 'returned', 'assigned_ops', 'coaching_delivered']);
const BOARD_ROLES = Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']);
const NON_BOARD_ROLES = Object.freeze(['qas', 'ops_personnel']);

// ---------------------------------------------------------------------------
// Users and bootstrap

const ROLE_NAMES = Object.freeze({
  qas: 'Test QAS',
  qa_lead: 'Test QA Lead',
  ops_personnel: 'Test Operations',
  ops_lead: 'Test Operations Lead',
  program_director: 'Test Program Director',
  administrator: 'Test Administrator',
});

const USER_ID = Object.freeze(Object.fromEntries(ROLE_KEYS.map((role, i) => [role, userId(20 + i)])));
const SECOND_QAS = Object.freeze({ id: userId(40), name: 'Test Second QAS', role: 'qas' });
const FORMER_QAS = Object.freeze({ id: userId(41), name: 'Test Former QAS', role: 'qas' });

function authMeFor(role) {
  return {
    data: {
      user: {
        id: USER_ID[role],
        name: ROLE_NAMES[role],
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN', 'NOVA'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

function bootstrapForRole(role) {
  const user = authMeFor(role).data.user;
  return bootstrapWith((copy) => {
    copy.data.user = { ...user, capabilities: [...user.capabilities], programCodes: [...user.programCodes] };
    copy.data.programs = [
      { ...copy.data.programs[0] },
      { ...copy.data.programs[0], id: 'NOVA', code: 'NOVA', name: 'Nova' },
    ];
    copy.data.flags = [
      { id: 'FLG-01JA4M3Z8K0000000000000001', code: 'RF-04', name: 'Missed safety escalation', kind: 'red_flag', status: 'active' },
      { id: 'FLG-01JA4M3Z8K0000000000000002', code: 'CF-03', name: 'Privacy breach', kind: 'critical_failure', status: 'active' },
    ];
    copy.data.users = [
      ...ROLE_KEYS.map((key) => ({ id: USER_ID[key], name: ROLE_NAMES[key], role: key, status: 'active', programCodes: ['HAVEN', 'NOVA'] })),
      { ...SECOND_QAS, status: 'active', programCodes: ['HAVEN'] },
      { ...FORMER_QAS, status: 'inactive', programCodes: ['HAVEN'] },
    ];
  });
}

// ---------------------------------------------------------------------------
// Attempts and summary rows

/** An ISO instant `ms` after START_ISO. */
function at(ms) {
  return new Date(Date.parse(START_ISO) + ms).toISOString();
}

/** Instants that put an open attempt in `state` at START_ISO. */
const TIMING = Object.freeze({
  on_track: { dueSoon: 2 * HOUR, deadline: 4 * HOUR, followUp: 28 * HOUR },
  due_soon: { dueSoon: -1 * HOUR, deadline: 1 * HOUR, followUp: 25 * HOUR },
  overdue: { dueSoon: -6 * HOUR, deadline: -2 * HOUR, followUp: 22 * HOUR },
  overdue_follow_up: { dueSoon: -3 * DAY, deadline: -2 * DAY, followUp: -1 * DAY },
});

function userOwner(user, n = 1) {
  return {
    ownershipEntryId: `OWN-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    ownerKind: 'user',
    ownerUserId: user.id,
    ownerRole: user.role,
    ownerNameSnapshot: user.name,
  };
}

const QA_LEAD_OWNER = { id: USER_ID.qa_lead, name: ROLE_NAMES.qa_lead, role: 'qa_lead' };
const OPS_OWNER = { id: USER_ID.ops_personnel, name: ROLE_NAMES.ops_personnel, role: 'ops_personnel' };
const QAS_OWNER = { id: USER_ID.qas, name: ROLE_NAMES.qas, role: 'qas' };

const STAGE_OF = Object.freeze({
  draft: 'qas_submission',
  submitted: 'qa_lead_review',
  returned: 'qas_rework',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
});

const OWNER_OF = Object.freeze({
  draft: QAS_OWNER,
  submitted: QA_LEAD_OWNER,
  returned: QAS_OWNER,
  assigned_ops: OPS_OWNER,
  coaching_delivered: QA_LEAD_OWNER,
});

/**
 * The shared open-attempt shape in `state` at START_ISO. `timing` overrides
 * the instants as millisecond offsets from START_ISO.
 */
function openAttempt(state, { n = 1, stageType = 'qa_lead_review', owner = userOwner(QA_LEAD_OWNER, n), missingOwnerReason = null, timing = {} } = {}) {
  const t = { ...TIMING[state], ...timing };
  const attempt = {
    attemptId: `ATT-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    stageType,
    liveState: state,
    startedAtIso: at(t.deadline - 2 * DAY),
    deadlineIso: at(t.deadline),
    dueSoonAtIso: at(t.dueSoon),
    followUpAtIso: at(t.followUp),
    allowanceBusinessHours: 18,
    calendarSnapshot: CALENDAR_SNAPSHOT,
    currentOwner: owner,
    missingOwnerReason,
  };
  attempt.liveState = attemptLiveState(attempt, START_ISO);
  return attempt;
}

/** A non-draft EvaluationSummary row (EVAL-API-010) numbered `n` (ID EV-{1000+n}). */
function row(n, status, extra = {}) {
  const { state = 'on_track', timing, owner, missingOwnerReason, attempt, ...rest } = extra;
  const activeAttempt =
    attempt !== undefined
      ? attempt
      : status === 'closed'
        ? null
        : openAttempt(state, { n, stageType: STAGE_OF[status], owner: owner ?? userOwner(OWNER_OF[status], n), missingOwnerReason, timing });
  return {
    id: `EV-${1000 + n}`,
    version: 3,
    status,
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000001',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: USER_ID.qas,
    assignedQasUserId: USER_ID.qas,
    assignedOpsUserId: status === 'assigned_ops' || status === 'coaching_delivered' ? USER_ID.ops_personnel : null,
    score: 96,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: '•••• 4821',
    encounterTypeId: 'ENC-01JA4M3Z8K0000000000000001',
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    updatedAtIso: at(-1 * HOUR),
    allowedActions: [],
    activeAttempt,
    ...rest,
  };
}

/**
 * A draft in the QA Lead summary projection: ID, status, assigned QAS, SLA
 * state and createdAtIso, plus version, programCode and deleted; no content
 * and no MRN. `state` null means no encounter is saved (no attempt).
 */
function draftRow(n, { state = null, assignedQasUserId = USER_ID.qas, createdAtIso = at(-3 * HOUR), timing } = {}) {
  return {
    id: `EV-${1000 + n}`,
    version: 1,
    status: 'draft',
    programCode: 'HAVEN',
    deleted: false,
    assignedQasUserId,
    createdAtIso,
    allowedActions: [],
    activeAttempt: state ? openAttempt(state, { n, stageType: 'qas_submission', owner: userOwner(QAS_OWNER, n), timing }) : null,
  };
}

function many(from, count, status, extra = {}) {
  return Array.from({ length: count }, (_, i) => row(from + i, status, extra));
}

// ---------------------------------------------------------------------------
// The scripted API

let api;
let live;
let stream;

/** A list envelope with meta.total (RPT) and the store position. */
function listBody(rows, total = rows.length) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total, excluded: {} } };
}

/**
 * Columns keyed by status: `{ rows, total }`, or a responder function
 * `(request) => responder` for a column whose answers a test scripts.
 */
function serveColumns(columns) {
  api.columns = columns;
}

function listResponder(request) {
  const query = new URLSearchParams(request.query);
  const status = query.get('status');
  const column = status !== null && !status.includes(',') ? api.columns[status] : undefined;
  if (typeof column === 'function') return column(request);
  if (column) return reply(200, listBody(column.rows, column.total ?? column.rows.length));
  // A table view or a multi-status request: every scripted row of those statuses.
  const wanted = status ? status.split(',') : Object.keys(api.columns);
  const rows = wanted.flatMap((key) => (typeof api.columns[key] === 'object' ? api.columns[key].rows : []));
  return reply(200, listBody(rows));
}

function scriptApi(role) {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapForRole(role)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  scriptLiveRoutes(fake);
  return fake;
}

// ---------------------------------------------------------------------------
// Waiting under fake timers

/** Settle React and the fake API until `check()` returns a truthy value. */
async function until(check, what, rounds = 80) {
  let last;
  for (let i = 0; i < rounds; i += 1) {
    try {
      const value = check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await settle(5);
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

async function tick(ms) {
  await act(async () => {
    await advance(ms);
  });
}

/** Navigate the hash router (it listens to popstate) to `hash`. */
async function go(hash) {
  await act(async () => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await settle();
}

/**
 * Sign in as `role`, open the live stream with a heartbeat at
 * `serverNowIso`, then open `hash` and wait for the routed page's h1.
 */
async function openApp({ role = 'qa_lead', hash = '#/pipeline', serverNowIso = START_ISO } = {}) {
  const fake = scriptApi(role);
  api.fake = fake;
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/work' });
  await until(() => live.sources.live().length === 1, 'the live stream');
  stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(serverNowIso));
  });
  await settle();
  await until(() => main()?.querySelector('h1'), 'My Work');
  if (hash !== '#/work') await go(hash);
  await until(() => main()?.querySelector('h1')?.textContent && window.location.hash === hash, `the page at ${hash}`);
  return fake;
}

/** Open the board as `role` and wait until every column of `statuses` has finished loading. */
async function openBoard({ role = 'qa_lead', hash = '#/pipeline', serverNowIso, loaded = OPEN_COLUMNS } = {}) {
  const fake = await openApp({ role, hash, serverNowIso });
  await until(() => loaded.every((status) => columnLoaded(status)), 'the board columns');
  return fake;
}

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return document.getElementById('main-content');
}

function columns(root = main()) {
  return [...root.querySelectorAll('[data-slot="board-column"]')];
}

function maybeColumn(status, root = main()) {
  return root.querySelector(`[data-slot="board-column"][data-status="${status}"]`);
}

function column(status, root = main()) {
  const found = maybeColumn(status, root);
  if (!found) throw new Error(`No board column for status ${status}`);
  return found;
}

function header(status, root = main()) {
  const found = column(status, root).querySelector('[data-slot="board-column-header"]');
  if (!found) throw new Error(`No header in the ${status} column`);
  return found;
}

function text(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function cards(status, root = main()) {
  return [...column(status, root).querySelectorAll('[data-slot="board-card"]')];
}

/** The card whose evaluation ID is `id`, anywhere on the board. */
function cardFor(id) {
  const found = [...main().querySelectorAll('[data-slot="board-card"]')].filter((card) => text(card).includes(id));
  if (found.length !== 1) throw new Error(`Expected one card for ${id}, found ${found.length}`);
  return found[0];
}

function cardIds(status, root = main()) {
  return cards(status, root).map((card) => /EV-\d+/.exec(text(card))?.[0]);
}

/** A column has finished its first load: cards, the empty text, or an error, and no skeleton. */
function columnLoaded(status) {
  const col = maybeColumn(status);
  if (!col) return false;
  if (col.querySelector('[data-slot="skeleton"]')) return false;
  return cards(status).length > 0 || /No evaluations|Retry|\d/.test(text(col));
}

function toggleOf(status) {
  return header(status).querySelector('button[aria-expanded]');
}

async function expand(status) {
  const toggle = toggleOf(status);
  expect(toggle, `${status} column toggle`).not.toBeNull();
  if (toggle.getAttribute('aria-expanded') === 'false') {
    await act(async () => {
      fireEvent.click(toggle);
    });
    await settle();
  }
  await until(() => cards(status).length > 0, `${status} cards`);
}

function healthBar(status, root = main()) {
  return within(column(status, root)).queryByRole('img', { name: /^SLA:/ });
}

function healthName(status, root = main()) {
  const bar = healthBar(status, root);
  return (bar?.getAttribute('aria-label') ?? text(bar)).replace(/\s+/g, ' ').trim();
}

function weightOf(segment) {
  const { flexGrow, width } = segment.style;
  if (flexGrow !== '') return Number(flexGrow);
  if (width.endsWith('%')) return Number.parseFloat(width);
  return Number.NaN;
}

/** The health bar's segments with a positive size, in DOM order: [{ state, weight, el }]. */
function segments(status) {
  const bar = column(status).querySelector('[data-slot="column-health"]');
  expect(bar, `${status} health bar`).not.toBeNull();
  return [...bar.querySelectorAll('[data-slot="health-segment"]')]
    .map((el) => ({ state: el.getAttribute('data-state'), weight: weightOf(el), el }))
    .filter((s) => !(s.weight === 0));
}

function toneOf(card) {
  return card.querySelector('[data-slot="card-edge"]')?.getAttribute('data-tone') ?? null;
}

function hashQuery() {
  const hash = window.location.hash;
  const i = hash.indexOf('?');
  return new URLSearchParams(i === -1 ? '' : hash.slice(i + 1));
}

function hashPath() {
  return window.location.hash.split('?')[0];
}

function listQueries(fake = api.fake) {
  return fake.requestsTo('GET', LIST_PATH).map((r) => new URLSearchParams(r.query));
}

function columnQueries(status, fake = api.fake) {
  return listQueries(fake).filter((q) => q.get('status') === status);
}

/** The control named `name` in the view switch, whichever role it takes. */
function viewControl(name) {
  for (const role of ['tab', 'radio', 'button']) {
    const found = within(main()).queryByRole(role, { name });
    if (found) return found;
  }
  return null;
}

function laneName(lane) {
  const labelled = lane.getAttribute('aria-labelledby');
  if (lane.getAttribute('aria-label')) return lane.getAttribute('aria-label');
  if (labelled) return text(document.getElementById(labelled));
  return text(lane.querySelector('h2, h3, h4, [role="heading"]'));
}

function lanes() {
  return [...main().querySelectorAll('[data-slot="board-lane"]')];
}

function laneOf(card) {
  return card.closest('[data-slot="board-lane"]');
}

// ---------------------------------------------------------------------------
// Lifecycle

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  useBootClock();
  api = { columns: {}, fake: null };
  serveColumns({
    draft: { rows: [] },
    submitted: { rows: [] },
    returned: { rows: [] },
    assigned_ops: { rows: [] },
    coaching_delivered: { rows: [] },
    closed: { rows: [] },
  });
});

afterEach(() => {
  live?.restore();
  live = undefined;
  stream = undefined;
  resetAppGlobals();
  vi.useRealTimers();
  resetBrowserState();
});

// ---------------------------------------------------------------------------
// Access

describe('who can open the pipeline board', SLOW, () => {
  // @spec UI-WORK-BOARD-001
  it.each(BOARD_ROLES)('serves the board at #/pipeline to %s', async (role) => {
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted')] } });
    await openBoard({ role });
    expect(text(main().querySelector('h1'))).toBe('Pipeline');
    expect(columns().length).toBeGreaterThanOrEqual(5);
    expect(text(cardFor('EV-1001'))).toContain('EV-1001');
  });

  // @spec UI-WORK-BOARD-002, UI-WORK-BOARD-021
  it.each(NON_BOARD_ROLES)('shows %s the capability guard at #/pipeline, with a link to My Work and no board', async (role) => {
    const fake = await openApp({ role });
    expect(text(main().querySelector('h1'))).toBe('This page is not available for your role');
    const home = within(main()).getByRole('link', { name: /My Work/ });
    expect(home.getAttribute('href')).toBe('#/work');
    expect(columns()).toHaveLength(0);
    expect(listQueries(fake).filter((q) => q.get('status') !== null)).toEqual([]);
  });

  // @spec UI-WORK-BOARD-002
  it.each(NON_BOARD_ROLES)('offers %s no Pipeline item in the sidebar', async (role) => {
    await openApp({ role, hash: '#/work' });
    const links = [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
    expect(links.filter((href) => href.startsWith('#/pipeline'))).toEqual([]);
  });

  // @spec UI-WORK-BOARD-003, UI-WORK-CARD-008, UI-WORK-CARD-005
  it('presents the board read-only to a Program Director: no actions menu, no selection, no write request', async () => {
    serveColumns({
      ...api.columns,
      submitted: { rows: [row(1, 'submitted', { allowedActions: ['closeNotEscalated', 'returnForRework', 'assignToOperations'] })] },
      coaching_delivered: { rows: [row(2, 'coaching_delivered', { allowedActions: ['acceptCoaching', 'returnCoaching'] })] },
    });
    const fake = await openBoard({ role: 'program_director' });
    for (const id of ['EV-1001', 'EV-1002']) {
      const card = cardFor(id);
      expect(within(card).queryByRole('button', { name: /^Actions for/ })).toBeNull();
      expect(card.querySelector('[aria-haspopup="menu"]')).toBeNull();
    }
    expect(within(main()).queryAllByRole('button', { name: /^Actions for/ })).toEqual([]);
    expect(within(main()).queryAllByRole('checkbox')).toEqual([]);

    await act(async () => {
      fireEvent.click(cardFor('EV-1001'));
      fireEvent.keyDown(cardFor('EV-1002'), { key: 'Enter' });
    });
    await settle();
    const writes = fake.requests.filter((r) => r.method !== 'GET' && r.path.startsWith('/api/evaluations'));
    expect(writes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Columns

describe('columns', SLOW, () => {
  // @spec UI-WORK-BOARD-005
  it.each(['qa_lead', 'administrator'])('shows %s a Draft column for status draft, collapsed by default to its count', async (role) => {
    serveColumns({ ...api.columns, draft: { rows: [draftRow(1), draftRow(2), draftRow(3, { state: 'on_track' })], total: 3 } });
    await openBoard({ role });
    await until(() => maybeColumn('draft') && /3/.test(text(header('draft'))), 'the Draft count');

    expect(text(header('draft'))).toMatch(/^Draft\b/);
    expect(text(header('draft'))).toContain('3');
    expect(toggleOf('draft').getAttribute('aria-expanded')).toBe('false');
    expect(cards('draft')).toHaveLength(0);
    expect(columnQueries('draft').length).toBeGreaterThan(0);

    await expand('draft');
    expect(cards('draft')).toHaveLength(3);
  });

  // @spec UI-WORK-BOARD-006
  it.each(['ops_lead', 'program_director'])('shows %s no Draft column and asks for no drafts', async (role) => {
    serveColumns({ ...api.columns, draft: { rows: [draftRow(1)] } });
    const fake = await openBoard({ role });
    expect(maybeColumn('draft')).toBeNull();
    expect(columnQueries('draft', fake)).toEqual([]);
    expect(text(main())).not.toMatch(/\bDraft\b/);
  });

  // @spec UI-WORK-BOARD-007, UI-WORK-BOARD-008
  it.each(BOARD_ROLES)('shows %s the four open columns, then Closed (last 7 days) collapsed', async (role) => {
    serveColumns({
      ...api.columns,
      submitted: { rows: [row(1, 'submitted')] },
      returned: { rows: [row(2, 'returned')] },
      assigned_ops: { rows: [row(3, 'assigned_ops')] },
      coaching_delivered: { rows: [row(4, 'coaching_delivered')] },
      closed: { rows: [row(5, 'closed')] },
    });
    await openBoard({ role });
    const order = columns().map((col) => col.getAttribute('data-status'));
    const expected = [...(role === 'qa_lead' || role === 'administrator' ? ['draft'] : []), ...OPEN_COLUMNS, 'closed'];
    expect(order).toEqual(expected);

    OPEN_COLUMNS.forEach((status, i) => {
      expect(text(header(status)).startsWith(LABELS[status]), status).toBe(true);
      const toggle = toggleOf(status);
      if (toggle) expect(toggle.getAttribute('aria-expanded'), status).toBe('true');
      expect(cardIds(status), status).toEqual([`EV-${1001 + i}`]);
    });

    expect(text(header('closed')).startsWith(LABELS.closed)).toBe(true);
    expect(toggleOf('closed').getAttribute('aria-expanded')).toBe('false');
    expect(cards('closed')).toHaveLength(0);
    await expand('closed');
    expect(cardIds('closed')).toEqual(['EV-1005']);
  });

  // @spec UI-WORK-BOARD-009
  it('loads each column with its own GET /api/evaluations?status=<key>&limit=50 request', async () => {
    const fake = await openBoard({ role: 'qa_lead' });
    await until(() => columnQueries('closed', fake).length > 0, 'the Closed request');
    for (const status of ['draft', ...OPEN_COLUMNS, 'closed']) {
      const queries = columnQueries(status, fake);
      expect(queries.length, status).toBeGreaterThan(0);
      expect(queries[0].get('limit'), status).toBe('50');
    }
    // One status per request: no request asks for several columns at once.
    for (const q of listQueries(fake)) expect(q.get('status') ?? '').not.toContain(',');
    for (const status of ['draft', ...OPEN_COLUMNS]) expect(columnQueries(status, fake)[0].has('closedFromIso'), status).toBe(false);
  });

  // @spec UI-WORK-BOARD-009
  it('adds closedFromIso 7 days before the server-adjusted now to the Closed column request only', async () => {
    // The server's clock runs one hour ahead of the browser's.
    const serverNowIso = at(HOUR);
    const fake = await openBoard({ role: 'qa_lead', serverNowIso });
    await until(() => columnQueries('closed', fake).length > 0, 'the Closed request');
    const closedFrom = Date.parse(columnQueries('closed', fake)[0].get('closedFromIso'));
    const expected = Date.parse(serverNowIso) - 7 * DAY;
    expect(Math.abs(closedFrom - expected)).toBeLessThanOrEqual(MINUTE);
  });

  // @spec UI-WORK-BOARD-009
  it('moves the Closed window to the server-adjusted now when the first heartbeat arrives after the board opened', async () => {
    const fake = scriptApi('qa_lead');
    api.fake = fake;
    live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
    await renderApp({ fake, hash: '#/pipeline' });
    await until(() => columnQueries('closed', fake).length > 0 && live.sources.live().length === 1, 'the Closed request and the live stream');
    // The server's clock runs three hours ahead of the browser's; the board learns it only now.
    const serverNowIso = at(3 * HOUR);
    await act(async () => {
      live.sources.live()[0].open();
      live.sources.live()[0].emit('heartbeat', heartbeatEvent(serverNowIso));
    });
    const expected = Date.parse(serverNowIso) - 7 * DAY;
    await until(() => Math.abs(Date.parse(columnQueries('closed', fake).at(-1).get('closedFromIso')) - expected) <= MINUTE, 'a Closed request at the server-adjusted window');
  });

  // @spec UI-WORK-BOARD-009
  it("adds the board's active filters to every column request", async () => {
    const fake = await openBoard({ role: 'qa_lead', hash: '#/pipeline?programCode=HAVEN' });
    await until(() => columnQueries('closed', fake).length > 0, 'the Closed request');
    for (const status of ['draft', ...OPEN_COLUMNS, 'closed']) {
      const q = columnQueries(status, fake).at(-1);
      expect(q.get('programCode'), status).toBe('HAVEN');
      expect(q.get('limit'), status).toBe('50');
    }
  });

  // @spec UI-WORK-BOARD-011
  it('shows in each header the label and the count the column list query reports', async () => {
    serveColumns({
      ...api.columns,
      submitted: { rows: many(1, 50, 'submitted'), total: 73 },
      returned: { rows: [row(60, 'returned'), row(61, 'returned')], total: 2 },
      // The Closed header count must come from the closedFromIso query.
      closed: (request) => {
        const q = new URLSearchParams(request.query);
        return q.has('closedFromIso') ? reply(200, listBody([row(70, 'closed')], 5)) : reply(200, listBody([row(70, 'closed')], 999));
      },
    });
    await openBoard({ role: 'ops_lead' });
    expect(text(header('submitted'))).toMatch(/^QA Lead Review\b.*\b73\b/);
    expect(text(header('returned'))).toMatch(/^Rework\b.*\b2\b/);
    await until(() => /\b5\b/.test(text(header('closed'))), 'the Closed count');
    expect(text(header('closed'))).not.toContain('999');
  });

  // @spec UI-WORK-BOARD-012
  it('computes the overdue chip from the loaded cards, counting overdue and overdue with follow-up', async () => {
    const rows = [
      ...many(1, 3, 'submitted', { state: 'overdue' }),
      row(10, 'submitted', { state: 'overdue_follow_up' }),
      ...many(20, 46, 'submitted', { state: 'on_track' }),
    ];
    serveColumns({ ...api.columns, submitted: { rows, total: 73 }, returned: { rows: [row(80, 'returned')] } });
    await openBoard({ role: 'ops_lead' });
    expect(text(header('submitted'))).toMatch(/\b4 overdue\b/);
    expect(text(header('returned'))).not.toMatch(/[1-9]\d* overdue/);
  });

  // @spec UI-WORK-BOARD-013, SLA-LIVE-007
  it('orders cards as My Work does: overdue first, then deadline ascending, no deadline last', async () => {
    serveColumns({
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { state: 'on_track' }),
          row(2, 'submitted', { state: 'overdue_follow_up' }),
          row(3, 'submitted', { state: 'due_soon' }),
          row(4, 'submitted', { state: 'overdue' }),
          row(5, 'submitted', { state: 'on_track', timing: { dueSoon: 5 * HOUR, deadline: 6 * HOUR } }),
        ],
      },
      draft: { rows: [draftRow(10), draftRow(11, { state: 'on_track' }), draftRow(12)] },
    });
    await openBoard({ role: 'qa_lead' });
    expect(cardIds('submitted')).toEqual(['EV-1002', 'EV-1004', 'EV-1003', 'EV-1001', 'EV-1005']);

    await expand('draft');
    const drafts = cardIds('draft');
    expect(drafts[0]).toBe('EV-1011');
    expect(drafts.slice(1).sort()).toEqual(['EV-1010', 'EV-1012']);
  });

  // @spec UI-WORK-BOARD-014
  it('renders at most 50 cards in a column', async () => {
    serveColumns({ ...api.columns, submitted: { rows: many(1, 55, 'submitted'), total: 55 } });
    await openBoard({ role: 'ops_lead' });
    expect(cards('submitted')).toHaveLength(50);
  });

  // @spec UI-WORK-BOARD-015, UI-WORK-BOARD-016
  it('follows the cards with "Show all {n} in table", which opens the table view filtered to that status', async () => {
    serveColumns({ ...api.columns, submitted: { rows: many(1, 50, 'submitted'), total: 73 }, returned: { rows: many(100, 2, 'returned'), total: 2 } });
    await openBoard({ role: 'ops_lead' });
    const name = 'Show all 73 in table';
    const showAll = within(column('submitted')).queryByRole('link', { name }) ?? within(column('submitted')).getByRole('button', { name });
    // The control follows the last card.
    const last = cards('submitted').at(-1);
    expect(last.compareDocumentPosition(showAll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(column('returned')).queryByText(/^Show all/)).toBeNull();

    await act(async () => {
      fireEvent.click(showAll);
    });
    await settle();
    expect(hashPath()).toBe('#/pipeline');
    expect(hashQuery().get('view')).toBe('table');
    expect(hashQuery().get('status')).toBe('submitted');
  });

  // @spec UI-WORK-BOARD-004
  it('offers no drag interaction and never changes a status by dragging', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted')] }, returned: { rows: [row(2, 'returned')] } });
    const fake = await openBoard({ role: 'qa_lead' });
    expect(main().querySelectorAll('[draggable="true"]')).toHaveLength(0);

    const card = cardFor('EV-1001');
    const target = column('returned');
    await act(async () => {
      fireEvent.dragStart(card);
      fireEvent.dragEnter(target);
      fireEvent.dragOver(target);
      fireEvent.drop(target);
      fireEvent.dragEnd(card);
    });
    await settle();
    expect(fake.requests.filter((r) => r.method !== 'GET' && r.path.startsWith('/api/evaluations'))).toEqual([]);
    expect(cardIds('submitted')).toEqual(['EV-1001']);
  });
});

// ---------------------------------------------------------------------------
// Cards

describe('cards', SLOW, () => {
  // EVAL-COACH-006, the oversight half (work-queues design, Card: a saved
  // coaching draft reads "Draft in progress" above the owner line).
  // @spec EVAL-COACH-006
  it('labels a card whose row carries coachingDraftSavedAtIso "Draft in progress", never "Returned", and leaves other cards unlabelled', async () => {
    serveColumns({
      ...api.columns,
      assigned_ops: { rows: [row(41, 'assigned_ops', { coachingDraftSavedAtIso: '2026-10-07T15:00:00.000Z' }), row(42, 'assigned_ops', { coachingDraftSavedAtIso: null })] },
    });
    await openBoard({ role: 'ops_lead' });
    await until(() => document.querySelector('[data-evaluation-id="EV-1041"]'), 'the drafted card');
    expect(text(cardFor('EV-1041'))).toContain('Draft in progress');
    expect(text(cardFor('EV-1041'))).not.toMatch(/Returned/);
    expect(text(cardFor('EV-1042'))).not.toContain('Draft in progress');
  });

  // @spec UI-WORK-CARD-001
  it('shows the ID, Care Navigator, program, classification, score, flags, SLA chip and stage owner on a non-draft card', async () => {
    serveColumns({
      ...api.columns,
      submitted: {
        rows: [
          row(34, 'submitted', {
            careNavigatorNameSnapshot: 'Jordan Lee',
            score: 77.4,
            scoreClassification: 'high',
            effectiveSeverity: 'critical',
            flags: [
              { code: 'RF-04', kind: 'red_flag' },
              { code: 'CF-03', kind: 'critical_failure' },
            ],
          }),
        ],
      },
    });
    await openBoard({ role: 'qa_lead' });
    const card = cardFor('EV-1034');
    const content = text(card);
    // The program by its name (UI-WORK-TABLE-044): HAVEN reads "Haven".
    for (const part of ['EV-1034', 'Jordan Lee', 'Haven', 'High', '77.4%', 'RF-04', 'CF-03', ROLE_NAMES.qa_lead]) {
      expect(content, part).toContain(part);
    }
    expect(card.querySelector('[data-slot="sla-chip"]')).not.toBeNull();
  });

  // @spec UI-WORK-TABLE-044
  it('names the program on a card and on its filter chip, never by the bare code', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(34, 'submitted', { careNavigatorNameSnapshot: 'Jordan Lee' })] } });
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?programCode=HAVEN' });
    const content = text(cardFor('EV-1034'));
    // The meta line reads "{Care Navigator} · {program}"; text() joins it to the next part with no space.
    expect(content).toContain('Jordan Lee · Haven');
    expect(content).not.toContain('HAVEN');
    const chip = within(main()).getByRole('button', { name: /^Remove / });
    const chipText = text(chip.closest('[data-slot="filter-chip"]') ?? chip.parentElement);
    expect(chipText).toMatch(/\bHaven\b/);
    expect(chipText).not.toMatch(/\bHAVEN\b/);
  });

  // @spec UI-WORK-CARD-001, UI-WORK-LANE-004
  it('names the stage owner "QA Lead pool" for a role pool and "Unassigned" for a missing owner', async () => {
    const pool = { ownershipEntryId: 'OWN-01JA4M3Z8K0000000000000099', ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' };
    serveColumns({
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { owner: pool }),
          row(2, 'submitted', { owner: userOwner(FORMER_QAS, 2), missingOwnerReason: 'user_inactive' }),
        ],
      },
    });
    await openBoard({ role: 'qa_lead' });
    expect(text(cardFor('EV-1001'))).toContain('QA Lead pool');
    expect(text(cardFor('EV-1002'))).toContain('Unassigned');
    expect(text(cardFor('EV-1002'))).not.toContain(FORMER_QAS.name);
  });

  // @spec UI-WORK-CARD-002
  it('encodes only the SLA live state in the card edge, never the classification', async () => {
    serveColumns({
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { state: 'on_track', scoreClassification: 'critical', score: 40 }),
          row(2, 'submitted', { state: 'on_track', scoreClassification: 'meets_standard', score: 98 }),
          row(3, 'submitted', { state: 'due_soon', scoreClassification: 'critical', score: 40 }),
          row(4, 'submitted', { state: 'overdue', scoreClassification: 'meets_standard', score: 98 }),
          row(5, 'submitted', { state: 'overdue_follow_up', scoreClassification: 'high', score: 70 }),
        ],
      },
    });
    await openBoard({ role: 'qa_lead' });
    expect(toneOf(cardFor('EV-1001'))).toBe('neutral');
    expect(toneOf(cardFor('EV-1002'))).toBe('neutral');
    expect(toneOf(cardFor('EV-1003'))).toBe('warning');
    expect(toneOf(cardFor('EV-1004'))).toBe('danger');
    expect(toneOf(cardFor('EV-1005'))).toBe('danger');

    // Same live state, different classification: the edge is identical.
    const edgeA = cardFor('EV-1001').querySelector('[data-slot="card-edge"]');
    const edgeB = cardFor('EV-1002').querySelector('[data-slot="card-edge"]');
    expect(edgeA.className).toBe(edgeB.className);
    expect(edgeA.getAttribute('style') ?? '').toBe(edgeB.getAttribute('style') ?? '');
    for (const id of ['EV-1001', 'EV-1003', 'EV-1004', 'EV-1005']) {
      const edge = cardFor(id).querySelector('[data-slot="card-edge"]');
      expect(`${edge.className} ${edge.getAttribute('style') ?? ''}`, id).not.toMatch(/status-high|classification|critical|meets/);
    }
  });

  // @spec UI-WORK-CARD-009
  it('renders a card whose allowedActions is empty without an actions button', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted', { allowedActions: [] })] } });
    await openBoard({ role: 'qa_lead' });
    const card = cardFor('EV-1001');
    expect(within(card).queryByRole('button', { name: /^Actions for/ })).toBeNull();
    expect(within(column('submitted')).queryAllByRole('button', { name: 'Actions for EV-1001' })).toEqual([]);
  });

  // @spec UI-WORK-CARD-010
  it('renders the SLA chip in the allowance meter variant on a card with an open attempt', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted', { state: 'due_soon' })] }, assigned_ops: { rows: [row(2, 'assigned_ops', { state: 'overdue' })] } });
    await openBoard({ role: 'qa_lead' });
    for (const id of ['EV-1001', 'EV-1002']) {
      const chip = cardFor(id).querySelector('[data-slot="sla-chip"]');
      expect(chip, id).not.toBeNull();
      expect(chip.querySelector('[data-slot="sla-meter"]'), id).not.toBeNull();
    }
  });

  // @spec UI-WORK-BOARD-017, UI-WORK-BOARD-018, UI-WORK-CARD-010
  it('renders a Draft card with only the summary projection, "SLA not started" and no meter when no encounter is saved', async () => {
    const createdAtIso = at(-26 * HOUR);
    serveColumns({
      ...api.columns,
      draft: {
        rows: [draftRow(1, { assignedQasUserId: SECOND_QAS.id, createdAtIso }), draftRow(2, { state: 'on_track' })],
      },
    });
    await openBoard({ role: 'qa_lead' });
    await expand('draft');

    const unstarted = cardFor('EV-1001');
    expect(text(unstarted)).toContain('EV-1001');
    expect(text(unstarted)).toContain(SECOND_QAS.name);
    const chip = unstarted.querySelector('[data-slot="sla-chip"]');
    expect(text(chip)).toContain('SLA not started');
    expect(chip.querySelector('[data-slot="sla-meter"]')).toBeNull();
    expect(unstarted.querySelector(`time[datetime="${createdAtIso}"]`)).not.toBeNull();
    // Nothing from the record's content: no score, classification, flags, Care Navigator or MRN.
    expect(unstarted.querySelector('[data-slot="score"]')).toBeNull();
    expect(text(unstarted)).not.toMatch(/%|Meets Standard|Medium|High|Critical|MRN|Not scored/);

    const started = cardFor('EV-1002');
    expect(started.querySelector('[data-slot="sla-chip"]')).not.toBeNull();
    expect(text(started)).not.toContain('SLA not started');
    expect(started.querySelector('[data-slot="sla-meter"]')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Column health bar

describe('column health bars', SLOW, () => {
  function healthColumns() {
    return {
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { state: 'overdue' }),
          row(2, 'submitted', { state: 'overdue_follow_up' }),
          row(3, 'submitted', { state: 'due_soon' }),
          ...many(10, 3, 'submitted', { state: 'on_track' }),
        ],
      },
      draft: { rows: [draftRow(20, { state: 'on_track' }), draftRow(21), draftRow(22)] },
      closed: { rows: [row(30, 'closed'), row(31, 'closed')] },
    };
  }

  // @spec UI-WORK-BOARD-023, DATA-BUILD-021
  it('stacks the loaded cards by live state in the order Overdue, Due soon, On track, Not started, proportionally', async () => {
    serveColumns(healthColumns());
    await openBoard({ role: 'qa_lead' });
    const parts = segments('submitted');
    expect(parts.map((s) => s.state)).toEqual(['overdue', 'due_soon', 'on_track']);
    const total = parts.reduce((sum, s) => sum + s.weight, 0);
    const shares = parts.map((s) => s.weight / total);
    [2 / 6, 1 / 6, 3 / 6].forEach((share, i) => expect(shares[i]).toBeCloseTo(share, 2));

    await expand('draft');
    const draftParts = segments('draft');
    expect(draftParts.map((s) => s.state)).toEqual(['on_track', 'not_started']);
    const draftTotal = draftParts.reduce((sum, s) => sum + s.weight, 0);
    expect(draftParts[0].weight / draftTotal).toBeCloseTo(1 / 3, 2);
    expect(draftParts[1].weight / draftTotal).toBeCloseTo(2 / 3, 2);
  });

  // @spec UI-WORK-BOARD-023
  it('colours the segments with the SlaChip live-state tokens and shows no bar on the Closed column', async () => {
    serveColumns(healthColumns());
    await openBoard({ role: 'qa_lead' });
    const tokenOf = (value) => String(value).match(/text-muted|status-warning-fg|status-danger-fg/)?.[0];
    for (const { state, el } of segments('submitted')) {
      const paint = `${el.className} ${el.getAttribute('style') ?? ''}`;
      expect(paint, state).toContain(tokenOf(LIVE_STATE_FILLS[state]));
    }
    // Not started takes the "SLA not started" chip's boundary token, visible on the column background.
    await expand('draft');
    const notStarted = segments('draft').find((s) => s.state === 'not_started');
    expect(notStarted, 'the draft column has a not started segment').toBeTruthy();
    expect(notStarted.el.className).toContain('border-control');
    expect(notStarted.el.className).not.toContain('viz-grid');
    await expand('closed');
    expect(healthBar('closed')).toBeNull();
    expect(column('closed').querySelector('[data-slot="column-health"]')).toBeNull();
  });

  // @spec UI-WORK-BOARD-024
  it('renders the bar as an image whose accessible name states the per-state counts', async () => {
    serveColumns(healthColumns());
    await openBoard({ role: 'qa_lead' });
    expect(healthBar('submitted')).not.toBeNull();
    expect(healthName('submitted')).toBe('SLA: 2 overdue, 1 due soon, 3 on track');
    await expand('draft');
    expect(healthName('draft')).toMatch(/^SLA: /);
    expect(healthName('draft')).toMatch(/\b1 on track\b/);
    expect(healthName('draft')).toMatch(/\b2 not started\b/);
  });

  // @spec UI-WORK-BOARD-025
  it('ends the accessible name with "of the {loaded} shown" when the query reports more cards than loaded', async () => {
    serveColumns({
      ...api.columns,
      submitted: { rows: [...many(1, 2, 'submitted', { state: 'overdue' }), ...many(10, 48, 'submitted', { state: 'on_track' })], total: 73 },
      returned: { rows: many(100, 4, 'returned'), total: 4 },
    });
    await openBoard({ role: 'ops_lead' });
    expect(healthName('submitted')).toMatch(/^SLA: .*\b2 overdue\b.*\b48 on track\b.*of the 50 shown$/);
    expect(healthName('returned')).not.toMatch(/shown/);
  });

  // @spec UI-WORK-BOARD-026, UI-WORK-STATE-012
  it('shows no bar and "No evaluations" in a column with no loaded cards', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted')] }, returned: { rows: [] } });
    await openBoard({ role: 'ops_lead' });
    expect(healthBar('returned')).toBeNull();
    expect(column('returned').querySelector('[data-slot="column-health"]')).toBeNull();
    expect(within(column('returned')).getByText('No evaluations')).toBeInTheDocument();
    expect(healthBar('submitted')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Live recompute

describe('live recompute', SLOW, () => {
  // @spec UI-WORK-BOARD-022
  it('recomputes every 60 seconds at server-adjusted time without refetching', async () => {
    // Due Soon already passed; the deadline is 70 business minutes away and no
    // boundary falls inside the next minute.
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted', { state: 'due_soon', timing: { dueSoon: -MINUTE, deadline: 70 * MINUTE } })] } });
    const fake = await openBoard({ role: 'ops_lead' });
    expect(text(cardFor('EV-1001'))).toContain('1h 10m');
    const before = fake.requestsTo('GET', LIST_PATH).length;

    await tick(60_000);
    expect(text(cardFor('EV-1001'))).toContain('1h 9m');
    expect(text(cardFor('EV-1001'))).not.toContain('1h 10m');
    expect(fake.requestsTo('GET', LIST_PATH)).toHaveLength(before);
  });

  // @spec UI-WORK-BOARD-022
  it('recomputes at the earliest upcoming boundary among the loaded cards, updating edges, chips and bars', async () => {
    serveColumns({
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { state: 'overdue' }),
          // Enters Due Soon 20 seconds from now.
          row(2, 'submitted', { state: 'on_track', timing: { dueSoon: 20_000, deadline: 3 * HOUR, followUp: 27 * HOUR } }),
          // Passes its deadline 40 seconds from now.
          row(3, 'submitted', { state: 'due_soon', timing: { dueSoon: -HOUR, deadline: 40_000, followUp: 24 * HOUR } }),
        ],
      },
    });
    const fake = await openBoard({ role: 'ops_lead' });
    const before = fake.requestsTo('GET', LIST_PATH).length;
    expect(toneOf(cardFor('EV-1002'))).toBe('neutral');
    expect(text(header('submitted'))).toMatch(/\b1 overdue\b/);
    expect(healthName('submitted')).toBe('SLA: 1 overdue, 1 due soon, 1 on track');

    // Both boundaries fall before the first 60-second tick.
    await tick(20_000);
    expect(toneOf(cardFor('EV-1002'))).toBe('warning');
    expect(healthName('submitted')).toMatch(/\b2 due soon\b/);

    // An attempt is still Due Soon at its deadline instant and Overdue just after it (SLA-LIVE-003, SLA-LIVE-004).
    await tick(20_001);
    expect(toneOf(cardFor('EV-1003'))).toBe('danger');
    expect(text(header('submitted'))).toMatch(/\b2 overdue\b/);
    expect(healthName('submitted')).toMatch(/^SLA: 2 overdue, 1 due soon\b/);
    expect(cardFor('EV-1003').querySelector('[data-slot="sla-meter"]')).not.toBeNull();
    expect(cardIds('submitted').slice(0, 2)).toEqual(['EV-1001', 'EV-1003']);
    expect(fake.requestsTo('GET', LIST_PATH)).toHaveLength(before);
    expect(text(cardFor('EV-1003').querySelector('[data-slot="sla-chip"]'))).toMatch(/Overdue/);
  });
});

// ---------------------------------------------------------------------------
// Swimlanes and presets

describe('swimlanes', SLOW, () => {
  const pool = { ownershipEntryId: 'OWN-01JA4M3Z8K0000000000000098', ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' };

  function laneColumns() {
    return {
      ...api.columns,
      submitted: {
        rows: [
          row(1, 'submitted', { owner: userOwner(QA_LEAD_OWNER, 1) }),
          row(2, 'submitted', { owner: pool, programCode: 'NOVA' }),
          row(3, 'submitted', { owner: userOwner(FORMER_QAS, 3), missingOwnerReason: 'user_inactive' }),
        ],
      },
      coaching_delivered: { rows: [row(4, 'coaching_delivered', { owner: userOwner(QA_LEAD_OWNER, 4), programCode: 'NOVA' })] },
      assigned_ops: { rows: [row(5, 'assigned_ops', { owner: userOwner(OPS_OWNER, 5) })] },
    };
  }

  // @spec UI-WORK-LANE-001
  it('accepts lanes=none, lanes=program and lanes=owner', async () => {
    serveColumns(laneColumns());
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?lanes=none' });
    expect(lanes()).toHaveLength(0);
    await go('#/pipeline?lanes=program');
    await until(() => lanes().length === 2, 'program lanes');
    await go('#/pipeline?lanes=owner');
    await until(() => lanes().length === 4, 'owner lanes');
  });

  // @spec UI-WORK-LANE-002
  it('groups cards into one swimlane per program with lanes=program', async () => {
    serveColumns(laneColumns());
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?lanes=program' });
    await until(() => lanes().length === 2, 'program lanes');
    const byName = (re) => lanes().find((lane) => re.test(laneName(lane)));
    const haven = byName(/haven/i);
    const nova = byName(/nova/i);
    expect(haven).toBeTruthy();
    expect(nova).toBeTruthy();
    for (const id of ['EV-1001', 'EV-1003', 'EV-1005']) expect(laneOf(cardFor(id)), id).toBe(haven);
    for (const id of ['EV-1002', 'EV-1004']) expect(laneOf(cardFor(id)), id).toBe(nova);
  });

  // @spec UI-WORK-LANE-003, UI-WORK-LANE-004, SLA-OWNER-028
  it('groups cards by the open attempt owner with lanes=owner: a name, "QA Lead pool" or "Unassigned"', async () => {
    serveColumns(laneColumns());
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?lanes=owner' });
    await until(() => lanes().length === 4, 'owner lanes');
    const names = lanes().map(laneName);
    const find = (label) => lanes().find((lane) => laneName(lane).startsWith(label));
    expect(names.some((n) => n.startsWith(ROLE_NAMES.qa_lead))).toBe(true);
    expect(names.some((n) => n.startsWith('QA Lead pool'))).toBe(true);
    expect(names.some((n) => n.startsWith('Unassigned'))).toBe(true);
    expect(names.some((n) => n.startsWith(ROLE_NAMES.ops_personnel))).toBe(true);
    expect(names.some((n) => n.includes(FORMER_QAS.name))).toBe(false);

    // One lane per owner across columns.
    expect(laneOf(cardFor('EV-1001'))).toBe(find(ROLE_NAMES.qa_lead));
    expect(laneOf(cardFor('EV-1004'))).toBe(find(ROLE_NAMES.qa_lead));
    expect(laneOf(cardFor('EV-1002'))).toBe(find('QA Lead pool'));
    expect(laneOf(cardFor('EV-1003'))).toBe(find('Unassigned'));
    expect(laneOf(cardFor('EV-1005'))).toBe(find(ROLE_NAMES.ops_personnel));
  });

  // @spec UI-WORK-LANE-006
  it('heads each lane with its name, its card count and the overdue chip, the accessible name staying the name', async () => {
    const columns = laneColumns();
    columns.submitted.rows[0] = row(1, 'submitted', { owner: userOwner(QA_LEAD_OWNER, 1), state: 'overdue' });
    serveColumns(columns);
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?lanes=owner' });
    await until(() => lanes().length === 4, 'owner lanes');
    const find = (name) => lanes().find((lane) => laneName(lane) === name);
    const heading = (lane) => text(lane.querySelector('h3'));

    // Test QA Lead holds EV-1001 (overdue) and EV-1004 (on track).
    const lead = find(ROLE_NAMES.qa_lead);
    expect(lead, 'the lane keeps its name as its accessible name').toBeTruthy();
    expect(heading(lead)).toBe(`${ROLE_NAMES.qa_lead} 2 1 overdue`);
    // No overdue card: the count and no chip.
    expect(heading(find('QA Lead pool'))).toBe('QA Lead pool 1');
    expect(heading(find('QA Lead pool'))).not.toMatch(/overdue/);

    await go('#/pipeline?lanes=program');
    await until(() => lanes().length === 2, 'program lanes');
    const haven = lanes().find((lane) => /haven/i.test(laneName(lane)));
    expect(heading(haven)).toMatch(/ 3 1 overdue$/);
  });

  // @spec IAM-DIR-006, IAM-DIR-005
  it('marks an inactive owner "(inactive)" on the owner swimlane and the card owner line', async () => {
    // The directory says inactive before any scan has set a missing-owner reason.
    serveColumns({ ...api.columns, submitted: { rows: [row(6, 'submitted', { owner: userOwner(FORMER_QAS, 6) })] } });
    await openBoard({ role: 'qa_lead', hash: '#/pipeline?lanes=owner' });
    await until(() => lanes().length === 1, 'one owner lane');
    expect(laneName(lanes()[0])).toContain(`${FORMER_QAS.name} (inactive)`);
    expect(text(cardFor('EV-1006'))).toContain(`Owner: ${FORMER_QAS.name} (inactive)`);
  });

  // @spec UI-WORK-BOARD-028
  it('shows and reads only the status columns the URL names, in board order', async () => {
    serveColumns(laneColumns());
    const hash = '#/pipeline?status=coaching_delivered,assigned_ops';
    await openBoard({ role: 'ops_lead', hash, loaded: ['assigned_ops', 'coaching_delivered'] });
    await settle();
    expect(columns().map((el) => el.getAttribute('data-status'))).toEqual(['assigned_ops', 'coaching_delivered']);
    for (const status of ['draft', 'submitted', 'returned', 'closed']) expect(columnQueries(status), status).toHaveLength(0);
    expect(columnQueries('assigned_ops').length).toBeGreaterThan(0);
    expect(columnQueries('coaching_delivered').length).toBeGreaterThan(0);
  });

  // @spec UI-WORK-LANE-005
  it('provides the Operational Lead\'s "Team board" preset #/pipeline?status=assigned_ops,coaching_delivered&lanes=owner', async () => {
    serveColumns(laneColumns());
    await openBoard({ role: 'ops_lead' });
    const preset =
      [...document.querySelectorAll('a, button')].find((el) => text(el) === 'Team board' || el.getAttribute('aria-label') === 'Team board') ?? null;
    expect(preset).not.toBeNull();
    await act(async () => {
      fireEvent.click(preset);
    });
    await settle();
    expect(hashPath()).toBe('#/pipeline');
    expect((hashQuery().get('status') ?? '').split(',').sort()).toEqual(['assigned_ops', 'coaching_delivered']);
    expect(hashQuery().get('lanes')).toBe('owner');
    await until(() => lanes().length > 0, 'owner lanes on the Team board');
  });
});

// ---------------------------------------------------------------------------
// Small screens

describe('small screens', SLOW, () => {
  function pressed(control) {
    return ['aria-pressed', 'aria-selected', 'aria-checked', 'data-state'].some((attr) => ['true', 'active', 'on', 'checked'].includes(control.getAttribute(attr)));
  }

  // @spec UI-WORK-BOARD-020
  it('opens the pipeline in table view below 768 px and keeps the board available', async () => {
    setViewportWidth(700);
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted')] } });
    await openApp({ role: 'qa_lead' });
    await until(() => viewControl('Table') && viewControl('Board'), 'the view switch');
    expect(columns()).toHaveLength(0);
    expect(pressed(viewControl('Table'))).toBe(true);
    await until(() => text(main()).includes('EV-1001'), 'the table rows');

    await act(async () => {
      fireEvent.click(viewControl('Board'));
    });
    await until(() => columns().length > 0, 'the board after switching');
    expect(text(cardFor('EV-1001'))).toContain('EV-1001');
  });

  // @spec UI-WORK-BOARD-020
  it('opens the board by default at 768 px and wider', async () => {
    setViewportWidth(1024);
    serveColumns({ ...api.columns, submitted: { rows: [row(1, 'submitted')] } });
    await openBoard({ role: 'qa_lead' });
    expect(columns().length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Per-column load states

describe('column load states', SLOW, () => {
  // @spec UI-WORK-STATE-011
  it('shows skeleton cards in a column during its first load only', async () => {
    const held = deferred();
    serveColumns({ ...api.columns, submitted: () => held, returned: { rows: [row(2, 'returned')] } });
    await openBoard({ role: 'ops_lead', loaded: ['returned'] });
    await until(() => column('submitted').querySelector('[data-slot="skeleton"]'), 'the skeleton cards');
    expect(cards('submitted')).toHaveLength(0);
    expect(column('returned').querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(cardIds('returned')).toEqual(['EV-1002']);

    await act(async () => {
      held.release(reply(200, listBody([row(1, 'submitted')])));
    });
    await until(() => cards('submitted').length === 1, 'the loaded cards');
    expect(column('submitted').querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  // @spec UI-WORK-STATE-013, UI-WORK-BOARD-010
  it('isolates a failed column: an error with Retry in that column only, the others render', async () => {
    let failing = true;
    serveColumns({
      ...api.columns,
      submitted: { rows: [row(1, 'submitted')] },
      returned: () => (failing ? replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.') : reply(200, listBody([row(2, 'returned')]))),
      assigned_ops: { rows: [row(3, 'assigned_ops')] },
      coaching_delivered: { rows: [row(4, 'coaching_delivered')] },
    });
    const fake = await openBoard({ role: 'ops_lead' });
    const retry = await until(() => within(column('returned')).queryByRole('button', { name: /Retry/ }), 'the Retry control');
    expect(column('returned').querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(cards('returned')).toHaveLength(0);
    for (const status of ['submitted', 'assigned_ops', 'coaching_delivered']) {
      expect(cards(status), status).toHaveLength(1);
      expect(within(column(status)).queryByRole('button', { name: /Retry/ }), status).toBeNull();
    }
    expect(within(main()).getAllByRole('button', { name: /Retry/ })).toHaveLength(1);

    const others = Object.fromEntries(['submitted', 'assigned_ops', 'coaching_delivered'].map((s) => [s, columnQueries(s, fake).length]));
    failing = false;
    await act(async () => {
      fireEvent.click(retry);
    });
    await until(() => cards('returned').length === 1, 'the retried column');
    for (const [status, count] of Object.entries(others)) expect(columnQueries(status, fake), status).toHaveLength(count);
  });

  // @spec UI-WORK-BOARD-027
  it('re-reads every shown column once, as a background load, on one evaluations change ref, with no skeleton', async () => {
    await openBoard({ role: 'ops_lead' });
    const shown = columns().map((el) => el.getAttribute('data-status'));
    expect(shown.length).toBeGreaterThan(1);
    const readsOf = (status) => api.fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === status);
    const before = Object.fromEntries(shown.map((status) => [status, readsOf(status).length]));

    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1001', version: 4, op: 'updated' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });
    await until(() => shown.every((status) => readsOf(status).length > before[status]), 'every shown column read again');
    await settle();
    for (const status of shown) {
      const reads = readsOf(status);
      expect(reads.length, status).toBe(before[status] + 1);
      expect(reads.at(-1).headers['x-groundline-background'], status).toBe('1');
      expect(column(status).querySelector('[data-slot="skeleton"]'), status).toBeNull();
    }
  });

  // @spec UI-WORK-STATE-014, UI-WORK-BOARD-027
  it("keeps a column's cards after a failed background refresh and dates a stale note from its last load", async () => {
    let calls = 0;
    serveColumns({
      ...api.columns,
      submitted: () => {
        calls += 1;
        return calls === 1 ? reply(200, listBody([row(1, 'submitted')])) : replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.');
      },
      returned: { rows: [row(2, 'returned')] },
    });
    await openBoard({ role: 'ops_lead' });
    expect(text(header('submitted'))).not.toMatch(/Not up to date/);

    // Ten minutes later a change arrives and the refetch fails.
    vi.setSystemTime(new Date(at(10 * MINUTE)));
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1001', version: 4, op: 'updated' }]);
    await act(async () => {
      stream.emit('change', payload, { id });
    });
    await until(() => calls >= 2 && /Not up to date since/.test(text(header('submitted'))), 'the stale note');

    expect(cardIds('submitted')).toEqual(['EV-1001']);
    expect(text(header('submitted'))).toMatch(/Not up to date since .*12:00\s?PM/);
    expect(text(header('submitted'))).not.toMatch(/12:10/);
    expect(column('submitted').querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(text(header('returned'))).not.toMatch(/Not up to date/);
  });
});

describe('the board overflow cue', () => {
  /** Lays out the board's scroll region as jsdom cannot, then scrolls it. */
  function layOut(region, { scrollWidth, clientWidth, scrollLeft }) {
    for (const [name, value] of Object.entries({ scrollWidth, clientWidth, scrollLeft })) {
      Object.defineProperty(region, name, { configurable: true, get: () => value });
    }
    act(() => {
      fireEvent.scroll(region);
    });
  }

  // @spec UI-WORK-BOARD-029
  it('fades the edges columns run past over 48 px, and draws no fade on an edge that is reached or on a board that fits', async () => {
    await openBoard({ role: 'program_director' });
    const region = main().querySelector('[data-slot="pipeline-board"]');
    const masked = () => (region.className.match(/mask-image[^\s]*/g) ?? []).join(' ');

    layOut(region, { scrollWidth: 1600, clientWidth: 1000, scrollLeft: 0 });
    expect(region.getAttribute('data-fade')).toBe('right');
    expect(masked()).toContain('48px');

    layOut(region, { scrollWidth: 1600, clientWidth: 1000, scrollLeft: 300 });
    expect(region.getAttribute('data-fade')).toBe('both');
    expect(masked()).toContain('48px');

    layOut(region, { scrollWidth: 1600, clientWidth: 1000, scrollLeft: 600 });
    expect(region.getAttribute('data-fade')).toBe('left');

    layOut(region, { scrollWidth: 1000, clientWidth: 1000, scrollLeft: 0 });
    expect(region.hasAttribute('data-fade')).toBe(false);
    expect(masked()).toBe('');
  });
});

// Showcase WCAG review A1 (SC 2.4.7) and A9 (SC 2.5.8): the focus ring composes with no shadow
// token of `none`, and the ID link is at least 24 px tall. jsdom paints nothing, so the classes are read.
describe('card focus ring and ID link size', SLOW, () => {
  const classesOf = (el) => (el.getAttribute('class') ?? '').split(/\s+/);

  // @spec UI-WORK-CARD-012
  it('sets no shadow utility on a card at rest beside its focus ring', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(34, 'submitted')] } });
    await openBoard();
    await until(() => document.querySelector('[data-evaluation-id="EV-1034"]'), 'the card');
    const card = cardFor('EV-1034');
    expect(card).not.toBeNull();
    const classes = classesOf(card);
    expect(classes).toContain('focus-visible:ring-2');
    expect(classes.filter((c) => /^shadow-/.test(c))).toEqual([]);
  });

  // @spec UI-WORK-CARD-013
  it('gives the card ID link a minimum height of 24 px', async () => {
    serveColumns({ ...api.columns, submitted: { rows: [row(34, 'submitted')] } });
    await openBoard();
    await until(() => document.querySelector('[data-evaluation-id="EV-1034"]'), 'the card');
    const card = cardFor('EV-1034');
    const link = card.parentElement.querySelector(':scope > a');
    expect(link).not.toBeNull();
    expect(classesOf(link)).toContain('min-h-6');
  });
});
