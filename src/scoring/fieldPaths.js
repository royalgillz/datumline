// Server field paths to the scoring form's field element IDs (scoring-form
// design, Validation and Errors). Every content input the form renders
// carries exactly the ID `fieldIdForPath` gives its path; the issue list,
// the review step and the tests find the field by it. Pure: no React, no I/O.

const SUFFIXES = Object.freeze({
  rating: 'rating',
  comment: 'comment',
  evidenceTimestamp: 'evidence',
  naJustification: 'na-justification',
});

const CALL_FIELDS = Object.freeze({
  programCode: 'call-program',
  'content.careNavigatorId': 'call-care-navigator',
  'content.mrn': 'call-mrn',
  'content.encounterTypeId': 'call-encounter-type',
  'content.encounterLocal': 'call-encounter',
  'content.sourceReference': 'call-source-reference',
  'content.overallComment': 'overall-comment',
  // The rubric-set rule ("Rate at least one rubric") points at the rubric list.
  'content.results': 'rubric-list',
});

const ROW_PATH = /^content\.(results|flags)\.([^.]+)\.([^.]+)$/;

/**
 * The element ID of the field that shows `path`'s error, or null for a path
 * with no field (the issue list shows it as a general error).
 * @param {string} path e.g. `content.results.L3.comment`
 * @returns {string|null}
 * @spec UI-SCORE-VALID-004
 */
export function fieldIdForPath(path) {
  if (typeof path !== 'string') return null;
  if (Object.hasOwn(CALL_FIELDS, path)) return CALL_FIELDS[path];
  const match = ROW_PATH.exec(path);
  if (!match) return null;
  const [, section, code, field] = match;
  if (!Object.hasOwn(SUFFIXES, field) || (section === 'flags' && (field === 'rating' || field === 'naJustification'))) return null;
  return `${section === 'results' ? 'rubric' : 'flag'}-${code}-${SUFFIXES[field]}`;
}
