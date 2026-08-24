// The Phase-1 port ledger (data-platform design, Shared Domain Module: "The
// 98 Phase-1 tests (docs/reference/phase1-libs/tests/) are ported to the
// shared module as characterization tests (P-35)").
//
// This file parses every it() title of the three Phase-1 test files and
// requires the inline LEDGER below to give each one exactly one disposition:
//   - ported:    kept with its expected values, adapted to the module's
//                contract (explicit `now`, caller-supplied IDs,
//                lower_snake_case keys); the Phase-1 title, or the adapted
//                title the entry names (`as`), appears in an it() title of
//                the target file;
//   - changed:   ported, with the expected value an owning design deliberately
//                changes; the Phase-1 title, or the entry's `as` title,
//                appears in an it() title of the target file and the test
//                names that design;
//   - rewritten: the owning design replaces the function's contract; the
//                target file holds the rewritten test, cites the Phase-1 title
//                (in its title or a comment) and names that design;
//   - retired:   the owning design leaves no counterpart; the entry names the
//                design and the reason;
//
// No title is left for later work. Ported, changed and rewritten tests are sub-slice 2c's
// (RECUR's requiredActionFor and identity key tests: sub-slice 2f's, in
// tests/domain/recurrence-phase1-port.test.js; the SLA attempt lifecycle: sub-slice 2d's, in
// tests/domain/sla-phase1-ports.test.js, whose dispositions and reasons this ledger repeats) and live in
// tests/domain/<module>.test.js, beside the module they test, each citing
// DATA-DOMAIN-011 beside its own spec. A Phase-1 title is matched without
// regard to case, runs of whitespace or the dash style (the em dash of one
// Phase-1 title compares equal to a hyphen).
//
// Test data only: no record holds PHI.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { HAS_DOCS } from '../helpers/local-docs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PHASE1_DIR = path.join(ROOT, 'docs', 'reference', 'phase1-libs', 'tests');
const PHASE1_FILES = Object.freeze(['businessHours.test.js', 'scoring.test.js', 'slaEngine.test.js']);
const EM_DASH = String.fromCharCode(0x2014);

/** Target files of the ported tests, relative to the repository root. */
const TARGET = Object.freeze({
  businessHours: 'tests/domain/business-hours.test.js',
  scoring: 'tests/domain/scoring.test.js',
  classification: 'tests/domain/classification.test.js',
  sla: 'tests/domain/sla-allowances.test.js',
  severity: 'tests/domain/effective-severity.test.js',
  recurrence: 'tests/domain/recurrence-phase1-port.test.js',
  slaPorts: 'tests/domain/sla-phase1-ports.test.js',
});

/** Owning designs a ledger entry may name, as docs/intent/<design>/<leaf>-design.md. */
const DESIGNS = Object.freeze({
  'data-platform': /data-platform|\bDATA\b/,
  sla: /\bSLA\b|sla-design|docs\/intent\/sla/,
  'evaluation-workflow': /evaluation-workflow|\bEVAL\b/,
  'master-data': /master-data|\bMDATA\b/,
  recurrence: /\brecurrence\b|\bRECUR\b/,
  'identity-access': /identity-access|\bIAM\b/,
  'workspace-ui/design-system': /design-system|\bUI-DS\b/,
});

const DISPOSITIONS = Object.freeze(['ported', 'changed', 'rewritten', 'retired']);

// ---------------------------------------------------------------------------
// The ledger. One entry per Phase-1 test, keyed by its file and exact title.

// `as`: the it() title in the target file when the port adapted the Phase-1
// wording to the module's keys (bands, minScore, selected flags) or to the
// changed result; absent when the Phase-1 title is kept.
const ported = (target, as) => ({ disposition: 'ported', target, as });
const changed = (target, design, reason, as) => ({ disposition: 'changed', target, design, reason, as });
const rewritten = (target, design, reason, as) => ({ disposition: 'rewritten', target, design, reason, as });
const retired = (design, reason) => ({ disposition: 'retired', design, reason });

