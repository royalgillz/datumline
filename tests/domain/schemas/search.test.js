// The request schema of the records search read model (sub-slice 3a, area
// A8): `searchRecordsRequest` in src/domain/schemas/search.js, checked
// through DATA's `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Global Search and Command Palette: the body `{ q, types?, limit? }`; `q`
// at least 2 characters after trimming unless it is a whole record ID,
// otherwise `422 VALIDATION_FAILED` with `fields.q`; the result types are the
// shared entity keys of `routeFor`) and decision G9 of
// docs/research/slice3/decisions-3.md and UI-NAV-SEARCH-021 (the schema: `q` trimmed and at least
// 2 characters unless a whole record ID; `types` takes the entity keys;
// `limit` defaults to 5 with a maximum of 50), plus DATA's Shared Domain
// Module "Schema validation" (strict schemas: an unknown key is a failing
// path of its own).
//
// Assumptions where no design fixes the detail:
//   - the entity keys `types` accepts are those of the search result types:
//     `evaluation`, `care_navigator`, `recurrence_case`, `program`, `flag`
//     and `user` (the flag key has no `routeFor` row; `flag` is the
//     singular snake-case key of MDATA's `flags`, as the other keys are);
//   - the parsed value carries the trimmed `q`;
//   - `limit` is a whole number from 1 to 50.
// Not asserted: the display messages, whether an empty `types` list is
// accepted, and duplicate entries in `types`.
//
// Test data only.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { searchRecordsRequest } from '../../../src/domain/schemas/search.js';
import { validate } from '../../../src/domain/schemas/validate.js';

const ENTITY_KEYS = Object.freeze(['evaluation', 'care_navigator', 'recurrence_case', 'program', 'flag', 'user']);

function check(body) {
  return validate(searchRecordsRequest, body);
}

function expectRefused(body, paths) {
  const result = check(body);
  expect(result.ok, JSON.stringify(body)).toBe(false);
  expect(result.value).toBeUndefined();
  expect(Object.keys(result.fields).sort()).toEqual([...paths].sort());
  for (const message of Object.values(result.fields)) expect(typeof message).toBe('string');
}

describe('searchRecordsRequest: q', () => {
  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001, UI-NAV-SEARCH-015
  it('accepts a q of 2 or more characters after trimming and keeps the trimmed text', () => {
    const plain = check({ q: 'ab' });
    expect(plain.ok).toBe(true);
    expect(plain.value.q).toBe('ab');

    const padded = check({ q: '   Ashgrove  ' });
    expect(padded.ok).toBe(true);
    expect(padded.value.q).toBe('Ashgrove');
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-015
  it('refuses a q shorter than 2 characters after trimming at the path q', () => {
    expectRefused({ q: '' }, ['q']);
    expectRefused({ q: 'a' }, ['q']);
    expectRefused({ q: '   x   ' }, ['q']);
    expectRefused({ q: '      ' }, ['q']);
    expectRefused({ q: '\t\n' }, ['q']);
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-015
  it('accepts a whole record ID with surrounding spaces', () => {
    for (const id of ['EV-1034', ' EV-7 ', 'RC-01KY0QY81004KEV8G1HFTWTF9W', 'CN-01KX3SPZ00FKT69JBEYNARYGNS']) {
      const result = check({ q: id });
      expect(result.ok, id).toBe(true);
      expect(result.value.q).toBe(id.trim());
    }
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('refuses a missing q and a q that is not text', () => {
    expectRefused({}, ['q']);
    expectRefused({ limit: 5 }, ['q']);
    expectRefused({ q: 1034 }, ['q']);
    expectRefused({ q: null }, ['q']);
    expectRefused({ q: ['EV-1034'] }, ['q']);
  });
});

describe('searchRecordsRequest: types and limit', () => {
  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('accepts types made of entity keys', () => {
    expect(check({ q: 'ab', types: [...ENTITY_KEYS] }).ok).toBe(true);
    for (const key of ENTITY_KEYS) expect(check({ q: 'ab', types: [key] }).ok, key).toBe(true);
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('refuses a type that is not an entity key, at its index', () => {
    expectRefused({ q: 'ab', types: ['evaluation', 'widget'] }, ['types.1']);
    expectRefused({ q: 'ab', types: ['Evaluation'] }, ['types.0']);
    expectRefused({ q: 'ab', types: ['careNavigator'] }, ['types.0']);
    expectRefused({ q: 'ab', types: ['sla_attempt'] }, ['types.0']);
    expectRefused({ q: 'ab', types: 'evaluation' }, ['types']);
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('defaults limit to 5 and accepts 1 to 50', () => {
    expect(check({ q: 'ab' }).value.limit).toBe(5);
    for (const limit of [1, 5, 49, 50]) {
      const result = check({ q: 'ab', limit });
      expect(result.ok, String(limit)).toBe(true);
      expect(result.value.limit).toBe(limit);
    }
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('refuses a limit above 50, below 1, fractional or not a number', () => {
    for (const limit of [51, 200, 0, -1, 2.5, '5', null]) {
      expectRefused({ q: 'ab', limit }, ['limit']);
    }
  });
});

describe('searchRecordsRequest: strict body', () => {
  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001
  it('refuses every key outside q, types and limit, each at its own path', () => {
    expectRefused({ q: 'ab', cursor: 'abc' }, ['cursor']);
    expectRefused({ q: 'ab', mrn: 'SYN-915278', programCode: 'HAVEN' }, ['mrn', 'programCode']);
  });

  // @spec UI-NAV-SEARCH-021, UI-NAV-SEARCH-001, UI-NAV-SEARCH-015
  it('reports every failing path of a body at once', () => {
    expectRefused({ q: 'a', types: ['widget'], limit: 51 }, ['q', 'types.0', 'limit']);
  });
});
