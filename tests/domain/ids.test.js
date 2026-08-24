// DATA's ID helpers in the shared domain module (src/domain/ids.js): the
// registered prefix list, an ID format validator per registered prefix, the
// evaluation ID validator and parser, and the program code validator.
//
// Expected values come from docs/intent/data-platform/data-platform-design.md,
// Shared conventions, ID formats, and from the Module Map (slice 2), Shared
// domain module files: `ids.js` exports `ID_PREFIXES`, `isPrefixedId(id,
// prefix)`, `isEvaluationId`, `parseEvaluationNumber` and `isProgramCode`.
//
// The registered prefix list is written below from the design, and a further
// test parses the design's "Registered prefixes" table and requires it to equal
// this list, so a design change that is not carried into this test fails here
// first.
//
// Not asserted, because no design or spec fixes it: the exact shape of
// `ID_PREFIXES` (read through prefixesOf below, which accepts an array of
// prefix strings, an array of `{ prefix }` entries, or an object keyed by
// prefix), what `parseEvaluationNumber` returns for a string that is not an
// evaluation ID (the tests only require that it yields no integer), whether
// `isPrefixedId` throws for a prefix argument that is not registered, and
// whether `EV-<n>` with n below 1001 is format-valid.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ID_PREFIXES,
  isPrefixedId,
  isEvaluationId,
  parseEvaluationNumber,
  isProgramCode,
} from '../../src/domain/ids.js';
import { testUlid } from '../helpers/server/seeded-random.js';
import { HAS_DOCS } from '../helpers/local-docs.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESIGN_PATH = path.join(repoRoot, 'docs', 'intent', 'data-platform', 'data-platform-design.md');

// DATA design, Shared conventions, ID formats, "Registered prefixes" table, in
// table order.
const REGISTERED_PREFIXES = [
  'USR', 'IDN', 'TKN',
  'CN', 'RUB', 'FLG', 'ENT', 'SNP',
  'VER', 'HIS',
  'ATT', 'OWN', 'SOE', 'SLC', 'CAL', 'BRC', 'SCR', 'BCS', 'SCH',
  'RC', 'RCP', 'RCR', 'RCE',
  'NOTIF', 'NLG', 'OBX',
  'RPD', 'RPV',
  'AUD', 'IDK',
];

// The example ID the design gives for the `<PREFIX>-<ULID>` format.
const DESIGN_EXAMPLE_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';

// A valid 26-character Crockford base32 ULID for building IDs.
const ULID = testUlid(42);

// Values that are not IDs of any kind, including non-strings.
const NON_STRINGS = [null, undefined, 42, 1001, true, {}, [], ['CN']];

/** Reads ID_PREFIXES as a list of prefix strings, whatever container it uses. */
function prefixesOf(list) {
  if (Array.isArray(list)) {
    return list.map((entry) => (typeof entry === 'string' ? entry : entry && entry.prefix));
  }
  if (list instanceof Set) return [...list];
  if (list instanceof Map) return [...list.keys()];
  if (list && typeof list === 'object') return Object.keys(list);
  throw new TypeError('ID_PREFIXES is neither a list nor an object keyed by prefix.');
}

