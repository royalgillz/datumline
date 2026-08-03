// StatusPill: a workflow status as a neutral pill with a stage icon. Never
// coloured by the evaluation's outcome or classification.
import { Pencil, Inbox, RotateCcw, Users, CheckCheck, Lock } from 'lucide-react';
import { cn } from './cn.js';
import { STATUS_LABELS, label } from './labels.js';

const STAGE_ICONS = Object.freeze({
  draft: Pencil,
  submitted: Inbox,
  returned: RotateCcw,
  assigned_ops: Users,
  coaching_delivered: CheckCheck,
  closed: Lock,
});

// @spec UI-DS-STATUS-001, UI-DS-STATUS-002, UI-DS-STATUS-008, UI-DS-STATUS-009, UI-DS-LABEL-015
export function StatusPill({ status, short = false, className, ref, ...props }) {
  // An unlabelled key reads "Unknown ({key})" (label() reports it) and gets no stage icon.
  const known = typeof status === 'string' && Object.hasOwn(STATUS_LABELS, status);
  const text = label(STATUS_LABELS, status, { short });
  const Icon = known && Object.hasOwn(STAGE_ICONS, status) ? STAGE_ICONS[status] : null;
  return (
    <span
      ref={ref}
      {...props}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs leading-4 font-medium',
        'text-neutral-pill-fg bg-neutral-pill-bg',
        className,
      )}
    >
      {Icon ? <Icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" /> : null}
      <span>{text}</span>
    </span>
  );
}
