// The V1.103-only function ledger (DATA-DOMAIN-012; data-platform design,
// Shared Domain Module). Platform audit section 14 (docs/research/platform-audit.md,
// "Logic in App.jsx with no Phase-1 equivalent (and no tests)") lists the
// V1.103 functions the Phase-1 libraries never covered. This ledger gives each
// one exactly one disposition:
//   - tested:  its Datumline counterpart is exported by the named source
//              file, and the named test file exercises it (the test file
//              names the counterpart, or the `evidence` text where the test
//              reaches it through a pipeline);
//   - retired: the owning design leaves no counterpart; the entry names the
//              design and the reason.
//
// V1.103 App.jsx was deleted at the switch (DATA-BUILD-016); the function
// names it defined, and those of its notification helpers (lines 545 to 564),
// were recorded before the deletion in fixtures/v1103-app-functions.json with
// the file's SHA-256, and the checks below read that record.
//
// Test data only: no record holds PHI. Vitest project 'server'.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { HAS_DOCS } from '../helpers/local-docs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const V1103_APP = JSON.parse(readFileSync(path.join(ROOT, 'tests', 'domain', 'fixtures', 'v1103-app-functions.json'), 'utf8'));

const tested = (counterpart, source, test, evidence = counterpart) => ({ disposition: 'tested', counterpart, source, test, evidence });
const retired = (design, reason) => ({ disposition: 'retired', design, reason });

const MIGRATION_RETIRED = retired(
  'data-platform',
  'The pilot starts from a fresh synthetic seed and converts no V1.103 data, so no migration runs (data-platform design, Starting Data: Archive and Seed).',
);

/** One entry per function of platform audit section 14, keyed by its V1.103 name. */
const LEDGER = Object.freeze({
  closeActiveSlaAttempt: tested('closeOpenAttempt', 'src/domain/sla.js', 'tests/domain/sla-attempt-close.test.js'),
  appendStageAttempt: tested('openAttempt', 'src/domain/sla.js', 'tests/domain/sla-attempt-open.test.js'),
  reassignActiveAttempt: tested('reassignOwner', 'src/domain/sla.js', 'tests/domain/sla-reassign.test.js'),
  correctUnknownAttempt: retired(
    'sla',
    'The outcome set has no unknown and no attempt with uncomputable timing is ever stored, so nothing needs correcting (SLA-ATTEMPT-018).',
  ),
  getSlaInfo: tested('attemptLiveState', 'src/domain/sla.js', 'tests/domain/sla-live-state.test.js'),
  missingOwnerReason: tested('missingOwnerReason', 'src/domain/sla.js', 'tests/domain/sla-ownership.test.js'),
  eligibleOwnersForAttempt: tested('eligibleOwnersFor', 'src/domain/sla.js', 'tests/domain/sla-ownership.test.js'),
  makeTimeToSubmitSnapshot: tested('timeToSubmitBusinessHours', 'src/domain/workflow.js', 'tests/domain/time-to-submit-preview.test.js'),
  processScheduledSlaActivations: tested('activateDue', 'server/services/sla/activation.js', 'tests/api/sla/activations.test.js', 'runActivations'),
  processScheduledBreachCategorySets: tested('activateDue', 'server/services/sla/activation.js', 'tests/api/sla/activations.test.js', 'runActivations'),
  processScheduledActivations: tested('runActivations', 'server/services/sla/activation.js', 'tests/api/sla/activations.test.js'),
  migrateToV101: MIGRATION_RETIRED,
  migrateV101Full: MIGRATION_RETIRED,
  allocateEvaluationId: tested('allocateId', 'server/repo/ids.js', 'tests/server/repo/ids.test.js'),
  diffEvaluationVersions: tested('diffEvaluationVersions', 'src/domain/workflow.js', 'tests/domain/workflow-diff.test.js'),
  reconcileRecurrenceCases: tested('reconcileCase', 'src/domain/recurrence.js', 'tests/domain/recurrence-reconcile-active.test.js'),
  makeNotification: tested('renderNotification', 'src/domain/notificationText.js', 'tests/domain/notification-text.test.js'),
  notifyProgramQALeads: tested('resolveRecipients', 'server/services/notifications/recipients.js', 'tests/server/notifications/notify-pipeline.test.js', 'NOTIF-RESOLVE'),
  notifyUserByName: tested('resolveRecipients', 'server/services/notifications/recipients.js', 'tests/server/notifications/notify-pipeline.test.js', 'NOTIF-RESOLVE'),
  notifyProgramOperationalLeads: tested('resolveRecipients', 'server/services/notifications/recipients.js', 'tests/server/notifications/notify-pipeline.test.js', 'NOTIF-RESOLVE'),
  // The recipient resolution drops the actor and repeated recipients, as V1.103's helper did.
  dedupeNotifications: tested('resolveRecipients', 'server/services/notifications/recipients.js', 'tests/server/notifications/notify-pipeline.test.js', 'excludes both'),
  notificationKey: tested('deliveredDeduplicationKey', 'src/domain/notificationRules.js', 'tests/domain/notification-rules.test.js'),
  ledgerEntriesFor: tested('insertLedgerRow', 'server/services/notifications/ledger.js', 'tests/server/notifications/dedup-ledger.test.js', 'notificationLedger'),
  applyReportFilters: tested('runReport', 'src/domain/metrics/report.js', 'tests/domain/report-run.test.js'),
  runReportDefinition: tested('runReport', 'src/domain/metrics/report.js', 'tests/domain/report-run.test.js'),
  toCSV: tested('toCsv', 'src/domain/csv.js', 'tests/domain/csv.test.js'),
  parseCSV: tested('parseCsv', 'server/services/master-data/csv.js', 'tests/server/mdata/csv-parse.test.js'),
});

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const entries = Object.entries(LEDGER).map(([name, entry]) => ({ name, ...entry }));