/** Parses the first column of the design's "Registered prefixes" table. */
function designPrefixTable() {
  const lines = readFileSync(DESIGN_PATH, 'utf8').split(/\r?\n/);
  const header = lines.findIndex((line) => /^\|\s*Prefix\s*\|\s*Record\s*\|\s*Owner\s*\|\s*$/.test(line));
  if (header < 0) throw new Error('The DATA design has no "| Prefix | Record | Owner |" table.');
  const prefixes = [];
  for (let i = header + 2; i < lines.length && lines[i].startsWith('|'); i += 1) {
    const firstCell = lines[i].split('|')[1].trim();
    prefixes.push(firstCell.replace(/`/g, ''));
  }
  return prefixes;
}

/** Calls parseEvaluationNumber and reports whether it yielded an integer. */
function yieldsInteger(value) {
  let result;
  try {
    result = parseEvaluationNumber(value);
  } catch {
    return false;
  }
  return Number.isInteger(result);
}

describe('ID_PREFIXES', () => {
  // @spec DATA-DOMAIN-014
  it('lists exactly the prefixes of the design\'s registered prefix table', () => {
    const listed = prefixesOf(ID_PREFIXES);
    expect([...listed].sort()).toEqual([...REGISTERED_PREFIXES].sort());
  });

  // @spec DATA-DOMAIN-014
  it.skipIf(!HAS_DOCS)('is checked against a list that equals the design\'s registered prefix table', () => {
    expect(designPrefixTable()).toEqual(REGISTERED_PREFIXES);
  });

  // @spec DATA-DOMAIN-014
  it('holds each prefix once, as upper-case letters only', () => {
    const listed = prefixesOf(ID_PREFIXES);
    expect(new Set(listed).size).toBe(listed.length);
    for (const prefix of listed) {
      expect(prefix).toMatch(/^[A-Z]+$/);
    }
  });
});

describe('isPrefixedId', () => {
  // @spec DATA-DOMAIN-014
  it('accepts the design\'s example ID for its prefix', () => {
    expect(isPrefixedId(DESIGN_EXAMPLE_ID, 'CN')).toBe(true);
  });

  // @spec DATA-DOMAIN-014
  it('accepts <PREFIX>-<ULID> for every registered prefix', () => {
    for (const prefix of REGISTERED_PREFIXES) {
      expect(isPrefixedId(`${prefix}-${ULID}`, prefix), prefix).toBe(true);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects an ID carrying any other registered prefix', () => {
    for (const idPrefix of REGISTERED_PREFIXES) {
      const id = `${idPrefix}-${ULID}`;
      for (const asked of REGISTERED_PREFIXES) {
        if (asked === idPrefix) continue;
        expect(isPrefixedId(id, asked), `${id} as ${asked}`).toBe(false);
      }
    }
  });

  // @spec DATA-DOMAIN-014
  it('does not match a prefix that is only the leading part of a longer one', () => {
    expect(isPrefixedId(`RCP-${ULID}`, 'RC')).toBe(false);
    expect(isPrefixedId(`RCR-${ULID}`, 'RC')).toBe(false);
    expect(isPrefixedId(`RCE-${ULID}`, 'RC')).toBe(false);
    expect(isPrefixedId(`RC-${ULID}`, 'RCP')).toBe(false);
  });

  // @spec DATA-DOMAIN-014
  it('rejects a ULID part that is not 26 Crockford base32 characters', () => {
    const bad = [
      `CN-${ULID.slice(0, 25)}`,
      `CN-${ULID}0`,
      'CN-',
      `CN-${ULID.slice(0, 25)}I`,
      `CN-${ULID.slice(0, 25)}L`,
      `CN-${ULID.slice(0, 25)}O`,
      `CN-${ULID.slice(0, 25)}U`,
      `CN-${ULID.slice(0, 25)}-`,
      `CN-${ULID.slice(0, 25)} `,
      `CN-${ULID.slice(0, 25)}*`,
      `CN-${ULID.slice(0, 12)}-${ULID.slice(13)}`,
    ];
    for (const id of bad) {
      expect(isPrefixedId(id, 'CN'), JSON.stringify(id)).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects a malformed prefix or separator', () => {
    const bad = [
      `cn-${ULID}`,
      `Cn-${ULID}`,
      `CN${ULID}`,
      `CN--${ULID}`,
      `CN_${ULID}`,
      `CN ${ULID}`,
      `-${ULID}`,
      ` CN-${ULID}`,
      `CN-${ULID} `,
      `CN-${ULID}\n`,
      `XCN-${ULID}`,
    ];
    for (const id of bad) {
      expect(isPrefixedId(id, 'CN'), JSON.stringify(id)).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects evaluation IDs, program codes and the settings ID under every prefix', () => {
    for (const prefix of REGISTERED_PREFIXES) {
      for (const id of ['EV-1001', 'HAVEN', 'settings', ULID]) {
        expect(isPrefixedId(id, prefix), `${id} as ${prefix}`).toBe(false);
      }
    }
  });

  // @spec DATA-DOMAIN-014
  it('returns false, without throwing, for a value that is not a string', () => {
    for (const value of NON_STRINGS) {
      expect(isPrefixedId(value, 'CN')).toBe(false);
    }
  });
});

describe('isEvaluationId', () => {
  // @spec DATA-DOMAIN-014
  it('accepts EV-<n> with n a decimal integer without leading zeros', () => {
    for (const id of ['EV-1001', 'EV-1002', 'EV-1061', 'EV-9999', 'EV-10000', 'EV-123456789']) {
      expect(isEvaluationId(id), id).toBe(true);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects leading zeros, non-decimal numbers and a malformed prefix', () => {
    const bad = [
      'EV-01001',
      'EV-001061',
      'EV-',
      'EV',
      'EV-10a1',
      'EV-1001x',
      'EV-+1001',
      'EV--1001',
      'EV-1.5',
      'EV-1e3',
      'EV-0x3E9',
      'EV-1 001',
      'EV-1001 ',
      ' EV-1001',
      'EV-1001\n',
      'ev-1001',
      'Ev-1001',
      'EV1001',
      'EV_1001',
      'EVAL-1001',
      'XEV-1001',
      'EV-１００１',
      'EV-१००१',
      '1001',
    ];
    for (const id of bad) {
      expect(isEvaluationId(id), JSON.stringify(id)).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects prefixed ULID IDs, program codes and the settings ID', () => {
    for (const id of [DESIGN_EXAMPLE_ID, `VER-${ULID}`, 'HAVEN', 'settings']) {
      expect(isEvaluationId(id), id).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('returns false, without throwing, for a value that is not a string', () => {
    for (const value of NON_STRINGS) {
      expect(isEvaluationId(value)).toBe(false);
    }
  });
});

describe('parseEvaluationNumber', () => {
  // @spec DATA-DOMAIN-014
  it('returns the evaluation number as an integer', () => {
    expect(parseEvaluationNumber('EV-1001')).toBe(1001);
    expect(parseEvaluationNumber('EV-1061')).toBe(1061);
    expect(parseEvaluationNumber('EV-10000')).toBe(10000);
    expect(parseEvaluationNumber('EV-123456789')).toBe(123456789);
  });

  // @spec DATA-DOMAIN-014
  it('round-trips with the EV-<n> format', () => {
    for (const n of [1001, 1002, 1999, 2000, 54321, 1000001]) {
      const id = `EV-${n}`;
      expect(isEvaluationId(id), id).toBe(true);
      expect(parseEvaluationNumber(id)).toBe(n);
      expect(`EV-${parseEvaluationNumber(id)}`).toBe(id);
    }
  });

  // @spec DATA-DOMAIN-014
  it('yields no number for a value that is not an evaluation ID', () => {
    const bad = [
      'EV-01001',
      'EV-',
      'EV-10a1',
      'EV-1.5',
      'EV-1e3',
      'EV-+1001',
      'ev-1001',
      'EV-1001 ',
      '1001',
      DESIGN_EXAMPLE_ID,
      'HAVEN',
      'settings',
      ...NON_STRINGS,
    ];
    for (const value of bad) {
      expect(yieldsInteger(value), JSON.stringify(String(value))).toBe(false);
    }
  });
});

describe('isProgramCode', () => {
  // @spec DATA-DOMAIN-014
  it('accepts 2 to 16 upper-case letters and digits', () => {
    for (const code of ['HAVEN', 'AB', 'P2', 'AB12', 'ABCDEFGHIJ123456', 'Q4PILOT']) {
      expect(isProgramCode(code), code).toBe(true);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects codes outside 2 to 16 characters', () => {
    for (const code of ['', 'A', '7', 'ABCDEFGHIJ1234567', 'A'.repeat(40)]) {
      expect(isProgramCode(code), JSON.stringify(code)).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('rejects lower-case letters, separators, whitespace and other characters', () => {
    const bad = [
      'haven',
      'Haven',
      'LUCId',
      'LU-CID',
      'LU_CID',
      'LU CID',
      'LU.CID',
      ' HAVEN',
      'HAVEN ',
      'HAVEN\n',
      'ÄBC',
      'AB１',
      'EV-1001',
      DESIGN_EXAMPLE_ID,
    ];
    for (const code of bad) {
      expect(isProgramCode(code), JSON.stringify(code)).toBe(false);
    }
  });

  // @spec DATA-DOMAIN-014
  it('returns false, without throwing, for a value that is not a string', () => {
    for (const value of NON_STRINGS) {
      expect(isProgramCode(value)).toBe(false);
    }
  });
});
