#!/usr/bin/env node
// Groundline LID coherence check.
//
// Adapted from the LID arrow-maintenance reference implementation
// (references/coherence-check.mjs and references/audit-checklist.md).
// Groundline keeps no docs/arrows overlay, so the arrow reference, staleness
// and orphan-artifact checks are dropped. What remains is deterministic:
//
//   1. Spec definitions: every "- [<marker>] **<ID>**: <text>" line in
//      docs/intent/**/*-specs.md (marker x, space or D).
//   2. Annotation integrity: spec-ID annotations in src/, web/, server/,
//      scripts/, tests/, bin/ and the Groundline root configs (V1.103 files,
//      the store archive and the store directory excluded). Orphans are
//      cited IDs that no specs file defines; spec files that mention an ID
//      no specs file defines are reported as references to deleted IDs.
//   3. Test mapping: in tests/unit, tests/domain, tests/server, tests/api
//      and tests/e2e each annotation comment is
//      tied to the next it( / test( declaration; results are read from
//      test-results/vitest.json (Vitest JSON reporter, includeTaskLocation)
//      and test-results/playwright.json (Playwright JSON reporter) and
//      matched by file and line, then by line range, then by title.
//   4. Static checks: the em dash character, imports of V1.103 files from
//      Groundline code, Tailwind CDN references, non-exact package versions.
//
// Produce the inputs (Playwright empties test-results/ when it starts, so
// run the e2e suite first):
//   PLAYWRIGHT_JSON_OUTPUT_FILE=test-results/playwright.json \
//     npx playwright test --workers=2 --reporter=list,json
//   npx vitest run --reporter=default --reporter=json \
//     --outputFile.json=test-results/vitest.json
// Then: npm run lid:check
//
// Dependency-free Node ESM. Writes test-results/coherence-report.json.
// Not a CI gate: the exit code is always 0.

import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, relative, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INTENT_DIR = join(ROOT, 'docs', 'intent');
const RESULTS_DIR = join(ROOT, 'test-results');
const VITEST_JSON = join(RESULTS_DIR, 'vitest.json');
const PLAYWRIGHT_JSON = join(RESULTS_DIR, 'playwright.json');
const REPORT_JSON = join(RESULTS_DIR, 'coherence-report.json');

const EM_DASH = String.fromCharCode(0x2014);
const ANNOTATION_TAG = '@' + 'spec';

// Directories and root files scanned for annotations.
const SCAN_DIRS = ['src', 'web', 'server', 'scripts', 'tests', 'bin'];
const ROOT_CONFIGS = ['vite.web.config.js', 'vitest.config.js', 'playwright.config.js'];

// V1.103 reference app: never scanned as Groundline code, never imported.
// The Groundline server modules also live under server/, so the V1.103
// server is listed file by file, never as the whole directory.
const V1103_FILES = [
  'src/App.jsx',
  'src/main.jsx',
  'index.html',
  'vite.config.js',
  'server/index.cjs',
  'server/data.json',
  'server/test-users.json',
  'scripts/hash-users.cjs',
];
const V1103_DIRS = ['src/lib/', 'src/components/'];
// Data beside the Groundline server, scanned for nothing: the read-only
// archive of the V1.103 store and the pilot store directory (not committed).
const DATA_DIRS = ['server/archive/', 'server/store/'];

// Slice-1 code (for the untested-spec report).
const SLICE1_CODE = ['src/ui/', 'src/shell/', 'src/app/', 'src/domain/capabilities.js', 'web/', ...ROOT_CONFIGS];
const SLICE1_PREFIXES = ['UI-DS-', 'UI-NAV-', 'IAM-'];

const TEXT_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.css', '.html', '.svg', '.json', '.md', '.txt']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-web', 'test-results', 'playwright-report']);
// Generated output skipped only at the repository root: tests/unit/coverage/ holds real tests.
const ROOT_SKIP_DIRS = new Set(['coverage']);

// ---------- helpers ----------

function rel(abs) {
  return relative(ROOT, abs).split(sep).join('/');
}

