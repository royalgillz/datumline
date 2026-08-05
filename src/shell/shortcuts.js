// The page-level single-key shortcut target test (shell design, Keyboard
// Shortcuts: "Page-level shortcut target"). N, the scoring form's single keys
// and the action-card letters all read this one rule together with
// useShortcutsEnabled() from preferences.js.

/** The marker a region that claims its own single keys carries on its root. */
export const SHORTCUT_REGION_ATTR = 'data-shortcut-region';

// Input types that take no typed text; every other input type is a text field.
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden']);

function isTextField(el) {
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has((el.getAttribute('type') || 'text').toLowerCase());
  return el.isContentEditable || (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false');
}

/**
 * True when a page-level single-key shortcut may act on a key event's target:
 * not a text field, not inside a region carrying SHORTCUT_REGION_ATTR, not
 * inside an open modal dialog or sheet.
 * @spec UI-NAV-KEY-001, UI-DS-A11Y-009
 */
export function isPageShortcutTarget(target) {
  if (!target || typeof target.closest !== 'function') return true;
  if (isTextField(target)) return false;
  if (target.closest(`[${SHORTCUT_REGION_ATTR}]`)) return false;
  return !target.closest('[role="dialog"][aria-modal="true"]');
}
