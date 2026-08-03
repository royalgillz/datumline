// RPT's EvaluationFilter codec in the shared domain module
// (src/domain/evaluationFilter.js): `encodeEvaluationFilter(filter)`,
// `decodeEvaluationFilter(query)` and `EVALUATION_SORT_KEYS`.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (All Evaluations List and Filters: Query, Columns and sorting) and
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Filter Chips and
// URL State: "The codec round-trips exactly"). Module contract: decision G22
// of docs/research/slice3/decisions-3.md (`decodeEvaluationFilter(query)`
// returns `{ filter, errors }`).
//
// Contract the tests fix where the designs leave the shape open:
//   - `decodeEvaluationFilter(query)` takes the list query as a plain object
//     of strings (as the server's request parser gives it) and returns
//     `{ filter, errors }`; `errors` is an object keyed by the failing
//     parameter (the server reports each one at `query.<name>`), empty when
//     the query is valid;
//   - `encodeEvaluationFilter(filter)` returns the parameters as text in a
//     form `new URLSearchParams(...)` accepts (a plain object, a query string
//     or URLSearchParams), leaving out every parameter the filter does not
//     set;
//   - the codec covers the RPT filter parameters plus `sort` and
//     `includeDeleted`; the paging parameters (`cursor`, `limit`, `ids`) are
//     DATA's and are not passed to it here.
// Nothing below reads the internal shape of `filter`: every check goes
// through the codec itself.
//
// Test data only: every ID and MRN below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { decodeEvaluationFilter, encodeEvaluationFilter, EVALUATION_SORT_KEYS } from '../../src/domain/evaluationFilter.js';

const CN_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const QAS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E3G';
const OPS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E4H';
const ENT_ID = 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E5J';

/** Every parameter set, each in its canonical text form. */
const FULL_QUERY = Object.freeze({
  status: 'submitted,returned',
  programCode: 'HAVEN,OTHER',
  careNavigatorId: CN_ID,
  qasUserId: QAS_ID,
  assignedQasUserId: QAS_ID,
  opsAssigneeUserId: OPS_ID,
  scoreClassification: 'high,critical,unclassified',
  effectiveSeverity: 'medium,critical',
  closedFromIso: '2026-10-01T14:00:00.000Z',
  counted: 'true',
  redFlag: 'any',
  criticalFailure: 'CF-01,CF-03',
  encounterTypeId: ENT_ID,
  encounterFromDate: '2026-09-01',
  encounterToDate: '2026-09-30',
  slaLiveState: 'overdue,overdue_follow_up',
  q: 'EV-1034',
  includeDeleted: 'true',
  sort: '-updatedAtIso',
});

/** The encoded parameters as a plain object of strings. */
function paramsOf(encoded) {
  return Object.fromEntries(new URLSearchParams(encoded));
}

/** The failing parameter names of a decode, sorted (a `query.` prefix is ignored). */
function failing(decoded) {
  return Object.keys(decoded.errors ?? {})
    .map((key) => key.replace(/^query\./, ''))
    .sort();
}

function decodeOk(query) {
  const decoded = decodeEvaluationFilter(query);
  expect(failing(decoded), `decoding ${JSON.stringify(query)}`).toEqual([]);
  return decoded;
}

/** decode then encode, as a plain object. */
function roundTrip(query) {
  return paramsOf(encodeEvaluationFilter(decodeOk(query).filter));
}

describe('EVALUATION_SORT_KEYS', () => {
  // @spec RPT-LIST-034, EVAL-ACTIVE-011
  it('holds exactly the seven list sort keys, none of them on active time', () => {
    expect([...EVALUATION_SORT_KEYS].sort()).toEqual(
      ['slaUrgency', 'updatedAtIso', 'submittedAtIso', 'encounterDate', 'score', 'status', 'evaluationNumber'].sort(),
    );
    for (const key of EVALUATION_SORT_KEYS) expect(key).not.toMatch(/active/i);
  });
});