function readText(abs) {
  try {
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function readJson(abs) {
  const text = readText(abs);
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return { __parseError: String(e && e.message) };
  }
}

function isV1103(relPath) {
  return V1103_FILES.includes(relPath) || V1103_DIRS.some((d) => relPath.startsWith(d));
}

function walk(absDir, out = []) {
  if (!existsSync(absDir)) return out;
  for (const ent of readdirSync(absDir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name) || (absDir === ROOT && ROOT_SKIP_DIRS.has(ent.name))) continue;
      walk(join(absDir, ent.name), out);
    } else if (ent.isFile()) {
      out.push(join(absDir, ent.name));
    }
  }
  return out;
}

// Groundline files in scope: SCAN_DIRS plus ROOT_CONFIGS, minus V1.103 files.
function groundlineFiles() {
  const files = [];
  for (const d of SCAN_DIRS) files.push(...walk(join(ROOT, d)));
  for (const f of ROOT_CONFIGS) if (existsSync(join(ROOT, f))) files.push(join(ROOT, f));
  return files
    .map((abs) => ({ abs, rel: rel(abs) }))
    .filter((f) => !isV1103(f.rel) && !DATA_DIRS.some((d) => f.rel.startsWith(d)) && TEXT_EXTS.has(extname(f.abs).toLowerCase()));
}

// Spec-shaped token: uppercase dash-separated segments ending in a number.
const ID_RE = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+\b(?![a-z])/g;

function idsIn(text) {
  return [...text.matchAll(ID_RE)].map((m) => m[0]);
}

function section(title) {
  console.log('');
  console.log('='.repeat(64));
  console.log(`  ${title}`);
  console.log('='.repeat(64));
}

function listSome(items, fmt, limit = 25) {
  for (const it of items.slice(0, limit)) console.log(`    ${fmt(it)}`);
  if (items.length > limit) console.log(`    ... and ${items.length - limit} more (see the JSON report)`);
}

// ---------- 1. spec definitions ----------

function walkSpecFiles(dir) {
  return walk(dir).filter((p) => p.endsWith('-specs.md'));
}

const SPEC_LINE_RE = /^-\s+\[([ xD])\]\s+\*\*([A-Z][A-Z0-9-]*)\*\*:\s*(.*)$/;

function collectSpecDefs() {
  const defs = new Map(); // id -> {id, marker, file, line}
  const duplicates = [];
  const specFiles = existsSync(INTENT_DIR) ? walkSpecFiles(INTENT_DIR) : [];
  const fileTexts = [];
  for (const abs of specFiles) {
    const text = readText(abs);
    if (text == null) continue;
    const file = rel(abs);
    fileTexts.push({ file, lines: text.split(/\r?\n/) });
    text.split(/\r?\n/).forEach((line, i) => {
      const m = line.match(SPEC_LINE_RE);
      if (!m) return;
      const [, marker, id] = m;
      if (defs.has(id)) duplicates.push({ id, file, line: i + 1, firstFile: defs.get(id).file });
      else defs.set(id, { id, marker, file, line: i + 1 });
    });
  }
  return { defs, duplicates, specFiles: specFiles.map(rel), fileTexts };
}

// IDs mentioned inside spec files (outside the defining "**ID**") that no
// specs file defines. Only tokens whose first segment is a known spec prefix
// count, so ISO-8601 or UTF-8 are not mistaken for spec IDs.
function deletedIdReferences(fileTexts, defs) {
  const roots = new Set([...defs.keys()].map((id) => id.split('-')[0]));
  const out = [];
  for (const { file, lines } of fileTexts) {
    lines.forEach((line, i) => {
      const m = line.match(SPEC_LINE_RE);
      const body = m ? m[3] : line;
      for (const id of idsIn(body)) {
        if (!roots.has(id.split('-')[0])) continue;
        if (!defs.has(id)) out.push({ id, file, line: i + 1 });
      }
    });
  }
  return out;
}

// ---------- 2. annotations ----------

const TEST_FILE_RE = /^tests\/(unit|domain|server|api|e2e)\/.*\.(test|spec)\.(js|jsx|mjs|ts|tsx)$/;
const TEST_DECL_RE = /^\s*(?:it|test)(?:\.(?:only|skip|fixme|fail|fails|concurrent|sequential|todo|each|for))*\s*\(/;
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*|<!--)/;

