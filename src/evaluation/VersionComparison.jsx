// The evaluation page's version comparison (evaluation-page design, Version
// Comparison; Deep-Link Parameters, the `compare` row): the `versions` record
// section of the read layout. It reads `compare` ("a..b"), reports a reversed
// pair (reordered) or an unusable one (dropped, with a warning) back to the
// page, which replaces the URL, and shows the pair, else the latest version
// against the previous one, as UI-DS's DiffCard over the shared
// `diffEvaluationVersions`. An MRN change reads "MRN changed" with each
// version's own `mrnMasked`; no value of a stored change list is rendered (G109).
import { useEffect, useRef, useState } from 'react';

import { diffEvaluationVersions } from '../domain/workflow.js';
import { DiffCard } from '../ui/DiffCard.jsx';
import { formatEncounter, formatMrn, formatScore } from '../ui/format.js';
import { CLASSIFICATION_LABELS, CONTENT_FIELD_LABELS, CONTENT_ITEM_FIELD_LABELS, VERSION_REASON_LABELS, label } from '../ui/labels.js';
import { RecordSection, Verbatim } from './RecordColumn.jsx';

export const COMPARE_NOT_AVAILABLE = 'That version comparison is not available';
const NONE = Object.freeze([]);

// The content keys each header row stands for; a change to any of them changes the row.
const HEADER_ROW_OF = Object.freeze({
  careNavigatorId: 'careNavigator',
  careNavigatorNameSnapshot: 'careNavigator',
  mrn: 'mrn',
  mrnMasked: 'mrn',
  encounterTypeId: 'encounterType',
  encounterTypeNameSnapshot: 'encounterType',
  encounterLocal: 'encounter',
  encounterAtIso: 'encounter',
  timezone: 'encounter',
  sourceReference: 'sourceReference',
  overallComment: 'overallComment',
});
// The rubric result and flag fields the QAS edits; the server snapshots beside them are not shown.
const ITEM_FIELDS = Object.freeze({ results: ['rating', 'comment', 'evidenceTimestamp', 'naJustification'], flags: ['comment', 'evidenceTimestamp'] });
const RANK = Object.freeze({ results: 1, flags: 2, overallComment: 3, score: 4, classification: 4, severity: 4 });

const upperFirst = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const present = (value) => value !== null && value !== undefined && value !== '';
const ratingText = (rating) => (rating === 'na' ? 'N/A' : typeof rating === 'number' ? String(rating) : null);

/** The pair `compare` names, ordered, with `reversed`; null when it is not two different versions of the record. */
export function parseCompare(compare, evaluation) {
  const match = /^(\d+)\.\.(\d+)$/.exec(String(compare ?? ''));
  if (!match) return null;
  const [x, y] = [Number(match[1]), Number(match[2])];
  const versions = evaluation?.versions ?? NONE;
  const top = evaluation?.currentVersionNumber ?? Math.max(0, ...versions.map((v) => v.versionNumber));
  const usable = (n) => n >= 1 && n <= top && versions.some((v) => v.versionNumber === n);
  if (x === y || !usable(x) || !usable(y)) return null;
  return { a: Math.min(x, y), b: Math.max(x, y), reversed: x > y };
}

/** The shown fields of one version as `[rowKey, label, text]`, header first. */
function fieldsOf(version) {
  const c = version.content ?? {};
  const out = [
    ['careNavigator', label(CONTENT_FIELD_LABELS, 'careNavigatorId'), c.careNavigatorNameSnapshot],
    ['mrn', label(CONTENT_FIELD_LABELS, 'mrn'), present(c.mrnMasked) ? formatMrn({ mrnMasked: c.mrnMasked }) : null],
    ['encounterType', label(CONTENT_FIELD_LABELS, 'encounterTypeId'), c.encounterTypeNameSnapshot],
    ['encounter', label(CONTENT_FIELD_LABELS, 'encounterLocal'), present(c.encounterLocal) ? formatEncounter(c) : null],
    ['sourceReference', label(CONTENT_FIELD_LABELS, 'sourceReference'), c.sourceReference],
  ];
  for (const [code, result] of Object.entries(c.results ?? {})) {
    for (const field of ITEM_FIELDS.results) {
      const text = field === 'rating' ? ratingText(result?.rating) : result?.[field];
      // Labelled by the field alone: the row sits under its rubric's "{code} {snapshot name}" group (UI-PAGE-DIFF-014).
      if (field === 'rating' || present(text)) out.push([`results.${code}.${field}`, upperFirst(label(CONTENT_ITEM_FIELD_LABELS, field)), text]);
    }
  }
  for (const [code, flag] of Object.entries(c.flags ?? {})) {
    out.push([`flags.${code}`, flag?.nameSnapshot ? `${code} ${flag.nameSnapshot}` : code, 'Selected']);
    for (const field of ITEM_FIELDS.flags) if (present(flag?.[field])) out.push([`flags.${code}.${field}`, `${code} ${label(CONTENT_ITEM_FIELD_LABELS, field)}`, flag[field]]);
  }
  out.push(['overallComment', label(CONTENT_FIELD_LABELS, 'overallComment'), c.overallComment]);
  out.push(['score', 'Score', present(version.score) ? formatScore(version.score) : null]);
  out.push(['classification', 'Classification', version.scoreClassification ? label(CLASSIFICATION_LABELS, version.scoreClassification) : null]);
  out.push(['severity', 'Severity', version.effectiveSeverity ? label(CLASSIFICATION_LABELS, version.effectiveSeverity) : null]);
  return out;
}

