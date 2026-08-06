// Bulk actions on the evaluation tables (work-queues design, Bulk Actions and
// Export; Module Map `src/work/BulkBar.jsx`):
//
//   BulkBar({ selection, rows, onAction, onClear })   "{n} selected" and the bulk actions for the selected statuses
//   BulkConfirmDialog({ action, rows, onConfirm, onCancel })
//       the ConfirmDialog restating the effect, collecting the shared inputs and
//       listing the "Not included" rows, which are never sent; onConfirm(body)
//   BulkResultDialog({ action, results, onOpen, onRetry, failure, sending, onClose })
//       "Applied: n" and "Not applied: m" with each row's reason and Open, or a
//       request-level failure ("Nothing was applied") with Retry when retryable
//   bulkReasonText(error, statusLabels, action?)  the reason copy of one item error
import { useMemo, useRef, useState } from 'react';

import { isHighOrCritical } from '../domain/classification.js';
import { attemptLiveState, eligibleOwnersFor } from '../domain/sla.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Combobox } from '../ui/Combobox.jsx';
import { ConfirmDialog, Dialog } from '../ui/Dialog.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { Field } from '../ui/Field.jsx';
import { ACTION_LABELS, label, LIVE_STATE_LABELS, STATUS_LABELS } from '../ui/labels.js';
import { Textarea } from '../ui/Textarea.jsx';
import { useServerNow } from './useServerNow.js';

/** The bulk actions in bar order, the status each acts on and the single action each maps to. */
export const BULK_ACTIONS = Object.freeze(['bulkAssignToOperations', 'bulkAcceptCoaching']);
const EXPECTED_STATUS = Object.freeze({
  bulkAssignToOperations: 'submitted',
  bulkAcceptCoaching: 'coaching_delivered',
});
export const SINGLE_ACTION = Object.freeze({
  bulkAssignToOperations: 'assignToOperations',
  bulkAcceptCoaching: 'acceptCoaching',
});

const HIGH_OR_CRITICAL = 'High or Critical: needs its own instructions';
const OVERDUE_STATES = new Set(['overdue', 'overdue_follow_up']);
/** EVAL's per-request item limit. */
const BULK_ITEM_LIMIT = 100;
const plural = (n) => `${n} evaluation${n === 1 ? '' : 's'}`;
const statusText = (labels, status) => labels?.[status]?.long ?? status;

/**
 * The reason copy of one bulk item error (the reason table).
 * @spec UI-WORK-BULK-023, UI-WORK-BULK-024, UI-WORK-BULK-025, UI-WORK-BULK-026, UI-WORK-BULK-027, UI-WORK-BULK-028, UI-WORK-BULK-029
 */
export function bulkReasonText(error, statusLabels, action) {
  switch (error?.code) {
    case 'STALE_VERSION':
      return 'Changed since you selected it';
    case 'INVALID_TRANSITION': {
      const expected = EXPECTED_STATUS[action] ?? EXPECTED_STATUS[String(error.details?.action ?? '').replace(/^evaluations\./, '')];
      return expected ? `No longer ${statusText(statusLabels, expected)}` : 'No longer in the status this action needs';
    }
    case 'NOT_CURRENT_OWNER':
      return 'Owned by another QA Lead';
    case 'NOT_FOUND':
      return 'No longer available to you';
    case 'BULK_ITEM_NOT_ELIGIBLE':
      return error.details?.reason === 'high_or_critical' ? HIGH_OR_CRITICAL : error.message;
    case 'BREACH_DOCUMENTATION_REQUIRED':
      return 'Overdue: needs breach documentation';
    default:
      return error?.message ?? 'Not applied';
  }
}