const FORMAT_RETIRED = retired(
  'workspace-ui/design-system',
  'formatBusinessDuration moves to src/ui/format.js as formatBusinessDuration(minutes, { businessDayMinutes, suffix }) (UI-DS-FMT-015, 016, 027); presentation is not part of the domain module.',
);
const SCOPE_RETIRED = retired(
  'identity-access',
  'Client-side scopeEvaluationsToUser by program name is replaced by the server-side canSee and scopeFilter of sub-slice 2b.',
);
const SEVERITY_LABEL_RETIRED = retired(
  'data-platform',
  'Stored and API values are lower_snake_case keys; display labels live in the UI label maps (Naming), so no label normalizer exists.',
);
const REQUIRED_ACTION_2F = changed(
  TARGET.recurrence,
  'recurrence',
  "RECUR's requiredActionFor(count, severity, policyRevision) takes the default policy revision and severity keys and returns tier keys; routing is read from the shared tier table (RECUR-CORE-025).",
);
const IDENTITY_2F = changed(
  TARGET.recurrence,
  'recurrence',
  "RECUR's ID-only identity key <programCode>|<careNavigatorId>|<flagCode> from identityKeyFor (RECUR-CORE-024, RECUR-CORE-025).",
);

const LEDGER = Object.freeze({
  'businessHours.test.js': {
    'treats Monday through Friday as working days': ported(TARGET.businessHours),
    'excludes Saturday and Sunday': ported(TARGET.businessHours),
    [`has no holiday calendar ${EM_DASH} a public holiday is a normal working day`]: rewritten(
      TARGET.businessHours,
      'sla',
      'Calendars carry a holiday list (SLA-HOURS-003); the test is rewritten as: a listed holiday is not a business day, and the same date absent from the list is one.',
    ),
    'returns the instant unchanged when already inside the window': ported(TARGET.businessHours),
    'advances a before-hours instant to the same-day open': ported(TARGET.businessHours),
    'rolls an after-hours instant to the next working day open': ported(TARGET.businessHours),
    'skips the weekend from a Friday evening': ported(TARGET.businessHours),
    'treats the closing instant as outside the window': ported(TARGET.businessHours),
    'adds within a single day': ported(TARGET.businessHours),
    'spills across the close into the following morning': ported(TARGET.businessHours),
    'consumes a full 9-hour business day exactly': ported(TARGET.businessHours),
    'skips the weekend': ported(TARGET.businessHours),
    'normalises a start outside business hours before adding': ported(TARGET.businessHours),
    'returns the next opening when adding zero hours': ported(TARGET.businessHours),
    'treats negative allowances as zero': ported(TARGET.businessHours),
    'holds the 09:00-18:00 local window across a DST transition': ported(TARGET.businessHours),
    'applies the same rules in a non-US timezone': ported(TARGET.businessHours),
    'measures a simple intra-day span': ported(TARGET.businessHours),
    'counts only in-window time across an overnight span': ported(TARGET.businessHours),
    'excludes weekend time entirely': ported(TARGET.businessHours),
    'returns zero for a span wholly outside business hours': ported(TARGET.businessHours),
    'returns a negative value when the range is reversed': ported(TARGET.businessHours),
    'returns zero for identical instants': ported(TARGET.businessHours),
    'returns null when either bound is unparseable': ported(TARGET.businessHours),
    'is the inverse of addBusinessHours': ported(TARGET.businessHours),
    'formats hours and minutes': FORMAT_RETIRED,
    'omits the hour component under one hour': FORMAT_RETIRED,
    'formats zero as 0m': FORMAT_RETIRED,
    'uses absolute value for negative durations': FORMAT_RETIRED,
    'returns an em dash for null, undefined and non-numeric input': FORMAT_RETIRED,
  },
  'scoring.test.js': {
    'returns zero when nothing is rated': changed(
      TARGET.scoring,
      'evaluation-workflow',
      'computeWeightedScore returns a null score when no rubric is rated 1 to 5 (EVAL-FORM-014).',
      'returns a null score when nothing is rated',
    ),
    'scores a fully-rated set of 5s as 100': ported(TARGET.scoring, 'scores a fully rated set of 5s as 100'),
    'applies rubric weights rather than a flat average': ported(TARGET.scoring),
    'excludes N/A rubrics from the denominator': ported(TARGET.scoring),
    'does not count unrated rubrics as scored': ported(TARGET.scoring),
    'returns zero when every rated rubric is N/A': changed(
      TARGET.scoring,
      'evaluation-workflow',
      'computeWeightedScore returns a null score when every rated rubric is "na" (EVAL-FORM-014).',
      'returns a null score when every rated rubric is N/A',
    ),
    'rounds to one decimal place': ported(TARGET.scoring),
    'treats a missing weight as zero': changed(
      TARGET.scoring,
      'evaluation-workflow',
      'With no weight applying the score is null, never 0 (evaluation-workflow design, live score preview).',
    ),
    'classifies against the default cutoffs': ported(TARGET.classification, 'classifies against the default bands'),
    'treats each cutoff as inclusive': ported(TARGET.classification, 'treats each minScore as inclusive'),
    'classifies just below a cutoff into the tier beneath': ported(
      TARGET.classification,
      'classifies just below a minScore into the band beneath',
    ),
    'falls back to the default set for empty or invalid thresholds': changed(
      TARGET.classification,
      'master-data',
      'classifyScore throws an Error for missing, empty or invalid bands and never falls back to default bands (MDATA-BAND-009).',
      'throws for missing or empty bands instead of falling back to the default set',
    ),
    'honours program-specific cutoffs': ported(TARGET.classification, 'honours program-specific bands'),
    'sorts unordered thresholds before classifying': changed(
      TARGET.classification,
      'master-data',
      'classifyScore throws an Error for bands out of the stored order and never reorders them (MDATA-BAND-009).',
      'throws for bands in any order other than meets_standard, medium, high, critical',
    ),
    'coerces non-numeric scores to zero': changed(
      TARGET.classification,
      'master-data',
      'For valid bands a null, missing or non-numeric score returns a null classification, never critical (MDATA-BAND-010).',
      'returns null for a non-numeric score instead of coercing it to zero',
    ),
    'is true only for high and critical': rewritten(
      TARGET.classification,
      'master-data',
      'isHighOrCritical(key) in classification.js takes a band or severity key, not a classification object (MDATA-BAND-011).',
      'is true only for the high and critical band keys',
    ),
    'returns no action for a first occurrence': REQUIRED_ACTION_2F,
    'maps occurrence counts to the correct tier': REQUIRED_ACTION_2F,
    'overrides every tier for a repeated Critical-severity flag': REQUIRED_ACTION_2F,
    'does not trigger the Critical override on a first occurrence': REQUIRED_ACTION_2F,
    'marks routing as required for every tier above targeted coaching': REQUIRED_ACTION_2F,
    'keys on program, care navigator id and flag code': IDENTITY_2F,
    'falls back to a normalised name when no id exists': rewritten(
      TARGET.recurrence,
      'recurrence',
      'The recurrence identity key is ID-only: a missing Care Navigator ID gives a null key and an unplaceable missing_care_navigator entry (RECUR-CORE-025).',
    ),
    'separates the same care navigator across different programs': IDENTITY_2F,
    'separates different flags for the same care navigator': IDENTITY_2F,
    'returns everything for an Administrator': SCOPE_RETIRED,
    'restricts a program-scoped role to its assigned programs': SCOPE_RETIRED,
    'returns nothing for a user with no assigned programs': SCOPE_RETIRED,
    'returns nothing when there is no user': SCOPE_RETIRED,
    'includes every assigned program for a multi-program user': SCOPE_RETIRED,
  },
  'slaEngine.test.js': {
    'returns severity-specific allowances for QA Lead Review': ported(TARGET.sla),
    'falls back to 18 hours for an unrecognised severity': changed(
      TARGET.sla,
      'sla',
      'allowanceFor throws SlaError INTEGRITY_VIOLATION for a qa_lead_review severity outside the four keys and returns no fallback allowance (SLA-ALLOW-022).',
      'throws SlaError INTEGRITY_VIOLATION for an unrecognised QA Lead Review severity instead of falling back',
    ),
    'returns flat allowances for non-review stages': ported(TARGET.sla),
    'normalises known labels case-insensitively': SEVERITY_LABEL_RETIRED,
    'returns null for unknown or empty input': SEVERITY_LABEL_RETIRED,
    'defaults to Meets Standard with no classification or flags': changed(
      TARGET.severity,
      'sla',
      'A content version without a score classification makes computeEffectiveSeverity throw SlaError with code INTEGRITY_VIOLATION (SLA-ALLOW-021).',
      'throws SlaError INTEGRITY_VIOLATION for a version with no classification',
    ),
    'uses the score classification when no flags are present': ported(
      TARGET.severity,
      'uses the score classification when no flags are selected',
    ),
    'escalates to the worst flag severity': ported(TARGET.severity),
    'never downgrades below the score classification': ported(TARGET.severity),
    'forces Critical when any Critical Failure flag is present': ported(
      TARGET.severity,
      'forces critical when any Critical Failure flag is selected',
    ),
    'computes a deadline from the allowance and snapshots the config': changed(
      TARGET.slaPorts,
      'sla',
      'openAttempt takes the allowance from the program SLA configuration (a high severity review is 9 hours) and freezes calendarSnapshot with keyed working days; the stored outcome is null while open (SLA-ATTEMPT-005, 007, 012).',
    ),
    'marks the attempt Unknown when the start is unusable': changed(
      TARGET.slaPorts,
      'sla',
      'An unusable start never produces a stored attempt: openAttempt throws instead of returning an Unknown attempt (SLA-ATTEMPT-018).',
    ),
    'increments the attempt number per stage independently': changed(
      TARGET.slaPorts,
      'sla',
      'At most one attempt is open (INV-1), so the first review closes before the second opens; the numbering rule is kept (SLA-ATTEMPT-003).',
    ),
    'opens an ownership record for the assigned owner': changed(
      TARGET.slaPorts,
      'sla',
      'The ownership entry has ownerKind, ownerUserId, ownerRole and ownerNameSnapshot; a QA Lead review opens to the qa_lead pool (SLA-OWNER-001, 003, 009).',
    ),
    'is Pending before the deadline while still open': ported(TARGET.slaPorts),
    'is Noncompliant once the deadline passes while still open': ported(TARGET.slaPorts),
    'is Compliant when completed on or before the deadline': changed(
      TARGET.slaPorts,
      'sla',
      'The outcome is stored by closeOpenAttempt at close and slaAttemptOutcome returns the stored outcome (SLA-OUTCOME-004, 011).',
    ),
    'treats completion exactly on the deadline as Compliant': changed(
      TARGET.slaPorts,
      'sla',
      'Completion at deadlineIso is compliant when closeOpenAttempt stores it (SLA-OUTCOME-004).',
    ),
    'is Noncompliant when completed after the deadline': changed(
      TARGET.slaPorts,
      'sla',
      'A late completion needs breach documentation to close and stores noncompliant (SLA-OUTCOME-006, SLA-BREACH-001).',
    ),
    'is Unknown when the deadline or start is missing': retired(
      'sla',
      'The outcome set has no unknown and no attempt with uncomputable timing is ever stored (SLA-ATTEMPT-018; SLA design, Decisions: Unknown timing).',
    ),
    'keeps a recorded breach permanent even if completed early on paper': changed(
      TARGET.slaPorts,
      'sla',
      'A closed attempt returns its stored outcome, so a stored noncompliant outcome stays noncompliant whatever its closedAtIso (SLA-OUTCOME-011, INV-6).',
    ),
    'stamps breachedAtIso the first time an attempt goes overdue': retired(
      'sla',
      'refreshSlaAttempt has no counterpart: no job writes an evaluation, the breach instant is the frozen deadlineIso stored at close (SLA-OUTCOME-010, SLA-ATTEMPT-013), and sla.scan records the breach as an evaluation.sla_breached audit event (SLA design, SLA scan job).',
    ),
    'does not overwrite an existing breach timestamp': retired(
      'sla',
      'refreshSlaAttempt has no counterpart: no job writes an evaluation, the breach instant is the frozen deadlineIso stored at close (SLA-OUTCOME-010, SLA-ATTEMPT-013), and sla.scan records the breach as an evaluation.sla_breached audit event (SLA design, SLA scan job).',
    ),
    'leaves an on-track attempt untouched': retired(
      'sla',
      'refreshSlaAttempt has no counterpart: no job writes an evaluation, the breach instant is the frozen deadlineIso stored at close (SLA-OUTCOME-010, SLA-ATTEMPT-013), and sla.scan records the breach as an evaluation.sla_breached audit event (SLA design, SLA scan job).',
    ),
    'completes an on-time attempt without requiring breach details': changed(
      TARGET.slaPorts,
      'sla',
      'closeOpenAttempt with the closure reason key closed_not_escalated; breach null and breachDocumentationStatus not_required (SLA-ATTEMPT-019).',
    ),
    'rejects a late completion with no breach category': changed(
      TARGET.slaPorts,
      'sla',
      'Throws SlaError BREACH_DOCUMENTATION_REQUIRED with fields["breach.breachCategoryId"] instead of an Error message (SLA-BREACH-024).',
    ),
    'rejects a late completion with a too-short explanation': changed(
      TARGET.slaPorts,
      'sla',
      'Throws SlaError BREACH_DOCUMENTATION_REQUIRED with fields["breach.explanation"] "Explain the delay in at least 10 characters." (SLA-BREACH-015).',
    ),
    'requires an additional reason when the category is Other': changed(
      TARGET.slaPorts,
      'sla',
      'The Other category is the one with kind other; the reason is breach.otherReason, stored on attempt.breach.otherReason (SLA-BREACH-006).',
    ),
    'accepts a late completion with full breach details and snapshots the label': changed(
      TARGET.slaPorts,
      'sla',
      'The label snapshot comes from the active category list (breach.categoryLabelSnapshot) and breachedAtIso is the deadline (SLA-BREACH-009, SLA-ATTEMPT-013).',
    ),
    'exempts migration-baselined attempts from breach capture': retired(
      'data-platform',
      'The pilot starts from a fresh synthetic seed and converts no SLA data, so no attempt is migration-baselined (Starting Data: Archive and Seed).',
    ),
    'returns null when there are no attempts': changed(
      TARGET.slaPorts,
      'sla',
      'activeSlaAttempt becomes openAttemptOf (SLA-ATTEMPT-021).',
    ),
    'returns null when every attempt is complete': changed(
      TARGET.slaPorts,
      'sla',
      'activeSlaAttempt becomes openAttemptOf; a closed attempt has closedAtIso set (SLA-ATTEMPT-021).',
    ),
    'returns the most recent open attempt': changed(
      TARGET.slaPorts,
      'sla',
      'openAttemptOf returns the one attempt whose closedAtIso is null; there is at most one (SLA-ATTEMPT-021, INV-1).',
    ),
    'measures elapsed business hours against now while open': ported(TARGET.slaPorts),
    'measures elapsed business hours to completion once closed': ported(TARGET.slaPorts),
    'returns null overdue hours when within the deadline': retired(
      'sla',
      'attemptOverdueBusinessHours has no counterpart: countdowns read businessHoursBetween(now, deadlineIso, calendarSnapshot) (SLA design, Live state).',
    ),
    'measures overdue business hours past the deadline': retired(
      'sla',
      'attemptOverdueBusinessHours has no counterpart: countdowns read businessHoursBetween(now, deadlineIso, calendarSnapshot) (SLA design, Live state).',
    ),
    'returns null when the attempt has no start or deadline': retired(
      'sla',
      'The outcome set has no unknown and no attempt with uncomputable timing is ever stored (SLA-ATTEMPT-018; SLA design, Decisions: Unknown timing).',
    ),
  },
});