/** The diff card rows of `before` against `after`: `changed` from `diffEvaluationVersions`, the computed values by value. */
function diffRows(before, after) {
  const touched = new Set(
    diffEvaluationVersions(before, after).map(({ path }) => {
      const [, key, code, field] = path.split('.');
      if (key === 'results' || key === 'flags') return [key, code, field].filter(Boolean).join('.');
      return HEADER_ROW_OF[key] ?? null;
    }),
  );
  const rows = new Map();
  for (const [side, version] of [['before', before], ['after', after]]) {
    for (const [key, text, value] of fieldsOf(version)) rows.set(key, { ...(rows.get(key) ?? { key, label: text }), [side]: value });
  }
  const missing = (key) => (key.split('.').length === 2 && key.startsWith('flags.') ? 'Not selected' : 'None');
  const shown = (row, side) => (present(row[side]) ? row[side] : <span className="text-muted">{missing(row.key)}</span>);
  // A field only one version has keeps its place: by result or flag code, then by field.
  const codes = [...new Set([...rows.keys()].map((key) => key.split('.').slice(0, 2).join('.')))];
  const place = (key) => {
    const [group, , field] = key.split('.');
    return codes.indexOf(key.split('.').slice(0, 2).join('.')) * 10 + (field ? 1 + ITEM_FIELDS[group].indexOf(field) : 0);
  };
  return [...rows.values()]
    .map((row) => {
      const order = place(row.key);
      const [group] = row.key.split('.');
      const computed = group === 'score' || group === 'classification' || group === 'severity';
      // A whole result or flag added or removed changes each of its fields.
      const changed = computed ? row.before !== row.after : touched.has(row.key) || touched.has(row.key.split('.').slice(0, 2).join('.'));
      return { order, rank: RANK[group] ?? 0, row: { key: row.key, label: row.key === 'mrn' && changed ? 'MRN changed' : row.label, before: shown(row, 'before'), after: shown(row, 'after'), changed } };
    })
    .sort((x, y) => x.rank - y.rank || x.order - y.order)
    .map(({ row }) => row);
}

/**
 * The comparison's DiffCard parts: the Outcome rows (Score, Classification, Severity) pinned first, the other rows,
 * one group per rubric labelled "{code} {snapshot name}" in rubric order, then the "Flags" and "Overall comment" groups.
 * @spec UI-PAGE-DIFF-013, UI-PAGE-DIFF-014, UI-PAGE-DIFF-015, UI-PAGE-DIFF-016
 */
function comparisonParts(before, after) {
  const all = diffRows(before, after);
  const outcome = new Set(['score', 'classification', 'severity']);
  const rows = all.filter((row) => !outcome.has(row.key));
  const names = new Map([...(before.configSnapshot?.rubrics ?? NONE), ...(after.configSnapshot?.rubrics ?? NONE)].map((r) => [r.code, r.name]));
  const codes = [...new Set(rows.filter((row) => row.key.startsWith('results.')).map((row) => row.key.split('.')[1]))];
  // The flag rows and the overall comment take their record sections' names, so neither reads as part of the last rubric group.
  const named = (key, text, keys) => (keys.length > 0 ? [{ key, label: text, rowKeys: keys }] : []);
  return {
    pinned: all.filter((row) => outcome.has(row.key)),
    rows,
    groups: [
      ...codes.map((code) => ({
        key: `results.${code}`,
        label: names.get(code) ? `${code} ${names.get(code)}` : code,
        rowKeys: rows.filter((row) => row.key.startsWith(`results.${code}.`)).map((row) => row.key),
      })),
      ...named('flags', 'Flags', rows.filter((row) => row.key.startsWith('flags.')).map((row) => row.key)),
      ...named('overallComment', label(CONTENT_FIELD_LABELS, 'overallComment'), rows.filter((row) => row.key === 'overallComment').map((row) => row.key)),
    ],
  };
}

