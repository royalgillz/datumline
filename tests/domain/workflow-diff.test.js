// EVAL's version diff in the shared domain module (src/domain/workflow.js):
// `diffEvaluationVersions(a, b)`.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Versions and History Rules: `diffEvaluationVersions(a, b)` compares two
//     snapshots path by path over `content` and returns `[{ path, from, to }]`.
//   - Submit effects: a resubmission's `changedPaths` come from
//     `diffEvaluationVersions(previous version, new version)`, so `a` is the
//     earlier version and `b` the later one.
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`workflow.js`: `diffEvaluationVersions`, owner EVAL, sub-slice 2e).
//
// Contract choices where no design fixes the detail:
//   - A path is the dotted content path of the error envelope and of
//     `snippetUses[].field`, starting with `content.` (for example
//     `content.results.L3.rating`), down to the leaf field of a result or of
//     a flag selected in both versions.
//   - `from` is the value in `a` and `to` the value in `b`.
//   - The order of entries is not fixed, so entries are sorted by path
//     before comparison.
//
// Not asserted, because no design or spec fixes it: the path granularity of
// a flag selected in only one of the versions (asserted only to name that
// flag's code), and of a change inside a `commentSnippet` object.
//
// Test data only: every MRN below is a made-up string.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { diffEvaluationVersions } from '../../src/domain/workflow.js';
import {
  buildVersion,
  deepFreeze,
  result,
  selectedFlag,
  validContent,
} from '../helpers/server/eval-domain-fixtures.js';

function byPath(entries) {
  return [...entries].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

/** The version returned for rework (v1) with RF-04 selected. */
function previousVersion() {
  return buildVersion(1, {
    content: validContent({
      results: {
        L1: result(5),
        L2: result(4, { comment: 'Need found quickly.' }),
        L3: result(2, { evidenceTimestamp: '04:35', comment: 'Summary skipped.' }),
      },
      flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '05:02', comment: 'No booking made.' }) },
      overallComment: 'Follow-up booking missed.',
    }),
  });
}

/** The resubmitted version (v2) built from v1 with content overrides. */
function nextVersion(contentChanges, versionChanges = {}) {
  const prev = previousVersion();
  return buildVersion(2, {
    reasonKey: 'rework_resubmitted',
    content: { ...prev.content, ...contentChanges },
    ...versionChanges,
  });
}

