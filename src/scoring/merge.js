// The scoring form's three-way merge (scoring-form design, Conflict Merge): a
// pure per-path merge of base (the confirmed content), mine (the form's
// content) and theirs (the latest record's content) over the patch paths
// without the `content.` prefix. A comment and its `commentSnippet` record
// are one unit reported under the comment path.
//
//   threeWayMerge({ base, mine, theirs }) -> { merged, conflicts, fromTheirs, theirs }
//   applyChoices(result, choices) -> content

const HEADER_FIELDS = Object.freeze(['careNavigatorId', 'mrn', 'encounterTypeId', 'encounterLocal', 'sourceReference', 'overallComment']);
// Server snapshots that travel with a header field taken from theirs, so a taken ID never shows mine's name.
const HEADER_COMPANIONS = Object.freeze({
  careNavigatorId: ['careNavigatorNameSnapshot'],
  encounterTypeId: ['encounterTypeNameSnapshot'],
  encounterLocal: ['timezone', 'encounterAtIso'],
});
const RESULT_FIELDS = Object.freeze(['rating', 'comment', 'evidenceTimestamp', 'naJustification']);
const FLAG_FIELDS = Object.freeze(['evidenceTimestamp', 'comment']);

function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return (a ?? null) === (b ?? null);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => same(a[key], b[key]));
}

function codesOf(...maps) {
  return [...new Set(maps.flatMap((map) => Object.keys(map ?? {})))];
}

/**
 * One merge unit of an entry (a result or a flag): a plain field, or the
 * comment with its snippet record.
 */
function unitOf(entry, field) {
  if (field === 'comment') return { comment: entry?.comment ?? null, commentSnippet: entry?.commentSnippet ?? null };
  return entry?.[field] ?? null;
}

function writeUnit(entry, field, value) {
  if (field === 'comment') Object.assign(entry, structuredClone(value));
  else entry[field] = structuredClone(value);
}

function takeHeader(content, theirs, field) {
  for (const key of [field, ...(HEADER_COMPANIONS[field] ?? [])]) {
    if (Object.hasOwn(theirs, key)) content[key] = structuredClone(theirs[key]);
  }
}

/** The value a conflict shows for a unit: the comment text for a comment unit. */
function shown(field, unit) {
  return field === 'comment' ? unit.comment : unit;
}

/**
 * @spec UI-SCORE-MERGE-003, UI-SCORE-MERGE-004, UI-SCORE-MERGE-005, UI-SCORE-MERGE-006, UI-SCORE-MERGE-007, UI-SCORE-MERGE-019
 * @param {{ base: object, mine: object, theirs: object }} input
 * @returns {{ merged: object, conflicts: Array<{ path: string, mine: unknown, theirs: unknown }>, fromTheirs: string[], theirs: object }}
 */
export function threeWayMerge({ base, mine, theirs }) {
  const merged = structuredClone(mine);
  const conflicts = [];
  const fromTheirs = [];

  // Resolves one unit by the four-row table; `take(value)` writes theirs into the merged content.
  function resolve(path, field, b, m, t, take) {
    const mineChanged = !same(m, b);
    const theirsChanged = !same(t, b);
    if (!theirsChanged || same(m, t)) return;
    if (!mineChanged) {
      take(t);
      fromTheirs.push(path);
      return;
    }
    conflicts.push({ path, mine: shown(field, m), theirs: shown(field, t) });
  }

  for (const field of HEADER_FIELDS) {
    resolve(field, field, base[field] ?? null, mine[field] ?? null, theirs[field] ?? null, () => takeHeader(merged, theirs, field));
  }

  merged.results = merged.results ?? {};
  for (const code of codesOf(base.results, mine.results, theirs.results)) {
    const [b, m, t] = [base.results?.[code], mine.results?.[code], theirs.results?.[code]];
    for (const field of RESULT_FIELDS) {
      resolve(`results.${code}.${field}`, field, unitOf(b, field), unitOf(m, field), unitOf(t, field), (value) => {
        merged.results[code] = merged.results[code] ?? {};
        writeUnit(merged.results[code], field, value);
      });
    }
  }

  merged.flags = merged.flags ?? {};
  for (const code of codesOf(base.flags, mine.flags, theirs.flags)) {
    const [b, m, t] = [base.flags?.[code], mine.flags?.[code], theirs.flags?.[code]];
    const [inBase, inMine, inTheirs] = [Boolean(b), Boolean(m), Boolean(t)];
    if (inTheirs !== inBase && inMine === inBase) {
      // Only theirs selected or deselected the flag: the whole entry comes from theirs.
      if (inTheirs) merged.flags[code] = structuredClone(t);
      else delete merged.flags[code];
      fromTheirs.push(`flags.${code}`);
      continue;
    }
    // Mine's selection stands; a flag selected on both sides merges its fields.
    if (!inMine || !inTheirs) continue;
    for (const field of FLAG_FIELDS) {
      resolve(`flags.${code}.${field}`, field, unitOf(b, field), unitOf(m, field), unitOf(t, field), (value) => {
        writeUnit(merged.flags[code], field, value);
      });
    }
  }

  // `theirs` (a copy) lets applyChoices take a whole unit: a comment with its snippet record, an ID with its snapshot.
  return { merged, conflicts, fromTheirs, theirs: structuredClone(theirs) };
}

/**
 * The merged content with each conflict resolved by `choices[path]`
 * ('mine' or 'theirs'); a conflicting path holds mine's value in `merged`.
 * @spec UI-SCORE-MERGE-007, UI-SCORE-MERGE-019
 * @param {ReturnType<typeof threeWayMerge>} result
 * @param {Record<string, 'mine' | 'theirs'>} choices
 * @returns {object}
 */
export function applyChoices(result, choices) {
  const content = structuredClone(result.merged);
  for (const { path } of result.conflicts) {
    if (choices?.[path] !== 'theirs') continue;
    const [group, code, field] = path.split('.');
    if (!code) {
      takeHeader(content, result.theirs, group);
      continue;
    }
    content[group][code] = content[group][code] ?? {};
    writeUnit(content[group][code], field, unitOf(result.theirs[group]?.[code], field));
  }
  return content;
}
