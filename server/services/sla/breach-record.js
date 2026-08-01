// The SLA breach audit record (SLA design: Missing-owner episodes, breach
// record paragraph; SLA scan job step 3; Interfaces, Server functions
// `recordBreach`; Code modules `server/services/sla/breach-record.js`).
//
// Every noncompliant attempt chain has exactly one `evaluation.sla_breached`
// audit event, whether the scan saw the attempt overdue or an action closed
// it late. The event's `atIso` is when the breach was recorded;
// `details.breachedAtIso` is the breach instant, the attempt's deadline.
// Test data only: this module holds no record and no PHI.

import { queryAudit } from '../../audit/audit-store.js';

const ACTION = 'evaluation.sla_breached';

/**
 * Appends `evaluation.sla_breached` for the attempt's chain when the audit
 * query finds none (the transaction's own appends included), and returns the
 * new event's ID; returns null when the chain already has one.
 * `systemEffect` is true inside a user's transaction (null actor, the
 * transaction's source kept).
 * @param {object} tx
 * @param {{ evaluation: object, attempt: object, systemEffect: boolean }} args
 * @returns {Promise<string | null>}
 */
// @spec SLA-RECORD-001, SLA-RECORD-002, SLA-RECORD-003, SLA-RECORD-004, SLA-RECORD-005
export async function recordBreach(tx, { evaluation, attempt, systemEffect }) {
  const existing = await queryAudit(tx, { action: ACTION, chainRootAttemptId: attempt.chainRootAttemptId });
  if (existing.length > 0) return null;
  const event = await tx.appendAudit(
    {
      action: ACTION,
      entityType: 'evaluation',
      entityId: evaluation.id,
      programCode: evaluation.programCode,
      details: {
        attemptId: attempt.id,
        chainRootAttemptId: attempt.chainRootAttemptId,
        stageType: attempt.stageType,
        deadlineIso: attempt.deadlineIso,
        breachedAtIso: attempt.deadlineIso,
      },
    },
    { systemEffect: systemEffect === true },
  );
  return event.id;
}