describe('round trip', () => {
  // @spec RPT-LIST-007
  it('decodes a query setting every parameter without errors and encodes it back exactly', () => {
    expect(roundTrip(FULL_QUERY)).toEqual({ ...FULL_QUERY });
  });

  // @spec RPT-LIST-007
  it('re-decodes its own encoding to an equal filter', () => {
    const { filter } = decodeOk(FULL_QUERY);
    const again = decodeOk(paramsOf(encodeEvaluationFilter(filter)));
    expect(again.filter).toEqual(filter);
  });

  // @spec RPT-LIST-007, RPT-LIST-008
  it('leaves out every parameter the query does not set, so an absent status stays absent (all statuses)', () => {
    expect(roundTrip({})).toEqual({});
    const encoded = roundTrip({ programCode: 'HAVEN' });
    expect(encoded).toEqual({ programCode: 'HAVEN' });
    expect('status' in encoded).toBe(false);
  });
});

describe('several values', () => {
  // @spec RPT-LIST-026
  it('accepts a comma-separated list for one parameter and keeps every value', () => {
    const encoded = roundTrip({ status: 'draft,submitted,closed' });
    expect(encoded.status.split(',').sort()).toEqual(['closed', 'draft', 'submitted']);
  });

  // @spec RPT-LIST-026, RPT-LIST-027
  it('rejects a list holding one unknown value, on that parameter', () => {
    expect(failing(decodeEvaluationFilter({ status: 'submitted,archived' }))).toEqual(['status']);
  });
});

describe('parameter values', () => {
  // @spec RPT-LIST-016
  it('accepts counted true and false and nothing else', () => {
    expect(roundTrip({ counted: 'true' })).toEqual({ counted: 'true' });
    expect(roundTrip({ counted: 'false' })).toEqual({ counted: 'false' });
    expect(failing(decodeEvaluationFilter({ counted: 'yes' }))).toEqual(['counted']);
  });

  // @spec RPT-LIST-017
  it('accepts any, none or a list of flag codes for redFlag and criticalFailure', () => {
    for (const param of ['redFlag', 'criticalFailure']) {
      expect(roundTrip({ [param]: 'any' })).toEqual({ [param]: 'any' });
      expect(roundTrip({ [param]: 'none' })).toEqual({ [param]: 'none' });
      const codes = roundTrip({ [param]: 'RF-02,RF-03' })[param].split(',').sort();
      expect(codes).toEqual(['RF-02', 'RF-03']);
    }
  });

  // @spec RPT-LIST-015
  it('accepts the classification keys and unclassified for scoreClassification', () => {
    const encoded = roundTrip({ scoreClassification: 'meets_standard,medium,high,critical,unclassified' });
    expect(encoded.scoreClassification.split(',').sort()).toEqual(['critical', 'high', 'medium', 'meets_standard', 'unclassified']);
    expect(failing(decodeEvaluationFilter({ scoreClassification: 'excellent' }))).toEqual(['scoreClassification']);
  });

  // @spec RPT-LIST-042
  it('accepts the four effective severity keys and nothing else for effectiveSeverity', () => {
    const encoded = roundTrip({ effectiveSeverity: 'meets_standard,medium,high,critical' });
    expect(encoded.effectiveSeverity.split(',').sort()).toEqual(['critical', 'high', 'medium', 'meets_standard']);
    expect(failing(decodeEvaluationFilter({ effectiveSeverity: 'unclassified' }))).toEqual(['effectiveSeverity']);
  });

  // @spec RPT-LIST-021
  it('accepts the live state keys plus no_open_attempt and multiple_open_attempts for slaLiveState', () => {
    const all = ['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts'];
    const encoded = roundTrip({ slaLiveState: all.join(',') });
    expect(encoded.slaLiveState.split(',').sort()).toEqual([...all].sort());
    expect(failing(decodeEvaluationFilter({ slaLiveState: 'late' }))).toEqual(['slaLiveState']);
  });

  // @spec RPT-LIST-043
  it('encodes and decodes closedFromIso as the instant given', () => {
    const encoded = roundTrip({ closedFromIso: '2026-10-01T14:00:00Z' });
    expect(Date.parse(encoded.closedFromIso)).toBe(Date.parse('2026-10-01T14:00:00Z'));
    expect(failing(decodeEvaluationFilter({ closedFromIso: 'last week' }))).toEqual(['closedFromIso']);
  });

  // @spec RPT-LIST-019
  it('accepts date keys for the encounter bounds and treats an empty bound as unbounded', () => {
    expect(roundTrip({ encounterFromDate: '2026-09-01', encounterToDate: '2026-09-30' })).toEqual({
      encounterFromDate: '2026-09-01',
      encounterToDate: '2026-09-30',
    });
    expect(roundTrip({ encounterFromDate: '', encounterToDate: '2026-09-30' })).toEqual({ encounterToDate: '2026-09-30' });
    expect(roundTrip({ encounterFromDate: '2026-09-01', encounterToDate: '' })).toEqual({ encounterFromDate: '2026-09-01' });
    expect(failing(decodeEvaluationFilter({ encounterFromDate: '2026-13-01' }))).toEqual(['encounterFromDate']);
  });

  // @spec RPT-LIST-028
  it('rejects encounterFromDate later than encounterToDate on encounterToDate only', () => {
    expect(failing(decodeEvaluationFilter({ encounterFromDate: '2026-10-02', encounterToDate: '2026-10-01' }))).toEqual(['encounterToDate']);
    decodeOk({ encounterFromDate: '2026-10-01', encounterToDate: '2026-10-01' });
  });

  // @spec RPT-LIST-022
  it('keeps q as given', () => {
    expect(roundTrip({ q: 'EV-1061' })).toEqual({ q: 'EV-1061' });
  });

  // @spec RPT-LIST-047
  it('accepts me for the user filters, keeps it without a caller and replaces it with the caller given', () => {
    const query = { qasUserId: 'me', assignedQasUserId: `me,${QAS_ID}`, opsAssigneeUserId: 'me' };
    const kept = decodeEvaluationFilter(query);
    expect(kept.errors).toEqual({});
    expect(roundTrip(query)).toEqual(query);
    const resolved = decodeEvaluationFilter(query, { meUserId: OPS_ID });
    expect(resolved.errors).toEqual({});
    expect(paramsOf(encodeEvaluationFilter(resolved.filter))).toEqual({ qasUserId: OPS_ID, assignedQasUserId: `${OPS_ID},${QAS_ID}`, opsAssigneeUserId: OPS_ID });
    expect(failing(decodeEvaluationFilter({ careNavigatorId: 'me' }, { meUserId: OPS_ID }))).toEqual(['careNavigatorId']);
  });

  // @spec RPT-LIST-023
  it('accepts includeDeleted true and false and nothing else', () => {
    decodeOk({ includeDeleted: 'true' });
    decodeOk({ includeDeleted: 'false' });
    expect(failing(decodeEvaluationFilter({ includeDeleted: 'maybe' }))).toEqual(['includeDeleted']);
  });
});

