// SlaChip (sub-slice 3b, area B10): the SLA live-state chip, its states, its
// deadline tooltip and its allowance meter variant.
//
// Staged under tests/_pending/unit/status/; the 3b pre-flight moves it
// unchanged to tests/unit/status/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Status
// Encodings: the SlaChip row and the "SlaChip states" table; Time and
// variants; Allowance meter; Data-visualization ramp: LIVE_STATE_FILLS),
// docs/intent/sla/sla-design.md (Live state, Allowance usage, the countdown
// rule `businessHoursBetween(now, deadlineIso, calendarSnapshot, now)`) and
// decision G14 in docs/research/slice3/decisions-3.md (SlaChip keeps "Met:
// 2h of 18h" with no suffix; the word "business" is in its tooltip).
//
// Component contract under test (plan notes for area B10):
//   SlaChip({ attempt, now, variant: "text" | "meter" }) and LIVE_STATE_FILLS
//   from src/ui/SlaChip.jsx. `attempt` is the shared open-attempt shape
//   (`attemptView` of src/domain/sla.js), or null when no attempt exists
//   ("SLA not started"). A closed attempt is that shape plus the stored
//   attempt's `closedAtIso`, `closureKind` and `outcome` (SLA Attempt Model).
//   `now` is an ISO instant passed by the caller.
//   Test hooks, following the data-slot convention of src/ui: the chip root
//   carries data-slot="sla-chip"; the meter bar data-slot="sla-meter", its
//   fill data-slot="sla-meter-fill" (inline width as a percentage of the
//   track, or a scaleX transform) and its Due Soon tick
//   data-slot="sla-meter-tick" (inline left as a percentage of the track).
//   Visually hidden text uses the `sr-only` utility. The deadline tooltip is
//   the Tooltip primitive (role "tooltip" on hover) or a title attribute.
//   Pixel geometry (3 px bar, 2 by 7 px tick, 96 px minimum width) needs real
//   layout and is checked in tests/e2e/gallery-sla-chip.spec.js.
//
// Timing (America/New_York, EDT, UTC-4; the anchor attempt of
// tests/helpers/server/sla-close-fixtures.js): a 9-hour qas_submission
// attempt started Monday 2026-10-05 10:00 under the 09:00 to 18:00 calendar;
// Due Soon Monday 14:30, deadline Tuesday 10:00, follow-up Wednesday 10:00.
// Every expected duration below was computed by hand and checked against the
// shared domain functions. Durations are written in hours and minutes, the
// form of the design's own examples ("Overdue: 29h over", "Met: 2h of 18h").
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { attemptView, allowanceUsage, MISSING_OWNER_REASONS } from '@/domain/sla.js';
import { SlaChip, LIVE_STATE_FILLS } from '@/ui/SlaChip.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { buildOpenAttempt, DIRECTORY } from '../../helpers/server/sla-close-fixtures.js';
import { norm } from '../helpers/formatting.js';
import { hasIcon, installResizeObserverStub } from '../helpers/primitives-part2.jsx';

// ---------------------------------------------------------------------------
// Fixtures

/** Server times against the anchor attempt (New York local time in comments). */
const NOW = Object.freeze({
  // Mon 11:40: 7h 20m business left (6h 20m Monday, 1h Tuesday); 1h 40m used.
  onTrack: '2026-10-05T15:40:00.000Z',
  // Mon 17:50: 1h 10m business left (10m Monday, 1h Tuesday), although the
  // deadline is 16h 10m of wall-clock time away; 7h 50m used.
  dueSoon: '2026-10-05T21:50:00.000Z',
  // Tue 14:00: 4h business past the deadline; 13h used of 9h.
  overdue: '2026-10-06T18:00:00.000Z',
  // Wed 12:00: 11h business past the deadline (8h Tuesday, 3h Wednesday).
  followUp: '2026-10-07T16:00:00.000Z',
  // Fri 11:00: any time after every closed fixture closed.
  later: '2026-10-09T15:00:00.000Z',
});

const DEADLINE_LOCAL = /Oct 6\b.*10:00\s?AM EDT/;

/** The shared open-attempt shape of a stored attempt, at `now`. */
function openView(now, overrides = {}) {
  return attemptView(buildOpenAttempt(overrides), now, DIRECTORY);
}

/** A closed attempt: the shared shape plus the stored closing fields. */
function closedAttempt(overrides) {
  const stored = buildOpenAttempt(overrides);
  return { ...attemptView({ ...stored, closedAtIso: null }, NOW.later, DIRECTORY), ...stored, attemptId: stored.id, liveState: 'closed' };
}

// Met: an 18-hour QA Lead review (Due Soon Tue 10:00, deadline Wed 10:00,
// follow-up Thu 10:00) completed Monday 12:00, 2 business hours in.
const MET = () =>
  closedAttempt({
    n: 11,
    stageType: 'qa_lead_review',
    allowanceBusinessHours: 18,
    dueSoonAtIso: '2026-10-06T14:00:00.000Z',
    deadlineIso: '2026-10-07T14:00:00.000Z',
    followUpAtIso: '2026-10-08T14:00:00.000Z',
    closedAtIso: '2026-10-05T16:00:00.000Z',
    closureKind: 'completed',
    outcome: 'compliant',
  });

