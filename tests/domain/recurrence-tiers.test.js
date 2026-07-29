// RECUR's pure core, part 1: the tier table, requiredActionFor, the identity
// key, the case predicates and the module's purity (src/domain/recurrence.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Recurrence Policy and Required-Action Tiers: the four tiers with fixed
//     ranks and routing flags; requiredActionFor(count, severity,
//     policyRevision) steps 1 to 3 (count tier, Critical override taking the
//     higher rank, never lowering the count tier);
//   - Identity key: identityKeyFor(programCode, careNavigatorId, flagCode),
//     "<programCode>|<careNavigatorId>|<flagCode>", null when any is missing;
//   - Concepts: active statuses open, action_logged and routed; resting
//     statuses resolved and adjusted_below_threshold; routedInCurrentEpisode;
//   - Reconciliation, Pure core: the module's exports, and "No function reads
//     the clock, storage, or user context".
// Module contract: data-platform design, Module Map (slice 2), `recurrence.js`
// (owner RECUR, sub-slice 2f); purity rules of the Shared Domain Module.
//
// Contract choices where no design fixes the detail:
//   - requiredActionFor returns a tier key string or null.
//   - tierRank and isRoutingTier are only asserted for the four tier keys.
//   - identityKeyFor treats null and undefined as missing; the empty string
//     is not asserted.
//
// Test data only: no record holds PHI.
//
// Vitest project 'server' (node environment).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as recurrence from '../../src/domain/recurrence.js';
import {
  RECURRENCE_TIERS,
  identityKeyFor,
  isActiveCase,
  isRoutingTier,
  requiredActionFor,
  routedInCurrentEpisode,
  tierRank,
} from '../../src/domain/recurrence.js';
import {
  ACTIVE_STATUSES,
  CN_A,
  DEFAULT_REVISION,
  PROGRAM_CODE,
  RESTING_STATUSES,
  SEVERITY_KEYS,
  TIER_KEYS,
  countedEvaluation,
  deepFreeze,
  policyRecord,
  policyRevision,
  recurrenceCaseRecord,
  routingEntry,
} from '../helpers/server/recur-domain-fixtures.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOMAIN_DIR = path.join(ROOT, 'src', 'domain');
const RECURRENCE_FILE = path.join(DOMAIN_DIR, 'recurrence.js');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('RECURRENCE_TIERS, tierRank and isRoutingTier', () => {
  // @spec RECUR-TIER-001, RECUR-TIER-002, RECUR-CORE-003
  it('is a frozen array of exactly four { key, rank, routingRequired } entries in rank order', () => {
    expect(Array.isArray(RECURRENCE_TIERS)).toBe(true);
    expect(Object.isFrozen(RECURRENCE_TIERS)).toBe(true);
    expect(RECURRENCE_TIERS.map(({ key, rank, routingRequired }) => ({ key, rank, routingRequired }))).toEqual([
      { key: 'targeted_coaching', rank: 1, routingRequired: false },
      { key: 'formal_retraining', rank: 2, routingRequired: true },
      { key: 'escalation_corrective', rank: 3, routingRequired: true },
      { key: 'immediate_leadership', rank: 4, routingRequired: true },
    ]);
    for (const tier of RECURRENCE_TIERS) expect(Object.keys(tier).sort()).toEqual(['key', 'rank', 'routingRequired']);
  });

  // @spec RECUR-TIER-001
  it('cannot be extended or reordered by a caller', () => {
    expect(() => RECURRENCE_TIERS.push({ key: 'extra', rank: 5, routingRequired: true })).toThrow(TypeError);
    expect(() => RECURRENCE_TIERS.reverse()).toThrow(TypeError);
    expect(RECURRENCE_TIERS.map((t) => t.key)).toEqual(TIER_KEYS);
  });

  // @spec RECUR-TIER-001, RECUR-CORE-003
  it('tierRank gives ranks 1 to 4 for the four tier keys', () => {
    expect(TIER_KEYS.map((key) => tierRank(key))).toEqual([1, 2, 3, 4]);
    expect(tierRank('immediate_leadership')).toBeGreaterThan(tierRank('escalation_corrective'));
  });

  // @spec RECUR-TIER-002, RECUR-CORE-003
  it('isRoutingTier is false for targeted_coaching and true for the three higher tiers', () => {
    expect(TIER_KEYS.map((key) => [key, isRoutingTier(key)])).toEqual([
      ['targeted_coaching', false],
      ['formal_retraining', true],
      ['escalation_corrective', true],
      ['immediate_leadership', true],
    ]);
  });

  // @spec RECUR-CORE-003, RECUR-CORE-001, RECUR-CORE-024, RECUR-CORE-020, RECUR-TIER-004
  it('exposes the pure core functions the design lists', () => {
    for (const name of [
      'deriveOccurrences',
      'identityKeyFor',
      'requiredActionFor',
      'canSeeRecurrenceCase',
      'isActiveCase',
      'routedInCurrentEpisode',
      'tierRank',
      'isRoutingTier',
    ]) {
      expect([name, typeof recurrence[name]]).toEqual([name, 'function']);
    }
  });
});

