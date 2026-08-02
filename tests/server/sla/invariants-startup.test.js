// @vitest-environment node
//
// Server tests for SLA's invariant check on a stored file (sub-slice 2d,
// area A5): SLA's entries in DATA's validation severity table, startup
// validation of a store holding violating evaluations, and the strict mode
// that seed and backup restore validation use.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Invariants and
// the paragraph after them: SLA registers its invariants as warnings; a
// violation found at startup degrades health and keeps the rest of the store
// available; seed and backup restore treat every violation as blocking; no
// `unknownSlaCases`; Code modules, Registration: one validation entry per
// code `sla_inv_1` to `sla_inv_10`, `startupSeverity: "warning"`, running
// checkSlaInvariants on every evaluation) and
// docs/intent/data-platform/data-platform-design.md (Validation severity;
// Startup validation and unavailable mode; Module contracts, Validation
// findings: runValidation stamps each finding with its registered `code`,
// `owner` and the severity of its mode, every finding `blocking` in `strict`
// mode; Module Map: registry.validations() and registry.collections()).
//
// The registry for runValidation assembles `data`, a stub IAM sibling (with
// `iam.declarePermissions`), the real `mdata` and `sla` components, the stub
// NOTIF sibling and the stand-in EVAL sibling of
// tests/helpers/server/sla-invariant-server.js. The started server uses the
// real IAM component instead, with the Administrator signed in.
//
// Assumption where no design fixes the detail: an SLA finding names the
// evaluation it concerns (its ID appears in the finding).
//
// Test data only. Vitest project 'server' (node environment).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runValidation } from '../../../server/repo/validate-store.js';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import {
  deletedMarker,
  draftWithOpenSubmission,
  edited,
  resetSlaRecordIds,
  SLA_INVARIANT_CODES,
  submittedEvaluation,
} from '../../helpers/server/sla-invariant-records.js';
import { slaInvariantDocument, slaInvariantRegistry, startSlaInvariantServer } from '../../helpers/server/sla-invariant-server.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

