// The one action-result handler of the evaluation page (evaluation-page
// design, Results, Errors, and Conflicts): the More actions dialogs, the
// scoring form's sends and the later action panels turn a response into the
// same Result, branching on `error.code` only and showing `error.message` as
// written. Pure apart from the `refetch` it is given; it never navigates and
// never resends.
//
//   handleActionResult(outcome, context) -> Promise<Readonly<Result>>
//   reviewLatest({ action, latest, inputs, users?, timeZone? }) -> Readonly<{ ... }>

import { pageModeFor } from './pageMode.js';
import { formatDateTime, formatUserName } from '../ui/format.js';
import { ACTION_LABELS, REQUIRED_ACTION_LABELS, ROLE_LABELS, STAGE_LABELS, TIMELINE_KIND_LABELS, label, poolLabel } from '../ui/labels.js';

/** The result kind of each error code (evaluation-page design, the Results table); any other code is `other`. */
const KIND_BY_CODE = Object.freeze({
  VALIDATION_FAILED: 'validation',
  BREACH_DOCUMENTATION_REQUIRED: 'breach',
  DEFAULT_OWNER_INELIGIBLE: 'owner_ineligible',
  STALE_VERSION: 'stale',
  INVALID_TRANSITION: 'invalid_transition',
  NOT_CURRENT_OWNER: 'not_current_owner',
  FORBIDDEN: 'guard',
  NOT_FOUND: 'guard',
  UNAUTHENTICATED: 'unauthenticated',
  SESSION_USER_CHANGED: 'user_changed',
  STORE_BUSY: 'retryable',
  STORE_WRITE_FAILED: 'retryable',
  REQUEST_IN_PROGRESS: 'retryable',
  NETWORK_ERROR: 'retryable',
  REQUEST_TIMEOUT: 'retryable',
  STORE_UNAVAILABLE: 'store_unavailable',
  IDEMPOTENCY_CONFLICT: 'idempotency_conflict',
  ATTEMPT_NOT_ACTIVE: 'attempt_not_active',
  INTEGRITY_VIOLATION: 'server_error',
  INTERNAL_ERROR: 'server_error',
});

/** The effect a success toast names after "{ID} ", given the reply's record and the directory. */
const TOAST_EFFECTS = Object.freeze({
  deleteDraft: () => 'deleted',
  restoreDraft: () => 'restored',
  submit: () => 'submitted for QA Lead review',
  closeNotEscalated: () => 'closed, not escalated',
  returnForRework: (record, users) => `returned to ${stageOwnerName(record, users, record?.assignedQasUserId)} for rework`,
  assignToOperations: (record, users) => `assigned to ${stageOwnerName(record, users, record?.assignedOpsUserId)}`,
  saveCoachingDraft: () => 'coaching draft saved',
  submitCoaching: () => 'coaching submitted',
  acceptCoaching: () => 'closed, coaching accepted',
  returnCoaching: (record, users) => `returned to ${stageOwnerName(record, users, record?.assignedOpsUserId)}`,
  reassignSlaOwner: (record, users) => {
    const owner = record?.activeAttempt?.currentOwner;
    return owner?.ownerKind === 'role_pool' ? `reassigned to the ${poolLabel(owner.ownerRole ?? 'qa_lead')}` : `reassigned to ${ownerName(owner, users)}`;
  },
  // @spec UI-PAGE-ERR-005
  adminReopen: (record) => `reopened to ${label(STAGE_LABELS, record?.administrativeReopenings?.at(-1)?.destination ?? record?.activeAttempt?.stageType)}`,
  correctEncounter: () => 'encounter corrected',
  correctCareNavigator: (record) => `Care Navigator corrected to ${record?.content?.careNavigatorNameSnapshot}`,
});

/**
 * The effect a case toast names after "{case label}: " (Recurrence Case Page), given the reply's case and the
 * sender's role and the status of the case the send was bound to.
 */
const CASE_TOAST_EFFECTS = Object.freeze({
  logAction: (_record, { role, status }) => {
    if (role === 'ops_lead') return 'completion evidence logged';
    return status === undefined || status === 'open' ? 'action logged' : 'note added';
  },
  route: () => 'routed to leadership',
  resolve: () => 'resolved',
  confirmLowerTier: (record) => `requirement lowered to ${label(REQUIRED_ACTION_LABELS, record?.requiredActionKey)}`,
});