// ---------------------------------------------------------------------------

describe('requiredActionFor(count, severity, policyRevision)', () => {
  // @spec RECUR-TIER-009
  it('gives targeted_coaching for 2, formal_retraining for 3 and escalation_corrective for 4 or more under the default policy (high and medium)', () => {
    for (const severity of ['high', 'medium']) {
      expect([2, 3, 4, 5, 9, 40].map((count) => requiredActionFor(count, severity, DEFAULT_REVISION))).toEqual([
        'targeted_coaching',
        'formal_retraining',
        'escalation_corrective',
        'escalation_corrective',
        'escalation_corrective',
        'escalation_corrective',
      ]);
    }
  });

  // @spec RECUR-TIER-010
  it('gives immediate_leadership for any count of 2 or more whose severity is critical under the default policy', () => {
    expect([2, 3, 4, 5, 12].map((count) => requiredActionFor(count, 'critical', DEFAULT_REVISION))).toEqual([
      'immediate_leadership',
      'immediate_leadership',
      'immediate_leadership',
      'immediate_leadership',
      'immediate_leadership',
    ]);
  });

  // @spec RECUR-TIER-011
  it('returns null for a count of 1 under any valid revision, whatever the severity', () => {
    const revisions = [
      DEFAULT_REVISION,
      policyRevision({ thresholds: { targeted_coaching: 2, formal_retraining: 5, escalation_corrective: 8 } }),
      policyRevision({ criticalOverride: { severity: 'high', minCount: 2, tierKey: 'formal_retraining' } }),
      policyRevision({ thresholds: { targeted_coaching: 3, formal_retraining: 4, escalation_corrective: 6 }, lookbackDays: 90 }),
    ];
    for (const revision of revisions) {
      for (const severity of SEVERITY_KEYS) {
        expect([revision.thresholds, severity, requiredActionFor(1, severity, revision)]).toEqual([revision.thresholds, severity, null]);
      }
    }
  });

  // @spec RECUR-TIER-005, RECUR-TIER-007
  it('computes the count tier as the highest tier whose threshold is at or below the count, from the revision passed', () => {
    const revision = policyRevision({ thresholds: { targeted_coaching: 2, formal_retraining: 5, escalation_corrective: 8 } });
    expect([1, 2, 4, 5, 7, 8, 30].map((count) => requiredActionFor(count, 'medium', revision))).toEqual([
      null,
      'targeted_coaching',
      'targeted_coaching',
      'formal_retraining',
      'formal_retraining',
      'escalation_corrective',
      'escalation_corrective',
    ]);
  });

  // @spec RECUR-TIER-005, RECUR-TIER-007
  it('returns null below a first threshold of 3, and never immediate_leadership from the count alone', () => {
    const revision = policyRevision({ thresholds: { targeted_coaching: 3, formal_retraining: 4, escalation_corrective: 6 } });
    expect([2, 3, 4, 5, 6, 100].map((count) => requiredActionFor(count, 'high', revision))).toEqual([
      null,
      'targeted_coaching',
      'formal_retraining',
      'formal_retraining',
      'escalation_corrective',
      'escalation_corrective',
    ]);
  });

  // @spec RECUR-TIER-006
  it('applies the override when the severity equals criticalOverride.severity and the count reaches criticalOverride.minCount', () => {
    const revision = policyRevision({ criticalOverride: { severity: 'critical', minCount: 3, tierKey: 'immediate_leadership' } });
    expect(requiredActionFor(2, 'critical', revision)).toBe('targeted_coaching');
    expect(requiredActionFor(3, 'critical', revision)).toBe('immediate_leadership');
    expect(requiredActionFor(7, 'critical', revision)).toBe('immediate_leadership');
  });

  // @spec RECUR-TIER-006, RECUR-TIER-007
  it('compares the severity with the override severity of the revision, not with a built-in critical', () => {
    const revision = policyRevision({ criticalOverride: { severity: 'high', minCount: 2, tierKey: 'formal_retraining' } });
    expect(requiredActionFor(2, 'high', revision)).toBe('formal_retraining');
    // critical does not equal the configured override severity: the count tier applies.
    expect(requiredActionFor(2, 'critical', revision)).toBe('targeted_coaching');
    expect(requiredActionFor(2, 'medium', revision)).toBe('targeted_coaching');
  });

  // @spec RECUR-TIER-006, RECUR-TIER-008
  it('returns the higher rank of the override tier and the count tier, so the override never lowers a count tier', () => {
    const revision = policyRevision({ criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'formal_retraining' } });
    expect(requiredActionFor(2, 'critical', revision)).toBe('formal_retraining');
    expect(requiredActionFor(3, 'critical', revision)).toBe('formal_retraining');
    expect(requiredActionFor(4, 'critical', revision)).toBe('escalation_corrective');
    expect(requiredActionFor(9, 'critical', revision)).toBe('escalation_corrective');
  });

  // @spec RECUR-TIER-008
  it('keeps escalation_corrective at count 4 when the override tier is targeted_coaching', () => {
    const revision = policyRevision({ criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'targeted_coaching' } });
    expect(requiredActionFor(2, 'critical', revision)).toBe('targeted_coaching');
    expect(requiredActionFor(3, 'critical', revision)).toBe('formal_retraining');
    expect(requiredActionFor(4, 'critical', revision)).toBe('escalation_corrective');
  });

  // @spec RECUR-TIER-007
  it('returns the count tier when the severity matches but the count is below criticalOverride.minCount', () => {
    const revision = policyRevision({
      thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
      criticalOverride: { severity: 'critical', minCount: 4, tierKey: 'immediate_leadership' },
    });
    expect(requiredActionFor(2, 'critical', revision)).toBe('targeted_coaching');
    expect(requiredActionFor(3, 'critical', revision)).toBe('formal_retraining');
    expect(requiredActionFor(4, 'critical', revision)).toBe('immediate_leadership');
  });

  // @spec RECUR-TIER-004
  it('is pure: equal inputs give equal results, a frozen revision is accepted unchanged, and the system time is irrelevant', () => {
    const revision = deepFreeze(policyRevision({ thresholds: { formal_retraining: 4, escalation_corrective: 6 } }));
    const snapshot = structuredClone(revision);
    const run = () => [2, 3, 4, 6].flatMap((count) => SEVERITY_KEYS.map((severity) => requiredActionFor(count, severity, revision)));
    const results = [];
    for (const iso of ['2001-03-04T05:06:07.000Z', '2031-12-30T23:59:59.000Z']) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(iso));
      try {
        results.push(run());
      } finally {
        vi.useRealTimers();
      }
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[0]).toEqual([
      'immediate_leadership', 'targeted_coaching', 'targeted_coaching',
      'immediate_leadership', 'targeted_coaching', 'targeted_coaching',
      'immediate_leadership', 'formal_retraining', 'formal_retraining',
      'immediate_leadership', 'escalation_corrective', 'escalation_corrective',
    ]);
    expect(revision).toEqual(snapshot);
  });

  // @spec RECUR-TIER-004
  it('reads the revision it is given, not a stored policy: the active revision of a policy record is its last one', () => {
    const record = policyRecord({
      revisions: [DEFAULT_REVISION, policyRevision({ revisionNumber: 2, thresholds: { targeted_coaching: 3, formal_retraining: 5, escalation_corrective: 7 } })],
    });
    const active = record.revisions[record.revisions.length - 1];
    expect(requiredActionFor(2, 'medium', active)).toBeNull();
    expect(requiredActionFor(2, 'medium', record.revisions[0])).toBe('targeted_coaching');
  });
});

