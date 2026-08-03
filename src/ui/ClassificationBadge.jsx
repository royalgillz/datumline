// ClassificationBadge: a classification as the severity foreground on its
// tint, a shape icon and the label word, followed by "Provisional" when the
// caller marks it so; ScoreBand: the same classification as neutral text. "Not classified" in the neutral
// style when there is no classification, or when the caller passes a null
// `score` (a record without a score has no classification to show).
import { Circle, Diamond, Triangle, Octagon } from 'lucide-react';
import { cn } from './cn.js';
import { CLASSIFICATION_LABELS, label } from './labels.js';

// The classification ramp, shared with SeverityBadge: one hue and one shape
// per classification key. The word always comes from CLASSIFICATION_LABELS.
export const CLASSIFICATION_RAMP = Object.freeze({
  meets_standard: { Icon: Circle, hue: 'text-status-success-fg bg-status-success-bg' },
  medium: { Icon: Diamond, hue: 'text-status-warning-fg bg-status-warning-bg' },
  high: { Icon: Triangle, hue: 'text-status-high-fg bg-status-high-bg' },
  critical: { Icon: Octagon, hue: 'text-status-danger-fg bg-status-danger-bg' },
});

export const BADGE_BASE =
  'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs leading-4 font-medium';
export const NEUTRAL_BADGE = 'text-neutral-pill-fg bg-neutral-pill-bg';

// Ramp entry for a key, or null when the key is absent or unknown.
export function rampFor(key) {
  return typeof key === 'string' && Object.hasOwn(CLASSIFICATION_RAMP, key) ? CLASSIFICATION_RAMP[key] : null;
}

/** The word "Provisional" inside a badge, after its label: a score computed from a draft or an incomplete form. */
export function ProvisionalMark() {
  return (
    <>
      <span aria-hidden="true">·</span>
      <span className="font-normal">Provisional</span>
    </>
  );
}

// `provisional` marks a classification computed from a draft or from a scoring form with a rubric unrated.
// @spec UI-DS-STATUS-001, UI-DS-STATUS-002, UI-DS-STATUS-003, UI-DS-STATUS-004, UI-DS-STATUS-005, UI-DS-STATUS-014, UI-DS-STATUS-015
export function ClassificationBadge({ classification, score, provisional = false, className, ref, ...props }) {
  const hasValue = score !== null && classification !== null && classification !== undefined && classification !== '';
  const ramp = hasValue ? rampFor(classification) : null;
  // No classification (a draft): neutral words, never a severity hue, never a score.
  // An unknown key: label() reports it and returns "Unknown ({key})", shown neutral.
  const text = hasValue ? label(CLASSIFICATION_LABELS, classification) : 'Not classified';
  const Icon = ramp ? ramp.Icon : null;
  return (
    <span ref={ref} className={cn(BADGE_BASE, ramp ? ramp.hue : NEUTRAL_BADGE, className)} {...props}>
      {Icon ? <Icon aria-hidden="true" focusable="false" fill="currentColor" className="size-3 shrink-0" /> : null}
      <span>{text}</span>
      {provisional && hasValue ? <ProvisionalMark /> : null}
    </span>
  );
}

/**
 * The score band as neutral text, "Score band: {classification label}", with
 * no status hue: shown after SeverityBadge while a Critical Failure flag
 * overrides the effective severity.
 */
// @spec UI-DS-STATUS-016
export function ScoreBand({ classification, className, ref, ...props }) {
  return (
    <span ref={ref} data-slot="score-band" className={cn('text-sm text-text', className)} {...props}>
      {`Score band: ${label(CLASSIFICATION_LABELS, classification)}`}
    </span>
  );
}