/** The effect a governance decision toast names after "{record label}: " (SLA, Governance Screens). */
const GOVERNANCE_TOAST_EFFECTS = Object.freeze({
  approve: (record) => (record?.status === 'scheduled' ? 'approved, activation scheduled' : 'approved'),
  reject: () => 'rejected',
  cancel: () => 'activation canceled',
  withdraw: () => 'withdrawn',
  discard: () => 'draft discarded',
});

/** The codes a governance decision shows inline in its dialog after a re-read, with no conflict view (SLA, Governance Screens). */
const GOVERNANCE_STATE_CODES = new Set(['STALE_VERSION', 'INVALID_TRANSITION']);

/** The codes a case action shows inline on its panel after a re-read, with no conflict view (Recurrence Case Page). */
const CASE_STATE_CODES = new Set([
  'ROUTING_NOT_REQUIRED',
  'ROUTING_REQUIRED',
  'COMPLETION_EVIDENCE_REQUIRED',
  'REQUIRED_ACTION_NOT_HELD',
  'STALE_VERSION',
  'INVALID_TRANSITION',
]);

/** The case codes whose inline message is the client's "{case label} changed while you were working." (Recurrence Case Page). */
const CASE_CHANGED_CODES = new Set(['STALE_VERSION', 'INVALID_TRANSITION']);

const FIELD_KINDS = new Set(['validation', 'breach', 'owner_ineligible']);

function kindOf(error) {
  // An unlisted code is `other` whatever its status (evaluation-page design, Results table, "Any other code").
  return Object.hasOwn(KIND_BY_CODE, error.code) ? KIND_BY_CODE[error.code] : 'other';
}

function actionLabel(action) {
  return label(ACTION_LABELS, action);
}

function allows(record, action) {
  return (record?.allowedActions ?? []).some((entry) => (typeof entry === 'string' ? entry : entry?.action) === action);
}

function entryFor(record, action) {
  const entry = (record?.allowedActions ?? []).find((e) => (typeof e === 'string' ? e : e?.action) === action);
  return typeof entry === 'string' ? { action: entry, requires: null, minLength: null } : (entry ?? null);
}

function sentence(text) {
  return String(text).replace(/\.?$/, '.');
}

function unavailableText(action, reason) {
  return `${actionLabel(action)} is no longer available: ${sentence(reason)}`;
}

/** "Draft deleted" reads "draft deleted" after a name; "SLA stage missed" keeps its capitals. */
function verbOf(kind) {
  const text = label(TIMELINE_KIND_LABELS, kind);
  return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

/** "{actor} {action} at {time}" from the record's latest timeline entry, or null. */
function latestEntryReason(record, users, timeZone) {
  const entries = record?.timeline ?? [];
  if (entries.length === 0) return null;
  const latest = entries.reduce((a, b) => (Date.parse(b.atIso) >= Date.parse(a.atIso) ? b : a));
  const actor = latest.actorRole ? formatUserName(users, latest.actorUserId, latest.actorNameSnapshot) : 'System';
  const zone = timeZone ?? record?.content?.timezone;
  return `${actor} ${verbOf(latest.kind)} at ${formatDateTime(latest.atIso, { timeZone: zone, variant: 'time', recordKey: record?.id })}`;
}

function ownerName(owner, users) {
  if (!owner) return null;
  if (owner.ownerKind === 'user') return formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot);
  return owner.ownerNameSnapshot ?? (owner.ownerRole ? label(ROLE_LABELS, owner.ownerRole) : null);
}

/** The owner of the stage the action opened, else the record's assignee `fallbackUserId`. */
function stageOwnerName(record, users, fallbackUserId) {
  return ownerName(record?.activeAttempt?.currentOwner, users) ?? formatUserName(users, fallbackUserId ?? null);
}

/** The STALE_VERSION conflict view: who, when, status before and after, and the entries the bound record lacks. */
function conflictOf(bound, latest, evaluationId, users) {
  const known = new Set((bound?.timeline ?? []).map((entry) => entry.key));
  return {
    title: `${latest?.id ?? evaluationId} changed while you were working`,
    changedBy: formatUserName(users, latest?.updatedByUserId ?? null),
    changedAtIso: latest?.updatedAtIso ?? null,
    statusBefore: bound?.status ?? null,
    statusAfter: latest?.status ?? null,
    entries: (latest?.timeline ?? []).filter((entry) => !known.has(entry.key)),
  };
}

/** Splits `error.fields` into the fields the surface renders and general errors. */
function splitFields(fields, rendered) {
  const fieldErrors = {};
  const generalErrors = [];
  for (const [path, message] of Object.entries(fields ?? {})) {
    if (rendered(path)) fieldErrors[path] = message;
    else generalErrors.push({ path, message });
  }
  return { fieldErrors, generalErrors };
}