// ---------------------------------------------------------------------------

describe('isActiveCase(status)', () => {
  // @spec RECUR-CASE-014
  it('is true for open, action_logged and routed', () => {
    expect(ACTIVE_STATUSES.map((s) => isActiveCase(s))).toEqual([true, true, true]);
  });

  // @spec RECUR-CASE-014
  it('is false for the resting statuses resolved and adjusted_below_threshold', () => {
    expect(RESTING_STATUSES.map((s) => isActiveCase(s))).toEqual([false, false]);
  });
});

describe('routedInCurrentEpisode(case)', () => {
  // @spec RECUR-CORE-020
  it('is true when a routings entry carries the case episode', () => {
    expect(routedInCurrentEpisode(deepFreeze(recurrenceCaseRecord({ status: 'routed', episode: 1, routings: [routingEntry(1)] })))).toBe(true);
    expect(
      routedInCurrentEpisode(recurrenceCaseRecord({ status: 'routed', episode: 2, routings: [routingEntry(1, 1), routingEntry(2, 2)] })),
    ).toBe(true);
  });

  // @spec RECUR-CORE-020
  it('is false when the only routing belongs to an earlier episode', () => {
    expect(routedInCurrentEpisode(recurrenceCaseRecord({ status: 'open', episode: 2, routings: [routingEntry(1)] }))).toBe(false);
    expect(routedInCurrentEpisode(recurrenceCaseRecord({ status: 'resolved', episode: 3, routings: [routingEntry(1, 1), routingEntry(2, 2)] }))).toBe(false);
  });

  // @spec RECUR-CORE-020
  it('is false for a case never routed', () => {
    expect(routedInCurrentEpisode(recurrenceCaseRecord({ status: 'action_logged', episode: 1, routings: [] }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe('identityKeyFor(programCode, careNavigatorId, flagCode)', () => {
  // @spec RECUR-CORE-024, RECUR-OCC-001
  it('joins the program code, Care Navigator ID and flag code with |', () => {
    expect(identityKeyFor(PROGRAM_CODE, CN_A, 'RF-04')).toBe(`HAVEN|${CN_A}|RF-04`);
    expect(identityKeyFor('NOVA', CN_A, 'CF-01')).toBe(`NOVA|${CN_A}|CF-01`);
  });

  // @spec RECUR-CORE-024
  it('returns null when any of the three values is null or undefined', () => {
    expect(identityKeyFor(null, CN_A, 'RF-04')).toBeNull();
    expect(identityKeyFor(PROGRAM_CODE, null, 'RF-04')).toBeNull();
    expect(identityKeyFor(PROGRAM_CODE, CN_A, null)).toBeNull();
    expect(identityKeyFor(undefined, CN_A, 'RF-04')).toBeNull();
    expect(identityKeyFor(PROGRAM_CODE, undefined, 'RF-04')).toBeNull();
    expect(identityKeyFor(PROGRAM_CODE, CN_A, undefined)).toBeNull();
  });

  // @spec RECUR-OCC-004
  it('carries the flag code alone, never the flag kind', () => {
    const key = identityKeyFor(PROGRAM_CODE, CN_A, 'CF-01');
    expect(key).toBe(`HAVEN|${CN_A}|CF-01`);
    expect(key).not.toContain('critical_failure');
    expect(key.split('|')).toHaveLength(3);
  });

  // @spec RECUR-CORE-024, RECUR-OCC-001
  it('is the key deriveOccurrences groups by', () => {
    const evaluation = deepFreeze(countedEvaluation({ id: 'EV-201', careNavigatorId: CN_A, flags: ['RF-07'] }));
    const { groups } = recurrence.deriveOccurrences([evaluation]);
    expect([...groups.keys()]).toEqual([identityKeyFor(PROGRAM_CODE, CN_A, 'RF-07')]);
  });
});

// ---------------------------------------------------------------------------
// Purity, checked statically in the way of sub-slice 2c's purity test
// (tests/domain/purity.test.js): the source with comments removed, and for
// identifier checks with string, template and regex text blanked too.

const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/**
 * @param {string} source
 * @returns {{ code: string, noComments: string }} `code` blanks comments,
 *   strings, templates and regex literals; `noComments` blanks comments only.
 */
function scanSource(source) {
  const n = source.length;
  let code = '';
  let noComments = '';
  const templateStack = [];
  let i = 0;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const emit = (codeText, keptText) => {
    code += codeText;
    noComments += keptText;
  };
  function regexAllowed() {
    const trimmed = code.replace(/\s+$/, '');
    if (trimmed === '') return true;
    const last = trimmed[trimmed.length - 1];
    if (/[\w$]/.test(last)) return REGEX_WORDS.has(/[\w$]+$/.exec(trimmed)[0]);
    return REGEX_PRECEDERS.has(last);
  }
  function readTemplateText() {
    while (i < n) {
      const c = source[i];
      if (c === '\\') {
        emit(blank(source.slice(i, i + 2)), source.slice(i, i + 2));
        i += 2;
        continue;
      }
      if (c === '`') {
        emit('`', '`');
        i += 1;
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        emit('${', '${');
        i += 2;
        templateStack.push({ depth: 0 });
        return;
      }
      emit(c === '\n' ? '\n' : ' ', c);
      i += 1;
    }
  }
  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === '/' && d === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      const text = blank(source.slice(i, stop));
      emit(text, text);
      i = stop;
      continue;
    }
    if (c === '/' && d === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      const text = blank(source.slice(i, stop));
      emit(text, text);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
      emit(c + blank(source.slice(i + 1, j)) + (j < n ? c : ''), source.slice(i, Math.min(j + 1, n)));
      i = j + 1;
      continue;
    }
    if (c === '`') {
      emit('`', '`');
      i += 1;
      readTemplateText();
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== '\n') {
        const r = source[j];
        if (r === '\\') {
          j += 2;
          continue;
        }
        if (r === '[') inClass = true;
        else if (r === ']') inClass = false;
        else if (r === '/' && !inClass) break;
        j += 1;
      }
      j += 1;
      while (j < n && /[a-z]/i.test(source[j])) j += 1;
      const raw = source.slice(i, j);
      emit(blank(raw), raw);
      i = j;
      continue;
    }
    if (templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1];
      if (c === '{') top.depth += 1;
      if (c === '}') {
        if (top.depth === 0) {
          templateStack.pop();
          emit('}', '}');
          i += 1;
          readTemplateText();
          continue;
        }
        top.depth -= 1;
      }
    }
    emit(c, c);
    i += 1;
  }
  return { code, noComments };
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

/** Static import, re-export and literal dynamic import specifiers. */
function specifiersOf(noComments) {
  const found = [];
  const patterns = [
    /\bimport\s+(?:[\w$*{}\s,]+?\s+from\s+)?(['"])([^'"\n]+)\1/g,
    /\bexport\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+(['"])([^'"\n]+)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of noComments.matchAll(re)) found.push({ specifier: m[2], index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

function loadRecurrenceSource() {
  const source = readFileSync(RECURRENCE_FILE, 'utf8');
  return { source, ...scanSource(source) };
}

function findings(scanned, channel, patterns) {
  const out = [];
  for (const re of patterns) {
    for (const m of scanned[channel].matchAll(re)) out.push(`src/domain/recurrence.js:${lineOf(scanned.source, m.index)}: ${m[0].trim()}`);
  }
  return out;
}

describe('purity of src/domain/recurrence.js (static)', () => {
  // @spec RECUR-CORE-004
  it('imports nothing from server/ and nothing outside src/domain: every specifier is relative, ends in .js and resolves inside src/domain', () => {
    const scanned = loadRecurrenceSource();
    const specs = specifiersOf(scanned.noComments);
    const bad = specs
      .filter(({ specifier }) => {
        if (specifier === 'zod') return false;
        if (!/^\.\.?\//.test(specifier) || !specifier.endsWith('.js')) return true;
        const target = path.resolve(DOMAIN_DIR, specifier);
        return path.relative(DOMAIN_DIR, target).startsWith('..') || /(^|\/)server\//.test(specifier);
      })
      .map(({ specifier, index }) => `src/domain/recurrence.js:${lineOf(scanned.source, index)}: ${specifier}`);
    expect(bad).toEqual([]);
  });

  // @spec RECUR-CORE-004
  it('reads no clock: no Date.now(), no argument-less new Date(), no Date() call and no performance.now()', () => {
    const scanned = loadRecurrenceSource();
    expect(
      findings(scanned, 'code', [
        /\bDate\s*\.\s*now\b/g,
        /\bnew\s+Date\s*\(\s*\)/g,
        /\bnew\s+Date\b(?!\s*\()/g,
        /(?<!new\s+)(?<![.\w$])Date\s*\(/g,
        /\bperformance\s*\.\s*now\b/g,
      ]),
    ).toEqual([]);
  });

  // @spec RECUR-CORE-004
  it('makes no IDs or random values of its own and reads no storage, environment or user context', () => {
    const scanned = loadRecurrenceSource();
    expect(
      findings(scanned, 'code', [
        /\bMath\s*\.\s*random\b/g,
        /\bcrypto\s*\.\s*(?:randomUUID|getRandomValues|randomBytes|randomInt)\b/g,
        // `window` is not listed: a lookback window is a domain term here.
        /(?<![.\w$])(?:localStorage|sessionStorage|indexedDB|XMLHttpRequest|globalThis)\b/g,
        /(?<![.\w$])fetch\s*\(/g,
        /(?<![.\w$])process\s*[.[]/g,
        /\bimport\s*\.\s*meta\b/g,
        /(?<![.\w$])require\s*\(/g,
      ]),
    ).toEqual([]);
  });

  // @spec RECUR-CORE-004, RECUR-CORE-001, RECUR-COUNT-001
  it("builds on EVAL's countedVersion and callIdentityKey imported from ./workflow.js", () => {
    const scanned = loadRecurrenceSource();
    expect(specifiersOf(scanned.noComments).map((s) => s.specifier)).toContain('./workflow.js');
    expect(/\bcountedVersion\b/.test(scanned.code)).toBe(true);
    expect(/\bcallIdentityKey\b/.test(scanned.code)).toBe(true);
  });
});
