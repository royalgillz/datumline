// Source rules for formatting, labels and brand (UI-DS). Scans the Groundline
// client files under src/ and web/ (never the V1.103 files) and lists every
// offending line, so a failure names the file and line to fix.
import { describe, expect, it } from 'vitest';
import {
  findMatches,
  groundlineSourceFiles,
  readRepoFile,
  stripComments,
} from '../helpers/formatting.js';

const FORMAT_FILE = 'src/ui/format.js';
const LABELS_FILE = 'src/ui/labels.js';
const DEV_FIXTURES = ['src/shell/dev/fixtures.js', 'src/ui/dev/galleryFixtures.js'];
// DATA's shared date helpers: formatterFor keeps the one cached
// Intl.DateTimeFormat per zone and options that time-zone arithmetic and
// display formatting share (data-platform design, Shared Domain Module, Date
// helpers; DATA-DOMAIN-013). It formats nothing for display.
const DOMAIN_DATES_FILE = 'src/domain/dates.js';
// The shared domain home of formatBusinessDuration, which src/ui/format.js
// re-exports (design-system design, Formatting; Decisions row "Home of
// formatBusinessDuration").
const DOMAIN_FORMAT_FILE = 'src/domain/format.js';
// MDATA's single definition of the organization defaults
// (master-data design, Organization settings, Defaults; MDATA-ORG-018).
const MDATA_DEFAULTS_FILE = 'src/domain/schemas/master-data.js';
const EM_DASH = String.fromCharCode(0x2014);