// Missed: the anchor attempt completed Tuesday 14:00, 4 business hours late.
const MISSED = () =>
  closedAttempt({ n: 12, closedAtIso: '2026-10-06T18:00:00.000Z', closureKind: 'completed', outcome: 'noncompliant' });

// Withdrawn: the anchor attempt withdrawn Monday 12:00, before its deadline.
const WITHDRAWN = () =>
  closedAttempt({ n: 13, closedAtIso: '2026-10-05T16:00:00.000Z', closureKind: 'withdrawn', outcome: 'not_applicable' });

// ---------------------------------------------------------------------------
// Helpers

function renderChip(props) {
  return render(
    <TooltipProvider delayDuration={0}>
      <SlaChip {...props} />
    </TooltipProvider>,
  );
}

function chipOf(container) {
  const chip = container.querySelector('[data-slot="sla-chip"]');
  expect(chip, 'the SlaChip root (data-slot="sla-chip")').not.toBeNull();
  return chip;
}

function collapse(text) {
  return norm(text).replace(/\s+/g, ' ').trim();
}

/** The chip's visible text: everything except the meter and visually hidden text. */
function visibleText(chip) {
  const clone = chip.cloneNode(true);
  for (const el of clone.querySelectorAll('.sr-only, [data-slot="sla-meter"], [aria-hidden="true"]')) el.remove();
  return collapse(clone.textContent);
}

/** The visually hidden text inside the chip. */
function hiddenText(chip) {
  return collapse([...chip.querySelectorAll('.sr-only')].map((el) => el.textContent).join(' '));
}

/** The chip's own styling (tokens referenced), without the meter subtree. */
function chipStyle(chip) {
  const clone = chip.cloneNode(true);
  for (const el of clone.querySelectorAll('[data-slot="sla-meter"]')) el.remove();
  return clone.outerHTML;
}

const HUES = Object.freeze({
  neutral: /neutral-pill/,
  warning: /status-warning/,
  danger: /status-danger/,
  success: /status-success/,
});

function expectStyle(chip, style) {
  const html = chipStyle(chip);
  expect(html, `${style} tokens`).toMatch(HUES[style]);
  for (const [name, pattern] of Object.entries(HUES)) {
    if (name !== style) expect(html, `no ${name} tokens on a ${style} chip`).not.toMatch(pattern);
  }
}

function hasClockIcon(chip) {
  return Boolean(chip.querySelector('svg[class*="lucide-clock"], svg[class*="lucide-alarm-clock"], [data-icon="clock"]'));
}

function hasPersonMissingIcon(chip) {
  if (chip.querySelector('[data-icon="person-missing"]')) return true;
  return [...chip.querySelectorAll('svg')].some((svg) =>
    /\blucide-[\w-]*user[\w-]*-(x|minus|slash)\b/.test(svg.getAttribute('class') ?? ''),
  );
}

function meterOf(chip) {
  return chip.querySelector('[data-slot="sla-meter"]');
}

/** A percentage or scale value of an inline style, as a fraction of the track. */
function inlineFraction(el, property) {
  const style = el.getAttribute('style') ?? '';
  const percent = style.match(new RegExp(`${property}\\s*:\\s*(?:calc\\(\\s*)?(-?[\\d.]+)%`));
  if (percent) return Number(percent[1]) / 100;
  const scale = style.match(/scaleX\(\s*(-?[\d.]+)\s*\)/);
  if (property === 'width' && scale) return Number(scale[1]);
  throw new Error(`no inline ${property} fraction in style "${style}"`);
}

/** The token a LIVE_STATE_FILLS value names. */
function fillToken(value) {
  const match = String(value).match(/text-muted|status-warning-fg|status-danger-fg/);
  return match ? match[0] : null;
}

/** The deadline tooltip's text: a title attribute, or the tooltip shown on hover. */
async function tooltipText(chip) {
  const titled = chip.hasAttribute('title') ? chip : chip.querySelector('[title]');
  if (titled) return collapse(titled.getAttribute('title'));
  const user = userEvent.setup();
  await user.hover(chip);
  const tip = await screen.findByRole('tooltip');
  return collapse(tip.textContent);
}

beforeAll(() => {
  installResizeObserverStub();
});

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// States

