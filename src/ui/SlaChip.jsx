// SlaChip: an SLA attempt's live state as a clock icon plus words (UI-DS,
// Status Encodings, "SlaChip states", Time and variants, Allowance meter).
// The text is derived from the caller's `now` through SLA's shared
// functions; the chip never reads the clock. The deadline and the unit of its
// durations live in the tooltip, so the visible text stays short.
import { Clock, UserX } from 'lucide-react';
import { businessHoursBetween } from '../domain/businessHours.js';
import { allowanceUsage, attemptElapsedBusinessHours, attemptLiveState } from '../domain/sla.js';
import { cn } from './cn.js';
import { formatBusinessDuration, formatDateTime } from './format.js';
import { label, LIVE_STATE_LABELS } from './labels.js';
import { Tooltip } from './Tooltip.jsx';

/** The meter fill of each open live state (Data-visualization ramp). */
// @spec UI-DS-VIZ-010
export const LIVE_STATE_FILLS = Object.freeze({
  on_track: 'bg-(--text-muted)',
  due_soon: 'bg-(--status-warning-fg)',
  overdue: 'bg-(--status-danger-fg)',
  overdue_follow_up: 'bg-(--status-danger-fg)',
});

const STYLES = Object.freeze({
  neutral: 'text-neutral-pill-fg bg-neutral-pill-bg',
  warning: 'text-status-warning-fg bg-status-warning-bg',
  danger: 'text-status-danger-fg bg-status-danger-bg',
  success: 'text-status-success-fg bg-status-success-bg',
});

const LIVE_STYLES = Object.freeze({ on_track: 'neutral', due_soon: 'warning', overdue: 'danger', overdue_follow_up: 'danger' });

// The QA Lead stages escalate to the Program Director at follow-up; the others send a follow-up.
const ESCALATING_STAGES = new Set(['qa_lead_review', 'qa_lead_verification']);

const BUSINESS_NOTE = 'Durations are business hours.';

const hours = (value) => formatBusinessDuration(value * 60);

// Attempts whose non-finite usedFraction was already reported.
const reportedBrokenAttempts = new Set();

function reportBrokenAllowance(attemptId) {
  if (reportedBrokenAttempts.has(attemptId)) return;
  reportedBrokenAttempts.add(attemptId);
  console.error(`Groundline: SLA attempt ${attemptId} has no usable allowance; the allowance meter is not drawn.`);
}

/** The visible text, the style, whether the text states a duration, and the follow-up clause of overdue_follow_up. */
function chipReading(attempt, liveState, now) {
  const calendar = attempt.calendarSnapshot;
  if (liveState === 'closed') {
    if (attempt.outcome === 'compliant') {
      const used = hours(attemptElapsedBusinessHours(attempt, now));
      return { text: `Met: ${used} of ${hours(attempt.allowanceBusinessHours)}`, style: 'success', duration: true };
    }
    if (attempt.outcome === 'noncompliant') {
      const late = businessHoursBetween(attempt.deadlineIso, attempt.closedAtIso, calendar, now);
      return { text: `Missed: ${hours(late)} over`, style: 'danger', duration: true };
    }
    return { text: 'Withdrawn', style: 'neutral', duration: false };
  }
  // One grammar for every reading: "{state}: {duration} left|over" (UI-DS Status Encodings).
  const style = LIVE_STYLES[liveState];
  if (liveState === 'on_track' || liveState === 'due_soon') {
    const left = hours(businessHoursBetween(now, attempt.deadlineIso, calendar, now));
    return { text: `${label(LIVE_STATE_LABELS, liveState)}: ${left} left`, style, duration: true };
  }
  const over = `Overdue: ${hours(businessHoursBetween(attempt.deadlineIso, now, calendar, now))} over`;
  if (liveState === 'overdue') return { text: over, style, duration: true };
  const follow = ESCALATING_STAGES.has(attempt.stageType) ? 'escalated to Program Director' : 'follow-up sent';
  return { text: `${over}, ${follow}`, style, duration: true, short: over, follow };
}

/** " Due soon once {n}% of the allowance is left." on an on-track or Due Soon chip, else "" (UI-DS-SLA-023). */
function dueSoonNote(attempt, liveState, now) {
  if (liveState !== 'on_track' && liveState !== 'due_soon') return '';
  const left = 1 - allowanceUsage(attempt, now).dueSoonFraction;
  return Number.isFinite(left) ? ` Due soon once ${Math.round(left * 100)}% of the allowance is left.` : '';
}

function Meter({ usage, liveState }) {
  const fill = Math.min(usage.usedFraction, 1);
  const tick = Math.min(Math.max(usage.dueSoonFraction, 0), 1);
  const pct = (fraction) => Number((fraction * 100).toFixed(4));
  return (
    <span aria-hidden="true" data-slot="sla-meter" className="relative block h-[3px] w-full rounded-full bg-(--viz-grid)">
      <span
        data-slot="sla-meter-fill"
        className={cn('absolute inset-y-0 left-0 rounded-full', LIVE_STATE_FILLS[liveState])}
        style={{ width: `${pct(fill)}%` }}
      />
      {/* Kept inside the track at both ends: the 2 px tick's left edge moves over (track - 2 px). */}
      <span
        data-slot="sla-meter-tick"
        className="absolute top-1/2 h-[7px] w-[2px] -translate-y-1/2 bg-text"
        style={{ left: `calc(${pct(tick)}% - ${Number((tick * 2).toFixed(4))}px)` }}
      />
    </span>
  );
}

