// @vitest-environment node
//
// API tests for drift found by the `recurrence.reconcile` job (sub-slice 2f,
// area A6): changes the job makes under `cause.kind = "reconcile_job"`,
// their audit events, the drift and unplaceable lists of the run result,
// the warnings Administrator health lists, and a second run on unchanged
// data.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Server wrapper and triggers, item 2: every routine run uses
// `cause.kind = "reconcile_job"` with its `jobRunId`, and any change it makes
// is drift; the job result with `drift: [{ caseId, identityKey, events[] }]`
// and `unplaceable: [{ evaluationId, flagCode, reason }]`; `ctx.warn` codes
// `recurrence_drift` and `recurrence_unplaceable` naming the affected case
// and evaluation IDs, listed in `jobWarnings`; Recurrence Case Record:
// `removedOccurrences[]` reason `flag_removed` when the counted version no
// longer carries the flag, automatic changes attributed to the system;
// Audit Events: automatic changes appended with `systemEffect`, actor null,
// `actorNameSnapshot: "System"`, the transaction's own source (`job`), and
// `details.drift: true` under `reconcile_job`; Invariants 8: a second run on
// unchanged data writes nothing) and its specs RECUR-JOB-007, 012, 013, 014,
// 016, 017, RECUR-AUDIT-007, RECUR-AUDIT-022, RECUR-CASE-027 and
// RECUR-INV-012, and from docs/intent/data-platform/data-platform-design.md
// (System Health: `jobWarnings` entries `{ jobName, code, message, atIso }`;
// run records: `lastOutcome` `changed` or `ok`, each run's warnings
// replacing the previous run's).
//
// Store: built once through the real actions on a server with the real
// RECUR component (recur-job-helpers.js), so inline reconciliation leaves it
// consistent:
//   - EV-1 (2026-10-01) and EV-2 (2026-10-02), Avery Haven, flags RF-02 and
//     RF-03: case A (HAVEN|<avery>|RF-02) and case B (HAVEN|<avery>|RF-03),
//     each open with count 2 and targeted_coaching;
//   - EV-3 (Blake Both, RF-03) and EV-4 (Blake Both, no flag): one
//     occurrence of HAVEN|<blake>|RF-03, no case;
//   - EV-5 (Jordan Lee, E-405, RF-02): one occurrence, no case.
// Then the store is edited between servers, as no slice-2 action can make
// drift:
//   - RF-02 is removed from EV-2's counted version: case A drops to count 1;
//   - RF-03 is removed from EV-1's and EV-2's counted versions: case B's key
//     keeps its case and has no occurrence left;
//   - RF-03 (copied from EV-3) is added to EV-4's counted version: an extra
//     counted occurrence not yet reconciled, so Blake's group reaches 2;
//   - the severity snapshot of RF-02 is removed from EV-5's counted version:
//     EV-5 is unplaceable (`incomplete_flag_snapshot`).
// One manual run (`runner.run`, trigger `manual`) then reconciles the store;
// the tests below read what it did. The last test runs the job again.
//
// Readings where no design fixes the detail:
//   - the job result is the `details` of the run's `ctx.log` line;
//   - each `drift[].events[]` entry is a reconcileCase event whose `type` is
//     the event name (`opened`, `adjusted`, ...);
//   - `casesChanged` counts existing cases the run wrote and `casesOpened`
//     the cases it created, so a run that opens one case and changes two
//     reports 1 and 2.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addCountedFlag,
  buildRecurDocument,
  driveCounted,
  dropFlagSeverity,
  identityKeyOf,
  prepareRecurStore,
  RECUR_JOB,
  removeCountedFlag,
  startRecurServer,
} from '../../helpers/server/recur-job-helpers.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

let fixture;
let built;
let keys;
let h;
let before;
let run;
let statusAfterRun;

function evaluationNumber(id) {
  return Number(String(id).slice(3));
}

function byEvaluationNumber(a, b) {
  return evaluationNumber(a.evaluationId) - evaluationNumber(b.evaluationId);
}

