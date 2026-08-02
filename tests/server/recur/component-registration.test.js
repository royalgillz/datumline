// @vitest-environment node
//
// Server tests for RECUR's component registration (sub-slice 2f, area A7):
// server/components/recur.js registered on a fresh createRegistry() beside
// the `data` component and a stub IAM sibling that provides
// `iam.declarePermissions` (tests/helpers/server/recur-repo.js, recurRegistry).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md,
// Interfaces with Other Components, Registration:
//   - Collections: `recurrenceCases` (`idKind` `RC`, natural key
//     `identityKey`, `appendOnlyArrays` `statusHistory`, `actionLog`,
//     `routings`, `resolutions`, `adjustments` and `tierChanges`, never
//     soft-deleted) and `recurrencePolicies` (`idKind` `RCP`,
//     `appendOnlyArrays` `revisions`), both without the platform's standard
//     reads;
//   - Commit checks on `recurrenceCases` and `recurrencePolicies` through
//     `platform.commitCheck`;
//   - Prefixes `RC`, `RCE`, `RCP` and `RCR`; the four 409 case-state codes
//     `ROUTING_NOT_REQUIRED`, `ROUTING_REQUIRED`,
//     `COMPLETION_EVIDENCE_REQUIRED` and `REQUIRED_ACTION_NOT_HELD`, in that
//     order (DATA-CHECK-011); `recur.onEvaluationChanged` through
//     `platform.provide`;
//   - Validation: two blocking entries, `recurrence_default_policy` and
//     `recurrence_policy_revision` (RECUR-POLICY-030), and one warning entry
//     per invariant a stored case can show, `recurrence_inv_1` to
//     `recurrence_inv_5` and `recurrence_inv_7` (RECUR-INV-014);
//   - RECUR registers no create action: cases are created only by
//     reconciliation and policies only by `insertDefaultPolicy`;
// and docs/intent/data-platform/data-platform-design.md (Component
// registration: the registration options and the registry reads
// `collectionFor`, `prefixFor`, `prefixes`, `errorCodeList`, `validations`,
// `commitChecks`, `actions`, `provided`; ID formats: the registered prefix
// table; Validation severity: DATA-START-018 classifies an invalid
// organization default policy and any invalid program policy revision as
// blocking).
//
// Assumption where no design fixes the detail: `naturalKeys` is held as the
// list `['identityKey']`, the form the registration option takes.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { ID_PREFIXES } from '../../../src/domain/ids.js';

import { recurRegistry } from '../../helpers/server/recur-repo.js';

const CASE_HISTORY_ARRAYS = Object.freeze(['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges']);

const RECUR_STATE_CODES = Object.freeze([
  { code: 'ROUTING_NOT_REQUIRED', status: 409 },
  { code: 'ROUTING_REQUIRED', status: 409 },
  { code: 'COMPLETION_EVIDENCE_REQUIRED', status: 409 },
  { code: 'REQUIRED_ACTION_NOT_HELD', status: 409 },
]);

const RECUR_PREFIXES = Object.freeze(['RC', 'RCE', 'RCP', 'RCR']);

describe('the recurrenceCases collection', () => {
  // @spec RECUR-CASE-001, RECUR-CASE-002, RECUR-CASE-003, RECUR-INV-003
  it('is owned by RECUR with RC IDs, the identityKey natural key, the envelope, a schema and no soft delete', () => {
    const { registry } = recurRegistry();
    const entry = registry.collectionFor('recurrenceCases');

    expect(entry).not.toBeNull();
    expect(entry.owner).toBe('RECUR');
    expect(entry.component).toBe('recur');
    expect(entry.idKind).toBe('RC');
    expect([...entry.naturalKeys]).toEqual(['identityKey']);
    expect(entry.envelope).toBe(true);
    expect(entry.softDelete).toBe(false);
    expect(entry.restoreAction).toBeNull();
    expect(entry.appendOnly).toBe(false);
    expect(entry.schema).not.toBeNull();
  });

  // @spec RECUR-INV-010
  it('declares exactly the six history arrays append-only', () => {
    const { registry } = recurRegistry();
    const { appendOnlyArrays } = registry.collectionFor('recurrenceCases');

    expect([...appendOnlyArrays].sort()).toEqual([...CASE_HISTORY_ARRAYS].sort());
    expect(appendOnlyArrays).not.toContain('occurrences');
  });

  // @spec RECUR-CASE-001
  it("is registered without the platform's standard reads", () => {
    const { registry } = recurRegistry();

    expect(registry.collectionFor('recurrenceCases').reads).toBe(false);
  });
});

describe('the recurrencePolicies collection', () => {
  // @spec RECUR-POLICY-001, RECUR-POLICY-004, RECUR-POLICY-006
  it('is owned by RECUR with RCP IDs, revisions append-only, a schema, the envelope, no soft delete and no standard reads', () => {
    const { registry } = recurRegistry();
    const entry = registry.collectionFor('recurrencePolicies');

    expect(entry).not.toBeNull();
    expect(entry.owner).toBe('RECUR');
    expect(entry.component).toBe('recur');
    expect(entry.idKind).toBe('RCP');
    expect([...entry.appendOnlyArrays]).toEqual(['revisions']);
    expect(entry.envelope).toBe(true);
    expect(entry.softDelete).toBe(false);
    expect(entry.appendOnly).toBe(false);
    expect(entry.reads).toBe(false);
    expect(entry.schema).not.toBeNull();
  });
});

