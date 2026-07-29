// EVAL's counting functions in the shared domain module (src/domain/workflow.js):
// `countedVersion(evaluation)` and `callIdentityKey(version)`.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Counting Rule: `countedVersion(evaluation)` returns null when the record
//     is deleted or `!validation.counted`, and otherwise
//     `versions[validation.validatedVersionNumber - 1]`; `callIdentityKey(version)`
//     returns the duplicate key computed from the version's snapshot.
//   - Duplicate-evaluation warning: the key is program code + Care Navigator ID
//     + normalized MRN (trimmed, upper-case, inner whitespace and hyphens
//     removed) + encounter date-time to the minute in the evaluation timezone
//     (the frozen `content.timezone`).
//   - The Evaluation Record: a version carries `programCode` and `content`
//     (with `careNavigatorId`, `mrn`, `encounterLocal`, `timezone`,
//     `encounterAtIso`); the envelope `deleted` is an object while
//     soft-deleted and null otherwise (DATA envelope).
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`workflow.js`: `countedVersion`, `callIdentityKey`, owner EVAL,
// sub-slice 2e).
//
// Contract choices where no design fixes the detail:
//   - The key's representation (string or object) is not fixed by any design,
//     so keys are compared with toEqual and their components are read from
//     the key's text (`identityKeyText`: the string itself, or its JSON).
//   - The minute appears in the key as the local wall-clock text
//     `YYYY-MM-DDTHH:mm` in `content.timezone`.
//   - countedVersion returns the version element itself (same reference).
//
// Not asserted, because no design or spec fixes it: the key of a version
// whose Care Navigator, MRN or encounter is missing, and the key around the
// repeated autumn hour, where two instants share one local minute.
//
// Test data only: every MRN below is a made-up string.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { callIdentityKey, countedVersion } from '../../src/domain/workflow.js';
import {
  CN_ID,
  CN_OTHER_ID,
  PROGRAM_CODE,
  buildEvaluation,
  buildVersion,
  deepFreeze,
  identityKeyText,
  validContent,
} from '../helpers/server/eval-domain-fixtures.js';

describe('countedVersion', () => {
  // @spec EVAL-COUNT-012
  it('returns versions[validatedVersionNumber - 1] of a counted, live evaluation', () => {
    const evaluation = deepFreeze(buildEvaluation({ versionCount: 3, validation: { counted: true, validatedVersionNumber: 2 } }));
    const counted = countedVersion(evaluation);
    expect(counted).toBe(evaluation.versions[1]);
    expect(counted.versionNumber).toBe(2);
    expect(counted.content.overallComment).toBe('Version 2 summary.');
  });

  // @spec EVAL-COUNT-012
  it('returns the first version when validatedVersionNumber is 1, not the latest', () => {
    const evaluation = buildEvaluation({ versionCount: 3, validation: { counted: true, validatedVersionNumber: 1 } });
    expect(countedVersion(evaluation)).toBe(evaluation.versions[0]);
    expect(countedVersion(evaluation).versionNumber).toBe(1);
  });

  // @spec EVAL-COUNT-012
  it('returns the latest version when the latest one is validated', () => {
    const evaluation = buildEvaluation({ versionCount: 3, validation: { counted: true, validatedVersionNumber: 3 } });
    expect(countedVersion(evaluation)).toBe(evaluation.versions[2]);
  });

  // @spec EVAL-COUNT-012
  it('returns null when validation.counted is false, even with a validatedVersionNumber kept for history', () => {
    const evaluation = buildEvaluation({
      versionCount: 2,
      status: 'returned',
      validation: { counted: false, validatedVersionNumber: 1, basis: 'qa_lead_decision' },
    });
    expect(countedVersion(evaluation)).toBeNull();
  });

  // @spec EVAL-COUNT-012
  it('returns null for a never-submitted draft with no versions', () => {
    const evaluation = buildEvaluation({
      versionCount: 0,
      status: 'draft',
      validation: { counted: false, validatedVersionNumber: null, validatedAtIso: null, validatedByUserId: null, basis: null },
    });
    expect(countedVersion(evaluation)).toBeNull();
  });

  // @spec EVAL-COUNT-012
  it('returns null when the evaluation is soft-deleted, whatever validation says', () => {
    const evaluation = buildEvaluation({
      versionCount: 2,
      deleted: { atIso: '2026-10-04T18:00:00.000Z', byUserId: null, reason: 'Duplicate of another draft.' },
      validation: { counted: true, validatedVersionNumber: 2 },
    });
    expect(countedVersion(evaluation)).toBeNull();
  });
});