beforeAll(async () => {
  const prepared = await prepareRecurStore();
  fixture = prepared.fixture;
  built = await buildRecurDocument({
    document: prepared.document,
    build: async (s) => {
      const e1 = await driveCounted(s, fixture, { careNavigator: 'avery', flags: ['RF-02', 'RF-03'], encounterLocal: '2026-10-01T10:00' });
      const e2 = await driveCounted(s, fixture, { careNavigator: 'avery', flags: ['RF-02', 'RF-03'], encounterLocal: '2026-10-02T10:00' });
      const e3 = await driveCounted(s, fixture, { careNavigator: 'blake', flags: ['RF-03'], encounterLocal: '2026-10-01T11:00' });
      const e4 = await driveCounted(s, fixture, { careNavigator: 'blake', flags: [], encounterLocal: '2026-10-02T11:00' });
      const e5 = await driveCounted(s, fixture, { careNavigator: 'jordanA', flags: ['RF-02'], encounterLocal: '2026-10-01T12:00' });
      return { e1: e1.id, e2: e2.id, e3: e3.id, e4: e4.id, e5: e5.id };
    },
  });
  keys = {
    a: identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-02'),
    b: identityKeyOf('HAVEN', fixture.careNavigators.avery.id, 'RF-03'),
    c: identityKeyOf('HAVEN', fixture.careNavigators.blake.id, 'RF-03'),
  };
  const ids = built.built;

  h = await startRecurServer({
    document: built.document,
    clockIso: built.nextIso,
    editAtIso: built.editIso,
    edit: (document, opts) => {
      removeCountedFlag(document, ids.e2, 'RF-02', opts);
      removeCountedFlag(document, ids.e1, 'RF-03', opts);
      removeCountedFlag(document, ids.e2, 'RF-03', opts);
      addCountedFlag(document, ids.e4, 'RF-03', ids.e3, opts);
      dropFlagSeverity(document, ids.e5, 'RF-02', opts);
    },
  });
  const caseA = h.caseFor(keys.a);
  const caseB = h.caseFor(keys.b);
  if (!caseA || !caseB || h.caseFor(keys.c)) throw new Error('The built store does not hold cases A and B only.');
  before = {
    caseA,
    caseB,
    auditCount: h.auditEvents().length,
    storeRev: h.storeRev(),
  };
  statusAfterRun = await h.runJob({ kind: 'manual' });
  run = h.lastReconcileRun();
}, 240000);

afterAll(async () => {
  await h?.close();
  await closeAllTestServers();
});

const CAUSE = () => ({ kind: 'reconcile_job', jobRunId: run.runId });