beforeEach(() => {
  resetSlaRecordIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

/**
 * Three stored evaluations: EV-1001 submitted without its open qa_lead_review
 * (INV-3), EV-1002 a soft-deleted draft whose qas_submission is still open
 * (INV-2), EV-1003 a draft that keeps every invariant.
 */
function storedEvaluations() {
  const inv3 = edited(submittedEvaluation({ id: 'EV-1001' }), (e) => {
    e.slaAttempts.pop();
  });
  const inv2 = draftWithOpenSubmission({ id: 'EV-1002', deleted: deletedMarker() });
  const valid = draftWithOpenSubmission({ id: 'EV-1003' });
  return [inv3, inv2, valid];
}

function slaFindings(list) {
  return list.filter((f) => f.owner === 'SLA');
}

function findingFor(list, code, evaluationId) {
  return list.find((f) => f.code === code && JSON.stringify(f).includes(evaluationId)) ?? null;
}

function validate(document, mode) {
  const { registry } = slaInvariantRegistry();
  return runValidation(document, registry, { mode, readSiblingFile: async () => null });
}

describe('SLA entries in the validation severity table', () => {
  // @spec SLA-INV-026, DATA-START-018
  it('registers one warning entry per invariant code sla_inv_1 to sla_inv_10, owned by SLA', () => {
    const { registry } = slaInvariantRegistry();
    const entries = registry.validations().filter((v) => SLA_INVARIANT_CODES.includes(v.code));

    expect(entries.map((v) => v.code).sort()).toEqual([...SLA_INVARIANT_CODES].sort());
    for (const entry of entries) {
      expect(entry.owner).toBe('SLA');
      expect(entry.startupSeverity).toBe('warning');
      expect(typeof entry.check).toBe('function');
    }
  });

  // @spec SLA-INV-029
  it('registers no unknownSlaCases collection, and the assembled store has none', () => {
    const { registry } = slaInvariantRegistry();
    const names = registry.collections().map((c) => c.name);

    expect(names).toContain('evaluations');
    expect(names).toContain('slaOwnerEpisodes');
    expect(names).not.toContain('unknownSlaCases');
    expect(Object.keys(slaInvariantDocument())).not.toContain('unknownSlaCases');
  });
});

describe('startup validation evaluates the SLA invariants on every evaluation', () => {
  // @spec SLA-INV-003, SLA-INV-026
  it('reports each violating evaluation, soft-deleted included, as a warning and the valid one not at all', async () => {
    const { blocking, warnings } = await validate(slaInvariantDocument({ evaluations: storedEvaluations() }), 'startup');

    expect(slaFindings(blocking)).toEqual([]);
    const inv3 = findingFor(warnings, 'sla_inv_3', 'EV-1001');
    const inv2 = findingFor(warnings, 'sla_inv_2', 'EV-1002');
    expect(inv3).toMatchObject({ code: 'sla_inv_3', owner: 'SLA', severity: 'warning' });
    expect(inv2).toMatchObject({ code: 'sla_inv_2', owner: 'SLA', severity: 'warning' });
    expect(slaFindings(warnings).filter((f) => JSON.stringify(f).includes('EV-1003'))).toEqual([]);
    expect(slaFindings(warnings).map((f) => f.code).sort()).toEqual(['sla_inv_2', 'sla_inv_3']);
  });

  // @spec SLA-INV-003
  it('reports nothing for a store whose evaluations keep every invariant', async () => {
    const valid = [draftWithOpenSubmission({ id: 'EV-1001' }), submittedEvaluation({ id: 'EV-1002' })];
    const { blocking, warnings } = await validate(slaInvariantDocument({ evaluations: valid }), 'startup');

    expect(slaFindings(blocking)).toEqual([]);
    expect(slaFindings(warnings)).toEqual([]);
  });
});

describe('seed and backup restore validation (strict mode)', () => {
  // @spec SLA-INV-030
  it('treats every SLA invariant violation as blocking', async () => {
    const { blocking, warnings } = await validate(slaInvariantDocument({ evaluations: storedEvaluations() }), 'strict');

    expect(slaFindings(warnings)).toEqual([]);
    expect(findingFor(blocking, 'sla_inv_3', 'EV-1001')).toMatchObject({ code: 'sla_inv_3', owner: 'SLA', severity: 'blocking' });
    expect(findingFor(blocking, 'sla_inv_2', 'EV-1002')).toMatchObject({ code: 'sla_inv_2', owner: 'SLA', severity: 'blocking' });
    expect(slaFindings(blocking).map((f) => f.code).sort()).toEqual(['sla_inv_2', 'sla_inv_3']);
  });

  // @spec SLA-INV-030
  it('blocks nothing on a store whose evaluations keep every invariant', async () => {
    const { blocking } = await validate(slaInvariantDocument({ evaluations: [submittedEvaluation({ id: 'EV-1001' })] }), 'strict');

    expect(slaFindings(blocking)).toEqual([]);
  });
});

describe('a server started on a store holding SLA invariant violations', () => {
  // @spec SLA-INV-003, SLA-INV-026
  it('starts available with health degraded and lists the findings as warnings', async () => {
    const server = await startSlaInvariantServer({ evaluations: storedEvaluations() });

    const publicHealth = await server.publicHealth();
    expect(publicHealth.status).toBe('degraded');

    const panel = await server.adminHealth();
    const warnings = panel.store.validation.warnings;
    expect(findingFor(warnings, 'sla_inv_3', 'EV-1001')).toMatchObject({ code: 'sla_inv_3', owner: 'SLA', severity: 'warning' });
    expect(findingFor(warnings, 'sla_inv_2', 'EV-1002')).toMatchObject({ code: 'sla_inv_2', owner: 'SLA', severity: 'warning' });
  });

  // @spec SLA-INV-026
  it('keeps the rest of the store available: a write to another evaluation commits', async () => {
    const server = await startSlaInvariantServer({ evaluations: storedEvaluations() });

    const res = await server.fixtureWrite(edited(draftWithOpenSubmission(), (e) => delete e.id));

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1004', version: 1 } });
    expect(server.repo.get('evaluations', 'EV-1004').status).toBe('draft');
  });

  // @spec SLA-INV-028
  it('does not repair the violating evaluations at startup, in memory or in the store file', async () => {
    const stored = storedEvaluations();
    const server = await startSlaInvariantServer({ evaluations: stored });

    expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored[0]);
    expect(server.repo.get('evaluations', 'EV-1002')).toEqual(stored[1]);
    const file = await readStoreFile(server.dataPath);
    expect(file.evaluations).toEqual(stored);
  });
});
