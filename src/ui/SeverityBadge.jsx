// SeverityBadge: the effective severity on the classification ramp,
// prefixed "Severity", with "(Critical Failure override)" when a Critical
// Failure flag forced it.
import { cn } from './cn.js';
import { CLASSIFICATION_LABELS, label } from './labels.js';
import { BADGE_BASE, NEUTRAL_BADGE, ProvisionalMark, rampFor } from './ClassificationBadge.jsx';

// `provisional` marks a severity computed from a draft or from a scoring form with a rubric unrated.
// @spec UI-DS-STATUS-006, UI-DS-STATUS-007, UI-DS-STATUS-015
export function SeverityBadge({ severity, criticalFailureOverride = false, provisional = false, className, ref, ...props }) {
  const hasValue = severity !== null && severity !== undefined && severity !== '';
  const ramp = hasValue ? rampFor(severity) : null;
  const word = hasValue ? label(CLASSIFICATION_LABELS, severity) : 'Not classified';
  const Icon = ramp ? ramp.Icon : null;
  return (
    <span ref={ref} className={cn(BADGE_BASE, ramp ? ramp.hue : NEUTRAL_BADGE, className)} {...props}>
      {Icon ? <Icon aria-hidden="true" focusable="false" fill="currentColor" className="size-3 shrink-0" /> : null}
      <span>
        {`Severity: ${word}`}
        {criticalFailureOverride && hasValue ? ' (Critical Failure override)' : null}
      </span>
      {provisional && hasValue ? <ProvisionalMark /> : null}
    </span>
  );
}