/** One compared version's label, and the reason of the Administrator reopening that created it beneath. */
function VersionLabel({ version, evaluation }) {
  const reopening =
    version.reasonKey === 'admin_reopened' ? (evaluation.administrativeReopenings ?? NONE).find((r) => r.createdVersionNumber === version.versionNumber) : null;
  return (
    <li className="flex flex-col gap-1">
      <p className="text-sm font-medium">{`Version ${version.versionNumber}: ${label(VERSION_REASON_LABELS, version.reasonKey)}`}</p>
      {reopening ? <Verbatim text={reopening.reason} className="border-l-2 border-border pl-3 text-sm" /> : null}
    </li>
  );
}

/**
 * @spec UI-PAGE-DIFF-001, UI-PAGE-DIFF-002, UI-PAGE-DIFF-003, UI-PAGE-DIFF-004, UI-PAGE-DIFF-005, UI-PAGE-DIFF-006, UI-PAGE-DIFF-007, UI-PAGE-DIFF-008
 * @spec UI-PAGE-DIFF-009, UI-PAGE-DIFF-010, UI-PAGE-DIFF-011, UI-PAGE-LINK-011, UI-PAGE-LINK-012, UI-PAGE-LINK-013, UI-PAGE-LINK-014, UI-PAGE-LINK-015
 * @spec EVAL-REOPEN-013
 * @param {{ evaluation: object, compare: string | null, onCompareChange: (next: string | null, info: { warning: string | null }) => void }} props
 */
export function VersionComparison({ evaluation, compare, onCompareChange }) {
  const versions = [...(evaluation.versions ?? NONE)].sort((x, y) => x.versionNumber - y.versionNumber);
  const pair = parseCompare(compare, evaluation);
  const given = compare !== null && compare !== undefined;
  const outcome = !given ? 'none' : !pair ? 'drop' : pair.reversed ? 'reorder' : 'show';
  const [warning, setWarning] = useState(false);
  const report = useRef(onCompareChange);
  report.current = onCompareChange;

  useEffect(() => {
    if (outcome === 'drop') {
      setWarning(true);
      report.current?.(null, { warning: COMPARE_NOT_AVAILABLE });
    } else if (outcome !== 'none') {
      setWarning(false);
      if (outcome === 'reorder') report.current?.(`${pair.a}..${pair.b}`, { warning: null });
    }
  }, [compare, outcome]); // eslint-disable-line react-hooks/exhaustive-deps

  const byNumber = (n) => versions.find((v) => v.versionNumber === n);
  const [before, after] = pair ? [byNumber(pair.a), byNumber(pair.b)] : versions.slice(-2);
  let body;
  if (versions.length === 0) body = <p className="text-sm text-muted">No submitted versions yet</p>;
  else if (!after) {
    body = (
      <>
        <ol className="flex flex-col gap-2">
          <VersionLabel version={before} evaluation={evaluation} />
        </ol>
        <p className="text-sm text-muted">No earlier version to compare</p>
      </>
    );
  } else {
    const { pinned, rows, groups } = comparisonParts(before, after);
    body = (
      <>
        <ol className="grid gap-3 sm:grid-cols-2">
          <VersionLabel version={before} evaluation={evaluation} />
          <VersionLabel version={after} evaluation={evaluation} />
        </ol>
        {[...pinned, ...rows].some((row) => row.changed) ? null : <p className="text-sm text-muted">No field changed between these versions</p>}
        <DiffCard
          title={`Changes from version ${before.versionNumber} to version ${after.versionNumber}`}
          rows={rows}
          pinned={pinned}
          groups={groups}
          collapsedLabel="Unchanged fields"
        />
      </>
    );
  }
  return (
    <RecordSection id="versions" title="Versions">
      {warning ? <p className="text-sm text-status-warning-fg">{COMPARE_NOT_AVAILABLE}</p> : null}
      {body}
    </RecordSection>
  );
}
