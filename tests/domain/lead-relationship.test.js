// IAM's lead relationship in the shared domain module:
// `isLeadOf(viewer, worker, programCode)` in src/domain/capabilities.js.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md,
// "Lead relationship": the function is true only when the viewer is a QA Lead
// and the worker a QAS, the viewer an Operational Lead and the worker
// Operational Personnel, or the viewer a Program Director and the worker a QA
// Lead, and `programCode` is in both users' `programCodes`. Both arguments
// are full user records (`role`, `programCodes`). An Administrator is never a
// lead under this rule. IAM stores no lead field (the user record schema's
// rejection of a `leadUserId` key is covered in tests/domain/schemas/user.test.js).
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`capabilities.js`: `isLeadOf`, owner IAM, sub-slice 2b).
//
// Test data only: every user below is a fictional fixture.
//
// Not asserted, because no design or spec fixes it: the result when either
// user is inactive, and the result for arguments that are not user records.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { isLeadOf } from '../../src/domain/capabilities.js';

const ROLES = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

/** The three role pairs, as `viewer>worker`, for which the relationship can hold. */
const LEAD_PAIRS = new Set(['qa_lead>qas', 'ops_lead>ops_personnel', 'program_director>qa_lead']);

let seq = 0;

/** A fictional user record carrying the fields `isLeadOf` reads. */
function user(role, programCodes) {
  seq += 1;
  return {
    id: `USR-01JA4M2Q7X0000000000000${String(seq).padStart(3, '0')}`,
    name: `Test User ${seq}`,
    email: `test.user.${seq}@example.org`,
    role,
    programCodes: [...programCodes],
    status: 'active',
  };
}

const ALL_PAIRS = ROLES.flatMap((viewerRole) => ROLES.map((workerRole) => [viewerRole, workerRole]));

describe('isLeadOf role pairs within a shared program', () => {
  // @spec IAM-LEAD-001
  it('covers all 36 viewer and worker role pairs', () => {
    expect(ALL_PAIRS).toHaveLength(36);
  });

  // Every role holds the program here, the Administrator included, so only the
  // role rule decides the result.
  // @spec IAM-LEAD-001
  it.each(ALL_PAIRS)('viewer %s over worker %s', (viewerRole, workerRole) => {
    const viewer = user(viewerRole, ['HAVEN']);
    const worker = user(workerRole, ['HAVEN']);
    expect(isLeadOf(viewer, worker, 'HAVEN')).toBe(LEAD_PAIRS.has(`${viewerRole}>${workerRole}`));
  });

  // @spec IAM-LEAD-001
  it('is true for exactly three of the 36 pairs', () => {
    const truePairs = ALL_PAIRS.filter(([v, w]) => isLeadOf(user(v, ['HAVEN']), user(w, ['HAVEN']), 'HAVEN') === true);
    expect(truePairs.map(([v, w]) => `${v}>${w}`).sort()).toEqual([
      'ops_lead>ops_personnel',
      'program_director>qa_lead',
      'qa_lead>qas',
    ]);
  });

  // @spec IAM-LEAD-001
  it('is not symmetric: the worker is never the lead of its lead', () => {
    expect(isLeadOf(user('qas', ['HAVEN']), user('qa_lead', ['HAVEN']), 'HAVEN')).toBe(false);
    expect(isLeadOf(user('ops_personnel', ['HAVEN']), user('ops_lead', ['HAVEN']), 'HAVEN')).toBe(false);
    expect(isLeadOf(user('qa_lead', ['HAVEN']), user('program_director', ['HAVEN']), 'HAVEN')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it('is not transitive: a Program Director is not the lead of a QAS', () => {
    expect(isLeadOf(user('program_director', ['HAVEN']), user('qas', ['HAVEN']), 'HAVEN')).toBe(false);
  });
});

describe('isLeadOf and the Administrator', () => {
  // @spec IAM-LEAD-001
  it('is false for an Administrator viewer with the stored empty programCodes, over every role', () => {
    const admin = user('administrator', []);
    for (const workerRole of ROLES) {
      expect(isLeadOf(admin, user(workerRole, ['HAVEN']), 'HAVEN')).toBe(false);
    }
  });

  // @spec IAM-LEAD-001
  it('is false for an Administrator viewer even when its record lists the program', () => {
    const admin = user('administrator', ['HAVEN']);
    for (const workerRole of ROLES) {
      expect(isLeadOf(admin, user(workerRole, ['HAVEN']), 'HAVEN')).toBe(false);
    }
  });
});

describe('isLeadOf and the shared program', () => {
  const PAIRS = [
    ['qa_lead', 'qas'],
    ['ops_lead', 'ops_personnel'],
    ['program_director', 'qa_lead'],
  ];

  // @spec IAM-LEAD-001
  it.each(PAIRS)('%s over %s is false when only the viewer holds the program', (v, w) => {
    expect(isLeadOf(user(v, ['HAVEN']), user(w, ['OTHER']), 'HAVEN')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it.each(PAIRS)('%s over %s is false when only the worker holds the program', (v, w) => {
    expect(isLeadOf(user(v, ['OTHER']), user(w, ['HAVEN']), 'HAVEN')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it.each(PAIRS)('%s over %s is false when both share a program other than the one asked', (v, w) => {
    expect(isLeadOf(user(v, ['OTHER']), user(w, ['OTHER']), 'HAVEN')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it.each(PAIRS)('%s over %s is false when the worker has no program (no-program state)', (v, w) => {
    expect(isLeadOf(user(v, ['HAVEN']), user(w, []), 'HAVEN')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it.each(PAIRS)('%s over %s is decided per program when both hold several', (v, w) => {
    const viewer = user(v, ['HAVEN', 'OTHER', 'NORTH']);
    const worker = user(w, ['OTHER', 'SOUTH']);
    expect(isLeadOf(viewer, worker, 'OTHER')).toBe(true);
    expect(isLeadOf(viewer, worker, 'HAVEN')).toBe(false);
    expect(isLeadOf(viewer, worker, 'SOUTH')).toBe(false);
    expect(isLeadOf(viewer, worker, 'NORTH')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it('matches the program code exactly, not by case or prefix', () => {
    const viewer = user('qa_lead', ['HAVEN']);
    const worker = user('qas', ['HAVEN']);
    expect(isLeadOf(viewer, worker, 'haven')).toBe(false);
    expect(isLeadOf(viewer, worker, 'LUC')).toBe(false);
    expect(isLeadOf(viewer, worker, 'HAVEN2')).toBe(false);
  });

  // @spec IAM-LEAD-001
  it('does not change either user record', () => {
    const viewer = user('qa_lead', ['HAVEN']);
    const worker = user('qas', ['HAVEN']);
    const before = JSON.stringify([viewer, worker]);
    isLeadOf(viewer, worker, 'HAVEN');
    expect(JSON.stringify([viewer, worker])).toBe(before);
  });
});