describe('sort', () => {
  // @spec RPT-LIST-034
  it('accepts every sort key, ascending or with a leading - for descending', () => {
    for (const key of EVALUATION_SORT_KEYS) {
      expect(roundTrip({ sort: key })).toEqual({ sort: key });
      expect(roundTrip({ sort: `-${key}` })).toEqual({ sort: `-${key}` });
    }
  });

  // @spec RPT-LIST-034, RPT-LIST-027, EVAL-ACTIVE-011
  it('rejects any other sort value, an active-time key included', () => {
    for (const sort of ['careNavigatorName', '--score', 'score,status', '+score', 'activeSeconds', 'activeTime']) {
      expect(failing(decodeEvaluationFilter({ sort })), `sort=${sort}`).toEqual(['sort']);
    }
  });
});

describe('errors', () => {
  // @spec RPT-LIST-027
  it('rejects an unknown parameter by name', () => {
    expect(failing(decodeEvaluationFilter({ colour: 'red' }))).toEqual(['colour']);
  });

  // @spec RPT-LIST-027, EVAL-ACTIVE-011
  it('offers no filter on active time', () => {
    expect(failing(decodeEvaluationFilter({ activeSeconds: '60' }))).toEqual(['activeSeconds']);
    expect(failing(decodeEvaluationFilter({ activeTime: 'any' }))).toEqual(['activeTime']);
  });

  // @spec RPT-LIST-027, RPT-LIST-028
  it('lists every failing parameter, not only the first', () => {
    const decoded = decodeEvaluationFilter({
      colour: 'red',
      status: 'archived',
      counted: 'yes',
      sort: 'careNavigatorName',
      encounterFromDate: '2026-10-02',
      encounterToDate: '2026-10-01',
    });
    expect(failing(decoded)).toEqual(['colour', 'counted', 'encounterToDate', 'sort', 'status']);
    for (const message of Object.values(decoded.errors)) expect(typeof message).toBe('string');
  });
});