describe('the V1.103-only function ledger (DATA-DOMAIN-012)', () => {
  // @spec DATA-DOMAIN-012
  it('names only functions that V1.103 App.jsx defines', () => {
    expect(entries.filter((e) => !V1103_APP.functions.includes(e.name)).map((e) => e.name)).toEqual([]);
  });

  // @spec DATA-DOMAIN-012
  it.each(entries.filter((e) => e.disposition === 'tested'))('$name: $counterpart is exported by its source and exercised by $test', (e) => {
    expect(existsSync(path.join(ROOT, e.source)), e.source).toBe(true);
    expect(new RegExp(`export (async )?function ${e.counterpart}\\b`).test(read(e.source)), `${e.source} exports ${e.counterpart}`).toBe(true);
    expect(existsSync(path.join(ROOT, e.test)), e.test).toBe(true);
    expect(read(e.test), `${e.test} names ${e.evidence}`).toContain(e.evidence);
  });

  // Section 14 names most functions in backticks; it names the rest as groups resolved against App.jsx:
  // `processScheduled*`, "both migrations" (every migrate* function) and "the notification helpers (545-564)".
  // @spec DATA-DOMAIN-012
  it.skipIf(!HAS_DOCS)('holds every function platform audit section 14 lists, and no other', () => {
    const audit = read('docs/research/platform-audit.md');
    const start = audit.indexOf('### Logic in App.jsx with no Phase-1 equivalent');
    const section = audit.slice(start, audit.indexOf('Recommendation:', start));
    const defined = (pattern) => V1103_APP.functions.filter((name) => new RegExp(`^(?:${pattern})$`).test(name));
    const named = [...section.matchAll(/`([A-Za-z][A-Za-z0-9]*)`/g)].map((m) => m[1]);
    const listed = new Set([
      ...named,
      ...(section.includes('`processScheduled*`') ? defined('processScheduled[A-Za-z]*') : []),
      ...(section.includes('both migrations') ? defined('migrate[A-Za-z0-9]*') : []),
      ...(section.includes('the notification helpers (545-564)') ? V1103_APP.notificationHelpersLines545to564 : []),
    ]);
    expect([...listed].sort()).toEqual(Object.keys(LEDGER).sort());
  });

  // @spec DATA-DOMAIN-012
  it.skipIf(!HAS_DOCS)('gives every retired function an existing owning design and a reason', () => {
    for (const e of entries.filter((x) => x.disposition === 'retired')) {
      expect(existsSync(path.join(ROOT, 'docs', 'intent', e.design, `${e.design}-design.md`)), e.name).toBe(true);
      expect(e.reason.trim().length, e.name).toBeGreaterThan(20);
    }
    expect(entries.every((e) => ['tested', 'retired'].includes(e.disposition))).toBe(true);
  });
});