/**
 * `attempt` is SLA's shared attempt shape (`attemptView`), closed attempts
 * adding `closedAtIso`, `closureKind` and `outcome`, or null before the SLA
 * starts; `now` is the caller's server-adjusted ISO instant; `variant` is
 * "text" or "meter" (an allowance-used bar on an open attempt); `compact`
 * is the table-cell form: one line, no meter, the follow-up clause in the
 * tooltip and in visually hidden text. The meter form also moves the
 * follow-up clause there, so the meter chip never wraps.
 */
// @spec UI-DS-SLA-001, UI-DS-SLA-002, UI-DS-SLA-003, UI-DS-SLA-004, UI-DS-SLA-005, UI-DS-SLA-006, UI-DS-SLA-007, UI-DS-SLA-008, UI-DS-SLA-009, UI-DS-SLA-010
// @spec UI-DS-SLA-011, UI-DS-SLA-012, UI-DS-SLA-013, UI-DS-SLA-014, UI-DS-SLA-015, UI-DS-SLA-016, UI-DS-SLA-017, UI-DS-SLA-018, UI-DS-SLA-019, UI-DS-SLA-020
// @spec UI-DS-STATUS-001, UI-DS-STATUS-002, SLA-LIVE-006, SLA-LIVE-008, SLA-UI-001, SLA-UI-002, SLA-UI-003, SLA-UI-018, UI-DS-OVERLAY-009, UI-DS-SLA-021, UI-DS-SLA-022, DATA-BUILD-021, UI-DS-SLA-023, UI-DS-SLA-024
export function SlaChip({ attempt, now, variant = 'text', compact = false, className, ref, ...props }) {
  const base = 'inline-flex whitespace-nowrap rounded-md border px-2 py-1 text-xs leading-4 font-medium';
  const icon = <Clock aria-hidden="true" focusable="false" className="size-3.5 shrink-0" />;

  if (!attempt) {
    return (
      <span ref={ref} data-slot="sla-chip" className={cn(base, 'items-center gap-1 border-dashed border-control', STYLES.neutral, className)} {...props}>
        {icon}
        <span>SLA not started</span>
      </span>
    );
  }

  const liveState = attemptLiveState(attempt, now);
  const open = liveState !== 'closed';
  const full = chipReading(attempt, liveState, now);
  const { style, duration } = full;
  const unassigned = open && Boolean(attempt.missingOwnerReason);

  let usage = null;
  if (open && variant === 'meter' && !compact) {
    usage = allowanceUsage(attempt, now);
    if (!Number.isFinite(usage.usedFraction)) {
      reportBrokenAllowance(attempt.attemptId);
      usage = null;
    }
  }
  // The compact chip and the meter chip keep the follow-up clause out of the visible text (UI-DS-SLA-022).
  const folded = (compact || Boolean(usage)) && Boolean(full.follow);
  const text = folded ? full.short : full.text;

  const deadline = formatDateTime(attempt.deadlineIso, {
    timeZone: attempt.calendarSnapshot?.timezone,
    variant: 'datetime',
    recordKey: `attempt:${attempt.attemptId}`,
  });
  // The compact form moves the follow-up clause and "Unassigned" into the tooltip; the meter form moves the clause.
  const clause = folded ? `${full.follow[0].toUpperCase()}${full.follow.slice(1)}. ` : '';
  const ownerNote = compact && unassigned ? 'Unassigned. ' : '';
  const tip = `${ownerNote}${clause}Deadline ${deadline}.${dueSoonNote(attempt, liveState, now)}${duration ? ` ${BUSINESS_NOTE}` : ''}`;

  const reading = (
    <span className="inline-flex items-center gap-1">
      {icon}
      <span>{text}</span>
      {folded ? <span className="sr-only">{`, ${full.follow}`}</span> : null}
      {unassigned ? (
        <>
          <UserX aria-hidden="true" focusable="false" className="ml-1 size-3.5 shrink-0" />
          <span className={compact ? 'sr-only' : undefined}>{' Unassigned'}</span>
        </>
      ) : null}
    </span>
  );

  return (
    <Tooltip content={tip}>
      <span
        ref={ref}
        tabIndex={0}
        data-slot="sla-chip"
        className={cn(base, 'border-transparent', usage ? 'min-w-24 flex-col gap-1' : 'items-center', !compact && !usage && 'max-w-full whitespace-normal', STYLES[style], className)}
        {...props}
      >
        {reading}
        {usage ? (
          <>
            <Meter usage={usage} liveState={liveState} />
            <span className="sr-only">
              {`. ${hours(usage.elapsedBusinessHours)} of ${formatBusinessDuration(usage.allowanceBusinessHours * 60, { suffix: true })} allowance used.`}
            </span>
          </>
        ) : null}
      </span>
    </Tooltip>
  );
}
