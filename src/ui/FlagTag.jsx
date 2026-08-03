// FlagTag: a flag as an outline tag holding its code and name, with its
// severity stated as text. Critical Failure uses the danger outline, Red
// Flag the high outline. The kind word comes from FLAG_KIND_LABELS through
// label(), which also reports an unknown kind; this file holds only the hues.
import { cn } from './cn.js';
import { FLAG_KIND_LABELS, label } from './labels.js';

const FLAG_KIND_STYLE = Object.freeze({
  critical_failure: { hue: 'border-status-danger-fg', ink: 'text-status-danger-fg' },
  red_flag: { hue: 'border-status-high-fg', ink: 'text-status-high-fg' },
});

// @spec UI-DS-STATUS-001, UI-DS-STATUS-002, UI-DS-STATUS-010, UI-DS-STATUS-011, UI-DS-STATUS-012, UI-DS-STATUS-013, UI-DS-LABEL-012, UI-DS-LABEL-013, UI-DS-LABEL-023
export function FlagTag({ code, name, kind, className, ref, ...props }) {
  const style = typeof kind === 'string' && Object.hasOwn(FLAG_KIND_STYLE, kind) ? FLAG_KIND_STYLE[kind] : null;
  // An unknown kind reads "Unknown ({kind})" in muted text.
  const word = label(FLAG_KIND_LABELS, kind);
  return (
    <span
      ref={ref}
      {...props}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs leading-4 font-medium',
        style ? style.hue : 'border-control',
        className,
      )}
    >
      <span className={style ? style.ink : 'text-muted'}>{word}</span>
      <span aria-hidden="true" className="text-muted">
        {'·'}
      </span>
      <span>
        {code}
        {name ? ` ${name}` : null}
      </span>
    </span>
  );
}