describe('commit checks', () => {
  // @spec RECUR-INV-001, RECUR-POLICY-029
  it('registers RECUR commit checks on recurrenceCases and on recurrencePolicies', () => {
    const { registry } = recurRegistry();
    const recur = registry.commitChecks().filter((c) => c.owner === 'RECUR');

    expect(new Set(recur.map((c) => c.collection))).toEqual(new Set(['recurrenceCases', 'recurrencePolicies']));
    for (const entry of recur) expect(typeof entry.check).toBe('function');
  });
});

describe('ID prefixes', () => {
  // @spec RECUR-CASE-003, RECUR-CASE-004, RECUR-POLICY-004
  it('registers exactly RC, RCE, RCP and RCR, each owned by RECUR', () => {
    const { registry } = recurRegistry();
    const recur = registry
      .prefixes()
      .filter((p) => p.owner === 'RECUR')
      .map((p) => p.prefix)
      .sort();

    expect(recur).toEqual([...RECUR_PREFIXES]);
    for (const prefix of RECUR_PREFIXES) {
      expect(registry.prefixFor(prefix)).toMatchObject({ prefix, owner: 'RECUR', component: 'recur' });
    }
  });

  // @spec RECUR-CASE-003, RECUR-CASE-004, RECUR-POLICY-004
  it('uses only prefixes the shared ID table lists for RECUR, so the production assembly accepts them', () => {
    expect(ID_PREFIXES.RC).toEqual({ owner: 'RECUR', record: 'Recurrence case' });
    expect(ID_PREFIXES.RCE).toEqual({ owner: 'RECUR', record: 'Recurrence case entry' });
    expect(ID_PREFIXES.RCP).toEqual({ owner: 'RECUR', record: 'Recurrence policy' });
    expect(ID_PREFIXES.RCR).toEqual({ owner: 'RECUR', record: 'Recurrence policy revision' });
  });
});

describe('error codes', () => {
  // @spec RECUR-ERR-011, RECUR-ERR-012, RECUR-ERR-013, RECUR-ERR-014
  it('registers exactly the four 409 case-state codes, in the order of the check table', () => {
    const { registry } = recurRegistry();
    const recur = registry
      .errorCodeList()
      .filter((e) => e.owner === 'RECUR')
      .map(({ code, status }) => ({ code, status }));

    expect(recur).toEqual([...RECUR_STATE_CODES]);
  });
});

describe('validation severity table', () => {
  // @spec RECUR-POLICY-030, RECUR-POLICY-018, RECUR-POLICY-019, DATA-START-018
  it('registers recurrence_default_policy and recurrence_policy_revision, owned by RECUR, both blocking at startup', () => {
    const { registry } = recurRegistry();
    const recur = registry.validations().filter((v) => v.owner === 'RECUR' && v.startupSeverity === 'blocking');

    expect(recur.map((v) => v.code).sort()).toEqual(['recurrence_default_policy', 'recurrence_policy_revision']);
    for (const entry of recur) {
      expect(entry.component).toBe('recur');
      expect(typeof entry.check).toBe('function');
    }
  });

  // @spec RECUR-INV-014, DATA-START-018
  it('registers every other RECUR entry as a startup warning: recurrence_inv_1 to recurrence_inv_5 and recurrence_inv_7', () => {
    const { registry } = recurRegistry();
    const recur = registry.validations().filter((v) => v.owner === 'RECUR' && v.startupSeverity !== 'blocking');

    expect(recur.map((v) => v.code).sort()).toEqual([1, 2, 3, 4, 5, 7].map((n) => `recurrence_inv_${n}`));
    for (const entry of recur) {
      expect(entry.startupSeverity).toBe('warning');
      expect(entry.component).toBe('recur');
      expect(typeof entry.check).toBe('function');
    }
  });
});

describe('functions offered to siblings', () => {
  // @spec RECUR-INLINE-001
  it('provides recur.onEvaluationChanged', () => {
    const { registry } = recurRegistry();

    expect(typeof registry.provided('recur.onEvaluationChanged')).toBe('function');
  });
});

describe('actions', () => {
  // @spec RECUR-CASE-001, RECUR-POLICY-001
  it('registers no create action on recurrenceCases or recurrencePolicies', () => {
    const { registry } = recurRegistry();
    const creates = registry
      .actions()
      .filter((a) => (a.collection === 'recurrenceCases' || a.collection === 'recurrencePolicies') && a.kind === 'create');

    expect(creates).toEqual([]);
    expect(registry.actionFor('recurrencePolicies', 'create')).toBeNull();
    expect(registry.actionFor('recurrenceCases', 'create')).toBeNull();
  });

  // @spec RECUR-API-025, RECUR-STATE-020
  it('registers exactly the four case actions and declares each with capability recurrence.act and no responsibility predicate', () => {
    const { registry, declarations } = recurRegistry();
    const names = ['logAction', 'route', 'resolve', 'confirmLowerTier'];

    expect(
      registry
        .actions()
        .filter((a) => a.collection === 'recurrenceCases')
        .map((a) => [a.name, a.kind]),
    ).toEqual(names.map((name) => [name, 'record']));
    expect(declarations).toEqual(names.map((name) => ({ action: `recurrenceCases.${name}`, capability: 'recurrence.act', responsibility: null })));
  });
});
