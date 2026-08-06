// Boundary and tick tests for the evaluation page's `now` (build slice 5,
// sub-slice 5b, area A3; the UI-PAGE-HEADER-022 gap of
// docs/research/slice3/3d-coherence.md): src/work/useServerNow.js re-renders
// at the next `deadlineIso` and `followUpAtIso` still ahead, between two
// 60-second ticks; the evaluation page passes both boundaries, so its header
// SlaChip turns overdue at the deadline and shows the follow-up clause at
// the follow-up instant without a refetch; and the stage stepper's allowance
// meter moves on the 60-second tick. The Due Soon boundary, the 60-second
// tick of the header chip and the server offset are in
// tests/unit/evaluation/EvaluationPage.test.jsx.
//
// Staged under tests/_pending/unit/work/; the 5b pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place. Plain .js: React elements are built with createElement.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header:
// the page `now` as browser time plus `liveStatus.serverOffsetMs`,
// recomputed every 60 seconds and at the open attempt's next `dueSoonAtIso`,
// `deadlineIso` or `followUpAtIso` still ahead; Stage Stepper: the allowance
// meter on the current step), the work-queues design (Module Map:
// `useServerNow(boundaryIsos) -> nowIso`), the SLA design (live states from
// the stored instants: overdue after `deadlineIso`, overdue_follow_up from
// `followUpAtIso`) and the design-system design (SlaChip: the meter fill is
// `allowanceUsage(attempt, now).usedFraction`, capped at 1).
//
// Module contract: useServerNow(boundaryIsos = []) returns the
// server-adjusted ISO instant; a boundary reached exactly re-renders 1 ms
// later, because a deadline still reads due_soon at its own instant.
// The meter fill is `[data-slot="sla-meter-fill"]` with its width as a
// percentage of four decimals, inside the stage stepper.
//
// Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT, inside the HAVEN
// business day). Vitest project 'ui' (jsdom). Test data only: every name and
// ID is fictional.

import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { allowanceUsage } from '../../../src/domain/sla.js';
import { useServerNow } from '../../../src/work/useServerNow.js';
import { advance, BOOTSTRAP, START_ISO } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closeEvaluationPage,
  openEvaluationPage,
  pageHeader,
  PEOPLE,
  squash,
  stageStepper,
  storedAttempt,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

// The first App test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// The hook

function fakeBoot() {
  const snapshot = Object.freeze({
    state: 'ready',
    user: PEOPLE.qa_lead,
    bootstrap: BOOTSTRAP.data,
    liveStatus: Object.freeze({ state: 'live', lastConfirmedAtIso: START_ISO, storeRev: 42, stale: false, isLeader: true, serverOffsetMs: 0 }),
  });
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, onLiveEvent: () => () => {}, intents: null, notifications: null };
}

function Probe({ boundaries }) {
  return createElement('output', { 'data-testid': 'now' }, useServerNow(boundaries));
}

function renderProbe(boundaries) {
  render(
    createElement(
      SessionProvider,
      { user: PEOPLE.qa_lead, capabilities: capabilitiesFor('qa_lead'), boot: fakeBoot(), state: 'ready' },
      createElement(Probe, { boundaries }),
    ),
  );
  return () => Date.parse(screen.getByTestId('now').textContent);
}

function tick(ms) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('useServerNow boundaries', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // @spec UI-PAGE-HEADER-022
  it('re-renders just after a deadlineIso that falls between two 60-second ticks', () => {
    const deadline = T0 + 90 * SECOND;
    const now = renderProbe([iso(T0 - HOUR), iso(deadline), iso(deadline + 24 * HOUR)]);
    expect(now()).toBe(T0);

    tick(60 * SECOND);
    expect(now(), 'the first tick').toBe(T0 + 60 * SECOND);
    tick(30 * SECOND + 1);
    expect(now(), 'past the deadline before the next tick at 120 s').toBeGreaterThan(deadline);
  });

  // @spec UI-PAGE-HEADER-022
  it('re-renders just after a followUpAtIso that falls between two 60-second ticks, the deadline already passed', () => {
    const followUp = T0 + 90 * SECOND;
    const now = renderProbe([iso(T0 - 2 * HOUR), iso(T0 - HOUR), iso(followUp)]);

    tick(60 * SECOND);
    expect(now(), 'the first tick').toBe(T0 + 60 * SECOND);
    tick(30 * SECOND + 1);
    expect(now(), 'past the follow-up instant before the next tick at 120 s').toBeGreaterThan(followUp);
  });
});

