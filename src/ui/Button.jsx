// Button and IconButton: native button elements with the variants primary,
// secondary, ghost, danger and link, the sizes 32, 36 and 40 px, type="button"
// by default, a loading state (spinner plus aria-busy), and an unavailable
// state with a reason that stays focusable (aria-disabled), describes itself
// through aria-describedby and shows the reason in a tooltip.
import { useId } from 'react';
import { cn } from './cn.js';
import { Spinner } from './Spinner.jsx';
import { Tooltip } from './Tooltip.jsx';

// The rectangular ::after layer covers the button's border box, so the
// rounded corners stay inside the hit area (a 32 px button keeps a full
// 32 by 32 px hit area, UI-DS-A11Y-017).
const BASE =
  'relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium select-none ' +
  "after:absolute after:-inset-px after:content-[''] " +
  'disabled:cursor-not-allowed disabled:bg-bg disabled:text-disabled disabled:no-underline ' +
  'aria-disabled:cursor-not-allowed aria-disabled:bg-bg aria-disabled:text-disabled aria-disabled:no-underline';

const VARIANTS = Object.freeze({
  // Disabled, a filled variant keeps its outline, so it still reads as a button (UI-DS-PRIM-019).
  primary: 'bg-brand text-on-brand hover:bg-brand/90 disabled:border disabled:border-control aria-disabled:border aria-disabled:border-control',
  secondary: 'border border-control bg-surface text-text hover:bg-bg',
  ghost: 'bg-transparent text-text hover:bg-bg',
  danger: 'bg-status-danger-fg text-on-danger hover:bg-status-danger-fg/90 disabled:border disabled:border-control aria-disabled:border aria-disabled:border-control',
  link: 'bg-transparent px-0 text-brand underline underline-offset-4 hover:decoration-2 aria-disabled:bg-transparent disabled:bg-transparent',
});

const SIZES = Object.freeze({
  32: 'h-8 px-3',
  36: 'h-9 px-4',
  40: 'h-10 px-5',
});

const ICON_SIZES = Object.freeze({
  32: 'size-8',
  36: 'size-9',
  40: 'size-10',
});

function sizeKey(size) {
  const n = Number(size);
  return n === 32 || n === 40 ? n : 36;
}

function joinIds(...ids) {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}

function ButtonBase({
  iconOnly = false,
  variant = 'primary',
  size = 36,
  loading = false,
  disabledReason,
  type = 'button',
  className,
  children,
  onClick,
  disabled,
  'aria-describedby': describedBy,
  ref,
  ...props
}) {
  const reasonId = useId();
  const unavailable = typeof disabledReason === 'string' ? disabledReason.trim() !== '' : Boolean(disabledReason);
  const key = sizeKey(size);

  function handleClick(event) {
    // Unavailable or busy: the button stays focusable but performs nothing,
    // and never submits its form.
    if (unavailable || loading) {
      event.preventDefault();
      return;
    }
    if (onClick) onClick(event);
  }

  const button = (
    <button
      ref={ref}
      type={type}
      data-slot="button"
      data-variant={variant}
      {...props}
      disabled={unavailable ? undefined : disabled}
      aria-disabled={unavailable ? 'true' : props['aria-disabled']}
      aria-busy={loading ? 'true' : undefined}
      aria-describedby={joinIds(describedBy, unavailable ? reasonId : null)}
      onClick={handleClick}
      className={cn(
        BASE,
        iconOnly ? ICON_SIZES[key] : SIZES[key],
        VARIANTS[variant] ?? VARIANTS.primary,
        iconOnly && 'px-0',
        className,
      )}
    >
      {loading ? <Spinner /> : null}
      {iconOnly && loading ? null : children}
    </button>
  );

  if (!unavailable) return button;
  return (
    <>
      <Tooltip content={disabledReason}>{button}</Tooltip>
      <span id={reasonId} hidden>
        {disabledReason}
      </span>
    </>
  );
}

/**
 * The Button look for a link that opens a route (a link is not a button, so it
 * keeps its anchor): spread onto the router's Link. Carries the Button markers
 * `data-slot="button"` and `data-variant`.
 * @spec UI-DS-PRIM-017
 */
export function buttonLinkProps({ variant = 'primary', size = 36, className } = {}) {
  return {
    'data-slot': 'button',
    'data-variant': variant,
    className: cn(BASE, SIZES[sizeKey(size)], VARIANTS[variant] ?? VARIANTS.primary, className),
  };
}

// @spec UI-DS-PRIM-004, UI-DS-PRIM-005, UI-DS-PRIM-006, UI-DS-PRIM-008, UI-DS-PRIM-009, UI-DS-PRIM-019
export function Button(props) {
  return <ButtonBase {...props} />;
}

// @spec UI-DS-PRIM-004, UI-DS-PRIM-005, UI-DS-PRIM-006, UI-DS-PRIM-007, UI-DS-PRIM-008, UI-DS-PRIM-009
export function IconButton({ variant = 'ghost', ...props }) {
  const name = props['aria-label'];
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('IconButton requires an aria-label that names its action.');
  }
  return <ButtonBase iconOnly variant={variant} {...props} />;
}