describe('a routine run that finds drift', () => {
  // @spec RECUR-JOB-016
  it('ends changed, with the run result logged once for the run', () => {
    expect(statusAfterRun.lastOutcome).toBe('changed');
    expect(statusAfterRun.runs).toBe(1);
    expect(h.reconcileRuns()).toHaveLength(1);
    expect(run.result.runId).toBe(run.runId);
    expect(run.result.cause).toBe('reconcile_job');
    expect(run.result.startedAtIso).toBe(built.nextIso);
    expect(h.storeRev()).toBeGreaterThan(before.storeRev);
  });

  // @spec RECUR-JOB-007
  it('scans the keys with occurrences plus the keys of existing cases, including a case key with no occurrence left', () => {
    // HAVEN|<avery>|RF-02 (EV-1, case A), HAVEN|<avery>|RF-03 (case B only), HAVEN|<blake>|RF-03 (EV-3, EV-4).
    // EV-5 is unplaceable, so HAVEN|<jordan>|RF-02 has no occurrence and no case.
    expect(run.result.keysScanned).toBe(3);
    expect(run.result.errors).toEqual([]);
  });

  // @spec RECUR-JOB-012, RECUR-CASE-027, RECUR-CORE-027
  it('adjusts case A below threshold with the removed evaluation recorded as flag_removed, under the reconcile_job cause', () => {
    const caseA = h.caseFor(keys.a);

    expect(caseA.id).toBe(before.caseA.id);
    expect(caseA.version).toBe(before.caseA.version + 1);
    expect(caseA.status).toBe('adjusted_below_threshold');
    expect(caseA.count).toBe(1);
    expect(caseA.occurrences.map((o) => o.evaluationId)).toEqual([built.built.e1]);
    expect(caseA.computedActionKey).toBeNull();
    expect(caseA.windowStartDate).toBeNull();
    expect(caseA.updatedByUserId).toBeNull();

    expect(caseA.adjustments).toHaveLength(before.caseA.adjustments.length + 1);
    expect(caseA.adjustments.at(-1)).toMatchObject({
      previousCount: 2,
      newCount: 1,
      previousRequiredActionKey: 'targeted_coaching',
      removedOccurrences: [{ evaluationId: built.built.e2, reason: 'flag_removed' }],
      cause: CAUSE(),
      episode: 1,
    });
    expect(caseA.statusHistory.at(-1)).toMatchObject({
      fromStatus: 'open',
      toStatus: 'adjusted_below_threshold',
      byUserId: null,
      cause: CAUSE(),
      episode: 1,
    });
  });

  // @spec RECUR-JOB-012, RECUR-CASE-027, RECUR-CORE-027
  it('adjusts case B, whose key has no occurrence left, with both evaluations removed as flag_removed', () => {
    const caseB = h.caseFor(keys.b);

    expect(caseB.status).toBe('adjusted_below_threshold');
    expect(caseB.count).toBe(0);
    expect(caseB.occurrences).toEqual([]);
    const adjustment = caseB.adjustments.at(-1);
    expect(adjustment.previousCount).toBe(2);
    expect(adjustment.newCount).toBe(0);
    expect(adjustment.cause).toEqual(CAUSE());
    expect([...adjustment.removedOccurrences].sort(byEvaluationNumber)).toEqual([
      { evaluationId: built.built.e1, reason: 'flag_removed' },
      { evaluationId: built.built.e2, reason: 'flag_removed' },
    ]);
  });

  // @spec RECUR-JOB-012, RECUR-JOB-013
  it('opens a case for the extra counted occurrence not yet reconciled, created by the system under the reconcile_job cause', () => {
    const caseC = h.caseFor(keys.c);

    expect(caseC).toBeDefined();
    expect(caseC.id).toMatch(/^RC-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(caseC.status).toBe('open');
    expect(caseC.episode).toBe(1);
    expect(caseC.count).toBe(2);
    expect(caseC.occurrences.map((o) => o.evaluationId)).toEqual([built.built.e3, built.built.e4]);
    expect(caseC.computedActionKey).toBe('targeted_coaching');
    expect(caseC.requiredActionKey).toBe('targeted_coaching');
    expect(caseC.createdCause).toEqual(CAUSE());
    expect(caseC.createdByUserId).toBeNull();
    expect(caseC.updatedByUserId).toBeNull();
    expect(caseC.statusHistory).toHaveLength(1);
    expect(caseC.statusHistory[0]).toMatchObject({ fromStatus: null, toStatus: 'open', byUserId: null, cause: CAUSE(), episode: 1 });
  });

  // @spec RECUR-JOB-013, RECUR-JOB-015
  it('records every change as drift { caseId, identityKey, events } and counts one case opened and two changed', () => {
    const caseA = h.caseFor(keys.a);
    const caseB = h.caseFor(keys.b);
    const caseC = h.caseFor(keys.c);
    const drift = [...run.result.drift].sort((x, y) => x.identityKey.localeCompare(y.identityKey));
    const expected = [
      { caseId: caseA.id, identityKey: keys.a, type: 'adjusted' },
      { caseId: caseB.id, identityKey: keys.b, type: 'adjusted' },
      { caseId: caseC.id, identityKey: keys.c, type: 'opened' },
    ].sort((x, y) => x.identityKey.localeCompare(y.identityKey));

    expect(drift).toHaveLength(3);
    drift.forEach((entry, i) => {
      expect(Object.keys(entry).sort()).toEqual(['caseId', 'events', 'identityKey']);
      expect(entry.caseId).toBe(expected[i].caseId);
      expect(entry.identityKey).toBe(expected[i].identityKey);
      expect(entry.events.map((event) => event.type)).toEqual([expected[i].type]);
    });
    expect(run.result.casesOpened).toBe(1);
    expect(run.result.casesChanged).toBe(2);
  });

  // @spec RECUR-JOB-014
  it('lists the evaluation with an incomplete flag snapshot as unplaceable and derives no occurrence from it', () => {
    expect(run.result.unplaceable).toEqual([{ evaluationId: built.built.e5, flagCode: 'RF-02', reason: 'incomplete_flag_snapshot' }]);
    const jordanKey = identityKeyOf('HAVEN', fixture.careNavigators.jordanA.id, 'RF-02');
    expect(h.caseFor(jordanKey)).toBeUndefined();
  });

  // @spec RECUR-AUDIT-022, RECUR-AUDIT-007, RECUR-JOB-013
  it('writes one audit event per changed case with details.drift true, the cause, source job and the System actor', () => {
    const newEvents = h.auditEvents().slice(before.auditCount);
    const expected = [
      { caseId: h.caseFor(keys.a).id, action: 'recurrence_case.adjusted_below_threshold' },
      { caseId: h.caseFor(keys.b).id, action: 'recurrence_case.adjusted_below_threshold' },
      { caseId: h.caseFor(keys.c).id, action: 'recurrence_case.opened' },
    ];

    for (const { caseId, action } of expected) {
      const events = newEvents.filter((event) => event.entityId === caseId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        action,
        entityType: 'recurrence_case',
        entityId: caseId,
        programCode: 'HAVEN',
        source: 'job',
        jobName: RECUR_JOB,
        actorUserId: null,
        actorRole: null,
        actorNameSnapshot: 'System',
      });
      expect(events[0].details.drift).toBe(true);
      expect(events[0].details.cause).toEqual(CAUSE());
    }
  });

  // @spec RECUR-JOB-017
  it('reports the drift and the unplaceable evaluation through ctx.warn, naming the case and evaluation IDs, in the run record', () => {
    const warnings = h.jobStatus().warnings;
    expect(warnings.map((w) => w.code).sort()).toEqual(['recurrence_drift', 'recurrence_unplaceable']);

    const drift = warnings.find((w) => w.code === 'recurrence_drift');
    for (const key of ['a', 'b', 'c']) expect(drift.message).toContain(h.caseFor(keys[key]).id);
    const unplaceable = warnings.find((w) => w.code === 'recurrence_unplaceable');
    expect(unplaceable.message).toContain(built.built.e5);
  });

  // @spec RECUR-JOB-017
  it('lists both warnings in GET /api/admin/health jobWarnings under the job name', async () => {
    const health = await h.adminHealth();
    const mine = health.jobWarnings.filter((w) => w.jobName === RECUR_JOB);

    expect(mine.map((w) => w.code).sort()).toEqual(['recurrence_drift', 'recurrence_unplaceable']);
    for (const warning of mine) {
      expect(Object.keys(warning).sort()).toEqual(['atIso', 'code', 'jobName', 'message']);
      expect(warning.atIso).toBe(built.nextIso);
    }
    expect(mine.find((w) => w.code === 'recurrence_unplaceable').message).toContain(built.built.e5);
    expect(mine.find((w) => w.code === 'recurrence_drift').message).toContain(h.caseFor(keys.c).id);
  });
});

