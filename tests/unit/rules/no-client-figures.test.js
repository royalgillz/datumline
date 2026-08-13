// @vitest-environment node
// The client never computes a reporting figure (RPT-CALC-002), checked as an
// allow-list over the Insights pages and the slice-11 client files (decision G284): the report pages
// (src/insights/ReportsPage.jsx, ReportPage.jsx, ReportBuilderPage.jsx), the
// Export CSV control (src/work/ExportCsv.jsx) and the export client
// (src/data/exports.js), and every client module they import, take from the
// shared reporting module (src/domain/metrics.js and its parts,
// src/domain/statistics.js, src/domain/evaluationFilter.js) only names that
// format values, render charts or encode and decode EvaluationFilter and
// drill-target URLs. The builder preview is a server run, so
// src/domain/metrics/report.js offers the client its builder metric table and
// nothing that runs, validates, orders or warns.
//
// tests/api/reports/query-endpoints.test.js keeps the deny-list scan over the
// whole client; this file adds the allow-list over the new files.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { REPO_ROOT, relFromRepo, stripComments } from '../helpers/tokens-theme-build.js';

const SLICE11_CLIENT_FILES = [
  'src/insights/ReportsPage.jsx',
  'src/insights/ReportPage.jsx',
  'src/insights/ReportBuilderPage.jsx',
  'src/work/ExportCsv.jsx',
  'src/data/exports.js',
];

// The Insights pages (RPT-CALC-002 names them beside the report pages): every page
// module under src/insights, so a page added there is scanned too.
const INSIGHTS_PAGE_FILES = readdirSync(path.join(REPO_ROOT, 'src', 'insights'))
  .filter((name) => /Page\.jsx$/.test(name))
  .map((name) => `src/insights/${name}`);

// The names the client may take from the reporting module, by purpose.
const ALLOWED = new Set([
  // Formatting a server value: display text, units, labels and bands.
  'describeMetricValue',
  'METRIC_UNITS',
  'METRICS',
  'CATALOG_VERSION',
  'periodBasisLabel',
  'PERIOD_PRESETS',
  'kappaBand',
  'KAPPA_BANDS',
  'LIVE_STATE_BUCKETS',
  'SLA_QUEUE_AGING_BUCKETS',
  'EARLIER_COACHING_OUTCOMES',
  // The builder's metric pickers (RPT Builder metrics table): definition metadata, no figure.
  'BUILDER_METRICS',
  'allowedMetricsFor',
  // Rendering charts.
  'CHART_KEYS',
  'chartName',
  'roundTicks',
  // Marking a partial first or last bucket from the figure's own basis dates (reporting design, Partial buckets).
  'partialBucket',
  // Encoding and decoding EvaluationFilter and drill-target URLs.
  'encodeEvaluationFilter',
  'decodeEvaluationFilter',
  'EVALUATION_SORT_KEYS',
  'encodeDrillTarget',
  'decodeDrillTarget',
]);

