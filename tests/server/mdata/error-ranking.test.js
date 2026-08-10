// @vitest-environment node
//
// Server test for the rank of MDATA's own error codes (sub-slice 10a): with
// MDATA's codes registered, `pickWinningError` answers the highest-ranked
// code in the order ENTITY_REFERENCED, OPEN_WORK_CONFIRMATION_REQUIRED,
// IMPORT_STALE (the 409 codes after DATA's named state conflicts), then
// PROGRAM_INCOMPLETE immediately before VALIDATION_FAILED, and carries every
// failing path in `fields`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Write Actions and Errors (the MDATA error codes and their rank), and
// docs/intent/data-platform/data-platform-design.md, Check order.
//
// Test data only.

import { describe, expect, it } from 'vitest';

import { MDATA_ERROR_CODES } from '../../../server/components/mdata.js';
import { AppError, pickWinningError, registerCodes } from '../../../server/http/errors.js';

registerCodes('MDATA', MDATA_ERROR_CODES);

const failure = (code, status, path) => new AppError({ code, status, message: `${code} failed.`, fields: { [path]: `${path} failed.` } });

const RANKED = Object.freeze([
  ['ENTITY_REFERENCED', 409, 'references'],
  ['OPEN_WORK_CONFIRMATION_REQUIRED', 409, 'confirmOpenWork'],
  ['IMPORT_STALE', 409, 'previewToken'],
  ['PROGRAM_INCOMPLETE', 422, 'rubrics'],
  ['VALIDATION_FAILED', 422, 'reason'],
]);

describe('the rank of MDATA error codes', () => {
  // @spec MDATA-ERR-007
  it('answers the highest-ranked code of every remaining failure, in the stated order, with every failing path', () => {
    for (let first = 0; first < RANKED.length; first += 1) {
      const remaining = RANKED.slice(first);
      // Listed lowest rank first, so the order of the list never decides.
      const winner = pickWinningError([...remaining].reverse().map(([code, status, path]) => failure(code, status, path)));
      expect(winner.code).toBe(RANKED[first][0]);
      expect(winner.status).toBe(RANKED[first][1]);
      expect(Object.keys(winner.fields).sort()).toEqual(remaining.map(([, , path]) => path).sort());
    }
  });
});