// ---------------------------------------------------------------------------
// Helpers

/** it() and test() titles of a test file, in source order (literal titles only). */
function titlesOf(source) {
  const titles = [];
  const re = /\b(?:it|test)(?:\.(?:each\([^)]*\)|skip|only|todo|concurrent|fails))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of source.matchAll(re)) titles.push(m[2].replace(/\\(['"`\\])/g, '$1'));
  return titles;
}

function normalizeTitle(text) {
  return text
    .split(EM_DASH)
    .join('-')
    .replace(/\\u2014/gi, '-')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function readRepoFile(rel) {
  const full = path.join(ROOT, rel);
  return existsSync(full) ? readFileSync(full, 'utf8') : null;
}

function phase1Titles() {
  return PHASE1_FILES.flatMap((file) => titlesOf(readFileSync(path.join(PHASE1_DIR, file), 'utf8')).map((title) => ({ file, title })));
}

function ledgerEntries() {
  return Object.entries(LEDGER).flatMap(([file, entries]) => Object.entries(entries).map(([title, entry]) => ({ file, title, ...entry })));
}

/** The text of a target file around the first occurrence of a Phase-1 title. */
function neighbourhood(content, title) {
  const lower = content.toLowerCase();
  const candidates = [title, title.split(EM_DASH).join('-'), title.split(EM_DASH).join('\\u2014')].map((t) => t.toLowerCase());
  const index = candidates.map((t) => lower.indexOf(t)).find((i) => i >= 0);
  if (index === undefined) return null;
  return content.slice(Math.max(0, index - 600), index + 3000);
}

// ---------------------------------------------------------------------------

describe.skipIf(!HAS_DOCS)('the Phase-1 test inventory (DATA-DOMAIN-011)', () => {
  // @spec DATA-DOMAIN-011
  it('parses 98 it() titles: 30 in businessHours, 30 in scoring and 38 in slaEngine', () => {
    const counts = Object.fromEntries(PHASE1_FILES.map((file) => [file, phase1Titles().filter((t) => t.file === file).length]));
    expect(counts).toEqual({ 'businessHours.test.js': 30, 'scoring.test.js': 30, 'slaEngine.test.js': 38 });
    expect(phase1Titles()).toHaveLength(98);
  });

  // @spec DATA-DOMAIN-011
  it('holds no duplicate title within a Phase-1 file, so a title identifies its test', () => {
    const keys = phase1Titles().map((t) => `${t.file}::${t.title}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('the ledger (DATA-DOMAIN-011)', () => {
  // @spec DATA-DOMAIN-011
  it.skipIf(!HAS_DOCS)('gives every one of the 98 Phase-1 titles a disposition and lists no title that does not exist', () => {
    const parsed = phase1Titles().map((t) => `${t.file}::${t.title}`).sort();
    const ledgered = ledgerEntries().map((e) => `${e.file}::${e.title}`).sort();
    expect(ledgered).toEqual(parsed);
  });

  // @spec DATA-DOMAIN-011
  it('uses only the four dispositions, each with the fields it requires, and leaves no title for later', () => {
    const problems = [];
    for (const e of ledgerEntries()) {
      const where = `${e.file}::${e.title}`;
      if (!DISPOSITIONS.includes(e.disposition)) problems.push(`${where}: unknown disposition ${e.disposition}`);
      if (['ported', 'changed', 'rewritten'].includes(e.disposition) && !Object.values(TARGET).includes(e.target)) {
        problems.push(`${where}: target ${e.target} is not a listed target file`);
      }
      if (e.disposition !== 'ported' && !Object.hasOwn(DESIGNS, e.design ?? '')) problems.push(`${where}: unknown design ${e.design}`);
      if (e.disposition !== 'ported' && !(typeof e.reason === 'string' && e.reason.trim().length >= 20)) {
        problems.push(`${where}: missing reason`);
      }
    }
    expect(problems).toEqual([]);
    expect(ledgerEntries().filter((e) => e.disposition === 'later').map((e) => e.title)).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it.skipIf(!HAS_DOCS)('names only designs that exist under docs/intent', () => {
    const named = [...new Set(ledgerEntries().map((e) => e.design).filter(Boolean))].sort();
    const missing = named.filter((design) => !existsSync(path.join(ROOT, 'docs', 'intent', design, `${path.basename(design)}-design.md`)));
    expect(missing).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it('carries no em dash of its own in any reason', () => {
    expect(ledgerEntries().filter((e) => (e.reason ?? '').includes(EM_DASH)).map((e) => e.title)).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it('gives the business-hour, scoring, classification and SLA allowance titles and the SLA attempt lifecycle titles their final dispositions', () => {
    const byDisposition = (d) => ledgerEntries().filter((e) => e.disposition === d).length;
    expect({
      ported: byDisposition('ported'),
      changed: byDisposition('changed'),
      rewritten: byDisposition('rewritten'),
      retired: byDisposition('retired'),
      later: byDisposition('later'),
    }).toEqual({ ported: 43, changed: 32, rewritten: 3, retired: 20, later: 0 });
    expect([...new Set(ledgerEntries().filter((e) => e.target).map((e) => e.target))].sort()).toEqual(Object.values(TARGET).sort());
  });
});

describe('sub-slice 2c ported tests are in their target files (DATA-DOMAIN-011)', () => {
  const owned = ledgerEntries().filter((e) => ['ported', 'changed', 'rewritten'].includes(e.disposition));
  const targets = [...new Set(owned.map((e) => e.target))].sort();

  // @spec DATA-DOMAIN-011
  it.each(targets)('%s exists and cites DATA-DOMAIN-011 in a @spec line', (target) => {
    const content = readRepoFile(target);
    expect(content, `${target} exists`).not.toBeNull();
    expect(/@spec\b[^\n]*\bDATA-DOMAIN-011\b/.test(content)).toBe(true);
  });

  // @spec DATA-DOMAIN-011
  it('every ported or changed title, or its adapted title, appears in an it() title of its target file', () => {
    const missing = [];
    for (const e of owned.filter((x) => x.disposition !== 'rewritten')) {
      const content = readRepoFile(e.target) ?? '';
      const titles = titlesOf(content).map(normalizeTitle);
      const wanted = normalizeTitle(e.as ?? e.title);
      if (!titles.some((t) => t.includes(wanted))) missing.push(`${e.target}: ${e.as ?? e.title}`);
    }
    expect(missing).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it('names an adapted title only when it differs from the Phase-1 title', () => {
    const redundant = owned.filter((e) => e.as !== undefined && normalizeTitle(e.as) === normalizeTitle(e.title));
    expect(redundant.map((e) => e.title)).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it('every rewritten test cites its Phase-1 title in its target file', () => {
    const missing = [];
    for (const e of owned.filter((x) => x.disposition === 'rewritten')) {
      const content = normalizeTitle(readRepoFile(e.target) ?? '');
      if (!content.includes(normalizeTitle(e.title))) missing.push(`${e.target}: ${e.title}`);
      const titles = titlesOf(readRepoFile(e.target) ?? '').map(normalizeTitle);
      if (e.as !== undefined && !titles.some((t) => t.includes(normalizeTitle(e.as)))) missing.push(`${e.target}: ${e.as}`);
    }
    expect(missing).toEqual([]);
  });

  // @spec DATA-DOMAIN-011
  it('every changed or rewritten test names its owning design within the test', () => {
    const unnamed = [];
    for (const e of owned.filter((x) => x.disposition !== 'ported')) {
      const near = neighbourhood(readRepoFile(e.target) ?? '', e.as ?? e.title);
      if (!near || !DESIGNS[e.design].test(near)) unnamed.push(`${e.target}: ${e.title} (${e.design})`);
    }
    expect(unnamed).toEqual([]);
  });
});