describe('diffEvaluationVersions', () => {
  // @spec EVAL-VERSION-004
  it('returns an empty list for two versions with equal content', () => {
    expect(diffEvaluationVersions(deepFreeze(previousVersion()), deepFreeze(nextVersion({})))).toEqual([]);
  });

  // @spec EVAL-VERSION-004
  it('returns one { path, from, to } entry per changed content path', () => {
    const prev = previousVersion();
    const next = nextVersion({
      mrn: 'TST-0042-7718',
      overallComment: 'Follow-up booking missed; summary now covered.',
      results: {
        ...prev.content.results,
        L3: { ...prev.content.results.L3, rating: 4, comment: 'Summary given after rework review.' },
      },
    });
    expect(byPath(diffEvaluationVersions(deepFreeze(prev), deepFreeze(next)))).toEqual([
      { path: 'content.mrn', from: 'TST-0042-7781', to: 'TST-0042-7718' },
      {
        path: 'content.overallComment',
        from: 'Follow-up booking missed.',
        to: 'Follow-up booking missed; summary now covered.',
      },
      { path: 'content.results.L3.comment', from: 'Summary skipped.', to: 'Summary given after rework review.' },
      { path: 'content.results.L3.rating', from: 2, to: 4 },
    ]);
  });

  // @spec EVAL-VERSION-004
  it('reports a field set from null with from null', () => {
    const prev = previousVersion();
    const next = nextVersion({
      sourceReference: 'REC-2026-10-02-0931',
      results: { ...prev.content.results, L1: { ...prev.content.results.L1, evidenceTimestamp: '00:12' } },
    });
    expect(byPath(diffEvaluationVersions(prev, next))).toEqual([
      { path: 'content.results.L1.evidenceTimestamp', from: null, to: '00:12' },
      { path: 'content.sourceReference', from: null, to: 'REC-2026-10-02-0931' },
    ]);
  });

  // @spec EVAL-VERSION-004
  it('reports a rating changed to "na" together with its new justification', () => {
    const prev = previousVersion();
    const next = nextVersion({
      results: {
        ...prev.content.results,
        L2: { ...prev.content.results.L2, rating: 'na', comment: null, naJustification: 'Warm transfer, need recorded.' },
      },
    });
    expect(byPath(diffEvaluationVersions(prev, next))).toEqual([
      { path: 'content.results.L2.comment', from: 'Need found quickly.', to: null },
      { path: 'content.results.L2.naJustification', from: null, to: 'Warm transfer, need recorded.' },
      { path: 'content.results.L2.rating', from: 4, to: 'na' },
    ]);
  });

  // @spec EVAL-VERSION-004
  it('reports an encounter change on both encounterLocal and encounterAtIso', () => {
    const next = nextVersion({ encounterLocal: '2026-10-02T09:45', encounterAtIso: '2026-10-02T13:45:00.000Z' });
    expect(byPath(diffEvaluationVersions(previousVersion(), next))).toEqual([
      { path: 'content.encounterAtIso', from: '2026-10-02T13:30:00.000Z', to: '2026-10-02T13:45:00.000Z' },
      { path: 'content.encounterLocal', from: '2026-10-02T09:30', to: '2026-10-02T09:45' },
    ]);
  });

  // @spec EVAL-VERSION-004
  it('reports a changed field of a flag selected in both versions', () => {
    const prev = previousVersion();
    const next = nextVersion({
      flags: { 'RF-04': { ...prev.content.flags['RF-04'], comment: 'Booking not made before close.' } },
    });
    expect(diffEvaluationVersions(prev, next)).toEqual([
      { path: 'content.flags.RF-04.comment', from: 'No booking made.', to: 'Booking not made before close.' },
    ]);
  });

  // @spec EVAL-VERSION-004
  it('names a flag selected or deselected between the versions', () => {
    const next = nextVersion({
      flags: { 'CF-01': selectedFlag('CF-01', { evidenceTimestamp: '03:10', comment: 'Advice given outside the script.' }) },
    });
    const paths = diffEvaluationVersions(previousVersion(), next).map((entry) => entry.path);
    expect(paths.some((p) => p === 'content.flags.CF-01' || p.startsWith('content.flags.CF-01.'))).toBe(true);
    expect(paths.some((p) => p === 'content.flags.RF-04' || p.startsWith('content.flags.RF-04.'))).toBe(true);
    for (const p of paths) expect(p.startsWith('content.flags.')).toBe(true);
  });

  // @spec EVAL-VERSION-004
  it('compares only content, ignoring score, classification, version fields and snapshots', () => {
    const next = nextVersion({}, {
      score: 61.5,
      scoreClassification: 'critical',
      effectiveSeverity: 'critical',
      createdAtIso: '2026-10-06T15:00:00.000Z',
      snippetUses: [{ field: 'content.results.L3.comment', snippetId: 'SNP-X', edited: true }],
    });
    expect(diffEvaluationVersions(previousVersion(), next)).toEqual([]);
  });

  // @spec EVAL-VERSION-004
  it('gives every entry exactly the keys path, from and to', () => {
    const next = nextVersion({ mrn: 'TST-0042-7718', overallComment: null });
    const entries = diffEvaluationVersions(previousVersion(), next);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['from', 'path', 'to']);
    }
  });

  // @spec EVAL-VERSION-004
  it('does not modify either version', () => {
    const prev = deepFreeze(previousVersion());
    const next = deepFreeze(nextVersion({ mrn: 'TST-0042-7718' }));
    diffEvaluationVersions(prev, next);
    expect(prev).toEqual(previousVersion());
    expect(next).toEqual(nextVersion({ mrn: 'TST-0042-7718' }));
  });
});
