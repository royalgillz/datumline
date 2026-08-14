// Keyboard and pointer paths of the pipeline board, src/work/PipelineBoard.jsx
// (sub-slice 3d, area D2): each column a labelled list, Tab to the active card
// of the next column, Up and Down within a column, Left and Right to the
// nearest card of the adjacent column, Enter and a click to open the side
// panel (mirrored in the URL as peek={id}), Shift+Enter and the ID link to
// open the full evaluation page.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it
// unchanged to tests/unit/work/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel `peek={id}`, Keyboard) and its specs
// UI-WORK-KEY-001 to 006, UI-WORK-CARD-003 and 004. Decision G5
// (docs/research/slice3/decisions-3.md) leaves cards without an actions
// button in slice 3, so UI-WORK-KEY-002 is tested here for cards without one
// (Tab goes to the next column); its actions-button half waits for the first
// hosted dialog with UI-WORK-KEY-007 and 008.
//
// DOM contract (shared with PipelineBoard.test.jsx): each column is
// [data-slot="board-column"][data-status="<key>"]; its cards sit in a
// role="list" element named by the column label, one card per listitem, each
// card an element with role="button" and data-slot="board-card", with the ID
// an `a` to #/evaluations/{id} beside it in the same listitem (a link inside a
// button is nested interactive content, UI-DS-A11Y-027). Columns use a roving tabindex: one card per
// column is the active card (tabIndex 0, the first card until another card of
// that column takes focus) and the others are tabIndex -1. "Nearest card" in
// the adjacent column is the card at the same position, or that column's
// last card when it is shorter, which is also what the layout shows (cards
// stack from the top of every column).
//
// Time: fake timers at START_ISO (boot-fake-api.js). Vitest project 'ui'
// (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '@/domain/capabilities.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { bootstrapWith, createFakeApi, reply, SESSION_INFO, START_ISO, STORE_EPOCH, useBootClock, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { CALENDAR_SNAPSHOT } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const LIST_PATH = '/api/evaluations';
const HOUR = 3_600_000;
const SLOW = { timeout: 30000 };
const OPS_LEAD_ID = userId(30);
const QA_LEAD_ID = userId(31);

const LABELS = Object.freeze({
  submitted: 'QA Lead Review',
  returned: 'Rework',
  assigned_ops: 'With Operations',
  coaching_delivered: 'Coaching to verify',
  closed: 'Closed (last 7 days)',
});

// Card IDs per column; every attempt is on track with deadlines one hour
// apart in this order, so the board keeps the order given.
const BOARD = Object.freeze({
  submitted: ['EV-1101', 'EV-1102', 'EV-1103'],
  returned: ['EV-1201', 'EV-1202'],
  assigned_ops: ['EV-1301', 'EV-1302', 'EV-1303'],
  coaching_delivered: ['EV-1401'],
});
const OPEN = Object.keys(BOARD);

const AUTH_ME = Object.freeze({
  data: {
    user: {
      id: OPS_LEAD_ID,
      name: 'Test Operations Lead',
      email: 'ops_lead@test.local',
      role: 'ops_lead',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('ops_lead')],
    },
    session: { ...SESSION_INFO },
  },
});

function at(ms) {
  return new Date(Date.parse(START_ISO) + ms).toISOString();
}

function summary(id, status, position) {
  const deadline = (4 + position) * HOUR;
  return {
    id,
    version: 2,
    status,
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000001',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(32),
    assignedQasUserId: userId(32),
    assignedOpsUserId: null,
    score: 96,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: '•••• 4821',
    encounterTypeId: 'ENC-01JA4M3Z8K0000000000000001',
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    updatedAtIso: at(-HOUR),
    allowedActions: [],
    activeAttempt: {
      attemptId: `ATT-${id.replace('EV-', '01JA4M3Z8K000000000000')}`,
      stageType: 'qa_lead_review',
      liveState: 'on_track',
      startedAtIso: at(-HOUR),
      deadlineIso: at(deadline),
      dueSoonAtIso: at(deadline - 2 * HOUR),
      followUpAtIso: at(deadline + 24 * HOUR),
      allowanceBusinessHours: 18,
      calendarSnapshot: CALENDAR_SNAPSHOT,
      currentOwner: { ownershipEntryId: 'OWN-01JA4M3Z8K0000000000000001', ownerKind: 'user', ownerUserId: QA_LEAD_ID, ownerRole: 'qa_lead', ownerNameSnapshot: 'Test QA Lead' },
      missingOwnerReason: null,
    },
  };
}

