// Breach category change set operations in the shared domain module
// (src/domain/sla.js, sub-slice 2d): `applyCategoryOperations(categories,
// operations)`, which returns the proposed category list or every failing
// path.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Breach Category
// Governance:
//   - categories are `{ id, programCode, label, active, order, kind }`, `kind`
//     `standard` or `other`; the default list is Workload (1), Awaiting
//     information (2), System issue (3), all standard, then Other (4, kind
//     other); every program has exactly one `other` category, always active and
//     never renamed; the standard defaults can be renamed or deactivated;
//   - labels are trimmed, 3 to 60 characters, unique per program ignoring case;
//   - categories are never deleted, only deactivated;
//   - operations are values identified by their position: `{ op: "create",
//     label }`, `{ op: "rename", breachCategoryId, label }`, `{ op: "activate" |
//     "deactivate", breachCategoryId }`, `{ op: "reorder", breachCategoryIds }`;
//   - `applyCategoryOperations(categories, operations)` returns the proposed
//     list or every failing path (`operations.<n>.label`,
//     `operations.<n>.breachCategoryId`); a created category receives its
//     `BRC-<ULID>` ID only when the set activates.
// Module contract: SLA design, Code modules (`src/domain/sla.js`, every other
// shared domain function, sub-slice 2d) and the shared functions table
// (`applyCategoryOperations`, used by governance actions and forms).
//
// Contract choices this file makes where the designs name no detail (all in
// outcome() below):
//   - the result is read either as DATA's validation shape `{ ok, value,
//     fields }` (data-platform design, Schema validation), `value` being the
//     proposed list, or as a bare array (the proposed list); a thrown error
//     carrying `fields` (as SlaError does) is read as a failure;
//   - the path of an operation that names the `other` category, or an
//     operation with an unknown `op`, is accepted at any key under
//     `operations.<n>` (the design names `.label` and `.breachCategoryId` but
//     not which one an `other` rule reports).
//
// Not asserted, because no design fixes it: the `order` a created category
// takes, the message text, and whether the result list is a fresh array.
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { applyCategoryOperations } from '../../src/domain/sla.js';

const ULID_STEM = '01JA4M2Q7X9K3T5V8B0C6D1E2';
const ID = Object.freeze({
  workload: `BRC-${ULID_STEM}1`,
  awaiting: `BRC-${ULID_STEM}2`,
  system: `BRC-${ULID_STEM}3`,
  other: `BRC-${ULID_STEM}4`,
});

const CATEGORY_KEYS = Object.freeze(['active', 'id', 'kind', 'label', 'order', 'programCode']);

/** The default HAVEN list created by initializeProgramSla (fictional IDs). */
function defaults() {
  return [
    { id: ID.workload, programCode: 'HAVEN', label: 'Workload', active: true, order: 1, kind: 'standard' },
    { id: ID.awaiting, programCode: 'HAVEN', label: 'Awaiting information', active: true, order: 2, kind: 'standard' },
    { id: ID.system, programCode: 'HAVEN', label: 'System issue', active: true, order: 3, kind: 'standard' },
    { id: ID.other, programCode: 'HAVEN', label: 'Other', active: true, order: 4, kind: 'other' },
  ];
}

/** Runs applyCategoryOperations and returns { ok, list, paths }. */
function outcome(categories, operations) {
  let result;
  try {
    result = applyCategoryOperations(categories, operations);
  } catch (error) {
    if (error && typeof error === 'object' && error.fields) return { ok: false, list: null, paths: Object.keys(error.fields) };
    throw error;
  }
  if (Array.isArray(result)) return { ok: true, list: result, paths: [] };
  if (result && result.ok === true) return { ok: true, list: result.value, paths: [] };
  return { ok: false, list: null, paths: Object.keys(result?.fields ?? {}) };
}

function accepted(categories, operations) {
  const result = outcome(categories, operations);
  expect(result.paths).toEqual([]);
  expect(result.ok).toBe(true);
  expect(Array.isArray(result.list)).toBe(true);
  return result.list;
}

function rejected(categories, operations) {
  const result = outcome(categories, operations);
  expect(result.ok).toBe(false);
  return result.paths;
}

const byId = (list, id) => list.find((c) => c.id === id);
const labels = (list) => [...list].sort((a, b) => a.order - b.order).map((c) => c.label);

