// @vitest-environment node
//
// API tests for SLA's invariant check at commit and on a stored violation
// (sub-slice 2d, area A5). The in-process server assembles `data`, the real
// `iam`, `mdata` and `sla` components, the stub NOTIF sibling and the
// stand-in EVAL sibling of tests/helpers/server/sla-invariant-server.js, whose
// collection action `evaluations.fixtureWrite`
// (POST /api/evaluations/actions/fixtureWrite, body `{ evaluation }`) inserts
// or replaces a whole evaluation record. The Administrator is signed in
// through POST /api/auth/login; the clock is the manual clock at
// 2026-10-05T14:00:00.000Z; scheduling is off.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Invariants, the
// paragraph after INV-10: a commit that would break an invariant is rejected
// with 500 INTEGRITY_VIOLATION naming it in details.invariant and recorded in
// system health; a stored violation degrades health, keeps the rest of the
// store available and makes every write to that evaluation fail with the
// same 500 until an operator restores a backup; SLA scan job, step 1: the
// scan does not repair) and docs/intent/data-platform/data-platform-design.md
// (System Health: store.integrityViolations; Error envelope; Background Job
// Runner: runner.run(name, trigger)).
//
// This file depends on the DATA commit-check hook through which SLA's
// invariant check runs on every committed evaluation, and on the `sla.scan`
// job body of sub-slice 2d.
//
// Assumptions where no design fixes the detail:
//   - a write refused because the stored evaluation already breaks an
//     invariant names that stored invariant in details.invariant ("the same
//     500");
//   - "until an operator restores a backup" is not exercised here:
//     store:restore arrives in sub-slice 2h.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { openAttempt as openSlaAttempt } from '../../../src/domain/sla.js';
import { DIRECTORY, PROGRAM_CALENDAR, PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import {
  draftWithOpenSubmission,
  draftWithoutAttempt,
  edited,
  openAttempt,
  reassignOpenAttempt,
  resetSlaRecordIds,
  SLA_USERS,
  submittedEvaluation,
  submittedLateEvaluation,
} from '../../helpers/server/sla-invariant-records.js';
import { startSlaInvariantServer } from '../../helpers/server/sla-invariant-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

beforeEach(() => {
  resetSlaRecordIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

/** A submitted evaluation stored as EV-1001 with its qa_lead_review missing: it breaks INV-3. */
function brokenSubmitted() {
  return edited(submittedEvaluation({ id: 'EV-1001' }), (e) => {
    e.slaAttempts.pop();
  });
}

/** The same evaluation with an open qa_lead_review appended: it would keep every invariant. */
function repairedFrom(stored) {
  return edited(stored, (e) => {
    e.slaAttempts.push(openAttempt({ stageType: 'qa_lead_review', day: 0, slot: 'pm' }));
  });
}

describe('a commit that would break an SLA invariant', () => {
  // @spec SLA-INV-024, SLA-INV-025
  it('answers 500 INTEGRITY_VIOLATION naming sla_inv_3, stores nothing and lists the violation in system health', async () => {
    const server = await startSlaInvariantServer();
    expect((await server.adminHealth()).store.integrityViolations).toEqual([]);
    const revBefore = server.repo.storeRev();
    const broken = edited(submittedEvaluation(), (e) => {
      delete e.id;
      e.slaAttempts.pop();
    });

    const res = await server.fixtureWrite(broken);

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_3' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.records('evaluations')).toEqual([]);

    const violations = (await server.adminHealth()).store.integrityViolations;
    const recorded = violations.filter((v) => v.invariant === 'sla_inv_3');
    expect(recorded).toHaveLength(1);
    expect((await server.publicHealth()).status).toBe('degraded');
  });

  // @spec SLA-INV-024
  it('commits a write that keeps every invariant and refuses the next one that breaks INV-3, keeping the stored record', async () => {
    const server = await startSlaInvariantServer();
    const created = await server.fixtureWrite(edited(submittedEvaluation(), (e) => delete e.id));
    const body = expectActionEnvelope(created, { status: 200, primary: { id: 'EV-1001', version: 1 } });
    expect(body.data.status).toBe('submitted');
    const stored = server.repo.get('evaluations', 'EV-1001');
    const revAfterCreate = server.repo.storeRev();

    const res = await server.fixtureWrite(
      edited(stored, (e) => {
        e.slaAttempts.pop();
      }),
    );

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_3', collection: 'evaluations', id: 'EV-1001' } });
    expect(server.repo.storeRev()).toBe(revAfterCreate);
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
  });

  // @spec SLA-INV-024, SLA-INV-013
  it('answers 500 INTEGRITY_VIOLATION naming sla_inv_5 for a change to a closed attempt', async () => {
    const server = await startSlaInvariantServer({ evaluations: [submittedEvaluation({ id: 'EV-1001' })] });
    const stored = server.repo.get('evaluations', 'EV-1001');

    const res = await server.fixtureWrite(
      edited(stored, (e) => {
        e.slaAttempts[0].closureReason = 'resubmitted';
      }),
    );

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_5', id: 'EV-1001' } });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
  });

  // @spec SLA-INV-024, SLA-INV-015
  it('answers 500 INTEGRITY_VIOLATION naming sla_inv_6 for a noncompliant outcome rewritten to compliant', async () => {
    const server = await startSlaInvariantServer({ evaluations: [submittedLateEvaluation({ id: 'EV-1001' })] });
    const stored = server.repo.get('evaluations', 'EV-1001');
    expect(stored.slaAttempts[0].outcome).toBe('noncompliant');

    const res = await server.fixtureWrite(
      edited(stored, (e) => {
        e.slaAttempts[0].outcome = 'compliant';
      }),
    );

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_6', id: 'EV-1001' } });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
  });

  // @spec SLA-INV-014
  it('commits a reassignment of the open attempt: the current entry released and one new entry appended', async () => {
    const server = await startSlaInvariantServer({ evaluations: [submittedEvaluation({ id: 'EV-1001' })] });
    const stored = server.repo.get('evaluations', 'EV-1001');

    const res = await server.fixtureWrite(reassignOpenAttempt(stored, { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' }));

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const history = server.repo.get('evaluations', 'EV-1001').slaAttempts[1].ownershipHistory;
    expect(history.map((e) => e.releasedAtIso)).toEqual(['2026-10-05T17:00:00.000Z', null]);
    expect(history[1].ownerUserId).toBe(SLA_USERS.qaLead.id);
  });
});

describe('an attempt stored inside its evaluation', () => {
  // @spec SLA-ATTEMPT-001
  it('stores an opened attempt in evaluation.slaAttempts under its ATT- ID, bumps the evaluation version, and refuses a stale baseVersion', async () => {
    const server = await startSlaInvariantServer({ evaluations: [draftWithoutAttempt({ id: 'EV-1001' })] });
    const stored = server.repo.get('evaluations', 'EV-1001');
    expect(stored.version).toBe(1);
    const atIso = '2026-10-05T14:00:00.000Z';
    const ids = { attemptId: `ATT-${testUlid(501)}`, ownershipEntryId: `OWN-${testUlid(502)}` };
    const opened = openSlaAttempt(stored, {
      stageType: 'qas_submission',
      owner: { ownerKind: 'user', ownerUserId: SLA_USERS.qas.id, chosen: false },
      atIso,
      startBasis: 'first_save',
      effectiveSeverity: null,
      calendar: PROGRAM_CALENDAR,
      slaConfig: PROGRAM_SLA_CONFIG,
      directory: DIRECTORY,
      ids,
    });

    const res = await server.fixtureWrite({ ...opened, encounterFirstEnteredAtIso: atIso }, 1);

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const afterOpen = server.repo.get('evaluations', 'EV-1001');
    expect(afterOpen.version).toBe(2);
    expect(afterOpen.slaAttempts).toHaveLength(1);
    expect(afterOpen.slaAttempts[0].id).toBe(ids.attemptId);
    expect(afterOpen.slaAttempts[0].id).toMatch(/^ATT-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(afterOpen.slaAttempts[0]).toEqual(opened.slaAttempts[0]);

    const stale = await server.fixtureWrite(
      edited(afterOpen, (e) => {
        e.slaAttempts = [];
      }),
      1,
    );

    expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION' });
    expect(server.repo.get('evaluations', 'EV-1001').slaAttempts).toEqual(afterOpen.slaAttempts);
    expect(server.repo.get('evaluations', 'EV-1001').version).toBe(2);
  });
});

describe('a stored evaluation that violates an SLA invariant', () => {
  // @spec SLA-INV-027
  it('fails a later write that keeps the violation with 500 INTEGRITY_VIOLATION', async () => {
    const stored = brokenSubmitted();
    const server = await startSlaInvariantServer({ evaluations: [stored] });

    const res = await server.fixtureWrite(
      edited(stored, (e) => {
        e.content.overallComment = 'Second look at the call opening.';
      }),
    );

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_3', id: 'EV-1001' } });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
  });

  // @spec SLA-INV-027
  it('fails even a write that would repair it, with the same 500', async () => {
    const stored = brokenSubmitted();
    const server = await startSlaInvariantServer({ evaluations: [stored] });

    const res = await server.fixtureWrite(repairedFrom(stored));

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'sla_inv_3', id: 'EV-1001' } });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
    expect(server.repo.get('evaluations', 'EV-1001').version).toBe(1);
  });

  // @spec SLA-INV-027
  it('keeps failing every write to it, while writes to other evaluations commit', async () => {
    const stored = brokenSubmitted();
    const server = await startSlaInvariantServer({ evaluations: [stored] });

    for (let i = 0; i < 3; i += 1) {
      const res = await server.fixtureWrite(repairedFrom(stored));
      expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    }
    const other = await server.fixtureWrite(edited(draftWithOpenSubmission(), (e) => delete e.id));
    expectActionEnvelope(other, { status: 200, primary: { id: 'EV-1002', version: 1 } });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);
  });

  // @spec SLA-INV-028
  it('is never repaired: not at startup, not by a refused commit, not by sla.scan', async () => {
    const stored = brokenSubmitted();
    const server = await startSlaInvariantServer({ evaluations: [stored] });
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);

    const refused = await server.fixtureWrite(repairedFrom(stored));
    expect(refused.status).toBe(500);
    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);

    await server.runner.run('sla.scan', { kind: 'manual' });
    await server.runner.run('sla.scan', { kind: 'manual' });

    const after = server.repo.get('evaluations', 'EV-1001');
    expect(after).toEqual(stored);
    expect(after.version).toBe(1);
    expect(after.slaAttempts).toHaveLength(1);
    expect(after.slaAttempts[0].stageType).toBe('qas_submission');
  });
});