/** @spec UI-WORK-BULK-001, UI-WORK-BULK-002, UI-WORK-BULK-003 */
export function BulkBar({ selection, rows, onAction, onClear }) {
  const statuses = new Set(rows.map((row) => row.status));
  const actions = BULK_ACTIONS.filter((action) => statuses.has(EXPECTED_STATUS[action]));
  return (
    <section aria-label="Bulk actions" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-raised px-3 py-2">
      <p className="text-sm font-medium tabular-nums">{`${selection.size} selected`}</p>
      {actions.map((action) => (
        <Button key={action} size={32} onClick={() => onAction(action)}>
          {label(ACTION_LABELS, action)}
        </Button>
      ))}
      {onClear ? (
        <Button variant="ghost" size={32} onClick={onClear} className="ml-auto">
          Clear selection
        </Button>
      ) : null}
    </section>
  );
}

/** Why a selected row is left out of `action`, or null when it is sent (EVAL's bulk eligibility, judged on the client). */
function notIncludedReason(row, action, now) {
  if (row.status !== EXPECTED_STATUS[action]) return `Status is ${statusText(STATUS_LABELS, row.status)}`;
  if (action === 'bulkAssignToOperations' && isHighOrCritical(row.effectiveSeverity)) return HIGH_OR_CRITICAL;
  const live = row.activeAttempt ? attemptLiveState(row.activeAttempt, now) : null;
  if (OVERDUE_STATES.has(live)) return `${label(LIVE_STATE_LABELS, live)}: needs breach documentation`;
  return null;
}

/** The active Operational Personnel eligible for Ops Coaching in every program of `rows`. */
function assigneeOptions(rows, directory) {
  const programs = [...new Set(rows.map((row) => row.programCode))];
  const lists = programs.map((programCode) => eligibleOwnersFor({ programCode }, 'ops_coaching', directory ?? []));
  return (lists[0] ?? [])
    .filter((owner) => lists.every((list) => list.some((o) => o.ownerUserId === owner.ownerUserId)))
    .map((owner) => ({
      value: owner.ownerUserId,
      label: owner.ownerNameSnapshot,
    }));
}

/**
 * More than 100 sendable rows (a selection grown across pages) is refused like no sendable row:
 * the effect says so, the inputs hide and the confirm keeps the dialog open.
 * @spec UI-WORK-BULK-004, UI-WORK-BULK-005, UI-WORK-BULK-006, UI-WORK-BULK-033, UI-WORK-BULK-015, UI-WORK-BULK-016, UI-WORK-BULK-017, UI-WORK-BULK-018, UI-WORK-BULK-019, UI-PAGE-CONFIRM-004, EVAL-BULK-012
 */
export function BulkConfirmDialog({ action, rows, onConfirm, onCancel }) {
  const { snapshot } = useShellBoot();
  const now = useServerNow();
  const [assignee, setAssignee] = useState(null);
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const confirmed = useRef(false);
  const assign = action === 'bulkAssignToOperations';

  const { sent, left } = useMemo(() => {
    const out = { sent: [], left: [] };
    for (const row of rows) {
      const reason = notIncludedReason(row, action, now);
      if (reason) out.left.push({ row, reason });
      else out.sent.push(row);
    }
    return out;
  }, [rows, action, now]);
  const options = useMemo(() => (assign ? assigneeOptions(sent, snapshot?.bootstrap?.users) : []), [assign, sent, snapshot]);
  const assigneeName = options.find((o) => o.value === assignee)?.label;

  const n = plural(sent.length);
  const over = sent.length > BULK_ITEM_LIMIT;
  let effect;
  if (sent.length === 0) effect = 'None of the selected evaluations can be sent with this action.';
  else if (over) effect = `One run acts on at most ${BULK_ITEM_LIMIT} evaluations, and this selection has ${n} to send. Clear some rows and try again.`;
  else if (assign) effect = `Assign ${n} to ${assigneeName ?? 'the chosen Operational Personnel'} and start Ops Coaching.`;
  else effect = `Accept the coaching on ${n} and close ${sent.length === 1 ? 'it' : 'them'}.`;

  function confirm() {
    if (sent.length === 0 || over) return false;
    if (assign && !assignee) {
      setError('Choose who to assign to.');
      return false;
    }
    const items = sent.map((row) => ({ id: row.id, baseVersion: row.version }));
    const extra = text.trim() ? { [assign ? 'instructions' : 'comment']: text } : {};
    confirmed.current = true;
    onConfirm(assign ? { items, assignedOpsUserId: assignee, ...extra } : { items, ...extra });
    return undefined;
  }

  // "Not included" follows the effect line, before any input, so the title's count is explained first.
  const notIncluded =
    left.length > 0 ? (
      <div className="flex flex-col gap-1">
        <h3 id="bulk-not-included" className="text-sm font-medium">
          Not included
        </h3>
        <ul aria-labelledby="bulk-not-included" className="flex flex-col gap-1 text-sm">
          {left.map(({ row, reason }) => (
            <li key={row.id}>
              <span className="font-mono">{row.id}</span>
              <span className="text-muted">{`: ${reason}`}</span>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open || confirmed.current ? undefined : onCancel?.())}
      title={`${label(ACTION_LABELS, action)}: ${rows.length} selected`}
      confirmLabel={label(ACTION_LABELS, action)}
      unavailable={sent.length === 0 || over}
      onConfirm={confirm}
    >
      <p className="text-sm">{effect}</p>
      {notIncluded}
      {assign && sent.length > 0 && !over ? (
        <Field label="Operational Personnel" required error={error}>
          <Combobox
            options={options}
            value={assignee}
            onValueChange={(value) => {
              setAssignee(value);
              setError(null);
            }}
            placeholder="Choose a person"
          />
        </Field>
      ) : null}
      {sent.length > 0 && !over ? (
        <Field label={assign ? 'Instructions' : 'Comment'} hint="Optional">
          <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} />
        </Field>
      ) : null}
    </ConfirmDialog>
  );
}

