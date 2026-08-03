// Component tests for the Next in My Work prompt, src/work/NextInMyWork.jsx
// (sub-slice 4a, area A10): the fresh myWork read and its cache replacement,
// the suggestion at server-adjusted now, the loading, suggested, empty and
// failure states with their copy, opening the item through the router, the
// live re-read, the N shortcut with its key hint and scope (the switch and
// isPageShortcutTarget), the polite announcement, and the pipeline side panel
// never hosting it.
//
// Staged under tests/_pending/unit/work/; the 4a pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Next in My Work:
// Source, Prompt, Shortcut, Hosts), the shell design (Keyboard Shortcuts:
// "Page-level shortcut target"; the router's navigate, which carries the
// unsaved-changes guard) and decisions G65 of
// docs/research/slice4/decisions-4.md.
//
// Harness. No host mounts the prompt before sub-slice 4c (the evaluation
// page's post-action notice slot), so the prompt is rendered on its own, the
// way a host mounts it after an action's 2xx: inside SessionProvider (user,
// capabilities and `boot`, as the booted app provides them) and a router.
// The boot is a small stand-in with the members screens read: `cache` (the
// real createCache over a fake `api` whose POST /api/work-items/queries/myWork
// answers from `server`), `getSnapshot()` with `liveStatus.serverOffsetMs`,
// `subscribe`, and `onLiveEvent(listener)`. The router is the
// PreviewRouterProvider without an enclosing router: its navigate keeps the
// route in memory and never touches the browser hash, so a route change seen
// by the probe below and an unchanged window.location.hash together show the
// prompt navigated through the router's navigate (the path the
// unsaved-changes guard sits on), not through the browser hash.
//
// DOM contract the tests rely on: the "Open {title}" control and "Start a new
// evaluation" carry the Button look (data-slot="button"; Open is
// data-variant="primary"), either as a button or as a router link; the key
// hint is a <kbd> reading "N" outside the Open control's accessible name; the
// SlaChip root is data-slot="sla-chip" with its meter data-slot="sla-meter";
// polite regions are [aria-live="polite"] or role="status".
//
// Times: fake timers at START_ISO, Thursday 2026-10-08 12:00 EDT. Vitest
// project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { ApiError } from '../../../src/data/api.js';
import { createCache } from '../../../src/data/cache.js';
import { SHORTCUTS_KEY } from '../../../src/shell/preferences.js';
import { PreviewRouterProvider, useRouter } from '../../../src/shell/router.jsx';
import { routeFor } from '../../../src/shell/routes.js';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { NextInMyWork } from '../../../src/work/NextInMyWork.jsx';
import { repoRoot, stripComments } from '../coverage/source-scan.js';
import { flush, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { changeEvent } from '../../helpers/ui/fake-event-source.js';
import {
  authMeFor,
  MINUTE,
  MY_WORK_PATH,
  myWorkBody,
  openAttempt,
  politeText,
  START_ISO,
  textOf,
  ulidId,
  workItem,
} from '../../helpers/ui/work-item-fixtures.js';

const HOST_ID = 'EV-1034';
const HOST_HASH = `#/evaluations/${HOST_ID}`;
const DEBOUNCE_MS = 500;
const LOADING_TEXT = 'Finding your next item';
const EMPTY_TEXT = 'Nothing else needs you right now.';
const FAILED_TEXT = 'Your next item could not be loaded.';

// ---------------------------------------------------------------------------
// Fixtures

function sla(n, dueSoonAtIso, deadlineIso, followUpAtIso, extra = {}) {
  return openAttempt({ n, startedAtIso: '2026-10-08T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso, ...extra });
}

/** The record just acted on: overdue, so it would be first if it were not excluded. */
const HOST_ITEM = workItem('rework', {
  id: HOST_ID,
  sla: sla(1, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z', { startedAtIso: '2026-10-06T13:00:00.000Z', stageType: 'qas_rework' }),
});
/** Waiting, overdue: never suggested. */
const WAITING_ITEM = workItem('awaiting_qa_review', {
  id: 'EV-1039',
  sla: sla(2, '2026-10-06T13:00:00.000Z', '2026-10-06T14:00:00.000Z', '2026-10-07T14:00:00.000Z', { startedAtIso: '2026-10-05T13:00:00.000Z' }),
});
/** On track, deadline 17:00 EDT today: the suggestion once the two above are skipped. */
const REVIEW_ITEM = workItem('review', { id: 'EV-1043', sla: sla(3, '2026-10-08T19:00:00.000Z', '2026-10-08T21:00:00.000Z', '2026-10-09T21:00:00.000Z') });
/** No SLA. */
const DRAFT_ITEM = workItem('continue_draft', { id: 'EV-1046', createdAtIso: '2026-10-06T14:00:00.000Z' });
/** A recurrence case whose title is not its ID. */
const CASE_ITEM = workItem('act_on_case', { id: ulidId('RC', 1), title: 'Recurrence case 1', createdAtIso: '2026-10-05T14:00:00.000Z' });

// ---------------------------------------------------------------------------
// Fake API, boot and render

/** A myWork route answering from `server.items`; `server.queue` responders (functions returning a promise) go first. */
function createServer(items = []) {
  const server = { items, queue: [], requests: [] };
  server.api = {
    post: vi.fn((requestPath, body, options) => {
      server.requests.push({ path: requestPath, body, options });
      if (requestPath !== MY_WORK_PATH) return Promise.reject(new Error(`Unexpected POST ${requestPath}`));
      const next = server.queue.shift();
      if (next) return next();
      return Promise.resolve(myWorkBody(server.items));
    }),
    get: vi.fn((requestPath) => Promise.reject(new Error(`Unexpected GET ${requestPath}`))),
  };
  return server;
}

/** A responder held until the test releases it. */
function held() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { responder: () => promise, resolve, reject };
}

const serverError = () => Promise.reject(new ApiError({ code: 'INTERNAL', status: 500, message: 'Groundline hit an unexpected error. Try again.', requestId: 'req-test-next-0001' }));

function createTestBoot(api, { serverOffsetMs = 0 } = {}) {
  const liveListeners = new Set();
  const snapshot = Object.freeze({ state: 'ready', liveStatus: Object.freeze({ serverOffsetMs }) });
  return {
    cache: createCache({ api }),
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent(listener) {
      liveListeners.add(listener);
      return () => liveListeners.delete(listener);
    },
    emitLive(type, payload) {
      for (const listener of [...liveListeners]) listener(type, payload);
    },
  };
}

function RouteProbe() {
  const { location } = useRouter();
  return <span data-testid="route">{location.hash}</span>;
}

/** Let promise reactions and zero-delay timers run inside act. */
async function settle(rounds = 10) {
  await act(async () => {
    await flush(rounds);
  });
}

/** Move the fake clock inside act. */
async function advance(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  });
}

/**
 * Render the prompt as a host does after a 2xx on HOST_ID: signed in as
 * `role`, the router at HOST_HASH, `extra` rendered beside it.
 */
async function renderPrompt({ role = 'qas', server, serverOffsetMs = 0, excludeEntityId = HOST_ID, extra = null, boot } = {}) {
  const user = authMeFor(role).data.user;
  const theBoot = boot ?? createTestBoot(server.api, { serverOffsetMs });
  const view = render(
    <SessionProvider user={user} capabilities={user.capabilities} boot={theBoot} state="ready">
      <PreviewRouterProvider initialPath={HOST_HASH}>
        <TooltipProvider>
          <RouteProbe />
          {extra}
          <div data-testid="slot">
            <NextInMyWork excludeEntityId={excludeEntityId} />
          </div>
        </TooltipProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
  await settle();
  return { view, boot: theBoot };
}

const routeNow = () => screen.getByTestId('route').textContent;
const slot = () => screen.getByTestId('slot');
const slotText = () => textOf(slot());

/** The control named exactly `name`, as a button or a router link, or null. */
function control(name) {
  return screen.queryByRole('button', { name }) ?? screen.queryByRole('link', { name });
}

/** Clear storage and the hash, as a fresh tab has them. */
function resetBrowserState() {
  window.localStorage.clear();
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
}

function setShortcuts(on) {
  window.localStorage.setItem(SHORTCUTS_KEY, on ? 'on' : 'off');
}

beforeEach(() => {
  resetBrowserState();
  useBootClock();
});

afterEach(() => {
  vi.useRealTimers();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('NextInMyWork: the read', () => {
  // @spec UI-WORK-NEXT-001
  it('sends one fresh POST /api/work-items/queries/myWork on mount, even with a loaded My Work entry in the cache', async () => {
    const server = createServer([DRAFT_ITEM]);
    const boot = createTestBoot(server.api);
    await act(async () => {
      await boot.cache.fetchQuery('myWork');
    });
    expect(server.requests).toHaveLength(1);
    expect(boot.cache.queryStatus('myWork').state).toBe('loaded');

    const pending = held();
    server.queue.push(pending.responder);
    await renderPrompt({ server, boot });
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]).toMatchObject({ path: MY_WORK_PATH, body: {} });
    // The cached list did not answer: the prompt is still loading, and offers nothing from it.
    expect(slotText()).toContain(LOADING_TEXT);
    expect(slotText()).not.toContain('Next in My Work:');

    await act(async () => {
      pending.resolve(myWorkBody([REVIEW_ITEM]));
    });
    await settle();
    await advance(2 * MINUTE);
    expect(server.requests).toHaveLength(2);
  });

  // @spec UI-WORK-NEXT-002
  it('replaces the cached My Work entry with the response', async () => {
    const server = createServer([DRAFT_ITEM]);
    const boot = createTestBoot(server.api);
    await act(async () => {
      await boot.cache.fetchQuery('myWork');
    });
    server.items = [REVIEW_ITEM, WAITING_ITEM];
    await renderPrompt({ server, boot });
    const view = boot.cache.queryView('myWork');
    expect(view.data).toEqual({ items: [REVIEW_ITEM, WAITING_ITEM] });
    expect(view.status.state).toBe('loaded');
  });
});

describe('NextInMyWork: the suggestion', () => {
  // @spec UI-WORK-NEXT-003
  it('suggests the first My Work row, skipping waiting items and the record just acted on', async () => {
    const server = createServer([WAITING_ITEM, DRAFT_ITEM, HOST_ITEM, REVIEW_ITEM]);
    await renderPrompt({ server });
    expect(slotText()).toContain('Next in My Work: Review EV-1043');
    expect(slotText()).not.toContain(HOST_ID);
    expect(slotText()).not.toContain('EV-1039');
  });

  // @spec UI-WORK-NEXT-003
  it('judges the order at server-adjusted now (liveStatus.serverOffsetMs)', async () => {
    // A: on track at 12:00 EDT (deadline 13:00 EDT, Due Soon from 12:30); B: Due Soon (deadline 16:00 EDT).
    const a = workItem('review', { id: 'EV-1050', sla: sla(10, '2026-10-08T16:30:00.000Z', '2026-10-08T17:00:00.000Z', '2026-10-09T17:00:00.000Z') });
    const b = workItem('review', { id: 'EV-1051', sla: sla(11, '2026-10-08T15:00:00.000Z', '2026-10-08T20:00:00.000Z', '2026-10-09T20:00:00.000Z') });

    const first = await renderPrompt({ server: createServer([a, b]), serverOffsetMs: 0 });
    expect(slotText()).toContain('Next in My Work: Review EV-1051');
    first.view.unmount();

    // The server clock runs 45 minutes ahead: both are Due soon and A's deadline is earlier.
    await renderPrompt({ server: createServer([a, b]), serverOffsetMs: 45 * MINUTE });
    expect(slotText()).toContain('Next in My Work: Review EV-1050');
  });

  // @spec UI-WORK-NEXT-005
  it('shows "Finding your next item" and no skeleton while the read is in flight', async () => {
    const server = createServer([REVIEW_ITEM]);
    const pending = held();
    server.queue.push(pending.responder);
    await renderPrompt({ server });
    expect(slotText()).toContain(LOADING_TEXT);
    expect(slot().querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(control('Open EV-1043')).toBeNull();
    await act(async () => {
      pending.resolve(myWorkBody([REVIEW_ITEM]));
    });
    await settle();
    expect(slotText()).not.toContain(LOADING_TEXT);
  });

  // @spec UI-WORK-NEXT-006
  it('shows the verb label and title, the SlaChip meter, the primary "Open {title}" and "Go to My Work"', async () => {
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    expect(slotText()).toContain('Next in My Work: Review EV-1043');
    const chip = slot().querySelector('[data-slot="sla-chip"]');
    expect(chip).not.toBeNull();
    expect(chip.querySelector('[data-slot="sla-meter"]')).not.toBeNull();
    const open = control('Open EV-1043');
    expect(open).not.toBeNull();
    expect(open).toHaveAttribute('data-slot', 'button');
    expect(open).toHaveAttribute('data-variant', 'primary');
    const myWork = screen.getByRole('link', { name: 'Go to My Work' });
    expect(myWork).toHaveAttribute('href', '#/work');
  });

  // @spec UI-WORK-NEXT-006
  it('shows no SlaChip for an item without an sla, and names a record by its title', async () => {
    const first = await renderPrompt({ server: createServer([DRAFT_ITEM]) });
    expect(slotText()).toContain('Next in My Work: Continue draft EV-1046');
    expect(slot().querySelector('[data-slot="sla-chip"]')).toBeNull();
    expect(control('Open EV-1046')).not.toBeNull();
    first.view.unmount();

    await renderPrompt({ server: createServer([CASE_ITEM]) });
    expect(slotText()).toContain('Next in My Work: Act on case Recurrence case 1');
    expect(control('Open Recurrence case 1')).not.toBeNull();
  });
});

describe('NextInMyWork: opening and staying', () => {
  // @spec UI-WORK-NEXT-007
  it('"Open {title}" navigates to routeFor(item.entity) through the router, not the browser hash', async () => {
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    expect(routeNow()).toBe(HOST_HASH);
    await act(async () => {
      fireEvent.click(control('Open EV-1043'));
    });
    await settle();
    expect(routeNow()).toBe(routeFor(REVIEW_ITEM.entity));
    expect(routeNow()).toBe('#/evaluations/EV-1043?focus=decision');
    expect(window.location.hash).toBe('');
  });

  // @spec UI-WORK-NEXT-007
  it('"Go to My Work" opens #/work through the router', async () => {
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Go to My Work' }));
    });
    await settle();
    expect(routeNow()).toBe('#/work');
    expect(window.location.hash).toBe('');
  });

  // @spec UI-WORK-NEXT-008
  it.each([
    ['a suggested item', () => [REVIEW_ITEM], 'Next in My Work: Review EV-1043'],
    ['no item', () => [], EMPTY_TEXT],
    ['a failed read', 'fail', FAILED_TEXT],
  ])('never leaves the record on its own after %s', async (_name, items, text) => {
    const server = createServer(items === 'fail' ? [] : items());
    if (items === 'fail') server.queue.push(serverError);
    await renderPrompt({ server });
    expect(slotText()).toContain(text);
    await advance(5 * MINUTE);
    expect(routeNow()).toBe(HOST_HASH);
    expect(window.location.hash).toBe('');
  });
});

describe('NextInMyWork: no next item', () => {
  // @spec UI-WORK-NEXT-009
  it('offers "Start a new evaluation" (#/evaluations/new) and "Go to My Work" to a holder of evaluation.author', async () => {
    await renderPrompt({ role: 'qas', server: createServer([HOST_ITEM, WAITING_ITEM]) });
    expect(slotText()).toContain(EMPTY_TEXT);
    expect(slotText()).not.toContain('Next in My Work:');
    expect(screen.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
    const start = control('Start a new evaluation');
    expect(start).not.toBeNull();
    expect(start).toHaveAttribute('data-slot', 'button');
    await act(async () => {
      fireEvent.click(start);
    });
    await settle();
    expect(routeNow()).toBe('#/evaluations/new');
  });

  // @spec UI-WORK-NEXT-010
  it.each(['qa_lead', 'ops_personnel'])('offers only "Go to My Work" to %s, who does not hold evaluation.author', async (role) => {
    await renderPrompt({ role, server: createServer([]) });
    expect(slotText()).toContain(EMPTY_TEXT);
    expect(screen.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
    expect(control('Start a new evaluation')).toBeNull();
  });
});

describe('NextInMyWork: a failed read', () => {
  // @spec UI-WORK-NEXT-011
  it('shows the failure with Retry and "Go to My Work", and never suggests from the cached list', async () => {
    const server = createServer([REVIEW_ITEM]);
    const boot = createTestBoot(server.api);
    await act(async () => {
      await boot.cache.fetchQuery('myWork');
    });
    server.queue.push(serverError);
    await renderPrompt({ server, boot });
    expect(slotText()).toContain(FAILED_TEXT);
    expect(slotText()).not.toContain('Next in My Work:');
    expect(control('Open EV-1043')).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');

    const before = server.requests.length;
    server.items = [DRAFT_ITEM];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    await settle();
    expect(server.requests).toHaveLength(before + 1);
    expect(slotText()).toContain('Next in My Work: Continue draft EV-1046');
    expect(slotText()).not.toContain(FAILED_TEXT);
  });
});

describe('NextInMyWork: live re-read', () => {
  const refFor = (id) => changeEvent(43, [{ collection: 'evaluations', id, version: 2, op: 'updated' }]).payload;

  // @spec UI-WORK-NEXT-012
  it('reads again 500 ms after a change ref for the suggested record, and shows the new result', async () => {
    const server = createServer([REVIEW_ITEM, DRAFT_ITEM]);
    const { boot } = await renderPrompt({ server });
    expect(slotText()).toContain('Next in My Work: Review EV-1043');
    const before = server.requests.length;

    // Another QA Lead took the review: it leaves the next response.
    server.items = [DRAFT_ITEM];
    await act(async () => {
      boot.emitLive('change', refFor('EV-1043'));
    });
    await advance(DEBOUNCE_MS - 1);
    expect(server.requests).toHaveLength(before);
    await advance(1);
    await settle();
    expect(server.requests).toHaveLength(before + 1);
    expect(slotText()).toContain('Next in My Work: Continue draft EV-1046');
  });

  // @spec UI-WORK-NEXT-012
  it('sends one read for several refs to the suggested record inside the debounce', async () => {
    const server = createServer([REVIEW_ITEM]);
    const { boot } = await renderPrompt({ server });
    const before = server.requests.length;
    await act(async () => {
      boot.emitLive('change', refFor('EV-1043'));
    });
    await advance(200);
    await act(async () => {
      boot.emitLive('change', refFor('EV-1043'));
    });
    await advance(2 * DEBOUNCE_MS);
    expect(server.requests).toHaveLength(before + 1);
  });
});

describe('NextInMyWork: the N shortcut and its hint', () => {
  async function pressN(target) {
    await act(async () => {
      fireEvent.keyDown(target, { key: 'n', code: 'KeyN' });
    });
    await settle();
  }

  // @spec UI-WORK-NEXT-013, UI-NAV-KEY-002
  it('opens the suggested item through the router when N is pressed with focus outside fields and regions', async () => {
    setShortcuts(true);
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    document.body.focus();
    await pressN(document.body);
    expect(routeNow()).toBe(routeFor(REVIEW_ITEM.entity));
    expect(window.location.hash).toBe('');
  });

  // @spec UI-WORK-NEXT-013, UI-NAV-KEY-002, UI-DS-A11Y-009
  it.each([
    ['a text field', <textarea key="f" aria-label="Test notes" />, 'textbox'],
    ['the scoring form (a data-shortcut-region)', <div key="r" data-shortcut-region=""><button type="button">Rating 3</button></div>, 'Rating 3'],
    ['an evaluation action panel (a data-shortcut-region)', <section key="p" data-shortcut-region=""><button type="button">Close, not escalated</button></section>, 'Close, not escalated'],
    ['an open modal dialog', <div key="d" role="dialog" aria-modal="true" aria-label="Test dialog"><button type="button">Cancel</button></div>, 'Cancel'],
  ])('ignores N while focus is in %s', async (_name, extra, focusName) => {
    setShortcuts(true);
    await renderPrompt({ server: createServer([REVIEW_ITEM]), extra });
    const target = focusName === 'textbox' ? screen.getByRole('textbox', { name: 'Test notes' }) : screen.getByRole('button', { name: focusName });
    target.focus();
    expect(document.activeElement).toBe(target);
    await pressN(target);
    expect(routeNow()).toBe(HOST_HASH);
  });

  // @spec UI-WORK-NEXT-013, UI-NAV-KEY-002, UI-DS-A11Y-011
  it('ignores N while the keyboard-shortcuts switch is off', async () => {
    setShortcuts(false);
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    expect(control('Open EV-1043')).not.toBeNull();
    document.body.focus();
    await pressN(document.body);
    expect(routeNow()).toBe(HOST_HASH);
  });

  // @spec UI-WORK-NEXT-013
  it('does nothing on N while the prompt shows no suggested item (loading, empty, failed)', async () => {
    setShortcuts(true);
    const loading = createServer([REVIEW_ITEM]);
    loading.queue.push(held().responder);
    const first = await renderPrompt({ server: loading });
    await pressN(document.body);
    expect(routeNow()).toBe(HOST_HASH);
    first.view.unmount();

    const second = await renderPrompt({ server: createServer([]) });
    expect(slotText()).toContain(EMPTY_TEXT);
    await pressN(document.body);
    expect(routeNow()).toBe(HOST_HASH);
    second.view.unmount();

    const failing = createServer([]);
    failing.queue.push(serverError);
    await renderPrompt({ server: failing });
    expect(slotText()).toContain(FAILED_TEXT);
    await pressN(document.body);
    expect(routeNow()).toBe(HOST_HASH);
  });

  // @spec UI-WORK-NEXT-014
  it('shows the key N beside "Open {title}" while shortcuts are on, and no hint while they are off', async () => {
    setShortcuts(true);
    const first = await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    const open = control('Open EV-1043');
    const hint = [...slot().querySelectorAll('kbd')].find((kbd) => kbd.textContent.trim() === 'N');
    expect(hint).toBeDefined();
    expect(open.parentElement.contains(hint)).toBe(true);
    first.view.unmount();

    setShortcuts(false);
    await renderPrompt({ server: createServer([REVIEW_ITEM]) });
    expect(control('Open EV-1043')).not.toBeNull();
    expect([...slot().querySelectorAll('kbd')].some((kbd) => kbd.textContent.trim() === 'N')).toBe(false);
  });
});

describe('NextInMyWork: announcement', () => {
  /** Count the times the polite regions start to contain `text`, from now on. */
  function watchAnnouncements(text) {
    let inside = politeText().includes(text);
    let count = inside ? 1 : 0;
    const observer = new MutationObserver(() => {
      const now = politeText().includes(text);
      if (now && !inside) count += 1;
      inside = now;
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    return {
      count: () => count,
      stop: () => observer.disconnect(),
    };
  }

  /** Leaf elements outside every aria-hidden subtree whose text holds `text` (whitespace ignored). */
  function exposedCopies(text) {
    const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
    return [...document.body.querySelectorAll('*')].filter((el) => el.children.length === 0 && flat(el.textContent).includes(flat(text)) && !el.closest('[aria-hidden="true"]'));
  }

  // @spec UI-WORK-NEXT-015, UI-WORK-NEXT-017
  it.each([
    ['a suggested item', () => [REVIEW_ITEM], 'Next in My Work: Review EV-1043'],
    ['no item', () => [], EMPTY_TEXT],
    ['a failed read', 'fail', FAILED_TEXT],
  ])('announces %s once through a polite region, the visible copy hidden from assistive technology', async (_name, items, text) => {
    const watcher = watchAnnouncements(text);
    const server = createServer(items === 'fail' ? [] : items());
    if (items === 'fail') server.queue.push(serverError);
    await renderPrompt({ server });
    expect(politeText()).toContain(text);
    // Later renders (the server-now tick) do not announce it again.
    await advance(2 * MINUTE);
    watcher.stop();
    expect(watcher.count()).toBe(1);
    const copies = exposedCopies(text);
    expect(copies, 'the text is exposed once').toHaveLength(1);
    expect(copies[0].closest('[aria-live="polite"]'), 'inside the polite region').not.toBeNull();
  });
});

describe('NextInMyWork: never in the pipeline side panel', () => {
  // @spec UI-WORK-NEXT-016
  it('the pipeline side panel does not render NextInMyWork, directly or through any module it imports', () => {
    // The side panel hosts the decision panels and dialogs unchanged, never the prompt (Hosts).
    const prompt = path.join(repoRoot, 'src', 'work', 'NextInMyWork.jsx');
    const resolve = (from, spec) => {
      const base = spec.startsWith('@/') ? path.join(repoRoot, 'src', spec.slice(2)) : path.resolve(path.dirname(from), spec);
      return [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js')].find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    };
    const seen = new Set();
    const queue = [path.join(repoRoot, 'src', 'work', 'PipelineSidePanel.jsx')];
    while (queue.length > 0) {
      const file = queue.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      const source = stripComments(readFileSync(file, 'utf8'));
      expect(source, path.relative(repoRoot, file)).not.toMatch(/\bNextInMyWork\b/);
      for (const [, spec] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]((?:\.{1,2}\/|@\/)[^'"]+)['"]/g)) {
        const target = resolve(file, spec);
        if (target) queue.push(target);
      }
    }
    expect(seen.size, 'the walk follows the panel imports').toBeGreaterThan(10);
    expect(seen.has(prompt)).toBe(false);
  });
});
