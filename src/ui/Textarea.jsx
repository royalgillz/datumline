// Textarea: every multiline field. Starts at 3 lines, grows with its content
// up to 8 lines, then scrolls. Shows "3,812 of 4,000" from 90% of the server
// limit and refuses input beyond it. A minimum length shows "At least N
// characters" and is enforced on trimmed text through the element's validity,
// as the server counts it. Enter inserts a new line while no slash-insert list
// is open; Ctrl+Enter is left to the owning form. The optional `slashInsert`
// prop adds the snippet picker (design-system design, Slash insert): the
// owning form supplies the options and the text, the field owns typing, keys,
// selection and accessibility.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from './cn.js';
import { FieldHint, useFieldControl } from './Field.jsx';
import { CONTROL_CLASSES } from './Input.jsx';

const MIN_LINES = 3;
const MAX_LINES = 8;
const COUNTER_FROM = 0.9;
const SLASH_HINT = 'Type / to insert a snippet.';
const NO_MATCH = 'No snippets match';
// The characters after which a typed "/" opens the list (besides the start of the field).
const SLASH_OPENERS = new Set([' ', '\t', '\n', '\r']);

const COUNT_FORMAT = new Intl.NumberFormat('en-US');

// A character count with thousands separators ("3,812").
function count(n) {
  return COUNT_FORMAT.format(Number(n));
}

function assignRef(ref, node) {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

// Sizes the textarea between 3 and 8 lines of its own line height. Without
// layout (no computed line height), the rows attribute alone applies.
function autoGrow(el) {
  if (!el || typeof window === 'undefined') return;
  const cs = window.getComputedStyle(el);
  const line = parseFloat(cs.lineHeight);
  if (!Number.isFinite(line) || line <= 0) return;
  const padding = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) || 0;
  const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) || 0;
  el.style.height = 'auto';
  const content = el.scrollHeight;
  if (!content) {
    el.style.height = '';
    return;
  }
  const min = line * MIN_LINES + padding;
  const max = line * MAX_LINES + padding;
  const inner = Math.min(Math.max(content, min), max);
  el.style.height = `${inner + (cs.boxSizing === 'border-box' ? border : 0) - (cs.boxSizing === 'border-box' ? 0 : padding)}px`;
  el.style.overflowY = content > max + 1 ? 'auto' : 'hidden';
}

function applyMinLength(el, minLength) {
  if (!el) return;
  if (!minLength) {
    el.setCustomValidity('');
    return;
  }
  const raw = el.value;
  const tooShort = raw.length > 0 && raw.trim().length < minLength;
  el.setCustomValidity(tooShort ? `Enter at least ${count(minLength)} characters.` : '');
}

/** Write `value` so React's change tracking sees it, and report it as one input event. */
function setValueAsInput(el, value) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  // Wrappers on the element (React's value tracker, a test driver) see a write of the unchanged text; the
  // prototype write then changes it behind React's tracker, so the input event reaches onChange.
  el.value = el.value; // eslint-disable-line no-self-assign
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function optionsFor(slashInsert, query) {
  const options = slashInsert.getOptions(query);
  return Array.isArray(options) ? options : [];
}

/**
 * The slash-insert state and handlers for one Textarea. `slash` is null while
 * the list is closed, else `{ start, query, options, active, refusal }`, where
 * `start` is the index of the "/" and `active` is -1 when there is no option.
 * @spec UI-DS-FORM-032, UI-DS-FORM-033, UI-DS-FORM-035, UI-DS-FORM-036, UI-DS-FORM-037, UI-DS-FORM-038, UI-DS-FORM-039
 * @spec UI-DS-FORM-040, UI-DS-FORM-041, UI-DS-FORM-042, UI-DS-FORM-043, UI-DS-FORM-044, UI-DS-FORM-045
 */