// ---------------------------------------------------------------------------
// The evaluation page

/** Submitted for review, read-only for the QA Lead, its pool QA Lead Review attempt at the given instants. */
function reviewRecord({ startedAtIso = '2026-10-08T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso }) {
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null, startedAtIso, dueSoonAtIso, deadlineIso, followUpAtIso });
  const base = submittedForReview();
  return submittedForReview({ slaAttempts: [base.slaAttempts[0], review], activeAttempt: activeAttemptOf(review), allowedActions: [] });
}

function headerChipText() {
  return squash(pageHeader()?.querySelector('[data-slot="sla-chip"]')?.textContent);
}

function stepperMeterWidth() {
  return stageStepper()?.querySelector('[data-slot="sla-meter-fill"]')?.style.width ?? null;
}

describe('the evaluation page now', () => {
  beforeEach(() => {
    resetBrowserState();
    setViewportWidth(1280);
  });

  afterEach(() => {
    closeEvaluationPage();
    cleanup();
  });

  // @spec UI-PAGE-HEADER-022
  it('turns the header SlaChip overdue at a deadlineIso between two 60-second ticks, without reading the record again', async () => {
    const deadline = T0 + 90 * SECOND;
    const record = reviewRecord({ dueSoonAtIso: iso(T0 - HOUR), deadlineIso: iso(deadline), followUpAtIso: iso(deadline + 24 * HOUR) });
    const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
    const reads = page.recordRequests().length;
    expect(headerChipText()).toMatch(/Duesoon/i);

    await advance(60 * SECOND);
    expect(headerChipText(), 'at the first tick').toMatch(/Duesoon/i);
    // 90.6 s: past the deadline, before the next tick at 120 s.
    await advance(30_600);
    expect(headerChipText(), 'at the deadline').toMatch(/Overdue/i);
    expect(page.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec UI-PAGE-HEADER-022
  it('adds the follow-up clause to the header SlaChip at a followUpAtIso between two 60-second ticks, without reading the record again', async () => {
    const followUp = T0 + 90 * SECOND;
    const record = reviewRecord({ dueSoonAtIso: iso(T0 - 2 * HOUR), deadlineIso: iso(T0 - HOUR), followUpAtIso: iso(followUp) });
    const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
    const reads = page.recordRequests().length;
    expect(headerChipText()).toMatch(/Overdue/i);
    expect(headerChipText()).not.toMatch(/escalatedtoProgramDirector/i);

    await advance(60 * SECOND);
    expect(headerChipText(), 'at the first tick').not.toMatch(/escalatedtoProgramDirector/i);
    await advance(30_600);
    expect(headerChipText(), 'at the follow-up instant').toMatch(/escalatedtoProgramDirector/i);
    expect(page.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec UI-PAGE-HEADER-022
  it("moves the stage stepper's allowance meter on the 60-second tick, without reading the record again", async () => {
    // Started at 09:00 EDT today with a 9-hour allowance: a third used at 12:00 EDT, inside the business day.
    const record = reviewRecord({ dueSoonAtIso: iso(T0 + 2 * HOUR), deadlineIso: iso(T0 + 6 * HOUR), followUpAtIso: iso(T0 + 30 * HOUR) });
    const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
    const reads = page.recordRequests().length;
    const widthAt = (ms) => `${Number((Math.min(allowanceUsage(record.activeAttempt, iso(ms)).usedFraction, 1) * 100).toFixed(4))}%`;
    expect(widthAt(T0 + MINUTE), 'a minute of business time moves the fill').not.toBe(widthAt(T0));
    expect(stepperMeterWidth()).toBe(widthAt(T0));

    await advance(60 * SECOND);

    expect(stepperMeterWidth(), 'the meter after one tick').toBe(widthAt(T0 + MINUTE));
    expect(page.recordRequests().length, 'no refetch').toBe(reads);
  });
});