const BLANK = Object.freeze({
  kind: null,
  record: null,
  toast: null,
  clearForm: false,
  markClean: false,
  pageMode: null,
  message: null,
  requestId: null,
  fieldErrors: Object.freeze({}),
  generalErrors: Object.freeze([]),
  focusSummary: false,
  keepInputs: false,
  showNextOwner: false,
  conflict: null,
  unavailable: null,
  ownerNotice: null,
  guard: false,
  navigate: false,
  autoRetry: false,
});

/**
 * @spec UI-PAGE-ERR-001, UI-PAGE-ERR-002, UI-PAGE-ERR-004, UI-PAGE-ERR-005, UI-PAGE-ERR-006, UI-PAGE-ERR-007, UI-PAGE-ERR-008, UI-PAGE-ERR-009, UI-PAGE-ERR-010, UI-PAGE-ERR-011, UI-PAGE-ERR-012
 * @spec UI-PAGE-KEEP-004
 * @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, UI-PAGE-ERR-015, UI-PAGE-ERR-016, UI-PAGE-ERR-023, UI-PAGE-ERR-024, UI-PAGE-ERR-025, UI-PAGE-ERR-026, UI-PAGE-ERR-027, UI-PAGE-ERR-028, UI-PAGE-ERR-029, UI-PAGE-ERR-047, UI-PAGE-ERR-048
 * @param {{ data?: object, error?: import('../data/api.js').ApiError }} outcome
 * @spec UI-DS-FEED-003
 * @param {{ evaluationId: string, action: string, bound: object, fieldPaths?: string[], dirty?: boolean, refetch?: () => Promise<object>, users?: object[],
 *   timeZone?: string, surface?: 'dialog' | 'panel', caseLabel?: string, role?: string }} context (`surface`: the sending surface; an
 *   action panel and a More actions dialog get the same Result for every row, the panel's 2xx included; `caseLabel`: the send is a
 *   recurrence case action, `evaluationId` its case ID and `role` the sender's role; `governanceLabel`: the send is a
 *   governance decision on the record so named, `evaluationId` its record ID)
 * @spec UI-PAGE-RECUR-018, UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
 * @spec SLA-SCREEN-027
 */