function annotationIds(line) {
  const at = line.indexOf(ANNOTATION_TAG);
  if (at < 0) return null;
  const after = line.slice(at + ANNOTATION_TAG.length);
  if (!/^\s/.test(after)) return null;
  return idsIn(after);
}

// First string literal after the opening parenthesis of a test declaration.
function declTitle(lines, idx) {
  const chunk = lines.slice(idx, idx + 3).join('\n');
  const open = chunk.search(/\(/);
  const m = chunk.slice(open + 1).match(/^\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? null;
}

function collectAnnotations(files) {
  const codeRefs = []; // {id, file, line}
  const testCitations = []; // {ids, file, line, declLine, title}
  const testDecls = new Map(); // file -> sorted declaration lines

  for (const f of files) {
    const text = readText(f.abs);
    if (text == null || !text.includes(ANNOTATION_TAG) && !TEST_FILE_RE.test(f.rel)) continue;
    const lines = text.split(/\r?\n/);
    const isTestFile = TEST_FILE_RE.test(f.rel);

    if (isTestFile) {
      const decls = [];
      lines.forEach((l, i) => {
        if (TEST_DECL_RE.test(l)) decls.push(i + 1);
      });
      testDecls.set(f.rel, decls);
    }

    lines.forEach((line, i) => {
      const ids = annotationIds(line);
      if (!ids || ids.length === 0) return;
      if (isTestFile && /\/\//.test(line.slice(0, line.indexOf(ANNOTATION_TAG)))) {
        // Tie the comment to the next test declaration, stopping at the next
        // annotation so one comment never claims a test another comment owns.
        for (let j = i + 1; j < lines.length; j++) {
          if (annotationIds(lines[j])) break;
          if (TEST_DECL_RE.test(lines[j])) {
            testCitations.push({ ids, file: f.rel, line: i + 1, declLine: j + 1, title: declTitle(lines, j) });
            return;
          }
        }
      }
      for (const id of ids) codeRefs.push({ id, file: f.rel, line: i + 1 });
    });
  }
  return { codeRefs, testCitations, testDecls };
}

// ---------- 3. test results ----------

function normFile(p) {
  return rel(resolve(p));
}

function loadVitest() {
  const json = readJson(VITEST_JSON);
  if (!json) return { present: false, results: [] };
  if (json.__parseError) return { present: false, error: json.__parseError, results: [] };
  const results = [];
  let withLocation = 0;
  for (const tr of json.testResults || []) {
    const file = normFile(tr.name);
    for (const a of tr.assertionResults || []) {
      const status = a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : 'skipped';
      if (a.location && a.location.line) withLocation++;
      results.push({
        runner: 'vitest',
        file,
        line: a.location ? a.location.line : null,
        title: a.title,
        fullName: a.fullName,
        status,
        error: status === 'failed' ? String((a.failureMessages || [])[0] || '').split('\n')[0].slice(0, 300) : undefined,
      });
    }
  }
  return {
    present: true,
    results,
    withLocation,
    summary: { total: json.numTotalTests, passed: json.numPassedTests, failed: json.numFailedTests },
  };
}

function loadPlaywright() {
  const json = readJson(PLAYWRIGHT_JSON);
  if (!json) return { present: false, results: [] };
  if (json.__parseError) return { present: false, error: json.__parseError, results: [] };
  const rootDir = (json.config && json.config.rootDir) || join(ROOT, 'tests', 'e2e');
  const workers = json.config ? json.config.metadata?.actualWorkers ?? json.config.workers : undefined;
  const results = [];
  const visit = (suite, titles) => {
    const t = suite.title && !/\.(js|ts|jsx|tsx|mjs)$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs || []) {
      const file = normFile(resolve(rootDir, spec.file));
      for (const test of spec.tests || []) {
        const st = test.status;
        const status = st === 'expected' ? 'passed' : st === 'flaky' ? 'flaky' : st === 'skipped' ? 'skipped' : 'failed';
        let error;
        if (status === 'failed') {
          const r = (test.results || []).find((x) => x.error || (x.errors && x.errors.length));
          const msg = r ? (r.error && r.error.message) || (r.errors[0] && r.errors[0].message) : '';
          error = String(msg || '').replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0].slice(0, 300);
        }
        results.push({
          runner: 'playwright',
          file,
          line: spec.line,
          title: spec.title,
          fullName: [...t, spec.title].join(' > '),
          status,
          error,
        });
      }
    }
    for (const s of suite.suites || []) visit(s, t);
  };
  for (const s of json.suites || []) visit(s, []);
  const st = json.stats || {};
  return {
    present: true,
    results,
    workers,
    summary: {
      total: results.length,
      passed: results.filter((r) => r.status === 'passed').length,
      failed: results.filter((r) => r.status === 'failed').length,
      flaky: st.flaky || 0,
      skipped: results.filter((r) => r.status === 'skipped').length,
    },
  };
}