describe('SlaChip states', () => {
  // @spec UI-DS-SLA-002, SLA-UI-001
  it('renders "SLA not started" in the neutral dashed style when there is no attempt', () => {
    for (const attempt of [null, undefined]) {
      const { container, unmount } = renderChip({ attempt, now: NOW.onTrack });
      const chip = chipOf(container);
      expect(visibleText(chip)).toBe('SLA not started');
      expectStyle(chip, 'neutral');
      expect(chipStyle(chip)).toMatch(/dashed/);
      unmount();
    }
  });

  // @spec UI-DS-SLA-001, UI-DS-SLA-003, SLA-UI-002, SLA-LIVE-006
  it('renders an on-track attempt as "On track: {remaining business time} left" in the neutral style', () => {
    const { container } = renderChip({ attempt: openView(NOW.onTrack), now: NOW.onTrack });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('On track: 7h 20m left');
    expectStyle(chip, 'neutral');
    expect(chipStyle(chip)).not.toMatch(/dashed/);
  });

  // @spec UI-DS-SLA-004, SLA-UI-002, SLA-LIVE-006
  it('renders a Due Soon attempt as "Due soon: {duration} left" counted in business hours, in the warning style', () => {
    const { container } = renderChip({ attempt: openView(NOW.dueSoon), now: NOW.dueSoon });
    const chip = chipOf(container);
    // 16h 10m of wall-clock time remain, but only 1h 10m of business time.
    expect(visibleText(chip)).toBe('Due soon: 1h 10m left');
    expectStyle(chip, 'warning');
  });

  // @spec UI-DS-SLA-005, SLA-UI-002, SLA-LIVE-006
  it('renders an overdue attempt as "Overdue: {business duration} over" in the danger style', () => {
    const { container } = renderChip({ attempt: openView(NOW.overdue), now: NOW.overdue });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Overdue: 4h over');
    expectStyle(chip, 'danger');
  });

  for (const stageType of ['qa_lead_review', 'qa_lead_verification']) {
    // @spec UI-DS-SLA-006
    it(`renders overdue_follow_up on ${stageType} as "Overdue: {duration} over, escalated to Program Director"`, () => {
      const { container } = renderChip({ attempt: openView(NOW.followUp, { stageType }), now: NOW.followUp });
      const chip = chipOf(container);
      expect(visibleText(chip)).toBe('Overdue: 11h over, escalated to Program Director');
      expectStyle(chip, 'danger');
    });
  }

  for (const stageType of ['qas_submission', 'qas_rework', 'ops_coaching']) {
    // @spec UI-DS-SLA-007
    it(`renders overdue_follow_up on ${stageType} as "Overdue: {duration} over, follow-up sent"`, () => {
      const { container } = renderChip({ attempt: openView(NOW.followUp, { stageType }), now: NOW.followUp });
      const chip = chipOf(container);
      expect(visibleText(chip)).toBe('Overdue: 11h over, follow-up sent');
      expectStyle(chip, 'danger');
    });
  }

  const OWNERLESS = [
    { now: NOW.onTrack, text: 'On track: 7h 20m left', style: 'neutral' },
    { now: NOW.dueSoon, text: 'Due soon: 1h 10m left', style: 'warning' },
    { now: NOW.overdue, text: 'Overdue: 4h over', style: 'danger' },
  ];
  for (const c of OWNERLESS) {
    // @spec UI-DS-SLA-008
    it(`appends "Unassigned" with a person-missing icon to "${c.text}" and keeps the ${c.style} style`, () => {
      const attempt = { ...openView(c.now, { stageType: 'qa_lead_review' }), missingOwnerReason: MISSING_OWNER_REASONS[0] };
      const { container } = renderChip({ attempt, now: c.now });
      const chip = chipOf(container);
      const text = visibleText(chip);
      expect(text.startsWith(c.text), text).toBe(true);
      expect(text).toMatch(/Unassigned$/);
      expect(hasPersonMissingIcon(chip)).toBe(true);
      expectStyle(chip, c.style);
    });
  }

  // @spec UI-DS-SLA-008
  it('shows no "Unassigned" and no person-missing icon while the attempt has an owner', () => {
    const { container } = renderChip({ attempt: openView(NOW.onTrack), now: NOW.onTrack });
    const chip = chipOf(container);
    expect(chip.textContent).not.toMatch(/Unassigned/);
    expect(hasPersonMissingIcon(chip)).toBe(false);
  });

  // @spec UI-DS-SLA-009
  it('renders a compliant closed attempt as "Met: {used} of {allowance}" in the success style, with no suffix', () => {
    const { container } = renderChip({ attempt: MET(), now: NOW.later });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Met: 2h of 18h');
    expectStyle(chip, 'success');
  });

  // @spec UI-DS-SLA-010
  it('renders a noncompliant closed attempt as "Missed: {business time past the deadline} over" in the danger style', () => {
    const { container } = renderChip({ attempt: MISSED(), now: NOW.later });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Missed: 4h over');
    expectStyle(chip, 'danger');
  });

  // @spec UI-DS-SLA-011
  it('renders a not_applicable closed attempt as "Withdrawn" in the neutral style', () => {
    const { container } = renderChip({ attempt: WITHDRAWN(), now: NOW.later });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Withdrawn');
    expectStyle(chip, 'neutral');
    expect(chipStyle(chip)).not.toMatch(/dashed/);
  });
});

