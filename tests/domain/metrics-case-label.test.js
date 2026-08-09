// @vitest-environment node
//
// The program-code half of the case display label on reporting reads
// (RPT-DRILL-037, RPT-PROFILE-020): src/domain/metrics/rows.js caseLabelFor,
// shared by the drill-down rows, the Needs attention items and the profile
// cases, adds " · {program code}" only for a reader of more than one program
// (an Administrator: more than one program in the directory). The seeded
// store behind tests/api/reports/case-labels.test.js holds one program, so
// that file cannot reach this branch.
//
// Test data only: every name and ID below is made up.
import { describe, expect, it } from 'vitest';

import { caseLabelFor } from '../../src/domain/metrics/rows.js';

const CASE = { careNavigatorId: 'CN-TEST-1', flagCode: 'RF-07', programCode: 'HAVEN' };
const DIRECTORY = {
  careNavigators: [{ id: 'CN-TEST-1', name: 'Quinn Testwell' }],
  programs: [{ code: 'HAVEN' }, { code: 'OTHER' }],
};
const ONE_PROGRAM = { ...DIRECTORY, programs: [{ code: 'HAVEN' }] };

describe('caseLabelFor on reporting reads', () => {
  // @spec RPT-DRILL-037, RPT-PROFILE-020
  it('reads "{current name} · {flag code}" for a reader of one program', () => {
    expect(caseLabelFor(CASE, DIRECTORY, { programCodes: new Set(['HAVEN']) })).toBe('Quinn Testwell · RF-07');
  });

  // @spec RPT-DRILL-037, RPT-PROFILE-020
  it('adds " · {program code}" for a reader of more than one program', () => {
    expect(caseLabelFor(CASE, DIRECTORY, { programCodes: new Set(['HAVEN', 'OTHER']) })).toBe('Quinn Testwell · RF-07 · HAVEN');
  });

  // @spec RPT-DRILL-037, RPT-PROFILE-020
  it('adds the program code for an Administrator only while the directory holds more than one program', () => {
    expect(caseLabelFor(CASE, DIRECTORY, { isAdministrator: true })).toBe('Quinn Testwell · RF-07 · HAVEN');
    expect(caseLabelFor(CASE, ONE_PROGRAM, { isAdministrator: true })).toBe('Quinn Testwell · RF-07');
  });
});
