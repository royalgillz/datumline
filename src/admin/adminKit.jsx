// The building blocks of the administration screens (administration design,
// Shared Conventions): the row overflow menu, the destructive confirmation,
// the create and edit Sheet registered with the unsaved-changes registry, the
// one send of every write with its result kinds, the program checklist with
// its Inactive tag and the Status filter that writes the list URL.
import { useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';

import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useRouter } from '../shell/router.jsx';
import { useUnsavedChanges, useUnsavedChangesGuard } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { RequestId } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { Select } from '../ui/Select.jsx';
import { Sheet } from '../ui/Sheet.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { adminListQuery } from './adminLists.js';

export const STALE_MESSAGE = 'This record changed while you were editing. Review it and save again.';
const REASON_MIN_LENGTH = 10;

// ---------------------------------------------------------------------------
// Sends

/**
 * The result of one administration send, read once so every screen branches
 * on the same kinds: `success` (the answer's `data` as `record`), `fields`
 * (422, messages by body path), `stale` (409 STALE_VERSION with the server's
 * `latest`), `referenced` (409 ENTITY_REFERENCED with its `details`) and
 * `error` (any other refusal; `code` and `details` kept).
 */
export function adminSendResult(outcome) {
  const base = { kind: 'error', record: null, fields: {}, latest: null, details: {}, message: null, requestId: null, code: null };
  if (!outcome?.error) return { ...base, kind: 'success', record: outcome?.data ?? null };
  const error = outcome.error;
  const failed = { ...base, code: error.code ?? null, details: error.details ?? {}, message: error.message ?? null, requestId: error.requestId ?? null };
  if (error.code === 'VALIDATION_FAILED') return { ...failed, kind: 'fields', fields: { ...(error.fields ?? {}) } };
  if (error.code === 'STALE_VERSION') return { ...failed, kind: 'stale', latest: error.details?.latest ?? null };
  if (error.code === 'ENTITY_REFERENCED') return { ...failed, kind: 'referenced' };
  return failed;
}

/**
 * `send({ path, body })`: one POST through the client data layer with a fresh
 * `Idempotency-Key`, answered as an adminSendResult. `query: true` sends a
 * query (read-only, no key).
 * @spec UI-ADMIN-SHEET-003, UI-ADMIN-SHEET-004, UI-ADMIN-SHEET-005
 */
export function useAdminWrite() {
  const { boot } = useShellBoot();
  return async function send({ path, body, query = false }) {
    if (!boot) return adminSendResult({ error: { code: 'NOT_READY', message: 'Nothing can be saved until your workspace has loaded.' } });
    const options = query ? undefined : { idempotencyKey: crypto.randomUUID() };
    try {
      const answer = await boot.post(path, body, options);
      return adminSendResult({ data: answer?.data ?? null });
    } catch (error) {
      return adminSendResult({ error });
    }
  };
}

/** "recurrenceCases" as "recurrence cases": the reference kinds are an open list of collection names. */
const kindWords = (kind) => kind.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

/** The counts of a 409 ENTITY_REFERENCED, as "3 evaluations, 1 recurrence cases". */
export function referenceCounts(details) {
  const byKind = details?.byKind ?? details?.references?.byKind ?? details?.references ?? {};
  return Object.entries(byKind)
    .filter(([, count]) => Number(count) > 0)
    .map(([kind, count]) => `${count} ${kindWords(kind)}`)
    .join(', ');
}

/** The text a refused send shows: the server's message, with the reference counts of ENTITY_REFERENCED. */
export function adminResultMessage(result) {
  if (!result || result.kind === 'success') return null;
  if (result.kind === 'stale') return STALE_MESSAGE;
  const message = result.message ?? 'The change was not saved. Try again.';
  if (result.kind !== 'referenced') return message;
  const counts = referenceCounts(result.details);
  return counts ? `${message} (${counts})` : message;
}

