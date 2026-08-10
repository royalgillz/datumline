// @vitest-environment node
//
// Server test for MDATA-IMPORT-023: the `mdata` component provides the shared
// CSV import mechanism as `mdata.importMechanism` and `resolveProgramTokens`
// as `mdata.resolveProgramTokens` through `platform.provide`, so IAM's user
// import (and any later kind) reaches them with `platform.provided`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Shared CSV Import Mechanism, Modules: `mdata.importMechanism` is
// `{ registerImportKind, runImportPreview, runImportCommit }` from
// server/services/master-data/import.js; Server-side functions for other
// components: `resolveProgramTokens(tx, raw)` in
// server/services/master-data/queries.js). `platform.provide` takes functions
// only, so the provided mechanism is a function returning the object that also
// carries the three functions as its own properties; the test reads it both
// ways.
//
// Test data only: every program code and name below is fictional.

import { describe, expect, it, vi } from 'vitest';

import { register as registerMdata } from '../../../server/components/mdata.js';
import { createRegistry } from '../../../server/registry.js';
import { registerImportKind, runImportCommit, runImportPreview } from '../../../server/services/master-data/import.js';

/** A registry holding the real MDATA component; every other name it uses gets a stub. */
function mdataRegistry() {
  const registry = createRegistry();
  registerMdata(registry.forComponent('mdata'));
  for (const { name } of registry.uses()) {
    if (!registry.provided(name)) registry.forComponent(name.split('.')[0]).provide(name, vi.fn());
  }
  registry.resolveUses([...new Set(['mdata', ...registry.uses().map(({ name }) => name.split('.')[0])])]);
  return registry;
}

/** A read view holding two programs, one Inactive. */
function view() {
  const programs = [
    { id: 'HAVEN', name: 'Haven Navigation', status: 'active' },
    { id: 'DORMANT', name: 'Dormant Program', status: 'inactive' },
  ];
  return {
    get: (collection, id) => (collection === 'programs' ? (programs.find((p) => p.id === id) ?? null) : null),
    list: (collection) => (collection === 'programs' ? programs : []),
  };
}

describe('the import functions MDATA provides', () => {
  // @spec MDATA-IMPORT-023
  it('provides mdata.importMechanism with registerImportKind, runImportPreview and runImportCommit, and mdata.resolveProgramTokens', () => {
    const registry = mdataRegistry();

    const mechanism = registry.provided('mdata.importMechanism');
    expect(typeof mechanism).toBe('function');
    for (const fromCall of [mechanism, mechanism()]) {
      expect(fromCall.registerImportKind).toBe(registerImportKind);
      expect(fromCall.runImportPreview).toBe(runImportPreview);
      expect(fromCall.runImportCommit).toBe(runImportCommit);
    }

    const resolve = registry.provided('mdata.resolveProgramTokens');
    expect(typeof resolve).toBe('function');
    expect(resolve(view(), 'haven; Dormant Program | NOPE')).toEqual({
      resolved: ['HAVEN'],
      unresolved: [
        { token: 'Dormant Program', reason: 'inactive' },
        { token: 'NOPE', reason: 'unknown' },
      ],
    });
  });
});