function listResponder(request) {
  const status = new URLSearchParams(request.query).get('status');
  const rows = (BOARD[status] ?? []).map((id, i) => summary(id, status, i));
  return reply(200, { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } });
}

let live;
let user;

async function until(check, what, rounds = 80) {
  for (let i = 0; i < rounds; i += 1) {
    try {
      const value = check();
      if (value) return value;
    } catch {
      // not there yet
    }
    await settle(5);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function main() {
  return document.getElementById('main-content');
}

function column(status) {
  return main().querySelector(`[data-slot="board-column"][data-status="${status}"]`);
}

function cardsOf(status) {
  return [...column(status).querySelectorAll('[data-slot="board-card"]')];
}

function card(id) {
  const found = [...main().querySelectorAll('[data-slot="board-card"]')].find((el) => (el.textContent ?? '').includes(id));
  if (!found) throw new Error(`No card for ${id}`);
  return found;
}

function focusedId() {
  const active = document.activeElement;
  const host = active?.closest?.('[data-slot="board-card"]');
  if (!host || host !== active) return null;
  return /EV-\d+/.exec(active.textContent ?? '')?.[0] ?? null;
}

async function focusCard(id) {
  await act(async () => {
    card(id).focus();
  });
  expect(focusedId()).toBe(id);
}

function hashQuery() {
  const hash = window.location.hash;
  const i = hash.indexOf('?');
  return new URLSearchParams(i === -1 ? '' : hash.slice(i + 1));
}

async function openBoard() {
  const fake = scriptSignedInFlow(createFakeApi(), {
    authMe: AUTH_ME,
    bootstrap: reply(
      200,
      bootstrapWith((copy) => {
        copy.data.user = { ...AUTH_ME.data.user, capabilities: [...AUTH_ME.data.user.capabilities], programCodes: ['HAVEN'] };
        copy.data.users = [
          { id: OPS_LEAD_ID, name: 'Test Operations Lead', role: 'ops_lead', status: 'active', programCodes: ['HAVEN'] },
          { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] },
          { id: userId(32), name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] },
        ];
      }),
    ),
  });
  fake.on('POST', '/api/work-items/queries/myWork', reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: OPS_LEAD_ID, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/pipeline' });
  await until(() => live.sources.live().length === 1, 'the live stream');
  await act(async () => {
    const stream = live.sources.live()[0];
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(START_ISO));
  });
  await until(() => OPEN.every((status) => column(status) && cardsOf(status).length === BOARD[status].length), 'the board');
  return fake;
}

beforeEach(async () => {
  resetBrowserState();
  setViewportWidth(1280);
  // Testing Library's async wrapper waits on setTimeout(0) after every user-event
  // call and advances it only through a `jest` global; under Vitest fake timers
  // that timeout never fires, so the wrapper is given vi's clock (removed by
  // vi.unstubAllGlobals in resetAppGlobals).
  useBootClock();
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await openBoard();
}, 30000);

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  vi.useRealTimers();
  resetBrowserState();
});

describe('board structure', SLOW, () => {
  // @spec UI-WORK-KEY-001
  it('renders each column as a list labelled with the column name, one card per list item', () => {
    for (const status of OPEN) {
      const list = within(column(status)).getByRole('list', { name: LABELS[status] });
      const items = within(list).getAllByRole('listitem');
      expect(items, status).toHaveLength(BOARD[status].length);
      items.forEach((item, i) => expect(item.querySelector('[data-slot="board-card"]')?.textContent ?? '', status).toContain(BOARD[status][i]));
    }
  });

  // @spec UI-WORK-CARD-003
  it('makes each card one button that opens the side panel for its evaluation', async () => {
    const target = card('EV-1202');
    expect(target.getAttribute('role') === 'button' || target.tagName === 'BUTTON').toBe(true);
    // No other button inside the card in slice 3 (no actions button, decision G5).
    expect(within(target).queryAllByRole('button')).toEqual([]);
    await user.click(target);
    await settle();
    expect(window.location.hash.split('?')[0]).toBe('#/pipeline');
    expect(hashQuery().get('peek')).toBe('EV-1202');
  });

  // @spec UI-WORK-CARD-004
  it('renders the ID as a link to the full evaluation page that is not a separate Tab stop', async () => {
    const link = within(card('EV-1102').closest('li')).getByRole('link', { name: /EV-1102/ });
    expect(link.getAttribute('href')).toBe('#/evaluations/EV-1102');
    expect(link.tabIndex).toBe(-1);
    // Outside the card button (no link nested in a button), in the same list item.
    expect(card('EV-1102').contains(link)).toBe(false);
    expect(link.closest('[role="button"]')).toBeNull();
    expect(link.closest('li')).toBe(card('EV-1102').closest('li'));

    // Tab from the card skips its link.
    await focusCard('EV-1101');
    await user.tab();
    expect(document.activeElement).not.toBe(within(card('EV-1101').closest('li')).getByRole('link', { name: /EV-1101/ }));
    expect(focusedId()).toBe('EV-1201');
  });
});