/** A refused send above a form or in a dialog: the message, and the request ID of an unexpected error. */
export function AdminNotice({ result }) {
  const text = adminResultMessage(result);
  if (!text) return null;
  return (
    <Banner variant={result.kind === 'stale' ? 'warning' : 'danger'}>
      {text}
      {result.kind === 'error' && result.requestId ? (
        <>
          {' '}
          <RequestId requestId={result.requestId} />
        </>
      ) : null}
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// Tags, menus and confirmations

/** The record status tag of every list (design-system RecordStatusTag), kept here for the administration screens' imports. */
export { RecordStatusTag };

/**
 * The row overflow menu "More actions for {label}"; nothing when no item is
 * allowed. An item with `overlay: true` opens a Sheet or dialog, which takes
 * focus, so the menu does not hand focus back to its trigger.
 * @spec UI-ADMIN-LIST-003, UI-DS-PAGE-010
 */
export function RowMenu({ label, items }) {
  const keepFocus = useRef(false);
  if (!items || items.length === 0) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label={`More actions for ${label}`} size={32}>
          <Ellipsis aria-hidden="true" focusable="false" className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(event) => {
          if (keepFocus.current) event.preventDefault();
          keepFocus.current = false;
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item.key}
            onSelect={() => {
              keepFocus.current = Boolean(item.overlay);
              item.onSelect?.();
            }}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The confirmation of a Delete, Remove or Deactivate: "{action} {label}?",
 * the effect, an optional "Reason" (`withReason` true or 'optional', or
 * 'required' with at least 10 characters) and a confirm button reading the
 * action. `onConfirm({ reason })` returns the send result; a refusal stays in
 * the dialog. `onCancel` runs whenever the dialog closes; Cancel sends nothing.
 * @spec UI-ADMIN-LIST-004, UI-ADMIN-SHEET-005
 */
export function ConfirmAction({ open, action, label, effect, withReason = false, onConfirm, onCancel }) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const [result, setResult] = useState(null);
  const required = withReason === 'required';
  async function confirm() {
    const text = reason.trim();
    if (required && text.length < REASON_MIN_LENGTH) {
      setReasonError(`Enter at least ${REASON_MIN_LENGTH} characters.`);
      return false;
    }
    setReasonError(null);
    const answer = await onConfirm?.({ reason: text || undefined });
    if (answer && answer.kind !== 'success') {
      setResult(answer);
      if (answer.kind === 'fields' && answer.fields.reason) setReasonError(answer.fields.reason);
      return false;
    }
    return true;
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => (next ? undefined : onCancel?.())}
      title={`${action} ${label}?`}
      description={effect}
      confirmLabel={action}
      confirmVariant="danger"
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-4">
        <AdminNotice result={result} />
        {withReason ? (
          <Field label="Reason" required={required} error={reasonError}>
            <Textarea value={reason} minLength={required ? REASON_MIN_LENGTH : undefined} onChange={(event) => setReason(event.target.value)} />
          </Field>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

// ---------------------------------------------------------------------------
// Program choices and the Status filter

/**
 * Every program as a checkbox (Active and Inactive), each Inactive one with
 * its "Inactive" tag in the same row. `value` lists the checked codes.
 * @spec UI-ADMIN-PROG-004, MDATA-PLIFE-015
 */
export function ProgramChoices({ programs, value, onChange, legend = 'Programs', error }) {
  const checked = new Set(value ?? []);
  const codeOf = (program) => program.code ?? program.id;
  const sorted = [...(programs ?? [])].sort((a, b) => codeOf(a).localeCompare(codeOf(b)));
  function toggle(code, on) {
    const next = new Set(checked);
    if (on) next.add(code);
    else next.delete(code);
    onChange?.(sorted.map(codeOf).filter((c) => next.has(c)));
  }
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-muted">{legend}</legend>
      {sorted.map((program) => {
        const code = codeOf(program);
        return (
          <Field
            key={code}
            label={
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{code}</span>{' '}
                <span>{program.name}</span>
                {program.status === 'inactive' ? (
                  <>
                    {' '}
                    <RecordStatusTag status="inactive" />
                  </>
                ) : null}
              </span>
            }
          >
            <Checkbox checked={checked.has(code)} onCheckedChange={(on) => toggle(code, on === true)} />
          </Field>
        );
      })}
      {error ? <p className="text-sm font-medium text-status-danger-fg">{error}</p> : null}
    </fieldset>
  );
}

/**
 * The "Status" filter of an administration list. Picking a choice writes the
 * list URL through adminListQuery with a replacing navigation (the first
 * option is the default and carries no parameter), then calls `onChange`.
 * `listName` names the list for adminListQuery (the route ID by default).
 * @spec UI-ADMIN-LIST-002
 */
export function StatusFilter({ value, options, onChange, listName }) {
  const { location, match, navigate } = useRouter();
  const fallback = options?.[0]?.value;
  function pick(next) {
    const status = next === fallback ? null : next;
    navigate(`${location.path}${adminListQuery(listName ?? match?.routeId, { ...(location.query ?? {}), status })}`, { replace: true });
    onChange?.(next);
  }
  return (
    <Field label="Status" className="w-48">
      <Select value={value ?? fallback} onValueChange={pick} options={options} />
    </Field>
  );
}

// ---------------------------------------------------------------------------
// The create and edit Sheet

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isEmpty = (value) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

/** At a required field left empty, what to do, never the server's format wording (UI-ADMIN-SHEET-006). */
function shownError(field, message, value) {
  if (!message || !field.required || !isEmpty(value)) return message;
  return field.emptyMessage ?? `Enter ${String(field.label).toLowerCase()}.`;
}

/** The message of `fields` for one form field: its own path or the first path under it. */
function fieldError(fields, name) {
  if (fields[name]) return fields[name];
  const key = Object.keys(fields).find((path) => path.startsWith(`${name}.`));
  return key ? fields[key] : undefined;
}

function FieldControl({ field, value, setValue, error }) {
  if (field.type === 'custom') return field.render({ value, setValue, error });
  if (field.type === 'programs') {
    return <ProgramChoices programs={field.programs} value={value} onChange={setValue} legend={field.label} error={error} />;
  }
  let control;
  if (field.type === 'textarea') control = <Textarea value={value ?? ''} onChange={(event) => setValue(event.target.value)} />;
  else if (field.type === 'select') control = <Select value={value ?? ''} onValueChange={setValue} options={field.options ?? []} />;
  else {
    control = (
      <Input
        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
        value={value ?? ''}
        onChange={(event) => setValue(field.type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)}
      />
    );
  }
  return (
    <Field label={field.label} hint={field.hint} required={field.required} error={error}>
      {control}
    </Field>
  );
}

/**
 * A create or edit Sheet: `title` ("New {kind}" or "Edit {label}"), one
 * control per `fields` entry (`{ name, label, type?: 'text' | 'textarea' |
 * 'number' | 'date' | 'select' | 'programs' | 'custom', options?, programs?,
 * required?, hint?, render? }`) and "Save". `onSubmit(values, { changed })`
 * sends and returns the adminSendResult (nothing when there is nothing to
 * send): success closes the Sheet; a 422 shows each message at its field; a
 * stale or referenced refusal shows its notice; the typed values stay. The
 * Sheet registers as `admin:{kind}:{registerId or record id or "new"}`,
 * labelled by its title, with `recordKey` (the record's read path), dirty
 * once a value differs from `initial`.
 * @spec UI-ADMIN-SHEET-001, UI-ADMIN-SHEET-002, UI-ADMIN-SHEET-003, UI-ADMIN-SHEET-004, UI-ADMIN-SHEET-005, UI-NAV-DIRTY-003, UI-ADMIN-SHEET-006
 */
export function AdminSheet({ kind, record, title, fields, initial, onSubmit, onClose, registerId, recordKey, description }) {
  const [values, setValues] = useState(() => ({ ...(initial ?? {}) }));
  const [errors, setErrors] = useState({});
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const saved = useRef(false);
  const confirm = useUnsavedChangesGuard();
  const id = `admin:${kind}:${registerId ?? record?.id ?? 'new'}`;
  const changed = Object.fromEntries(fields.filter((f) => !same(values[f.name], initial?.[f.name])).map((f) => [f.name, values[f.name]]));
  const dirty = !saved.current && Object.keys(changed).length > 0;

  async function submit() {
    if (busy) return { kind: 'error' };
    setBusy(true);
    const answer = await onSubmit?.(values, { changed });
    setBusy(false);
    if (!answer || answer.kind === 'success') {
      saved.current = true;
      onClose?.();
      return answer ?? { kind: 'success' };
    }
    const fieldMessages = answer.kind === 'fields' ? answer.fields : {};
    const shown = {};
    for (const f of fields) {
      const message = shownError(f, fieldError(fieldMessages, f.name), values[f.name]);
      if (message) shown[f.name] = message;
    }
    setErrors(shown);
    const unplaced = Object.entries(fieldMessages).filter(([path]) => !fields.some((f) => path === f.name || path.startsWith(`${f.name}.`)));
    setResult(
      answer.kind === 'fields'
        ? unplaced.length > 0
          ? { ...answer, kind: 'error', message: unplaced.map(([, message]) => message).join(' ') }
          : null
        : answer,
    );
    return answer;
  }

  useUnsavedChanges({
    id,
    label: title,
    isDirty: dirty,
    save: () =>
      submit().then((answer) => {
        if (answer.kind !== 'success') throw new Error(adminResultMessage(answer) ?? 'Not saved.');
      }),
    text: () => fields.map((f) => `${f.label}: ${typeof values[f.name] === 'string' ? values[f.name] : JSON.stringify(values[f.name] ?? '')}`).join('\n'),
    recordKey,
  });

  return (
    <Sheet
      open
      title={title}
      description={description}
      onBeforeClose={() => confirm([id])}
      onOpenChange={(open) => (open ? undefined : onClose?.())}
      footer={
        <Button onClick={submit} loading={busy}>
          Save
        </Button>
      }
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <AdminNotice result={result} />
        {fields.map((field) => (
          <FieldControl
            key={field.name}
            field={field}
            value={values[field.name]}
            error={errors[field.name]}
            setValue={(next) => setValues((prev) => ({ ...prev, [field.name]: next }))}
          />
        ))}
      </form>
    </Sheet>
  );
}
