// @vitest-environment node
//
// Seed tests for the seeded SLA history (sub-slice 2h, area A6): breaches
// documented at every stage, the `Other` category with its reason, and the
// QA Lead follow-up escalation to the Program Director. One full seed at the
// defaults (PRNG seed 20261008, anchor 2026-10-08T16:00:00Z) is read as data.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (the
//     plan's SLA bullet) and DATA-SEED-044, DATA-SEED-045;
//   - docs/intent/sla/sla-design.md: SLA Attempt Model (`stageType`,
//     `closedAtIso`, `outcome`, `breachedAtIso`, `breach { breachCategoryId,
//     categoryLabelSnapshot, explanation, otherReason, documentedByUserId,
//     documentedAtIso }`, `breachDocumentationStatus`), Breach Documentation
//     (explanation and otherReason at least 10 characters after trimming,
//     otherReason required for kind `other`), Breach Category Governance
//     (`{ id, programCode, label, active, order, kind }`), Alert thresholds
//     and Events emitted to NOTIF (`sla_overdue_follow_up` goes to the
//     program's Program Directors for `qa_lead_review` and
//     `qa_lead_verification`), Live state (`overdue_follow_up` once
//     `now >= followUpAtIso`);
//   - docs/intent/notifications/notifications-design.md, Notification
//     (`recipientUserId`, `type`, `deduplicationKey`, `link`) and Ledger
//     entry (`outcome: delivered`, `notificationId`, `attemptId`, `entityId`).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { ANCHOR_ISO, SEED_HOOK_TIMEOUT_MS, fullSeed } from '../../helpers/server/seed-runner.js';
import { ledgerByKey, notificationsByType, userByEmail } from '../../helpers/server/seed-history-queries.js';
import { PROGRAM_CODE, STAGE_TYPES, allAttempts } from '../../helpers/server/seed-a6-history.js';

let doc;

beforeAll(async () => {
  doc = (await fullSeed()).document;
}, SEED_HOOK_TIMEOUT_MS);

function categoryById(id) {
  return (doc.breachCategories ?? []).find((category) => category.id === id) ?? null;
}

function isDocumentedBreach(attempt) {
  const category = categoryById(attempt.breach?.breachCategoryId);
  return attempt.closedAtIso !== null
    && attempt.outcome === 'noncompliant'
    && attempt.breachDocumentationStatus === 'documented'
    && attempt.breachedAtIso === attempt.deadlineIso
    && category !== null
    && category.programCode === PROGRAM_CODE
    && typeof attempt.breach.explanation === 'string'
    && attempt.breach.explanation.trim().length >= 10
    && typeof attempt.breach.categoryLabelSnapshot === 'string'
    && attempt.breach.categoryLabelSnapshot.length > 0;
}

describe('seeded SLA breaches', () => {
  // @spec DATA-SEED-044
  it('closes an attempt noncompliant with documented breach at every stage', () => {
    const documentedStages = new Set(allAttempts(doc)
      .filter(({ attempt }) => isDocumentedBreach(attempt))
      .map(({ attempt }) => attempt.stageType));
    expect(STAGE_TYPES.filter((stage) => !documentedStages.has(stage))).toEqual([]);
  });

  // @spec DATA-SEED-044
  it('documents at least one breach with the program\'s Other category and a non-empty reason', () => {
    const others = allAttempts(doc)
      .map(({ attempt }) => attempt)
      .filter((attempt) => isDocumentedBreach(attempt) && categoryById(attempt.breach.breachCategoryId).kind === 'other');
    expect(others.length).toBeGreaterThanOrEqual(1);
    for (const attempt of others) {
      expect(typeof attempt.breach.otherReason).toBe('string');
      expect(attempt.breach.otherReason.trim().length).toBeGreaterThanOrEqual(10);
    }
  });
});

describe('seeded QA Lead follow-up escalation', () => {
  // @spec DATA-SEED-045, SLA-SEED-003
  it('sends sla_overdue_follow_up for a QA Lead stage past its follow-up instant to director@test.local', () => {
    const director = userByEmail(doc, 'director@test.local');
    expect(director).not.toBeNull();
    const ledger = ledgerByKey(doc);
    const toDirector = notificationsByType(doc, 'sla_overdue_follow_up').filter((n) => n.recipientUserId === director.id);
    expect(toDirector.length).toBeGreaterThanOrEqual(1);

    const escalated = toDirector.filter((notification) => {
      const row = (ledger.get(notification.deduplicationKey) ?? []).find((entry) => entry.outcome === 'delivered' && entry.notificationId === notification.id);
      if (!row) return false;
      const evaluation = (doc.evaluations ?? []).find((e) => e.id === row.entityId);
      const attempt = evaluation?.slaAttempts?.find((a) => a.id === row.attemptId);
      if (!attempt) return false;
      const reachedAt = Date.parse(attempt.closedAtIso ?? ANCHOR_ISO);
      return notification.programCode === PROGRAM_CODE
        && (attempt.stageType === 'qa_lead_review' || attempt.stageType === 'qa_lead_verification')
        && Date.parse(attempt.followUpAtIso) <= reachedAt;
    });
    expect(escalated.length).toBeGreaterThanOrEqual(1);
  });
});