describe('callIdentityKey', () => {
  /**
   * A version of a HAVEN evaluation for Care Navigator CN_ID whose encounter is
   * 2026-10-01 22:15 in New York (2026-10-02T02:15Z, a different UTC date).
   */
  function keyVersion(contentOverrides = {}, versionOverrides = {}) {
    return buildVersion(1, {
      programCode: PROGRAM_CODE,
      content: validContent({
        careNavigatorId: CN_ID,
        mrn: ' ab-12 34 ',
        encounterLocal: '2026-10-01T22:15',
        timezone: 'America/New_York',
        encounterAtIso: '2026-10-02T02:15:00.000Z',
        ...contentOverrides,
      }),
      ...versionOverrides,
    });
  }

  // @spec EVAL-COUNT-013, EVAL-DUP-001, EVAL-DUP-002
  it('builds the key from the program code, Care Navigator ID, normalized MRN and New York minute', () => {
    const text = identityKeyText(callIdentityKey(deepFreeze(keyVersion())));
    expect(text).toContain('HAVEN');
    expect(text).toContain(CN_ID);
    expect(text).toContain('AB1234');
    expect(text).toContain('2026-10-01T22:15');
  });

  // @spec EVAL-DUP-002
  it('normalizes " ab-12 34 " to AB1234: trimmed, upper-cased, inner spaces and hyphens removed', () => {
    const text = identityKeyText(callIdentityKey(keyVersion()));
    expect(text).toContain('AB1234');
    expect(text).not.toContain('ab-12');
    expect(text).not.toContain(' ab');
  });

  // @spec EVAL-DUP-002, EVAL-COUNT-013
  it('gives one key for differently typed forms of the same MRN', () => {
    const forms = [' ab-12 34 ', 'AB1234', 'ab1234', 'AB-12-34', '\tab 12\n34 '];
    const keys = forms.map((mrn) => callIdentityKey(keyVersion({ mrn })));
    for (const key of keys.slice(1)) {
      expect(key).toEqual(keys[0]);
    }
  });

  // @spec EVAL-DUP-002, EVAL-COUNT-013
  it('gives a different key for a different MRN', () => {
    expect(callIdentityKey(keyVersion({ mrn: 'AB1235' }))).not.toEqual(callIdentityKey(keyVersion()));
  });

  // @spec EVAL-DUP-001, EVAL-COUNT-013
  it('gives a different key for a different Care Navigator or program', () => {
    const base = callIdentityKey(keyVersion());
    expect(callIdentityKey(keyVersion({ careNavigatorId: CN_OTHER_ID }))).not.toEqual(base);
    expect(callIdentityKey(keyVersion({}, { programCode: 'NOVA' }))).not.toEqual(base);
  });

  // @spec EVAL-DUP-001, EVAL-COUNT-013
  it('gives a different key one minute later and the same key for an equal version', () => {
    const base = callIdentityKey(keyVersion());
    const later = callIdentityKey(keyVersion({ encounterLocal: '2026-10-01T22:16', encounterAtIso: '2026-10-02T02:16:00.000Z' }));
    expect(later).not.toEqual(base);
    expect(identityKeyText(later)).toContain('2026-10-01T22:16');
    expect(callIdentityKey(keyVersion())).toEqual(base);
  });

  // @spec EVAL-DUP-001
  it('takes the minute in the version content.timezone, not in UTC', () => {
    const newYork = identityKeyText(callIdentityKey(keyVersion()));
    expect(newYork).toContain('2026-10-01T22:15');
    expect(newYork).not.toContain('2026-10-02T02:15');
    // The same instant for an evaluation whose frozen zone is America/Chicago.
    const chicago = identityKeyText(
      callIdentityKey(keyVersion({ timezone: 'America/Chicago', encounterLocal: '2026-10-01T21:15' })),
    );
    expect(chicago).toContain('2026-10-01T21:15');
    expect(chicago).not.toContain('2026-10-02T02:15');
  });

  // @spec EVAL-COUNT-013
  it('computes the key from the counted version snapshot, not the evaluation working copy', () => {
    const evaluation = buildEvaluation({ versionCount: 2, validation: { counted: true, validatedVersionNumber: 2 } });
    evaluation.versions[1] = keyVersion({}, { versionNumber: 2 });
    evaluation.content = { ...evaluation.content, mrn: 'ZZ-9999', careNavigatorId: CN_OTHER_ID };
    deepFreeze(evaluation);
    const text = identityKeyText(callIdentityKey(countedVersion(evaluation)));
    expect(text).toContain('AB1234');
    expect(text).toContain(CN_ID);
    expect(text).not.toContain('ZZ9999');
    expect(text).not.toContain(CN_OTHER_ID);
  });

  // @spec EVAL-COUNT-013
  it('does not modify the version', () => {
    const version = deepFreeze(keyVersion());
    callIdentityKey(version);
    expect(version).toEqual(keyVersion());
  });
});