// ---------------------------------------------------------------------------
// Encoding

describe('SlaChip encoding', () => {
  const ALL_STATES = () => [
    { attempt: null, now: NOW.onTrack },
    { attempt: openView(NOW.onTrack), now: NOW.onTrack },
    { attempt: openView(NOW.dueSoon), now: NOW.dueSoon },
    { attempt: openView(NOW.overdue), now: NOW.overdue },
    { attempt: openView(NOW.followUp, { stageType: 'qa_lead_review' }), now: NOW.followUp },
    { attempt: openView(NOW.followUp), now: NOW.followUp },
    { attempt: MET(), now: NOW.later },
    { attempt: MISSED(), now: NOW.later },
    { attempt: WITHDRAWN(), now: NOW.later },
  ];

  // @spec UI-DS-STATUS-001, UI-DS-SLA-001
  it('draws every state as a chip with a clock icon, never with a classification shape or a workflow stage icon', () => {
    for (const props of ALL_STATES()) {
      const { container, unmount } = renderChip(props);
      const chip = chipOf(container);
      expect(hasClockIcon(chip), visibleText(chip)).toBe(true);
      for (const other of ['circle', 'diamond', 'triangle', 'octagon', 'pencil', 'inbox', 'users', 'check-check', 'lock']) {
        expect(hasIcon(chip, other), `${visibleText(chip)}: ${other}`).toBe(false);
      }
      // The icon is decorative; the words carry the state.
      const icon = chip.querySelector('svg');
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      unmount();
    }
  });

  // @spec UI-DS-STATUS-002
  it('names every state in words, so two states sharing a colour still read differently', () => {
    const texts = [];
    for (const props of ALL_STATES()) {
      const { container, unmount } = renderChip(props);
      const text = visibleText(chipOf(container));
      expect(text).toMatch(/[A-Za-z]{3,}/);
      texts.push(text);
      unmount();
    }
    expect(new Set(texts).size).toBe(texts.length);
  });
});

// ---------------------------------------------------------------------------
// Time

