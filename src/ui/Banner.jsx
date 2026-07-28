// Banner: persistent message for a condition that holds until it is
// resolved. No timeout and no dismiss control: its owner removes it. The
// danger variant is an alert.
import { CircleCheck, Info, OctagonAlert, TriangleAlert } from 'lucide-react';
import { cn } from './cn.js';

const VARIANTS = Object.freeze({
  info: { Icon: Info, role: 'status', tone: 'border-status-info-fg bg-status-info-bg', ink: 'text-status-info-fg' },
  success: {
    Icon: CircleCheck,
    role: 'status',
    tone: 'border-status-success-fg bg-status-success-bg',
    ink: 'text-status-success-fg',
  },
  warning: {
    Icon: TriangleAlert,
    role: 'status',
    tone: 'border-status-warning-fg bg-status-warning-bg',
    ink: 'text-status-warning-fg',
  },
  danger: {
    Icon: OctagonAlert,
    role: 'alert',
    tone: 'border-status-danger-fg bg-status-danger-bg',
    ink: 'text-status-danger-fg',
  },
});

// @spec UI-DS-FEED-004, UI-DS-FEED-005, UI-DS-FEED-006
export function Banner({ variant = 'info', title, children, actions, className, ref, ...props }) {
  const style = Object.hasOwn(VARIANTS, variant) ? VARIANTS[variant] : VARIANTS.info;
  const { Icon } = style;
  return (
    <div
      ref={ref}
      role={style.role}
      {...props}
      className={cn('flex items-start gap-3 rounded-lg border px-4 py-3 text-sm', style.tone, className)}
    >
      {/* A 20 px box (one text-sm line) centres the 16 px icon on the first
          line with no off-scale margin (UI-DS-STYLE-007). */}
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
        <Icon aria-hidden="true" focusable="false" className={cn('size-4', style.ink)} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div>{children}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