// src/domain/metrics.js, its parts, statistics.js and evaluationFilter.js, by relative path or the @/ alias, with or without .js.
const REPORTING = /(?:^|\/)domain\/(?:metrics|statistics|evaluationFilter)(?:\/[^'"]*)?(?:\.js)?$/;
const SERVER = /(?:^|\/)server\//;
const STATEMENT = /(?:import|export)\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Every reporting-module use in `text` that is not on the allow-list, and every server import. */
function problemsOf(file, source) {
  const text = stripComments(source);
  const found = [];
  for (const [, clause = '', fromSource, dynamicSource, requireSource] of text.matchAll(STATEMENT)) {
    const spec = fromSource ?? dynamicSource ?? requireSource;
    if (SERVER.test(spec)) found.push(`${file} imports the server module ${spec}`);
    if (!REPORTING.test(spec)) continue;
    if (fromSource === undefined) {
      found.push(`${file} loads ${spec} dynamically, so its names cannot be checked`);
      continue;
    }
    const trimmed = clause.trim();
    if (trimmed === '*') {
      found.push(`${file} re-exports everything from ${spec}`);
      continue;
    }
    const namespace = /\*\s+as\s+(\w+)/.exec(trimmed)?.[1];
    if (namespace) {
      for (const [, name] of text.matchAll(new RegExp(`\\b${namespace}\\.(\\w+)`, 'g'))) {
        if (!ALLOWED.has(name)) found.push(`${file} uses ${namespace}.${name} from ${spec}`);
      }
      const bare = [...text.matchAll(new RegExp(`\\b${namespace}\\b(?!\\s*\\.)`, 'g'))].length;
      if (bare > 1) found.push(`${file} passes the namespace ${namespace} of ${spec} around, so its uses cannot be checked`);
      continue;
    }
    const defaultName = /^(\w+)\s*(?:,|$)/.exec(trimmed)?.[1];
    if (defaultName) found.push(`${file} takes the default export of ${spec} as ${defaultName}`);
    const named = /\{([\s\S]*)\}/.exec(trimmed)?.[1] ?? '';
    for (const entry of named.split(',').map((s) => s.trim()).filter(Boolean)) {
      const name = entry.split(/\s+as\s+/)[0].trim();
      if (!ALLOWED.has(name)) found.push(`${file} takes ${name} from ${spec}`);
    }
  }
  return found;
}

/** The client module a specifier names, or null for a package, the shared domain module or a missing file. */
function resolveClient(fromAbs, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.join(REPO_ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromAbs), spec);
  else return null;
  const domain = path.join(REPO_ROOT, 'src', 'domain');
  if (base === domain || base.startsWith(`${domain}${path.sep}`)) return null;
  const candidates = [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js'), path.join(base, 'index.jsx')];
  const found = candidates.find((c) => existsSync(c) && statSync(c).isFile() && /\.(js|jsx|mjs)$/.test(c));
  return found ?? null;
}

/** The slice-11 files and every client module they reach through relative or @/ imports. */
function reachableFrom(entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const abs = queue.shift();
    if (seen.has(abs)) continue;
    seen.add(abs);
    const text = stripComments(readFileSync(abs, 'utf8'));
    for (const [, , fromSource, dynamicSource] of text.matchAll(STATEMENT)) {
      const next = resolveClient(abs, fromSource ?? dynamicSource ?? '');
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return [...seen];
}

describe('no reporting figure is computed on the client (G284 allow-list)', () => {
  // @spec RPT-CALC-002
  it('accepts formatting, chart and URL codec imports and rejects every computation, however it is imported', () => {
    const ok = [
      "import { encodeDrillTarget, describeMetricValue } from '../domain/metrics.js';",
      "import { encodeEvaluationFilter, decodeEvaluationFilter } from '@/domain/evaluationFilter';",
      "import { BUILDER_METRICS } from '../domain/metrics/report.js';",
      "import { roundTicks } from '../../domain/metrics/axis.js';",
      "import { chartName as nameOf, kappaBand } from '../domain/metrics';",
      "import * as rpt from '../domain/metrics.js';\nconst a = rpt.describeMetricValue(v);",
      "import { formatPeriod } from '../domain/format.js';\nimport { toCsvText } from './csvText.js';",
      "// import { runReport } from '../domain/metrics/report.js';",
    ];
    for (const snippet of ok) expect(problemsOf('ok.jsx', snippet), snippet).toEqual([]);

    const bad = [
      "import { runReport } from '../domain/metrics/report.js';",
      "import { validateWorkingDraft } from '../domain/metrics/report.js';",
      "import { orderReportRows, reportWarnings } from '@/domain/metrics/report';",
      "import { deriveDefinitionState } from '../domain/metrics/report.js';",
      "import { computeMetrics } from '../domain/metrics.js';",
      "import { populationFor as pop } from '@/domain/metrics';",
      "import { drillRows } from '../domain/metrics/engine.js';",
      "import { weightedKappa } from '../domain/statistics.js';",
      "import { kpiTileFor, trendFigures } from '../domain/metrics.js';",
      "export { metricValue } from '../domain/metrics/values.js';",
      "export * from '../domain/metrics.js';",
      "import metrics from '../domain/metrics.js';",
      "import * as rpt from '../domain/metrics.js';\nconst r = rpt.runReport(d);",
      "import * as rpt from '../domain/metrics.js';\nuse(rpt);",
      "const m = await import('../domain/metrics/report.js');",
      "import { runExport } from '../../server/services/reports/exports.js';",
    ];
    for (const snippet of bad) expect(problemsOf('bad.jsx', snippet).length, snippet).toBeGreaterThan(0);
  });

  // @spec RPT-CALC-002
  it('finds only formatting, chart and URL codec imports from the reporting module in the report pages, the export control, the export client and every client module they import', () => {
    const entries = SLICE11_CLIENT_FILES.map((rel) => path.join(REPO_ROOT, rel));
    for (const [i, abs] of entries.entries()) expect(existsSync(abs), `${SLICE11_CLIENT_FILES[i]} exists`).toBe(true);

    const files = reachableFrom(entries);
    expect(files.length).toBeGreaterThanOrEqual(entries.length);
    const problems = files.flatMap((abs) => problemsOf(relFromRepo(abs), readFileSync(abs, 'utf8')));
    expect(problems).toEqual([]);
  });

  // @spec RPT-CALC-002
  it('finds only formatting, chart and URL codec imports from the reporting module in every Insights page and every client module it imports', () => {
    expect(INSIGHTS_PAGE_FILES).toEqual(
      expect.arrayContaining([
        'src/insights/InsightsPage.jsx',
        'src/insights/DrillPage.jsx',
        'src/insights/WorkflowMapPage.jsx',
        'src/insights/WeeklyBriefPage.jsx',
        'src/insights/SlaCompliancePage.jsx',
        'src/insights/CareNavigatorProfilePage.jsx',
        'src/insights/CareNavigatorDirectoryPage.jsx',
      ]),
    );
    const files = reachableFrom(INSIGHTS_PAGE_FILES.map((rel) => path.join(REPO_ROOT, rel)));
    expect(files.length).toBeGreaterThanOrEqual(INSIGHTS_PAGE_FILES.length);
    const problems = files.flatMap((abs) => problemsOf(relFromRepo(abs), readFileSync(abs, 'utf8')));
    expect(problems).toEqual([]);
  });
});