describe('a second run on unchanged data', () => {
  // @spec RECUR-INV-012, RECUR-JOB-016, RECUR-JOB-017
  it('commits nothing, writes no audit event, requests no notification and ends ok', async () => {
    const revBefore = h.storeRev();
    const auditBefore = h.auditEvents().length;
    const requestsBefore = h.notifyRequests().length;
    const casesBefore = h.cases().map((c) => ({ id: c.id, version: c.version }));

    const status = await h.runJob({ kind: 'manual' });

    expect(status.lastOutcome).toBe('ok');
    expect(status.runs).toBe(2);
    expect(h.storeRev()).toBe(revBefore);
    expect(h.auditEvents()).toHaveLength(auditBefore);
    expect(h.notifyRequests()).toHaveLength(requestsBefore);
    expect(h.cases().map((c) => ({ id: c.id, version: c.version }))).toEqual(casesBefore);

    const second = h.lastReconcileRun();
    expect(second.runId).not.toBe(run.runId);
    expect(second.result.drift).toEqual([]);
    expect(second.result.casesOpened).toBe(0);
    expect(second.result.casesChanged).toBe(0);
    expect(second.result.errors).toEqual([]);
    expect(second.result.unplaceable).toEqual([{ evaluationId: built.built.e5, flagCode: 'RF-02', reason: 'incomplete_flag_snapshot' }]);
    // This run's warnings replace the first run's: no drift is left, the unplaceable evaluation still is.
    expect(status.warnings.map((w) => w.code)).toEqual(['recurrence_unplaceable']);
  }, 60000);
});

describe('a run the seed generator drives', () => {
  // The same drifted store on a second server; the run carries source seed,
  // as the seed generator's boundary runs do (data-platform design, Seed generator).
  // @spec RECUR-AUDIT-007
  it('appends each changed case event with source seed, the job name and the System actor', async () => {
    const ids = built.built;
    const seeded = await startRecurServer({
      document: built.document,
      clockIso: built.nextIso,
      editAtIso: built.editIso,
      edit: (document, opts) => {
        removeCountedFlag(document, ids.e2, 'RF-02', opts);
        removeCountedFlag(document, ids.e1, 'RF-03', opts);
        removeCountedFlag(document, ids.e2, 'RF-03', opts);
        addCountedFlag(document, ids.e4, 'RF-03', ids.e3, opts);
        dropFlagSeverity(document, ids.e5, 'RF-02', opts);
      },
    });
    try {
      const auditBefore = seeded.auditEvents().length;
      const status = await seeded.runJob({ kind: 'schedule' }, { source: 'seed' });
      expect(status.lastOutcome).toBe('changed');

      const caseEvents = seeded.auditEvents().slice(auditBefore).filter((event) => event.entityType === 'recurrence_case');
      expect(caseEvents.map((event) => event.action).sort()).toEqual([
        'recurrence_case.adjusted_below_threshold',
        'recurrence_case.adjusted_below_threshold',
        'recurrence_case.opened',
      ]);
      for (const event of caseEvents) {
        expect(event).toMatchObject({ source: 'seed', jobName: RECUR_JOB, actorUserId: null, actorRole: null, actorNameSnapshot: 'System' });
      }
    } finally {
      await seeded.close();
    }
  }, 120000);
});