describe('applyCategoryOperations: the supported operations', () => {
  // @spec SLA-CHANGESET-002, SLA-CATEGORY-001
  it('applies rename, deactivate and create in position order and returns the proposed list in the stored shape', () => {
    const input = defaults();
    const before = structuredClone(input);

    const list = accepted(input, [
      { op: 'rename', breachCategoryId: ID.workload, label: 'Team workload' },
      { op: 'deactivate', breachCategoryId: ID.system },
      { op: 'create', label: 'Vendor delay' },
    ]);

    expect(list).toHaveLength(5);
    expect(byId(list, ID.workload)).toMatchObject({ programCode: 'HAVEN', label: 'Team workload', active: true, order: 1, kind: 'standard' });
    expect(byId(list, ID.awaiting)).toMatchObject({ label: 'Awaiting information', active: true, order: 2, kind: 'standard' });
    expect(byId(list, ID.system)).toMatchObject({ label: 'System issue', active: false, order: 3, kind: 'standard' });
    expect(byId(list, ID.other)).toMatchObject({ label: 'Other', active: true, order: 4, kind: 'other' });

    const created = list.find((c) => c.label === 'Vendor delay');
    expect(created).toMatchObject({ programCode: 'HAVEN', label: 'Vendor delay', active: true, kind: 'standard' });
    // The BRC-<ULID> ID is allocated only when the set activates.
    expect(created.id ?? null).toBeNull();

    for (const category of list) {
      expect(Object.keys(category)).toEqual(expect.arrayContaining(CATEGORY_KEYS));
    }
    // The input list is never changed.
    expect(input).toEqual(before);
  });

  // @spec SLA-CHANGESET-002
  it('activates an inactive category', () => {
    const input = defaults();
    input[2].active = false;

    const list = accepted(input, [{ op: 'activate', breachCategoryId: ID.system }]);

    expect(byId(list, ID.system)).toMatchObject({ label: 'System issue', active: true, order: 3 });
  });

  // @spec SLA-CHANGESET-002
  it('reorders the categories to the order of breachCategoryIds', () => {
    const list = accepted(defaults(), [{ op: 'reorder', breachCategoryIds: [ID.awaiting, ID.system, ID.workload, ID.other] }]);

    expect(byId(list, ID.awaiting).order).toBe(1);
    expect(byId(list, ID.system).order).toBe(2);
    expect(byId(list, ID.workload).order).toBe(3);
    expect(byId(list, ID.other).order).toBe(4);
    expect(labels(list)).toEqual(['Awaiting information', 'System issue', 'Workload', 'Other']);
  });

  // @spec SLA-CHANGESET-002
  it('returns the list unchanged for an empty operation list', () => {
    expect(accepted(defaults(), [])).toEqual(defaults());
  });

  // @spec SLA-CHANGESET-002
  it('identifies each operation by its position: every failing path names its index', () => {
    const paths = rejected(defaults(), [
      { op: 'create', label: 'ab' },
      { op: 'rename', breachCategoryId: ID.workload, label: 'Team workload' },
      { op: 'create', label: 'x' },
    ]);

    expect(paths.sort()).toEqual(['operations.0.label', 'operations.2.label']);
  });

  // @spec SLA-CHANGESET-002
  it('reports an unknown breachCategoryId at operations.<n>.breachCategoryId', () => {
    const paths = rejected(defaults(), [
      { op: 'rename', breachCategoryId: ID.workload, label: 'Team workload' },
      { op: 'deactivate', breachCategoryId: `BRC-${ULID_STEM}9` },
    ]);

    expect(paths).toEqual(['operations.1.breachCategoryId']);
  });
});

describe('applyCategoryOperations: the Other category', () => {
  // @spec SLA-CATEGORY-003
  it('keeps exactly one category of kind other after a valid set, and a created category is standard', () => {
    const list = accepted(defaults(), [
      { op: 'create', label: 'Vendor delay' },
      { op: 'create', label: 'Caller unreachable' },
      { op: 'deactivate', breachCategoryId: ID.workload },
    ]);

    expect(list.filter((c) => c.kind === 'other')).toEqual([expect.objectContaining({ id: ID.other, label: 'Other', active: true })]);
    expect(list.filter((c) => c.id === null || c.id === undefined).map((c) => c.kind)).toEqual(['standard', 'standard']);
  });

  // @spec SLA-CATEGORY-004, SLA-CATEGORY-003
  it('rejects deactivating Other at operations.<n>', () => {
    const paths = rejected(defaults(), [
      { op: 'rename', breachCategoryId: ID.workload, label: 'Team workload' },
      { op: 'deactivate', breachCategoryId: ID.other },
    ]);

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p === 'operations.1' || p.startsWith('operations.1.'))).toBe(true);
  });

  // @spec SLA-CATEGORY-005
  it('rejects renaming Other at operations.<n>', () => {
    const paths = rejected(defaults(), [{ op: 'rename', breachCategoryId: ID.other, label: 'Something else' }]);

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p === 'operations.0' || p.startsWith('operations.0.'))).toBe(true);
  });

  // @spec SLA-CATEGORY-006
  it.each([
    ['Workload', ID.workload],
    ['Awaiting information', ID.awaiting],
    ['System issue', ID.system],
  ])('permits renaming and deactivating the standard default %s', (label, id) => {
    const renamed = accepted(defaults(), [{ op: 'rename', breachCategoryId: id, label: `${label} (renamed)` }]);
    expect(byId(renamed, id)).toMatchObject({ label: `${label} (renamed)`, active: true, kind: 'standard' });

    const deactivated = accepted(defaults(), [{ op: 'deactivate', breachCategoryId: id }]);
    expect(byId(deactivated, id)).toMatchObject({ label, active: false, kind: 'standard' });
  });
});