export async function handleActionResult(outcome, context) {
  const { evaluationId, action, bound, fieldPaths = [], dirty = false, refetch, users = [], timeZone, caseLabel = null, governanceLabel = null, role } = context;

  if (!outcome?.error) {
    const record = outcome?.data ?? null;
    let toast = null;
    if (governanceLabel !== null) {
      const governanceEffect = GOVERNANCE_TOAST_EFFECTS[action];
      toast = governanceEffect ? `${governanceLabel}: ${governanceEffect(record)}` : null;
    } else if (caseLabel !== null) {
      const caseEffect = CASE_TOAST_EFFECTS[action];
      toast = caseEffect ? `${caseLabel}: ${caseEffect(record, { role, status: bound?.status })}` : null;
    } else {
      const effect = TOAST_EFFECTS[action];
      toast = effect ? `${record?.id ?? evaluationId} ${effect(record, users)}` : null;
    }
    return Object.freeze({
      ...BLANK,
      kind: 'success',
      record,
      toast,
      clearForm: true,
      markClean: true,
      pageMode: record ? pageModeFor(record) : null,
    });
  }

  const { error } = outcome;
  // A governance decision on a record that moved: the dialog keeps the reason, the record is re-read (`details.latest`
  // carries no `allowedActions`, DATA-API-041, and INVALID_TRANSITION carries no record) and the message shows inline.
  if (governanceLabel !== null && GOVERNANCE_STATE_CODES.has(error.code)) {
    const sent = error.details?.latest ?? null;
    let fresh = null;
    try {
      fresh = (await refetch?.()) ?? null;
    } catch {
      // A failed read leaves details.latest.
    }
    return Object.freeze({
      ...BLANK,
      kind: 'governance_state',
      record: fresh && (!sent || Number(fresh.version) >= Number(sent.version)) ? fresh : sent,
      message: `${governanceLabel} changed while you were working.`,
      requestId: error.requestId ?? error.details?.requestId ?? null,
      keepInputs: true,
    });
  }
  // A case's state codes, STALE_VERSION and INVALID_TRANSITION: the panel keeps the note, the case is re-read (its
  // `details.latest` carries no `allowedActions`, DATA-API-041) and the panel shows the message inline (G185).
  if (caseLabel !== null && CASE_STATE_CODES.has(error.code)) {
    const sent = error.details?.latest ?? null;
    let fresh = null;
    try {
      fresh = (await refetch?.()) ?? null;
    } catch {
      // A failed read leaves details.latest.
    }
    return Object.freeze({
      ...BLANK,
      kind: 'case_state',
      record: fresh && (!sent || Number(fresh.version) >= Number(sent.version)) ? fresh : sent,
      // The server's STALE_VERSION and INVALID_TRANSITION text names the stored ID and asks for a reload the page has done.
      message: CASE_CHANGED_CODES.has(error.code) ? `${caseLabel} changed while you were working.` : error.message,
      requestId: error.requestId ?? error.details?.requestId ?? null,
      keepInputs: true,
    });
  }
  const kind = kindOf(error);
  const result = {
    ...BLANK,
    kind,
    message: error.message,
    requestId: error.requestId ?? error.details?.requestId ?? null,
    keepInputs: true,
  };

  if (FIELD_KINDS.has(kind)) {
    const rendered = (path) =>
      fieldPaths.includes(path) ||
      (kind === 'breach' && (path === 'breach' || path.startsWith('breach.'))) ||
      (kind === 'owner_ineligible' && path === 'nextStageOwnerUserId');
    Object.assign(result, splitFields(error.fields, rendered), { focusSummary: true, showNextOwner: kind === 'owner_ineligible' });
  }

  if (kind === 'stale') {
    // details.latest is the undecorated projection (no allowedActions or timeline), so a fresh read is the latest record (UI-PAGE-ERR-048).
    const sent = error.details?.latest ?? null;
    let fresh = null;
    try {
      fresh = (await refetch?.()) ?? null;
    } catch {
      // A failed read leaves details.latest.
    }
    const latest = fresh && (!sent || Number(fresh.version) >= Number(sent.version)) ? fresh : sent;
    result.record = latest;
    result.conflict = conflictOf(bound, latest, evaluationId, users);
  }

  if (kind === 'invalid_transition' || kind === 'not_current_owner') {
    let refetched = null;
    try {
      refetched = (await refetch?.()) ?? null;
    } catch {
      // A failed refetch leaves the reason to the server's message.
    }
    result.record = refetched;
    if (kind === 'not_current_owner') {
      const owner = ownerName(refetched?.activeAttempt?.currentOwner, users);
      result.ownerNotice = owner ? `${owner} now owns this stage.` : null;
      // A response other than INVALID_TRANSITION gives the reason as its own message (UI-PAGE-KEEP-004).
      if (dirty && refetched && !allows(refetched, action)) result.unavailable = unavailableText(action, error.message);
    } else if (dirty) {
      result.unavailable = unavailableText(action, latestEntryReason(refetched, users, timeZone) ?? error.message);
    }
  }

  // The attempt the send named is no longer open (G157): a new open attempt re-binds the dialog with the reason kept
  // and the message shown; without the action the preserved-text state applies as for INVALID_TRANSITION.
  // @spec UI-PAGE-ERR-049
  if (kind === 'attempt_not_active') {
    let refetched = null;
    try {
      refetched = (await refetch?.()) ?? null;
    } catch {
      // A failed refetch leaves the reason to the server's message.
    }
    result.record = refetched;
    if (refetched && !allows(refetched, action) && dirty) {
      result.unavailable = unavailableText(action, latestEntryReason(refetched, users, timeZone) ?? error.message);
    }
  }

  if (kind === 'guard') {
    result.guard = true;
    if (dirty) result.unavailable = unavailableText(action, error.message);
  }

  return Object.freeze(result);
}

/**
 * The conflict dialog's Review latest: bind to `latest`, keep the inputs and
 * re-check them against the latest entry's `requires` (the next send a new
 * intent on `latest.version`), or the preserved-text state when the action
 * left `allowedActions`.
 * @spec UI-PAGE-ERR-018, UI-PAGE-ERR-019, UI-PAGE-ERR-020, UI-PAGE-ERR-021, UI-PAGE-KEEP-005
 * @param {{ action: string, latest: object, inputs: object, users?: object[], timeZone?: string }} input
 */
export function reviewLatest({ action, latest, inputs, users = [], timeZone }) {
  const entry = entryFor(latest, action);
  return Object.freeze({
    record: latest,
    allowed: Boolean(entry),
    inputs,
    requires: entry?.requires ?? null,
    minLength: entry?.minLength ?? null,
    baseVersion: latest?.version ?? null,
    newIntent: Boolean(entry),
    unavailable: entry ? null : unavailableText(action, latestEntryReason(latest, users, timeZone) ?? 'the evaluation changed'),
  });
}