describe('SlaChip time', () => {
  // @spec UI-DS-SLA-014, SLA-LIVE-008
  it('derives the live state from the now it is given through attemptLiveState, not from the attempt liveState field', () => {
    // The view was taken while on track; the caller's now is past the deadline.
    const stale = openView(NOW.onTrack);
    expect(stale.liveState).toBe('on_track');
    const { container } = renderChip({ attempt: stale, now: NOW.overdue });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Overdue: 4h over');
    expectStyle(chip, 'danger');
  });

  // @spec UI-DS-SLA-014
  it('never reads the clock: the text follows the now prop whatever the system time', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-06-01T12:00:00.000Z'));
    const attempt = openView(NOW.onTrack);
    const { container, rerender } = renderChip({ attempt, now: NOW.onTrack, variant: 'meter' });
    expect(visibleText(chipOf(container))).toBe('On track: 7h 20m left');
    expect(hiddenText(chipOf(container))).toMatch(/1h 40m of 9h business allowance used/);

    // Time passes but the caller passes the same now: nothing changes.
    vi.setSystemTime(new Date('2031-01-01T12:00:00.000Z'));
    rerender(
      <TooltipProvider delayDuration={0}>
        <SlaChip attempt={attempt} now={NOW.onTrack} variant="meter" />
      </TooltipProvider>,
    );
    expect(visibleText(chipOf(container))).toBe('On track: 7h 20m left');

    // A new now from the caller is the only thing that moves the chip.
    rerender(
      <TooltipProvider delayDuration={0}>
        <SlaChip attempt={attempt} now={NOW.dueSoon} variant="meter" />
      </TooltipProvider>,
    );
    expect(visibleText(chipOf(container))).toBe('Due soon: 1h 10m left');
  });

  // @spec UI-DS-SLA-014
  it('defaults to the text variant', () => {
    const { container } = renderChip({ attempt: openView(NOW.onTrack), now: NOW.onTrack });
    expect(meterOf(chipOf(container))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Deadline tooltip

describe('SlaChip deadline tooltip', () => {
  // @spec UI-DS-SLA-012, SLA-UI-003, UI-DS-OVERLAY-009
  it('gives the absolute deadline in the calendar snapshot zone with its abbreviation, while the state stays in the visible text', async () => {
    const { container } = renderChip({ attempt: openView(NOW.onTrack), now: NOW.onTrack });
    const chip = chipOf(container);
    // The essential reading is on the chip itself before any tooltip opens.
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(visibleText(chip)).toBe('On track: 7h 20m left');
    const tip = await tooltipText(chip);
    expect(tip).toMatch(DEADLINE_LOCAL);
    // The tooltip adds the absolute time only; it never restates the state as its sole carrier.
    expect(visibleText(chip)).toBe('On track: 7h 20m left');
  });

  // @spec UI-DS-SLA-012, SLA-UI-003
  it('takes the zone from calendarSnapshot.timezone, not from the browser', async () => {
    const base = buildOpenAttempt({ n: 21 });
    const pacific = { ...base, calendarSnapshot: { ...base.calendarSnapshot, timezone: 'America/Los_Angeles' } };
    const attempt = attemptView(pacific, NOW.onTrack, DIRECTORY);
    const { container } = renderChip({ attempt, now: NOW.onTrack });
    // The deadline 2026-10-06T14:00Z is 7:00 AM in Los Angeles (PDT).
    expect(await tooltipText(chipOf(container))).toMatch(/Oct 6\b.*7:00\s?AM PDT/);
  });

  const TOOLTIP_STATES = () => [
    { name: 'Due Soon', attempt: openView(NOW.dueSoon), now: NOW.dueSoon },
    { name: 'overdue follow-up', attempt: openView(NOW.followUp), now: NOW.followUp },
    { name: 'Met', attempt: MET(), now: NOW.later, deadline: /Oct 7\b.*10:00\s?AM EDT/ },
    { name: 'Missed', attempt: MISSED(), now: NOW.later },
    { name: 'Withdrawn', attempt: WITHDRAWN(), now: NOW.later },
  ];
  for (const { name, attempt, now, deadline } of TOOLTIP_STATES()) {
    // @spec UI-DS-SLA-012
    it(`offers the deadline tooltip on the ${name} chip`, async () => {
      const { container } = renderChip({ attempt, now });
      expect(await tooltipText(chipOf(container))).toMatch(deadline ?? DEADLINE_LOCAL);
    });
  }

  // @spec UI-DS-SLA-013
  it('labels the business-hour durations it shows with "Durations are business hours." at the end of its tooltip', async () => {
    for (const { name, attempt, now } of [
      { name: 'on track', attempt: openView(NOW.onTrack), now: NOW.onTrack },
      { name: 'Due Soon', attempt: openView(NOW.dueSoon), now: NOW.dueSoon },
      { name: 'overdue', attempt: openView(NOW.overdue), now: NOW.overdue },
      { name: 'Met', attempt: MET(), now: NOW.later },
      { name: 'Missed', attempt: MISSED(), now: NOW.later },
    ]) {
      const { container, unmount } = renderChip({ attempt, now });
      const chip = chipOf(container);
      // The visible text carries no suffix (decision G14); the tooltip names the unit.
      expect(visibleText(chip), name).not.toMatch(/business/);
      expect((await tooltipText(chip)).trim().endsWith('Durations are business hours.'), name).toBe(true);
      unmount();
    }
  });

  // @spec UI-DS-SLA-013
  it('leaves "Durations are business hours." out of the tooltip of a chip that states no duration (Withdrawn)', async () => {
    const { container } = renderChip({ attempt: WITHDRAWN(), now: NOW.later });
    const tip = await tooltipText(chipOf(container));
    expect(tip).toMatch(DEADLINE_LOCAL);
    expect(tip).not.toContain('Durations are business hours.');
  });

  // @spec UI-DS-SLA-023
  it('says on an on-track and a Due Soon chip when Due Soon starts, as the share of the allowance left, after the deadline sentence', async () => {
    for (const { name, now } of [
      { name: 'on track', now: NOW.onTrack },
      { name: 'Due Soon', now: NOW.dueSoon },
    ]) {
      const { container, unmount } = renderChip({ attempt: openView(now), now });
      const tip = (await tooltipText(chipOf(container))).trim();
      expect(tip, name).toMatch(/^Deadline .+\. Due soon once 50% of the allowance is left\. Durations are business hours\.$/);
      unmount();
    }
  });

  // @spec UI-DS-SLA-023
  it('leaves the Due Soon sentence out of an overdue, Met, Missed or Withdrawn chip and out of a chip whose Due Soon share is not a number', async () => {
    const broken = { ...openView(NOW.onTrack), allowanceBusinessHours: 0 };
    for (const { name, attempt, now } of [
      { name: 'overdue', attempt: openView(NOW.overdue), now: NOW.overdue },
      { name: 'Met', attempt: MET(), now: NOW.later },
      { name: 'Missed', attempt: MISSED(), now: NOW.later },
      { name: 'Withdrawn', attempt: WITHDRAWN(), now: NOW.later },
      { name: 'no allowance', attempt: broken, now: NOW.onTrack },
    ]) {
      const { container, unmount } = renderChip({ attempt, now });
      expect(await tooltipText(chipOf(container)), name).not.toContain('Due soon once');
      unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// Allowance meter

describe('SlaChip allowance meter', () => {
  // @spec UI-DS-VIZ-010
  it('exports LIVE_STATE_FILLS with one fill token per open live state', () => {
    expect(Object.keys(LIVE_STATE_FILLS).sort()).toEqual(['due_soon', 'on_track', 'overdue', 'overdue_follow_up']);
    expect(fillToken(LIVE_STATE_FILLS.on_track)).toBe('text-muted');
    expect(fillToken(LIVE_STATE_FILLS.due_soon)).toBe('status-warning-fg');
    expect(fillToken(LIVE_STATE_FILLS.overdue)).toBe('status-danger-fg');
    expect(fillToken(LIVE_STATE_FILLS.overdue_follow_up)).toBe('status-danger-fg');
  });

  const METER_CASES = [
    { state: 'on_track', now: NOW.onTrack, text: 'On track: 7h 20m left', style: 'neutral', fraction: 100 / 540, hidden: '1h 40m of 9h business allowance used' },
    { state: 'due_soon', now: NOW.dueSoon, text: 'Due soon: 1h 10m left', style: 'warning', fraction: 470 / 540, hidden: '7h 50m of 9h business allowance used' },
    { state: 'overdue', now: NOW.overdue, text: 'Overdue: 4h over', style: 'danger', fraction: 1, hidden: '13h of 9h business allowance used' },
    // The meter chip leaves the follow-up clause to the tooltip and hidden text (UI-DS-SLA-022); the text variant keeps it.
    { state: 'overdue_follow_up', now: NOW.followUp, text: 'Overdue: 11h over', textVariant: 'Overdue: 11h over, follow-up sent', style: 'danger', fraction: 1, hidden: '20h of 9h business allowance used' },
  ];

  for (const c of METER_CASES) {
    // @spec UI-DS-SLA-015, UI-DS-VIZ-010, SLA-UI-018, DATA-BUILD-021
    it(`fills the ${c.state} meter to min(usedFraction, 1) of the track in LIVE_STATE_FILLS.${c.state}`, () => {
      const attempt = openView(c.now);
      const usage = allowanceUsage(attempt, c.now);
      const { container } = renderChip({ attempt, now: c.now, variant: 'meter' });
      const chip = chipOf(container);
      const meter = meterOf(chip);
      expect(meter, 'the meter bar').not.toBeNull();
      // Track: the --viz-grid colour.
      expect(meter.outerHTML).toMatch(/viz-grid/);
      const fill = meter.querySelector('[data-slot="sla-meter-fill"]');
      expect(fill, 'the meter fill').not.toBeNull();
      expect(inlineFraction(fill, 'width')).toBeCloseTo(Math.min(usage.usedFraction, 1), 2);
      expect(inlineFraction(fill, 'width')).toBeCloseTo(c.fraction, 2);
      // Colour: the LIVE_STATE_FILLS entry of the live state, and no other fill token.
      const token = fillToken(LIVE_STATE_FILLS[c.state]);
      const fillHtml = fill.outerHTML;
      expect(fillHtml).toContain(token);
      for (const other of ['text-muted', 'status-warning-fg', 'status-danger-fg'].filter((t) => t !== token)) {
        expect(fillHtml).not.toContain(other);
      }
    });

    // @spec UI-DS-SLA-017, SLA-UI-018
    it(`keeps the ${c.state} text and live-state style as the primary reading in the meter variant`, () => {
      const attempt = openView(c.now);
      const meterChip = chipOf(renderChip({ attempt, now: c.now, variant: 'meter' }).container);
      expect(visibleText(meterChip)).toBe(c.text);
      expectStyle(meterChip, c.style);
      const textChip = chipOf(renderChip({ attempt, now: c.now, variant: 'text' }).container);
      expect(visibleText(textChip)).toBe(c.textVariant ?? visibleText(meterChip));
    });

    // @spec UI-DS-SLA-018
    it(`hides the ${c.state} bar from assistive technology and states the usage after the visible text`, () => {
      const attempt = openView(c.now);
      const chip = chipOf(renderChip({ attempt, now: c.now, variant: 'meter' }).container);
      const meter = meterOf(chip);
      expect(meter.closest('[aria-hidden="true"]'), 'the bar or its wrapper is aria-hidden').not.toBeNull();
      expect(chip.contains(meter.closest('[aria-hidden="true"]'))).toBe(true);
      const hidden = hiddenText(chip);
      expect(hidden).toMatch(new RegExp(`(^|\\.\\s*)${c.hidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.?$`));
      // After the visible text, in reading order.
      const all = collapse(chip.textContent);
      expect(all.indexOf(c.text)).toBeGreaterThanOrEqual(0);
      expect(all.indexOf(c.hidden)).toBeGreaterThan(all.indexOf(c.text));
    });
  }

  // @spec UI-DS-SLA-015, SLA-UI-018
  it('caps the fill at the track end once the attempt runs over its allowance', () => {
    const attempt = openView(NOW.followUp);
    expect(allowanceUsage(attempt, NOW.followUp).usedFraction).toBeGreaterThan(2);
    const fill = meterOf(chipOf(renderChip({ attempt, now: NOW.followUp, variant: 'meter' }).container)).querySelector(
      '[data-slot="sla-meter-fill"]',
    );
    expect(inlineFraction(fill, 'width')).toBe(1);
  });

  // @spec UI-DS-SLA-015
  it('draws the meter on an open attempt without an owner too', () => {
    const attempt = { ...openView(NOW.dueSoon), missingOwnerReason: MISSING_OWNER_REASONS[0] };
    const chip = chipOf(renderChip({ attempt, now: NOW.dueSoon, variant: 'meter' }).container);
    expect(meterOf(chip)).not.toBeNull();
    expect(visibleText(chip)).toMatch(/^Due soon: 1h 10m left.*Unassigned$/);
  });

  // @spec UI-DS-SLA-015
  it('draws no meter in the text variant', () => {
    for (const now of [NOW.onTrack, NOW.dueSoon, NOW.overdue, NOW.followUp]) {
      const { container, unmount } = renderChip({ attempt: openView(now), now, variant: 'text' });
      expect(meterOf(chipOf(container))).toBeNull();
      unmount();
    }
  });

  // @spec UI-DS-SLA-016, SLA-UI-018
  it('places the Due Soon tick at dueSoonFraction of the track', () => {
    const attempt = openView(NOW.onTrack);
    expect(allowanceUsage(attempt, NOW.onTrack).dueSoonFraction).toBe(0.5);
    const meter = meterOf(chipOf(renderChip({ attempt, now: NOW.onTrack, variant: 'meter' }).container));
    const tick = meter.querySelector('[data-slot="sla-meter-tick"]');
    expect(tick, 'the Due Soon tick').not.toBeNull();
    expect(inlineFraction(tick, 'left')).toBeCloseTo(0.5, 3);
    // The tick is drawn in --text.
    expect(tick.outerHTML).toMatch(/(?:bg-text(?![\w-])|var\(--text\))/);
  });

  // @spec UI-DS-SLA-016
  it('clamps the Due Soon tick to the track', () => {
    const cases = [
      // Due Soon before the start: dueSoonFraction -1/9, clamped to the left end.
      { overrides: { n: 31, dueSoonAtIso: '2026-10-05T13:00:00.000Z' }, expected: 0 },
      // Due Soon after the deadline: dueSoonFraction 11/9, clamped to the right end.
      { overrides: { n: 32, dueSoonAtIso: '2026-10-06T16:00:00.000Z' }, expected: 1 },
    ];
    for (const { overrides, expected } of cases) {
      const attempt = openView(NOW.onTrack, overrides);
      const { container, unmount } = renderChip({ attempt, now: NOW.onTrack, variant: 'meter' });
      const tick = meterOf(chipOf(container)).querySelector('[data-slot="sla-meter-tick"]');
      expect(inlineFraction(tick, 'left')).toBeCloseTo(expected, 3);
      unmount();
    }
  });

  // @spec UI-DS-SLA-019
  it('draws no meter on "SLA not started" or on a closed attempt, in either variant', () => {
    for (const variant of ['text', 'meter']) {
      for (const { attempt, text } of [
        { attempt: null, text: 'SLA not started' },
        { attempt: MET(), text: 'Met: 2h of 18h' },
        { attempt: MISSED(), text: 'Missed: 4h over' },
        { attempt: WITHDRAWN(), text: 'Withdrawn' },
      ]) {
        const { container, unmount } = renderChip({ attempt, now: NOW.later, variant });
        const chip = chipOf(container);
        expect(visibleText(chip)).toBe(text);
        expect(meterOf(chip), `${text} (${variant})`).toBeNull();
        expect(chip.textContent).not.toMatch(/allowance used/);
        unmount();
      }
    }
  });

  // @spec UI-DS-SLA-020
  it('renders the text without the meter and reports a non-finite usedFraction once per attempt', () => {
    errorSpy.mockImplementation(() => {});
    // An allowance of 0 hours: usedFraction is Infinity.
    const broken = openView(NOW.onTrack, { n: 41, allowanceBusinessHours: 0 });
    expect(Number.isFinite(allowanceUsage(broken, NOW.onTrack).usedFraction)).toBe(false);

    const { container, rerender } = renderChip({ attempt: broken, now: NOW.onTrack, variant: 'meter' });
    let chip = chipOf(container);
    expect(visibleText(chip)).toBe('On track: 7h 20m left');
    expect(meterOf(chip)).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // The same attempt rendered again, at a later now: still one report.
    rerender(
      <TooltipProvider delayDuration={0}>
        <SlaChip attempt={broken} now={NOW.dueSoon} variant="meter" />
      </TooltipProvider>,
    );
    chip = chipOf(container);
    expect(visibleText(chip)).toBe('Due soon: 1h 10m left');
    expect(meterOf(chip)).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // Another broken attempt reports once more.
    const other = openView(NOW.onTrack, { n: 42, allowanceBusinessHours: 0 });
    const second = renderChip({ attempt: other, now: NOW.onTrack, variant: 'meter' });
    expect(meterOf(chipOf(second.container))).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  // @spec UI-DS-SLA-020
  it('reports nothing for a well-formed attempt', () => {
    for (const c of METER_CASES) {
      const { unmount } = renderChip({ attempt: openView(c.now), now: c.now, variant: 'meter' });
      unmount();
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Compact form (design-system design, SlaChip Time and variants: `compact` is
// the form for table cells; Decisions row "Compact SlaChip in table cells").

describe('SlaChip compact form', () => {
  const CLAUSES = [
    { stageType: 'qa_lead_review', clause: 'escalated to Program Director', tip: 'Escalated to Program Director.' },
    { stageType: 'qa_lead_verification', clause: 'escalated to Program Director', tip: 'Escalated to Program Director.' },
    { stageType: 'ops_coaching', clause: 'follow-up sent', tip: 'Follow-up sent.' },
  ];
  for (const c of CLAUSES) {
    // @spec UI-DS-SLA-021
    it(`leaves "${c.clause}" out of the visible text on ${c.stageType}, starts the tooltip with it and keeps it for screen readers`, async () => {
      const { container } = renderChip({ attempt: openView(NOW.followUp, { stageType: c.stageType }), now: NOW.followUp, compact: true });
      const chip = chipOf(container);
      expect(visibleText(chip)).toBe('Overdue: 11h over');
      expectStyle(chip, 'danger');
      expect(hiddenText(chip)).toContain(c.clause);
      const tip = await tooltipText(chip);
      expect(tip.startsWith(c.tip), tip).toBe(true);
      expect(tip).toMatch(DEADLINE_LOCAL);
    });
  }

  // @spec UI-DS-SLA-021
  it('never wraps its text and draws no meter', () => {
    const { container } = renderChip({ attempt: openView(NOW.followUp, { stageType: 'qa_lead_review' }), now: NOW.followUp, compact: true, variant: 'meter' });
    const chip = chipOf(container);
    expect(chip.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(chip.className).not.toMatch(/\bwhitespace-normal\b/);
    expect(meterOf(chip)).toBeNull();
  });

  // @spec UI-DS-SLA-021
  it('keeps the person-missing icon and moves "Unassigned" to the tooltip and visually hidden text', async () => {
    const attempt = { ...openView(NOW.overdue, { stageType: 'qa_lead_review' }), missingOwnerReason: MISSING_OWNER_REASONS[0] };
    const { container } = renderChip({ attempt, now: NOW.overdue, compact: true });
    const chip = chipOf(container);
    expect(visibleText(chip)).toBe('Overdue: 4h over');
    expect(hasPersonMissingIcon(chip)).toBe(true);
    expect(hiddenText(chip)).toContain('Unassigned');
    const tip = await tooltipText(chip);
    expect(tip.startsWith('Unassigned.'), tip).toBe(true);
  });

  // @spec UI-DS-SLA-021
  it('reads as the full chip in every state without a follow-up clause', () => {
    for (const now of [NOW.onTrack, NOW.dueSoon, NOW.overdue]) {
      const full = renderChip({ attempt: openView(now), now });
      const expected = visibleText(chipOf(full.container));
      full.unmount();
      const compact = renderChip({ attempt: openView(now), now, compact: true });
      expect(visibleText(chipOf(compact.container))).toBe(expected);
      compact.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// Meter variant and the follow-up clause (design-system design, Allowance
// meter; Decisions row "Follow-up clause on the meter chip"): the stepper's
// meter chip reads like the compact chip, so it never wraps to three lines.

describe('SlaChip meter variant without the follow-up clause', () => {
  const CASES = [
    { stageType: 'qa_lead_review', clause: 'escalated to Program Director', tip: 'Escalated to Program Director.' },
    { stageType: 'ops_coaching', clause: 'follow-up sent', tip: 'Follow-up sent.' },
  ];
  for (const c of CASES) {
    // @spec UI-DS-SLA-022
    it(`leaves "${c.clause}" out of the meter chip's visible text on ${c.stageType}, starts the tooltip with it and states it before the allowance text`, async () => {
      const { container } = renderChip({ attempt: openView(NOW.followUp, { stageType: c.stageType }), now: NOW.followUp, variant: 'meter' });
      const chip = chipOf(container);
      expect(visibleText(chip)).toBe('Overdue: 11h over');
      expectStyle(chip, 'danger');
      expect(meterOf(chip), 'the meter stays').not.toBeNull();
      const hidden = hiddenText(chip);
      expect(hidden).toContain(c.clause);
      expect(hidden.indexOf(c.clause)).toBeLessThan(hidden.indexOf('business allowance used'));
      const tip = await tooltipText(chip);
      expect(tip.startsWith(c.tip), tip).toBe(true);
      expect(tip).toMatch(DEADLINE_LOCAL);
    });
  }

  // @spec UI-DS-SLA-022
  it('keeps the follow-up clause visible on the text variant', () => {
    const chip = chipOf(renderChip({ attempt: openView(NOW.followUp, { stageType: 'ops_coaching' }), now: NOW.followUp }).container);
    expect(visibleText(chip)).toBe('Overdue: 11h over, follow-up sent');
  });
});