describe('roving focus', SLOW, () => {
  // @spec UI-WORK-KEY-002
  it('moves Tab from a card without an actions button to the active card of the next column', async () => {
    await focusCard('EV-1101');
    await user.tab();
    expect(focusedId()).toBe('EV-1201');
    await user.tab();
    expect(focusedId()).toBe('EV-1301');

    // The active card of a column is the one last focused there.
    await user.keyboard('{ArrowDown}');
    expect(focusedId()).toBe('EV-1302');
    await focusCard('EV-1202');
    await user.tab();
    expect(focusedId()).toBe('EV-1302');
  });

  // @spec UI-WORK-KEY-002
  it('keeps one Tab stop per column', () => {
    for (const status of OPEN) {
      const stops = cardsOf(status).filter((el) => el.tabIndex === 0);
      expect(stops, status).toHaveLength(1);
    }
  });

  // @spec UI-WORK-KEY-003
  it('moves Up and Down to the previous and next card in the column', async () => {
    await focusCard('EV-1101');
    await user.keyboard('{ArrowDown}');
    expect(focusedId()).toBe('EV-1102');
    await user.keyboard('{ArrowDown}');
    expect(focusedId()).toBe('EV-1103');
    await user.keyboard('{ArrowUp}');
    expect(focusedId()).toBe('EV-1102');
    await user.keyboard('{ArrowUp}');
    expect(focusedId()).toBe('EV-1101');
  });

  // @spec UI-WORK-KEY-004
  it('moves Left and Right to the nearest card in the adjacent column', async () => {
    await focusCard('EV-1102');
    await user.keyboard('{ArrowRight}');
    expect(focusedId()).toBe('EV-1202');
    await user.keyboard('{ArrowRight}');
    expect(focusedId()).toBe('EV-1302');
    await user.keyboard('{ArrowDown}');
    expect(focusedId()).toBe('EV-1303');
    // Rework holds two cards: the nearest to the third is its last.
    await user.keyboard('{ArrowLeft}');
    expect(focusedId()).toBe('EV-1202');
    await user.keyboard('{ArrowLeft}');
    expect(focusedId()).toBe('EV-1102');
    await focusCard('EV-1303');
    await user.keyboard('{ArrowRight}');
    expect(focusedId()).toBe('EV-1401');
  });
});

describe('opening a card from the keyboard', SLOW, () => {
  // @spec UI-WORK-KEY-005
  it('opens the side panel for the focused card on Enter', async () => {
    await focusCard('EV-1302');
    await user.keyboard('{Enter}');
    await settle();
    expect(window.location.hash.split('?')[0]).toBe('#/pipeline');
    expect(hashQuery().get('peek')).toBe('EV-1302');
  });

  // @spec UI-WORK-KEY-006, UI-WORK-CARD-004
  it('opens the full evaluation page on Shift+Enter', async () => {
    await focusCard('EV-1401');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await settle();
    expect(window.location.hash.split('?')[0]).toBe('#/evaluations/EV-1401');
    expect(hashQuery().get('peek')).toBeNull();
  });

  // @spec UI-WORK-KEY-006
  it('does not open the full record on a plain Enter', async () => {
    await focusCard('EV-1201');
    await act(async () => {
      fireEvent.keyDown(card('EV-1201'), { key: 'Enter' });
    });
    await settle();
    expect(window.location.hash.startsWith('#/evaluations/')).toBe(false);
  });
});