function useSlashInsert(slashInsert, fieldRef, { limit, inert }) {
  const [slash, setSlashState] = useState(null);
  const slashRef = useRef(null); // the same state, read synchronously by the key handlers
  const pendingSlash = useRef(null); // the index a "/" keydown will land at, when it may open the list
  const setSlash = useCallback((next) => {
    slashRef.current = next;
    setSlashState(next);
  }, []);
  const close = useCallback(() => {
    if (slashRef.current) setSlash(null);
  }, [setSlash]);

  // Escape is taken before any document-level listener (a Dialog or Sheet closes on one), so it never reaches them.
  useEffect(() => {
    if (!slash) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.target !== fieldRef.current || !slashRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [slash, fieldRef, close]);

  if (!slashInsert) return { slash: null };

  /** After an edit: open on a typed "/", or follow the query, or close. */
  function afterChange(el) {
    const caret = el.selectionStart;
    const collapsed = caret === el.selectionEnd;
    const pending = pendingSlash.current;
    pendingSlash.current = null;
    const current = slashRef.current;
    if (!current) {
      if (pending !== null && collapsed && el.value[pending] === '/' && caret === pending + 1) {
        const options = optionsFor(slashInsert, '');
        setSlash({ start: pending, query: '', options, active: options.length ? 0 : -1, refusal: null });
      }
      return;
    }
    const query = el.value.slice(current.start + 1, caret);
    if (!collapsed || el.value[current.start] !== '/' || caret < current.start + 1 || /[\r\n]/.test(query)) {
      close();
      return;
    }
    if (query === current.query) return;
    const options = optionsFor(slashInsert, query);
    setSlash({ ...current, query, options, active: options.length ? 0 : -1, refusal: null });
  }

  /** After a caret move with no edit: close once the caret leaves the "/" and its query. */
  function afterCaretMove(el) {
    const current = slashRef.current;
    if (!current) return;
    const caret = el.selectionStart;
    const end = current.start + 1 + current.query.length;
    if (caret !== el.selectionEnd || caret < current.start + 1 || caret > end || el.value[current.start] !== '/') close();
  }

  function choose(index) {
    const current = slashRef.current;
    const el = fieldRef.current;
    const option = current?.options[index];
    if (!option || !el) return;
    // onSelect has no side effect: the form records a use only through onInserted, after the text went in.
    const result = slashInsert.onSelect(option.id, current.query) ?? {};
    const text = String(result.text ?? '');
    const unfilled = Array.isArray(result.unfilled) ? result.unfilled : [];
    const end = current.start + 1 + current.query.length;
    const next = el.value.slice(0, current.start) + text + el.value.slice(end);
    if (limit !== undefined && next.length > limit) {
      const refusal = `This snippet does not fit in the space left: ${count(next.length - limit)} characters over.`;
      setSlash({ ...current, active: index, refusal });
      return;
    }
    setSlash(null);
    pendingSlash.current = null;
    setValueAsInput(el, next);
    const at = unfilled.length ? text.indexOf(unfilled[0]) : -1;
    if (at >= 0) el.setSelectionRange(current.start + at, current.start + at + String(unfilled[0]).length);
    else el.setSelectionRange(current.start + text.length, current.start + text.length);
    slashInsert.onInserted?.(option.id, { text, unfilled });
  }

  function onKeyDown(event) {
    const el = event.currentTarget;
    const composing = event.nativeEvent?.isComposing || event.keyCode === 229;
    const current = slashRef.current;
    if (!current) {
      const at = el.selectionStart;
      const opens =
        event.key === '/' && !composing && !inert && !event.ctrlKey && !event.metaKey && !event.altKey && (at === 0 || SLASH_OPENERS.has(el.value[at - 1]));
      pendingSlash.current = opens ? at : null;
      return;
    }
    if (composing) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const total = current.options.length;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && plain && total > 0) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSlash({ ...current, active: (current.active + step + total) % total, refusal: null });
    } else if (event.key === 'Enter' && plain) {
      if (current.active >= 0) {
        event.preventDefault();
        choose(current.active);
      } else {
        close(); // the new line goes in as usual
      }
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      close(); // left to the owning form's submit
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      close();
    }
  }

  return {
    slash,
    afterChange,
    afterCaretMove,
    choose,
    onKeyDown,
    close,
    clearPending: () => {
      pendingSlash.current = null;
    },
  };
}

/** The slash-insert list beneath the field: an e2 layer on --surface-raised. */
function SnippetList({ id, optionId, slash, onChoose }) {
  return (
    <div
      role="listbox"
      id={id}
      aria-label="Snippets"
      // At most 8 options (72 px each, padding and border included) before it scrolls.
      className="absolute top-full left-0 z-50 mt-1 flex max-h-[586px] w-full flex-col overflow-y-auto rounded-lg border border-border bg-surface-raised p-1 text-text shadow-e2"
    >
      {slash.refusal ? <p className="px-3 py-2 text-small font-medium text-status-danger-fg">{slash.refusal}</p> : null}
      {slash.options.length === 0 ? <p className="px-3 py-2 text-small text-muted">{NO_MATCH}</p> : null}
      {slash.options.map((option, index) => (
        <div
          key={option.id}
          id={optionId(index)}
          role="option"
          aria-selected={index === slash.active}
          // A pointer press keeps focus in the field.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(index)}
          className="flex min-h-18 shrink-0 cursor-default flex-col rounded-md px-3 py-2 select-none hover:bg-bg aria-selected:bg-brand-subtle"
        >
          <span className="truncate text-body-strong">{option.title}</span>
          <span className="line-clamp-2 text-small text-muted">{option.preview}</span>
        </div>
      ))}
    </div>
  );
}

