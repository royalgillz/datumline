// EVAL's evaluation timeline in the shared domain module (evaluation-workflow
// design: Evaluation Timeline Data; decision G43).
//
// - `TIMELINE_KINDS`: every timeline `kind`, frozen, in the fixed kind order
//   entries at one instant sort by (a decision before the SLA attempt it
//   opens). UI's TIMELINE_KIND_LABELS is keyed by it.
// - `buildEvaluationTimeline(evaluation, auditEvents)`: the read-only entries
//   from the stored record and its audit events (as
//   `queryAudit(repo, { entityType: 'evaluation', entityId })` returns them).
//
// Entry `key` is `<source>:<element id>:<phase>`. Actor names and roles come
// from the audit event the action wrote at the same instant. No entry
// carries a patient identifier, content or a display label.
//
// Pure module: no clock, no randomness, no I/O. Test data only.

/** Every kind, in the fixed order used to break `atIso` ties. */
// @spec EVAL-TIMELINE-015
export const TIMELINE_KINDS = Object.freeze([
  'created',
  // An audit event no record source represents (for example a draft save); `auditAction` names its code.
  'audit_event',
  'sla_started',
  'submitted',
  'resubmitted',
  'corrected',
  'encounter_corrected',
  'care_navigator_corrected',
  'reopened',
  'duplicate_acknowledged',
  'closed_not_escalated',
  'returned_for_rework',
  'assigned_to_operations',
  'coaching_draft_saved',
  'coaching_submitted',
  'coaching_returned',
  'coaching_withdrawn',
  'coaching_accepted',
  'deleted',
  'restored',
  'sla_breached',
  'sla_closed',
  'sla_reassigned',
  'sla_opened',
]);

const KIND_RANK = new Map(TIMELINE_KINDS.map((kind, i) => [kind, i]));

/** Audit actions a record source (or the audit source itself) already turns into an entry. */
const REPRESENTED_ACTIONS = new Set(
  [
    'created',
    'submitted',
    'resubmitted',
    'returned_for_rework',
    'assigned_to_operations',
    'closed_not_escalated',
    'coaching_draft_saved',
    'coaching_submitted',
    'coaching_returned',
    'coaching_accepted',
    'reopened',
    'encounter_corrected',
    'care_navigator_corrected',
    'sla_owner_reassigned',
    'deleted',
    'restored',
  ].map((action) => `evaluation.${action}`),
);

const DECISION_KIND = Object.freeze({
  not_escalated: ['closed_not_escalated', 'closed'],
  returned_for_rework: ['returned_for_rework', 'returned'],
  assigned_to_operations: ['assigned_to_operations', 'assigned_ops'],
});

const REOPEN_STATUS = Object.freeze({ qas_rework: 'returned', qa_lead_review: 'submitted' });

const list = (value) => (Array.isArray(value) ? value : []);

/**
 * @param {object} evaluation the stored evaluation
 * @param {Array<object>} auditEvents the stored audit events of that evaluation
 * @returns {Array<object>} TimelineEntry[], sorted by atIso, then (two SLA attempt entries) attempt order and phase, else kind order, then key
 */