describe('applyCategoryOperations: labels', () => {
  // @spec SLA-CATEGORY-007
  it('trims a label before storing it', () => {
    const list = accepted(defaults(), [
      { op: 'create', label: '  Vendor delay  ' },
      { op: 'rename', breachCategoryId: ID.workload, label: '\tTeam workload \n' },
    ]);

    expect(list.some((c) => c.label === 'Vendor delay')).toBe(true);
    expect(byId(list, ID.workload).label).toBe('Team workload');
  });

  // @spec SLA-CATEGORY-007
  it("rejects '  ab  ' (2 characters after trimming) at operations.<n>.label", () => {
    expect(rejected(defaults(), [{ op: 'create', label: '  ab  ' }])).toEqual(['operations.0.label']);
    expect(rejected(defaults(), [{ op: 'rename', breachCategoryId: ID.workload, label: '  ab  ' }])).toEqual(['operations.0.label']);
  });

  // @spec SLA-CATEGORY-007
  it('accepts 3 and 60 characters and rejects 61 characters and a blank label', () => {
    const sixty = 'A'.repeat(60);
    const list = accepted(defaults(), [
      { op: 'create', label: 'abc' },
      { op: 'create', label: sixty },
    ]);
    expect(list.map((c) => c.label)).toEqual(expect.arrayContaining(['abc', sixty]));

    expect(rejected(defaults(), [{ op: 'create', label: 'B'.repeat(61) }])).toEqual(['operations.0.label']);
    expect(rejected(defaults(), [{ op: 'create', label: '      ' }])).toEqual(['operations.0.label']);
  });

  // @spec SLA-CATEGORY-008
  it("rejects 'workload' as a duplicate of Workload, ignoring case, at operations.<n>.label", () => {
    expect(rejected(defaults(), [{ op: 'create', label: 'workload' }])).toEqual(['operations.0.label']);
    expect(rejected(defaults(), [{ op: 'create', label: '  WORKLOAD ' }])).toEqual(['operations.0.label']);
  });

  // @spec SLA-CATEGORY-008
  it('rejects a rename onto another category label, ignoring case', () => {
    const paths = rejected(defaults(), [{ op: 'rename', breachCategoryId: ID.system, label: 'AWAITING INFORMATION' }]);

    expect(paths).toEqual(['operations.0.label']);
  });

  // @spec SLA-CATEGORY-008
  it('rejects a create that repeats the label of an inactive category, ignoring case', () => {
    const input = defaults();
    input[2].active = false;

    expect(rejected(input, [{ op: 'create', label: 'system issue' }])).toEqual(['operations.0.label']);
  });
});

describe('applyCategoryOperations: no deletion', () => {
  // @spec SLA-CATEGORY-009
  it('has no delete operation: { op: "delete" } fails at operations.<n>', () => {
    const paths = rejected(defaults(), [{ op: 'delete', breachCategoryId: ID.workload }]);

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p === 'operations.0' || p.startsWith('operations.0.'))).toBe(true);
  });

  // @spec SLA-CATEGORY-009
  it('keeps a deactivated category in the list, so its ID still resolves', () => {
    const list = accepted(defaults(), [
      { op: 'deactivate', breachCategoryId: ID.workload },
      { op: 'deactivate', breachCategoryId: ID.awaiting },
    ]);

    expect(list).toHaveLength(4);
    expect(list.map((c) => c.id).sort()).toEqual(Object.values(ID).sort());
    expect(byId(list, ID.workload)).toMatchObject({ label: 'Workload', active: false });
    expect(byId(list, ID.awaiting)).toMatchObject({ label: 'Awaiting information', active: false });
  });
});