// A score formatted as a percentage, or a business duration built as
// "3h 20m" / "2d" / "... business" text, outside the formatter.
const SCORE_FORMAT = /toFixed\(\s*\d\s*\)\s*\}?\s*%|style:\s*['"]percent['"]/;
const DURATION_FORMAT = /\$\{[^}]+\}\s*[dhm]\b(?:\s*\$\{[^}]+\}\s*[hm]\b)?|['"`]\s*(?:d|h|m)\s+business['"`]/;
// A label word built outside labels.js: "Unknown (" text, or a map from
// snake_case domain keys to display words.
const UNKNOWN_TEXT = /['"`]Unknown \(/;
const DOMAIN_WORD_MAP = /\b[a-z]+(?:_[a-z]+)+\s*:\s*(?:\{[^}]*\bword\s*:\s*)?['"`][A-Z][a-z]/;

function sourceFiles() {
  const files = groundlineSourceFiles();
  // The scan is only meaningful once the formatter and label maps exist.
  expect(files).toContain(FORMAT_FILE);
  expect(files).toContain(LABELS_FILE);
  return files;
}

function codeFiles() {
  return sourceFiles().filter((f) => /\.(js|jsx)$/.test(f));
}

describe('format rules', () => {
  // @spec UI-DS-FMT-001
  it('formats dates and times only in src/ui/format.js', () => {
    const files = codeFiles().filter((f) => f !== FORMAT_FILE && f !== DOMAIN_DATES_FILE);
    const pattern = /toLocale(Date|Time)?String\s*\(|Intl\s*\.\s*(DateTimeFormat|RelativeTimeFormat)\b/;
    expect(findMatches(files, pattern, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-FMT-001
  it('masks or unmasks no MRN outside src/ui/format.js', () => {
    const files = codeFiles().filter((f) => f !== FORMAT_FILE && !/^src\/(ui|shell)\/dev\//.test(f));
    const pattern = /MRN ending|MRN hidden/;
    expect(findMatches(files, pattern, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-FMT-001
  it('detects a score or duration formatted by hand, and passes ratios and formatter calls', () => {
    expect('`${score.toFixed(1)}%`').toMatch(SCORE_FORMAT);
    expect("new Intl.NumberFormat('en-US', { style: 'percent' })").toMatch(SCORE_FORMAT);
    expect('`${h}h ${m}m`').toMatch(DURATION_FORMAT);
    expect('`${days}d`').toMatch(DURATION_FORMAT);
    expect("label + ' h business'").toMatch(DURATION_FORMAT);
    expect('`${ratio.toFixed(2)}:1`').not.toMatch(SCORE_FORMAT);
    expect('`${value} px`').not.toMatch(DURATION_FORMAT);
    expect('`${count} days`').not.toMatch(DURATION_FORMAT);
    expect('formatScore(value); formatBusinessDuration(minutes, { suffix: true })').not.toMatch(SCORE_FORMAT);
  });

  // @spec UI-DS-FMT-001
  it('formats scores and durations only in src/ui/format.js', () => {
    const files = codeFiles().filter((f) => f !== FORMAT_FILE);
    expect(files.length).toBeGreaterThan(20);
    expect(findMatches(files, SCORE_FORMAT, { transform: stripComments })).toEqual([]);
    const durationFiles = files.filter((f) => f !== DOMAIN_FORMAT_FILE);
    expect(findMatches(durationFiles, DURATION_FORMAT, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-FMT-002
  it('keeps src/ui/format.js pure: no React, storage or DOM dependency', () => {
    sourceFiles();
    const source = stripComments(readRepoFile(FORMAT_FILE));
    const imports = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map(
      (m) => m[1] ?? m[2],
    );
    for (const specifier of imports) {
      expect(specifier).not.toMatch(/^react(-dom)?(\/|$)/);
      expect(specifier).not.toMatch(/storage|\.jsx$/);
    }
    expect(source).not.toMatch(/\b(localStorage|sessionStorage|indexedDB|document|window)\b/);
    expect(source).not.toMatch(/\b(useState|useEffect|useMemo|createElement)\b/);
  });
});

describe('label rules', () => {
  // @spec UI-DS-LABEL-011
  it('never turns a key into text by replacing underscores', () => {
    const pattern =
      /replaceAll\(\s*['"`]_['"`]|\.replace\(\s*\/_\/g|\.replace\(\s*['"`]_['"`]|split\(\s*['"`]_['"`]\s*\)\s*\.\s*join\(/;
    expect(findMatches(codeFiles(), pattern, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-LABEL-012
  it('reads label maps only through label(), never by indexing a map', () => {
    const files = codeFiles().filter((f) => f !== LABELS_FILE);
    const pattern = /\b[A-Z][A-Z_]*_LABELS\s*(\?\.)?\s*\[|\b[A-Z][A-Z_]*_LABELS\s*\??\.\s*[a-z]/;
    expect(findMatches(files, pattern, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-LABEL-012
  it('detects label words built outside labels.js, and passes label() calls and style maps', () => {
    expect('`Unknown (${kind})`').toMatch(UNKNOWN_TEXT);
    expect("'Unknown (' + key + ')'").toMatch(UNKNOWN_TEXT);
    expect("critical_failure: { word: 'Critical Failure', hue: 'border-status-danger-fg' }").toMatch(DOMAIN_WORD_MAP);
    expect("red_flag: 'Red Flag'").toMatch(DOMAIN_WORD_MAP);
    expect('label(FLAG_KIND_LABELS, kind)').not.toMatch(UNKNOWN_TEXT);
    expect("critical_failure: { hue: 'border-status-danger-fg', ink: 'text-status-danger-fg' }").not.toMatch(DOMAIN_WORD_MAP);
    expect('meets_standard: { Icon: Circle }').not.toMatch(DOMAIN_WORD_MAP);
  });

  // @spec UI-DS-LABEL-012
  it('builds no label word outside labels.js: no "Unknown (" text and no map from domain keys to words', () => {
    const files = codeFiles().filter((f) => f !== LABELS_FILE && !/^src\/(ui|shell)\/dev\//.test(f));
    expect(files.length).toBeGreaterThan(20);
    expect(findMatches(files, UNKNOWN_TEXT, { transform: stripComments })).toEqual([]);
    expect(findMatches(files, DOMAIN_WORD_MAP, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-LABEL-022
  it('never uses the em dash in Groundline client files', () => {
    const files = sourceFiles();
    const literal = new RegExp(EM_DASH);
    const escaped = /\\u2014|\\u\{2014\}|&mdash;|&#8212;|&#x2014;/i;
    expect(findMatches(files, literal)).toEqual([]);
    expect(findMatches(files, escaped)).toEqual([]);
  });
});

describe('brand rules', () => {
  // The server-side defaults module is exempt from the name scan because no
  // client module may import it (design-system design, Decisions row "Client
  // import of the master-data schemas module").
  // @spec UI-DS-BRAND-006, MDATA-ORG-018
  it('holds no hard-coded organization name or endorsement line outside the dev fixtures', () => {
    const files = sourceFiles().filter((f) => !DEV_FIXTURES.includes(f) && f !== MDATA_DEFAULTS_FILE);
    const pattern = /one\s*-?\s*health|call\s+quality/i;
    expect(findMatches(files, pattern, { transform: stripComments })).toEqual([]);
    const clientFiles = codeFiles().filter((f) => !f.startsWith('src/domain/') && !/^src\/(ui|shell)\/dev\//.test(f));
    expect(findMatches(clientFiles, /schemas\/master-data(\.js)?['"]/, { transform: stripComments })).toEqual([]);
  });

  // @spec UI-DS-BRAND-001
  it('never reads the product name from settings', () => {
    const pattern = /(settings|branding|organization)\s*\??\.\s*(\w+\s*\??\.\s*)*product(Name)?\b/i;
    expect(findMatches(codeFiles(), pattern, { transform: stripComments })).toEqual([]);
  });
});