// @spec EVAL-TIMELINE-001, EVAL-TIMELINE-002, EVAL-TIMELINE-003, EVAL-TIMELINE-004, EVAL-TIMELINE-005, EVAL-TIMELINE-006, EVAL-TIMELINE-007
// @spec EVAL-TIMELINE-008, EVAL-TIMELINE-009, EVAL-TIMELINE-010, EVAL-TIMELINE-011, EVAL-TIMELINE-012, EVAL-TIMELINE-013, EVAL-TIMELINE-014, EVAL-TIMELINE-016, EVAL-TIMELINE-017, EVAL-REOPEN-013
export function buildEvaluationTimeline(evaluation, auditEvents) {
  const events = list(auditEvents);
  const entries = [];

  /** The actor fields for `userId` at `atIso`, named as the audit trail recorded them. */
  const actor = (userId, atIso, fallbackRole = null) => {
    const event = events.find((e) => e.actorUserId === userId && e.atIso === atIso) ?? (userId ? events.find((e) => e.actorUserId === userId) : undefined);
    return { actorUserId: userId ?? null, actorNameSnapshot: event?.actorNameSnapshot ?? null, actorRole: event?.actorRole ?? fallbackRole };
  };
  const eventActor = (event) => ({ actorUserId: event?.actorUserId ?? null, actorNameSnapshot: event?.actorNameSnapshot ?? null, actorRole: event?.actorRole ?? null });
  const add = (source, id, phase, kind, atIso, who, fields = {}) => {
    const entry = { key: `${source}:${id}:${phase}`, atIso, kind, ...who };
    for (const [name, value] of Object.entries(fields)) if (value !== undefined && value !== null) entry[name] = value;
    entries.push(entry);
  };

  // Record fields.
  add('record', evaluation.id, 'created', 'created', evaluation.createdAtIso, actor(evaluation.createdByUserId ?? evaluation.qasUserId, evaluation.createdAtIso));
  if (evaluation.encounterFirstEnteredAtIso) {
    const at = evaluation.encounterFirstEnteredAtIso;
    add('record', evaluation.id, 'sla_started', 'sla_started', at, eventActor(events.find((e) => e.atIso === at)));
  }

  // Versions, joined with their history entries.
  const reworks = list(evaluation.reworkHistory);
  const reopenings = list(evaluation.administrativeReopenings);
  const encounterFixes = list(evaluation.encounterCorrectionHistory);
  const navigatorFixes = list(evaluation.careNavigatorCorrectionHistory);
  const joinedCorrections = new Set();
  for (const v of list(evaluation.versions)) {
    const who = actor(v.createdByUserId, v.createdAtIso, v.createdByRole);
    const base = { versionNumber: v.versionNumber };
    if (v.reasonKey === 'submitted') {
      add('version', v.id, 'submitted', 'submitted', v.createdAtIso, who, { ...base, statusAfter: 'submitted' });
    } else if (v.reasonKey === 'rework_resubmitted') {
      const rework = reworks.find((r) => r.kind === 'resubmitted' && r.resubmittedVersionNumber === v.versionNumber);
      const changedPaths = rework ? list(rework.changedPaths).map((c) => (typeof c === 'string' ? c : c.path)) : undefined;
      add('version', v.id, 'resubmitted', 'resubmitted', v.createdAtIso, who, { ...base, statusAfter: 'submitted', changedPaths });
    } else if (v.reasonKey === 'admin_reopened') {
      const reopening = reopenings.find((r) => r.createdVersionNumber === v.versionNumber);
      add('version', v.id, 'reopened', 'reopened', reopening?.reopenedAtIso ?? v.createdAtIso, reopening ? actor(reopening.actorUserId, reopening.reopenedAtIso) : who, {
        ...base,
        reason: reopening?.reason,
        destination: reopening?.destination,
        statusAfter: reopening ? REOPEN_STATUS[reopening.destination] : undefined,
      });
    } else {
      const history = v.reasonKey === 'encounter_corrected' ? encounterFixes : navigatorFixes;
      const fix = history.find((h) => h.workflowContext === 'correction' && h.relatedVersionNumber === v.versionNumber);
      if (fix) joinedCorrections.add(fix.id);
      add('version', v.id, 'corrected', fix ? v.reasonKey : 'corrected', v.createdAtIso, who, { ...base, reason: fix?.reason });
    }
  }
  // A correction history entry no correction version joined (a resubmission that changed the field).
  for (const [kind, history, atKey] of [
    ['encounter_corrected', encounterFixes, 'correctedAtIso'],
    ['care_navigator_corrected', navigatorFixes, 'atIso'],
  ]) {
    for (const h of history) {
      if (joinedCorrections.has(h.id)) continue;
      add('correction', h.id, 'corrected', kind, h[atKey], actor(h.actorUserId, h[atKey], h.actorRole), { reason: h.reason, versionNumber: h.relatedVersionNumber });
    }
  }

  // Review decisions; a return joins its `returned` rework entry, a close its closure.
  for (const d of list(evaluation.reviewDecisions)) {
    const [kind, statusAfter] = DECISION_KIND[d.decision] ?? [];
    if (!kind) continue;
    const reason =
      d.decision === 'returned_for_rework'
        ? reworks.find((r) => r.kind === 'returned' && r.source === 'qa_lead_return' && r.returnedAtIso === d.decidedAtIso)?.returnReason
        : d.decision === 'not_escalated'
          ? d.comment
          : undefined;
    add('decision', d.id, 'decided', kind, d.decidedAtIso, actor(d.decidedByUserId, d.decidedAtIso), { versionNumber: d.versionNumber, reason, statusAfter });
  }

  // Coaching: submissions, returns and withdrawals per attempt, the latest draft save, accepted closures.
  const coaching = [...list(evaluation.coachingHistory), ...(evaluation.coachingResponse ? [evaluation.coachingResponse] : [])];
  for (const c of coaching) {
    if (c.submittedAtIso) add('coaching', c.id, 'submitted', 'coaching_submitted', c.submittedAtIso, actor(c.submittedByUserId, c.submittedAtIso), { statusAfter: 'coaching_delivered' });
    if (c.endedKind === 'returned_to_operations') {
      add('coaching', c.id, 'returned', 'coaching_returned', c.endedAtIso, actor(c.endedByUserId, c.endedAtIso), { reason: c.endedReason, statusAfter: 'assigned_ops' });
    } else if (c.endedKind === 'administrative_reopening') {
      add('coaching', c.id, 'withdrawn', 'coaching_withdrawn', c.endedAtIso, actor(c.endedByUserId, c.endedAtIso), { reason: c.endedReason });
    }
  }
  const latestSave = coaching.filter((c) => c.savedAtIso).sort((a, b) => Date.parse(b.savedAtIso) - Date.parse(a.savedAtIso))[0];
  if (latestSave) {
    const at = latestSave.savedAtIso;
    add('coaching', latestSave.id, 'saved', 'coaching_draft_saved', at, eventActor(events.find((e) => e.action === 'evaluation.coaching_draft_saved' && e.atIso === at)));
  }
  for (const closure of [evaluation.closure, ...reopenings.map((r) => r.priorClosure)]) {
    if (closure?.kind !== 'coaching_accepted') continue;
    add('closure', closure.id, 'accepted', 'coaching_accepted', closure.atIso, actor(closure.byUserId, closure.atIso), { reason: closure.comment, statusAfter: 'closed' });
  }

  for (const dup of list(evaluation.duplicateAcknowledgements)) {
    add('duplicate', dup.id, 'acknowledged', 'duplicate_acknowledged', dup.atIso, actor(dup.actorUserId, dup.atIso), { reason: dup.reason, versionNumber: dup.versionNumber });
  }

  // SLA attempts.
  const breachedAttemptIds = new Set();
  const attemptIndex = new Map(list(evaluation.slaAttempts).map((a, i) => [a.id, i]));
  for (const a of list(evaluation.slaAttempts)) {
    const sla = { stageType: a.stageType, attemptId: a.id };
    add('sla', a.id, 'opened', 'sla_opened', a.startedAtIso, eventActor(events.find((e) => e.details?.openedAttemptId === a.id)), sla);
    list(a.ownershipHistory)
      .slice(1)
      .forEach((owner) =>
        add('sla', owner.id, 'reassigned', 'sla_reassigned', owner.assignedAtIso, actor(owner.assignedByUserId ?? null, owner.assignedAtIso), {
          ...sla,
          reason: owner.reason,
          // The owner the stage moved to, so the entry reads alone (EVAL-TIMELINE-017).
          newOwner: { ownerKind: owner.ownerKind, ownerUserId: owner.ownerUserId ?? null, ownerRole: owner.ownerRole ?? null, ownerNameSnapshot: owner.ownerNameSnapshot ?? null },
        }),
      );
    if (a.breachedAtIso) {
      breachedAttemptIds.add(a.id);
      add('sla', a.id, 'breached', 'sla_breached', a.breachedAtIso, eventActor(events.find((e) => e.action === 'evaluation.sla_breached' && e.details?.attemptId === a.id)), sla);
    }
    if (a.closedAtIso) {
      add('sla', a.id, 'closed', 'sla_closed', a.closedAtIso, actor(a.closedByUserId ?? null, a.closedAtIso), {
        ...sla,
        outcome: a.outcome,
        breachCategoryLabelSnapshot: a.breach?.categoryLabelSnapshot,
      });
    }
  }

  // Audit events: deletion, restore and every event no other source represents.
  for (const e of events) {
    if (e.action === 'evaluation.deleted' || e.action === 'evaluation.restored') {
      const kind = e.action.slice('evaluation.'.length);
      add('audit', e.id, kind, kind, e.atIso, eventActor(e), { reason: e.reason });
    } else if (REPRESENTED_ACTIONS.has(e.action)) {
      continue;
    } else if (e.action === 'evaluation.sla_breached' && breachedAttemptIds.has(e.details?.attemptId)) {
      continue;
    } else {
      add('audit', e.id, 'recorded', 'audit_event', e.atIso, eventActor(e), { auditAction: e.action });
    }
  }

  return entries.sort(
    (x, y) =>
      Date.parse(x.atIso) - Date.parse(y.atIso) ||
      attemptOrder(x, y, attemptIndex) ||
      KIND_RANK.get(x.kind) - KIND_RANK.get(y.kind) ||
      (x.key < y.key ? -1 : x.key > y.key ? 1 : 0),
  );
}

/** Phase within one SLA attempt, for entries at one instant. */
const SLA_PHASE = Object.freeze({ sla_opened: 0, sla_reassigned: 1, sla_breached: 2, sla_closed: 3 });

/**
 * Between two SLA attempt entries at one instant: the attempts' order in
 * `slaAttempts`, then the phase. 0 for any other pair (the kind order decides).
 */
// @spec EVAL-TIMELINE-016
function attemptOrder(x, y, attemptIndex) {
  if (!(x.kind in SLA_PHASE) || !(y.kind in SLA_PHASE)) return 0;
  return attemptIndex.get(x.attemptId) - attemptIndex.get(y.attemptId) || SLA_PHASE[x.kind] - SLA_PHASE[y.kind];
}