// @spec UI-DS-FORM-005, UI-DS-FORM-007, UI-DS-FORM-008, UI-DS-FORM-009, UI-DS-FORM-010, UI-DS-FORM-011, UI-DS-FORM-012, UI-DS-FORM-013
// @spec UI-DS-FORM-031, UI-DS-FORM-034, UI-DS-FORM-046, UI-DS-FORM-047, UI-DS-FORM-048, UI-DS-FORM-053
export function Textarea({
  maxLength,
  minLength,
  value,
  defaultValue,
  onChange,
  onKeyDown,
  onKeyUp,
  onMouseUp,
  onSelect,
  onBlur,
  onFocus,
  onPaste,
  slashInsert,
  rows = MIN_LINES,
  className,
  ref,
  ...props
}) {
  const controlled = value !== undefined;
  const [uncontrolledLength, setUncontrolledLength] = useState(() => String(defaultValue ?? '').length);
  const length = controlled ? String(value ?? '').length : uncontrolledLength;
  const limit = Number(maxLength) > 0 ? Number(maxLength) : undefined;
  const minimum = Number(minLength) > 0 ? Number(minLength) : undefined;
  const showCounter = limit !== undefined && length >= Math.ceil(limit * COUNTER_FROM);

  const baseId = useId();
  const minHintId = minimum ? `${baseId}-min` : undefined;
  const counterId = showCounter ? `${baseId}-count` : undefined;
  // The slash hint shows only below the focused field (UI-DS-FORM-053).
  const [focused, setFocused] = useState(false);
  const slashHintId = slashInsert && focused ? `${baseId}-slash` : undefined;
  const fieldProps = useFieldControl('Textarea', props, [slashHintId, minHintId, counterId]);

  const innerRef = useRef(null);
  const setRefs = useCallback(
    (node) => {
      innerRef.current = node;
      assignRef(ref, node);
    },
    [ref],
  );

  const slashApi = useSlashInsert(slashInsert, innerRef, { limit, inert: Boolean(props.disabled || props.readOnly) });
  const slash = slashApi.slash;
  const listId = `${baseId}-snippets`;
  const optionId = (index) => `${baseId}-snippet-${index}`;

  useLayoutEffect(() => {
    autoGrow(innerRef.current);
    applyMinLength(innerRef.current, minimum);
  });

  function handleChange(event) {
    const el = event.target;
    if (limit !== undefined && el.value.length > limit) el.value = el.value.slice(0, limit);
    if (!controlled) setUncontrolledLength(el.value.length);
    applyMinLength(el, minimum);
    autoGrow(el);
    if (onChange) onChange(event);
    slashApi.afterChange?.(el);
  }

  const valueProps = controlled ? { value: value ?? '' } : { defaultValue };
  const slashProps = slashInsert
    ? {
        'aria-autocomplete': 'list',
        'aria-controls': slash ? listId : undefined,
        'aria-activedescendant': slash && slash.active >= 0 ? optionId(slash.active) : undefined,
        onKeyDown: (event) => {
          slashApi.onKeyDown(event);
          onKeyDown?.(event);
        },
        onKeyUp: (event) => {
          slashApi.afterCaretMove(event.currentTarget);
          onKeyUp?.(event);
        },
        onMouseUp: (event) => {
          slashApi.afterCaretMove(event.currentTarget);
          onMouseUp?.(event);
        },
        onSelect: (event) => {
          slashApi.afterCaretMove(event.currentTarget);
          onSelect?.(event);
        },
        onFocus: (event) => {
          setFocused(true);
          onFocus?.(event);
        },
        onBlur: (event) => {
          setFocused(false);
          slashApi.close();
          onBlur?.(event);
        },
        onPaste: (event) => {
          slashApi.clearPending();
          onPaste?.(event);
        },
      }
    : { onKeyDown, onKeyUp, onMouseUp, onSelect, onBlur, onFocus, onPaste };

  let announcement = '';
  if (slash) announcement = slash.refusal ?? (slash.options.length ? `${slash.options.length} snippets available` : NO_MATCH);

  const field = (
    <textarea
      ref={setRefs}
      data-slot="textarea"
      rows={rows}
      maxLength={limit}
      {...valueProps}
      {...props}
      {...fieldProps}
      {...slashProps}
      onChange={handleChange}
      className={cn(CONTROL_CLASSES, 'block resize-none py-2 leading-5', className)}
    />
  );

  return (
    <div data-slot="textarea-wrapper" className="flex flex-col gap-1">
      {slashInsert ? (
        <div className="relative">
          {field}
          {slash ? <SnippetList id={listId} optionId={optionId} slash={slash} onChoose={slashApi.choose} /> : null}
          <span aria-live="polite" className="sr-only">
            {announcement}
          </span>
        </div>
      ) : (
        field
      )}
      {slashHintId ? <FieldHint id={slashHintId}>{SLASH_HINT}</FieldHint> : null}
      {minimum || showCounter ? (
        <div className="flex items-start justify-between gap-3 text-xs leading-4 font-medium text-muted">
          {minimum ? <span id={minHintId}>{`At least ${count(minimum)} characters`}</span> : <span />}
          {showCounter ? (
            <span id={counterId} className="tabular-nums">{`${count(length)} of ${count(limit)}`}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