function ResultList({ id, title, children }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 id={id} className="text-sm font-medium tabular-nums">
        {title}
      </h3>
      {children.length > 0 ? (
        <ul aria-labelledby={id} className="flex flex-col gap-2 text-sm">
          {children}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The outcome surface of a bulk request: no toast and no Next in My Work follow it.
 * @spec UI-WORK-BULK-020, UI-WORK-BULK-021, UI-WORK-BULK-034, UI-WORK-BULK-030, UI-WORK-BULK-031, UI-WORK-BULK-032, EVAL-BULK-011, EVAL-BULK-013, DATA-ERR-033, SLA-BREACH-022, UI-PAGE-CONFIRM-007, UI-PAGE-NEXT-002
 */
export function BulkResultDialog({ action, results, onOpen, onRetry, failure = null, sending = false, onClose }) {
  const applied = (results ?? []).filter((item) => item.outcome === 'applied');
  const notApplied = (results ?? []).filter((item) => item.outcome !== 'applied');
  let body;
  if (sending) {
    body = <p className="text-sm text-muted">Sending...</p>;
  } else if (failure) {
    body = (
      <Banner
        variant="danger"
        title="Nothing was applied"
        actions={
          onRetry ? (
            <Button variant="secondary" size={32} onClick={onRetry}>
              Retry
            </Button>
          ) : null
        }
      >
        {failure.message}
      </Banner>
    );
  } else {
    body = (
      <>
        <ResultList id="bulk-applied" title={`Applied: ${applied.length}`}>
          {applied.map((item) => (
            <li key={item.id}>
              <EntityLink type="evaluation" id={item.id} />
            </li>
          ))}
        </ResultList>
        <ResultList id="bulk-not-applied" title={`Not applied: ${notApplied.length}`}>
          {notApplied.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-mono">{item.id}</span>
              <span className="min-w-0 flex-1 text-muted">{bulkReasonText(item.error, STATUS_LABELS, action)}</span>
              <Button variant="secondary" size={32} aria-label={`Open ${item.id}`} onClick={() => onOpen?.(item)}>
                Open
              </Button>
            </li>
          ))}
        </ResultList>
      </>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose?.())}
      dismissible={!sending}
      title={`${label(ACTION_LABELS, action)}: result`}
      footer={sending ? null : <Button onClick={() => onClose?.()}>Done</Button>}
    >
      {body}
    </Dialog>
  );
}
