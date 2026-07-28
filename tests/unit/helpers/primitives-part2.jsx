// Shared helpers for the area 4 primitive tests (status encodings, overlays,
// feedback, entity links and brand marks). Test data only.
//
// Component contracts these tests assume (props named here are the API the
// implementation provides):
//   ClassificationBadge  { classification }            meets_standard | medium | high | critical | null
//   SeverityBadge        { severity, criticalFailureOverride }
//   StatusPill           { status }
//   FlagTag              { code, name, kind }           kind red_flag | critical_failure
//   Dialog               { trigger, title, description, children }
//   ConfirmDialog        { trigger, title, description, confirmLabel, onConfirm }
//   Sheet                { trigger, title, description, children }
//   Tooltip              { content, children } inside TooltipProvider
//   useToast()           returns { toast({ variant: 'success' | 'info' | 'error', title, description }) }
//   Banner               { variant: 'info' | 'success' | 'warning' | 'danger', title, children }
//   EmptyState           { variant: 'all-clear' | 'no-results' | 'no-access' | 'error', title,
//                          description, nextDeadline, onClearFilters, error, onRetry }
//   PreservedText        { text, title, onDismiss }
//   EntityLink           { type, id, focus, extra, label }
//   SessionProvider      { value: { user, capabilities, branding, environmentName } }
//                        (EntityLink tests also wrap in HashRouterProvider)
//   BrandMark            { size, tone: 'color' | 'mono' }
import { vi } from 'vitest';

// True when the element holds the named shape or stage icon, drawn either as
// a lucide-react icon (class "lucide-{name}") or as an element marked
// data-icon="{name}".
export function hasIcon(el, name) {
  return Boolean(el.querySelector(`svg.lucide-${name}, [data-icon="${name}"]`));
}

export function iconCount(el) {
  return el.querySelectorAll('svg, [data-icon]').length;
}

// The semantic colour tokens an element and its descendants reference,
// through Tailwind utilities (for example "text-status-danger-fg") or inline
// styles (for example "var(--status-danger-fg)").
export function tokenText(el) {
  return el.outerHTML;
}

export const SEVERITY_HUES = /status-(success|warning|high|danger|info)/;

// Element whose font is the ID font (monospace): a font-mono utility or an
// inline monospace font stack.
export function isMonospace(el) {
  const cls = typeof el.className === 'string' ? el.className : '';
  if (/\bfont-mono\b/.test(cls)) return true;
  const family = (el.style && el.style.fontFamily) || '';
  return /monospace/i.test(family);
}

export function closestMonospace(el, stop) {
  let node = el;
  while (node && node !== stop.parentElement) {
    if (node.nodeType === 1 && isMonospace(node)) return node;
    node = node.parentElement;
  }
  return null;
}

// jsdom has no ResizeObserver; Radix popper-based overlays (Tooltip) need one.
export function installResizeObserverStub() {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

// Replaces navigator.clipboard with a writeText mock. Call after
// userEvent.setup(), which installs its own clipboard stub.
export function mockClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText, readText: vi.fn().mockResolvedValue('') },
    configurable: true,
    writable: true,
  });
  return writeText;
}