function titlePattern(title) {
  if (title == null) return null;
  const parts = title.split(/\$\{[^}]*\}|%[sdifjoO#%]/);
  const esc = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp('^' + esc.join('.*') + '$');
}

function matchCitations(testCitations, testDecls, allResults) {
  const byFile = new Map();
  for (const r of allResults) {
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }
  const matched = new Set();
  for (const c of testCitations) {
    const rs = byFile.get(c.file) || [];
    let hits = rs.filter((r) => r.line === c.declLine);
    let how = 'line';
    if (hits.length === 0) {
      const decls = testDecls.get(c.file) || [];
      const next = decls.find((d) => d > c.declLine) ?? Infinity;
      hits = rs.filter((r) => r.line != null && r.line > c.declLine && r.line < next);
      how = 'range';
    }
    if (hits.length === 0 && c.title != null) {
      const re = titlePattern(c.title);
      hits = rs.filter((r) => re.test(r.title));
      how = 'title';
    }
    if (hits.length === 0) how = 'none';
    c.match = how;
    c.results = hits;
    for (const h of hits) matched.add(h);
    const sts = hits.map((h) => h.status);
    c.status =
      hits.length === 0
        ? 'missing'
        : sts.includes('failed')
          ? 'failed'
          : sts.every((s) => s === 'skipped')
            ? 'skipped'
            : sts.some((s) => s === 'skipped')
              ? 'partly-skipped'
              : 'passed';
  }
  const unannotated = allResults.filter((r) => !matched.has(r));
  return { unannotated };
}

// ---------- 4. static checks ----------

function staticChecks(files) {
  const violations = [];

  // Em dash in Groundline code, tests and tooling.
  for (const f of files) {
    // Every Groundline file in scope, root configs included.
    const text = readText(f.abs);
    if (text == null || !text.includes(EM_DASH)) continue;
    text.split(/\r?\n/).forEach((l, i) => {
      if (l.includes(EM_DASH)) violations.push({ check: 'em-dash', file: f.rel, line: i + 1, detail: l.trim().slice(0, 160) });
    });
  }

  // Imports of V1.103 files from Groundline code.
  const IMPORT_RES = [
    /\bimport\s+(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+[^'"`;]*?\sfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /<script[^>]*\ssrc=["']([^"']+)["']/g,
    /@import\s+(?:url\()?['"]([^'"]+)['"]/g,
  ];
  for (const f of files) {
    if (!/\.(js|jsx|mjs|cjs|ts|tsx|html|css)$/.test(f.rel)) continue;
    if (f.rel === 'bin/coherence-check.mjs') continue;
    const text = readText(f.abs);
    if (text == null) continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((l, i) => {
      for (const re of IMPORT_RES) {
        for (const m of l.matchAll(re)) {
          const spec = m[1].split('?')[0];
          let target = null;
          if (spec.startsWith('.')) target = rel(resolve(dirname(f.abs), spec));
          else if (spec.startsWith('@/')) target = 'src/' + spec.slice(2);
          else if (spec.startsWith('/src/')) target = spec.slice(1);
          if (!target) continue;
          const candidates = [target, ...['.js', '.jsx', '.cjs', '.mjs', '/index.js', '/index.jsx'].map((x) => target + x)];
          if (candidates.some((t) => isV1103(t) || isV1103(t + '/'))) {
            violations.push({ check: 'v1103-import', file: f.rel, line: i + 1, detail: `imports ${m[1]}` });
          }
        }
      }
    });
  }

  // Tailwind CDN references in web/ and src/ui/.
  for (const f of files) {
    if (!(f.rel.startsWith('web/') || f.rel.startsWith('src/ui/'))) continue;
    const text = readText(f.abs);
    if (text == null) continue;
    text.split(/\r?\n/).forEach((l, i) => {
      if (l.includes('cdn.tailwindcss.com')) violations.push({ check: 'tailwind-cdn', file: f.rel, line: i + 1, detail: l.trim().slice(0, 160) });
    });
  }

  // Exact x.y.z versions in package.json dependency sections.
  const info = [];
  const pkg = readJson(join(ROOT, 'package.json')) || {};
  for (const sectionName of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides']) {
    for (const [name, v] of Object.entries(pkg[sectionName] || {})) {
      if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) {
        violations.push({ check: 'non-exact-version', file: 'package.json', line: null, detail: `${sectionName}.${name}: ${JSON.stringify(v)}` });
      }
    }
  }
  for (const [name, v] of Object.entries(pkg.engines || {})) {
    info.push(`engines.${name}: ${v} (an engine constraint, not a dependency version)`);
  }
  return { violations, info };
}

// ---------- run ----------

function run() {
  const generated = new Date().toISOString();
  console.log('Groundline LID coherence report');
  console.log(`Generated: ${generated}`);
  console.log(`Root: ${ROOT}`);

  const { defs, duplicates, specFiles, fileTexts } = collectSpecDefs();
  const files = groundlineFiles();
  const { codeRefs, testCitations, testDecls } = collectAnnotations(files);
  const deletedRefs = deletedIdReferences(fileTexts, defs);

  // Orphans: cited in code or tests, defined in no specs file.
  const cited = new Map(); // id -> [{file,line,kind}]
  for (const r of codeRefs) {
    if (!cited.has(r.id)) cited.set(r.id, []);
    cited.get(r.id).push({ file: r.file, line: r.line, kind: 'code' });
  }
  for (const c of testCitations) {
    for (const id of c.ids) {
      if (!cited.has(id)) cited.set(id, []);
      cited.get(id).push({ file: c.file, line: c.line, kind: 'test' });
    }
  }
  const orphans = [...cited.entries()].filter(([id]) => !defs.has(id)).map(([id, locations]) => ({ id, locations }));

  // Results.
  const vitest = loadVitest();
  const playwright = loadPlaywright();
  const allResults = [...vitest.results, ...playwright.results];
  const { unannotated } = matchCitations(testCitations, testDecls, allResults);

  // Per-spec view.
  const specs = {};
  const ensure = (id) => {
    if (!specs[id]) {
      const d = defs.get(id);
      specs[id] = { id, marker: d ? d.marker : null, file: d ? d.file : null, tests: [], allTestsPass: false, codeRefs: [] };
    }
    return specs[id];
  };
  for (const r of codeRefs) ensure(r.id).codeRefs.push({ file: r.file, line: r.line });
  for (const c of testCitations) {
    for (const id of c.ids) {
      ensure(id).tests.push({
        file: c.file,
        line: c.declLine,
        title: c.title,
        status: c.status,
        match: c.match,
        results: c.results.length,
      });
    }
  }
  for (const s of Object.values(specs)) s.allTestsPass = s.tests.length > 0 && s.tests.every((t) => t.status === 'passed');

  const hasPrefix = (id, prefixes) => prefixes.some((p) => id.startsWith(p));
  const candidates = Object.values(specs)
    .filter((s) => s.marker != null && hasPrefix(s.id, SLICE1_PREFIXES) && s.allTestsPass)
    .map((s) => s.id)
    .sort();
  const citedButFailing = Object.values(specs)
    .filter((s) => s.tests.length > 0 && !s.allTestsPass)
    .map((s) => ({ id: s.id, tests: s.tests.filter((t) => t.status !== 'passed') }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const isSlice1Code = (file) => SLICE1_CODE.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
  const sliceOneUntestedAll = Object.values(specs)
    .filter((s) => hasPrefix(s.id, SLICE1_PREFIXES) && s.tests.length === 0 && s.codeRefs.some((r) => isSlice1Code(r.file)))
    .map((s) => s.id)
    .sort();
  const sliceOneUntested = sliceOneUntestedAll.filter((id) => hasPrefix(id, ['UI-DS-', 'UI-NAV-']));
  const iamUntested = sliceOneUntestedAll.filter((id) => id.startsWith('IAM-'));
  const failingTests = allResults
    .filter((r) => r.status === 'failed')
    .map((r) => ({ runner: r.runner, file: r.file, line: r.line, title: r.fullName || r.title, error: r.error }));
  const unmatchedCitations = testCitations.filter((c) => c.status === 'missing').map((c) => ({ file: c.file, line: c.declLine, title: c.title, ids: c.ids }));

  // Per-prefix coverage for the slice-1 leaves.
  const coverage = {};
  for (const p of SLICE1_PREFIXES) {
    const ids = [...defs.keys()].filter((id) => id.startsWith(p));
    const active = ids.filter((id) => defs.get(id).marker !== 'D');
    coverage[p.slice(0, -1)] = {
      defined: ids.length,
      active: active.length,
      deferred: ids.length - active.length,
      implementedMarked: ids.filter((id) => defs.get(id).marker === 'x').length,
      citedInCode: ids.filter((id) => specs[id] && specs[id].codeRefs.length > 0).length,
      citedByTests: ids.filter((id) => specs[id] && specs[id].tests.length > 0).length,
      allCitingTestsPass: ids.filter((id) => specs[id] && specs[id].allTestsPass).length,
    };
  }

  const { violations, info } = staticChecks(files);
  const markerCounts = { x: 0, ' ': 0, D: 0 };
  for (const d of defs.values()) markerCounts[d.marker]++;

  // ---------- console ----------
  section('Spec definitions');
  console.log(`  ${defs.size} specs in ${specFiles.length} files: [x] ${markerCounts.x}, [ ] ${markerCounts[' ']}, [D] ${markerCounts.D}`);
  if (duplicates.length) {
    console.log(`  Duplicate IDs (${duplicates.length}):`);
    listSome(duplicates, (d) => `${d.id}  ${d.file}:${d.line} (first in ${d.firstFile})`);
  } else console.log('  No duplicate IDs.');

  section('Annotation integrity');
  console.log(`  Annotated IDs: ${cited.size} unique (${codeRefs.length} code references, ${testCitations.length} annotated tests)`);
  if (orphans.length) {
    console.log(`  Orphans (${orphans.length}): cited but defined in no specs file`);
    listSome(orphans, (o) => `${o.id}  (${o.locations[0].file}:${o.locations[0].line}${o.locations.length > 1 ? ` +${o.locations.length - 1}` : ''})`);
  } else console.log('  No orphans.');
  if (deletedRefs.length) {
    console.log(`  Spec files citing undefined IDs (${deletedRefs.length}):`);
    listSome(deletedRefs, (d) => `${d.id}  ${d.file}:${d.line}`);
  } else console.log('  No spec file cites an undefined ID.');

  section('Test results');
  if (vitest.present) {
    console.log(`  Vitest: ${vitest.summary.total} tests, ${vitest.summary.passed} passed, ${vitest.summary.failed} failed (${vitest.withLocation} with a location)`);
    if (vitest.withLocation === 0 && vitest.results.length) console.log('    No task locations: set test.includeTaskLocation in vitest.config.js.');
  } else console.log(`  Vitest: no results at ${rel(VITEST_JSON)}${vitest.error ? ` (${vitest.error})` : ''}`);
  if (playwright.present) {
    const s = playwright.summary;
    console.log(`  Playwright: ${s.total} tests, ${s.passed} passed, ${s.failed} failed, ${s.flaky} flaky, ${s.skipped} skipped (workers: ${playwright.workers ?? 'unknown'})`);
  } else console.log(`  Playwright: no results at ${rel(PLAYWRIGHT_JSON)}${playwright.error ? ` (${playwright.error})` : ''}`);
  if (failingTests.length) {
    console.log(`  Failing tests (${failingTests.length}):`);
    listSome(failingTests, (t) => `${t.file}:${t.line}  ${t.title}`);
  }
  const byMatch = testCitations.reduce((a, c) => ((a[c.match] = (a[c.match] || 0) + 1), a), {});
  console.log(`  Annotated tests matched: ${JSON.stringify(byMatch)}`);
  if (unmatchedCitations.length) {
    console.log(`  Annotated tests with no result (${unmatchedCitations.length}):`);
    listSome(unmatchedCitations, (c) => `${c.file}:${c.line}  ${c.title}`);
  }
  console.log(`  Test results with no annotation: ${unannotated.length}`);

  section('Slice-1 coverage (UI-DS, UI-NAV, IAM)');
  for (const [p, c] of Object.entries(coverage)) {
    console.log(
      `  ${p.padEnd(7)} defined ${c.defined} (deferred ${c.deferred}), [x] ${c.implementedMarked}, in code ${c.citedInCode}, tested ${c.citedByTests}, all tests pass ${c.allCitingTestsPass}`,
    );
  }
  console.log(`  Candidates for [x] review (tested, every citing test passes): ${candidates.length}`);
  console.log(`  Cited by a test that did not pass: ${citedButFailing.length}`);
  if (citedButFailing.length) listSome(citedButFailing, (s) => `${s.id}  (${s.tests.map((t) => `${t.file}:${t.line} ${t.status}`).join('; ')})`);
  console.log(`  UI-DS and UI-NAV cited in slice-1 code but by no test: ${sliceOneUntested.length}`);
  listSome(sliceOneUntested, (id) => `${id}  (${specs[id].codeRefs.map((r) => `${r.file}:${r.line}`).join(', ')})`, 40);
  if (iamUntested.length) {
    console.log(`  IAM cited in slice-1 code but by no test: ${iamUntested.length}`);
    listSome(iamUntested, (id) => id, 40);
  }

  section('Static checks');
  if (violations.length) {
    console.log(`  Violations (${violations.length}):`);
    listSome(violations, (v) => `[${v.check}] ${v.file}${v.line ? `:${v.line}` : ''}  ${v.detail}`, 50);
  } else console.log('  No em dash, V1.103 import, Tailwind CDN or non-exact version found.');
  for (const i of info) console.log(`  Note: ${i}`);

  // ---------- JSON ----------
  const report = {
    generated,
    root: ROOT,
    inputs: {
      vitest: { path: rel(VITEST_JSON), present: vitest.present, summary: vitest.summary || null, withLocation: vitest.withLocation ?? 0 },
      playwright: { path: rel(PLAYWRIGHT_JSON), present: playwright.present, summary: playwright.summary || null, workers: playwright.workers ?? null },
    },
    specDefinitions: { total: defs.size, files: specFiles, markers: markerCounts, duplicates },
    annotations: {
      uniqueIds: cited.size,
      codeReferences: codeRefs.length,
      annotatedTests: testCitations.length,
      matchedBy: byMatch,
      unmatchedAnnotatedTests: unmatchedCitations,
      unannotatedTestResults: unannotated.map((r) => ({ runner: r.runner, file: r.file, line: r.line, title: r.fullName || r.title, status: r.status })),
    },
    orphanAnnotations: orphans,
    deletedIdReferences: deletedRefs,
    failingTests,
    staticViolations: violations,
    staticNotes: info,
    slice1: { coverage, candidates, citedButFailing, sliceOneUntested, iamUntested },
    specs,
  };
  try {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(REPORT_JSON, JSON.stringify(report, null, 2) + '\n');
    console.log('');
    console.log(`Report written to ${rel(REPORT_JSON)}`);
  } catch (e) {
    console.log(`Could not write ${rel(REPORT_JSON)}: ${e && e.message}`);
  }
}

try {
  run();
} catch (e) {
  console.log(`coherence-check failed: ${e && e.stack}`);
}
process.exitCode = 0;
