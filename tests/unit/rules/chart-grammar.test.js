// @vitest-environment node
// The chart grammar source rules (sub-slice 3e, area E1): no legend, pie,
// donut, gauge, radar or 3D chart, no SVG filter and no drop-shadow anywhere
// in the Groundline source; Recharts with react-is pinned to the React
// version; horizontal 1 px --viz-grid gridlines with no plot fill; charts
// coloured only from the chart tokens. Each rule is first checked against
// known-bad and known-good snippets, then run over the real files.
//
// Staged under tests/_pending/unit/rules/; the 3e pre-flight moves it
// unchanged to tests/unit/rules/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// chart grammar rules 1 to 6 and the source-rule paragraph; Data-visualization
// ramp: Chart chrome) and decision G18 in docs/research/slice3/decisions-3.md
// (recharts and react-is at exact versions, react-is equal to the installed
// React).
//
// Scope of the chart-colour rule (UI-DS-CHART-004): the files that draw
// chart marks, that is src/ui/charts/Sparkline.jsx, src/ui/charts/
// BulletGraph.jsx and every file under src/insights/charts/. The frame and
// the card (ChartFrame.jsx, MetricCard.jsx) are chrome around the chart and
// follow the general token rules of tests/unit/rules/source-rules.test.js.
// The chart tokens are the --viz-* fills and the Chart chrome tokens:
// --text, --text-muted, --border-control (zero baseline), --surface (the
// hollow small-sample fill), --brand (sparkline markers) and the
// LIVE_STATE_FILLS colours --status-warning-fg and --status-danger-fg.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { listGroundlineFiles, readRepoFile, repoFileExists, stripComments } from '../helpers/tokens-theme-build.js';

const files = () => listGroundlineFiles().map(({ abs, rel }) => ({ rel, text: readFileSync(abs, 'utf8') }));
const codeFiles = () => files().filter((f) => /\.(js|jsx)$/.test(f.rel));

function covered(list, min, what) {
  expect(list.length, `${what}: files scanned`).toBeGreaterThanOrEqual(min);
  return list;
}

// ---------------------------------------------------------------------------
// Matchers

const FORBIDDEN_RECHARTS = ['Legend', 'Pie', 'PieChart', 'RadialBar', 'RadialBarChart', 'Radar', 'RadarChart'];
const FORBIDDEN_SET = new Set(FORBIDDEN_RECHARTS);

/**
 * Forbidden Recharts names a source imports: named imports, namespace members and dynamic-import destructuring.
 * @spec UI-DS-BUILD-029, UI-DS-CHART-016
 */
function forbiddenRechartsImports(code) {
  const out = [];
  for (const m of code.matchAll(/import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]recharts(?:\/[^'"]*)?['"]/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (FORBIDDEN_SET.has(name)) out.push(name);
    }
  }
  for (const m of code.matchAll(/import\s+\*\s+as\s+([\w$]+)\s+from\s*['"]recharts['"]/g)) {
    for (const use of code.matchAll(new RegExp(`\\b${m[1]}\\.(\\w+)`, 'g'))) if (FORBIDDEN_SET.has(use[1])) out.push(`${m[1]}.${use[1]}`);
  }
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:import|require)\(\s*['"]recharts['"]\s*\)/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':')[0].trim();
      if (FORBIDDEN_SET.has(name)) out.push(name);
    }
  }
  for (const m of code.matchAll(/from\s*['"]recharts\/(?:es6|lib)\/(?:component|polar)\/(\w+)['"]/g)) if (FORBIDDEN_SET.has(m[1])) out.push(m[1]);
  return out;
}

/** SVG filter elements and drop shadows, forbidden on every mark. @spec UI-DS-BUILD-029, UI-DS-VIZ-008 */
const SVG_FILTER = /<filter\b|<feDropShadow\b|\bfilter\s*=\s*\{?\s*['"`]?url\(/g;
const DROP_SHADOW = /(?<![\w-])(?:[\w-]+:)*drop-shadow(?:-[\w[\]./-]+)?(?![\w-])|drop-shadow\s*\(/g;

const hits = (re, text) => [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))].map((m) => m[0]);

// Chart libraries other than Recharts, and 3D renderers.
const OTHER_CHART_PACKAGES = [
  /^chart\.js$/,
  /^react-chartjs-2$/,
  /^echarts(?:-[\w-]+)?$/,
  /^plotly\.js(?:-[\w-]+)?$/,
  /^react-plotly\.js$/,
  /^highcharts(?:-[\w-]+)?$/,
  /^@nivo\//,
  /^victory(?:-[\w-]+)?$/,
  /^apexcharts$/,
  /^react-apexcharts$/,
  /^@visx\//,
  /^d3$/,
  /^three$/,
  /^@react-three\//,
  /^react-gauge-chart$/,
  /^react-minimal-pie-chart$/,
  /^@tremor\//,
];
/** A chart library other than Recharts, or a 3D renderer. @spec UI-DS-CHART-016, UI-DS-CHART-006 */
const isOtherChartPackage = (name) => OTHER_CHART_PACKAGES.some((re) => re.test(name));

function importSpecifiers(code) {
  return [...code.matchAll(/(?:from\s*|import\s*\(\s*|require\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

const packageOf = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);

/** Every <CartesianGrid ...> tag in a source, as its attribute text. */
const gridTags = (code) => [...code.matchAll(/<CartesianGrid\b([^>]*?)\/?>/gs)].map((m) => m[1]);

/** What breaks the quiet grid in one CartesianGrid. @spec UI-DS-VIZ-008 */
function gridProblems(attrs) {
  const out = [];
  if (!/\bvertical\s*=\s*\{\s*false\s*\}/.test(attrs)) out.push('vertical gridlines are not turned off');
  if (/\bhorizontal\s*=\s*\{\s*false\s*\}/.test(attrs)) out.push('horizontal gridlines turned off');
  if (!/var\(--viz-grid\)|(?<![\w-])stroke-viz-grid(?![\w-])/.test(attrs)) out.push('stroke is not --viz-grid');
  if (/\bfill\s*=/.test(attrs)) out.push('a plot background fill');
  const width = attrs.match(/\bstrokeWidth\s*=\s*\{?\s*['"]?([\d.]+)/);
  if (width && Number(width[1]) !== 1) out.push(`stroke width ${width[1]}`);
  return out;
}

// Colour names the theme maps to Tailwind utilities (src/ui/index.css).
function colourNames() {
  return [...readRepoFile('src/ui/index.css').matchAll(/--color-([\w-]+)\s*:/g)].map((m) => m[1]);
}

const ALLOWED_CHART_TOKENS = ['--text', '--text-muted', '--border-control', '--surface', '--brand', '--status-warning-fg', '--status-danger-fg'];
const ALLOWED_CHART_UTILITY_NAMES = ['text', 'muted', 'border-control', 'surface', 'brand', 'status-warning-fg', 'status-danger-fg'];
const isAllowedToken = (token) => token.startsWith('--viz-') || ALLOWED_CHART_TOKENS.includes(token);
const isAllowedUtilityName = (name) => name.startsWith('viz-') || ALLOWED_CHART_UTILITY_NAMES.includes(name);

/**
 * Colour references outside the chart tokens: var(--x) of a colour token and colour utilities.
 * @spec UI-DS-CHART-004
 */
function offChartColours(code, names, colourTokens) {
  const out = [];
  for (const m of code.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
    if (colourTokens.has(m[1]) && !isAllowedToken(m[1])) out.push(m[0]);
  }
  const alternatives = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[-]/g, '\\-')).join('|');
  const utility = new RegExp(`(?<![\\w-])(?:[\\w-]+:)*(?:bg|text|fill|stroke|border(?:-[trblxy])?)-(${alternatives})(?:\\/\\d+)?(?![\\w-])`, 'g');
  for (const m of code.matchAll(utility)) if (!isAllowedUtilityName(m[1])) out.push(m[0]);
  return out;
}

function chartSourceFiles() {
  return codeFiles().filter(
    (f) => f.rel === 'src/ui/charts/Sparkline.jsx' || f.rel === 'src/ui/charts/BulletGraph.jsx' || f.rel.startsWith('src/insights/charts/'),
  );
}

function colourTokenSet() {
  const css = readRepoFile('src/ui/tokens.css');
  return new Set([...css.matchAll(/(--[\w-]+)\s*:\s*#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[1]));
}

const packageJson = () => JSON.parse(readRepoFile('package.json'));
const allDeps = (pkg) => ({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) });
const EXACT = /^\d+\.\d+\.\d+$/;

// ---------------------------------------------------------------------------
// Self-checks

describe('chart grammar matchers (self-check)', () => {
  // @spec UI-DS-BUILD-029, UI-DS-CHART-016
  it('detect forbidden Recharts imports, SVG filters and drop shadows, and pass allowed ones', () => {
    expect(forbiddenRechartsImports("import { LineChart, Legend, Pie as P } from 'recharts';")).toEqual(['Legend', 'Pie']);
    expect(forbiddenRechartsImports("import * as R from 'recharts'; const x = <R.RadarChart />; <R.LineChart />")).toEqual(['R.RadarChart']);
    expect(forbiddenRechartsImports("const { RadialBarChart } = await import('recharts');")).toEqual(['RadialBarChart']);
    expect(forbiddenRechartsImports("import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, LabelList } from 'recharts';")).toEqual([]);
    expect(forbiddenRechartsImports("import { Legend } from './Legend.jsx';")).toEqual([]);
    expect(hits(SVG_FILTER, '<defs><filter id="s"><feDropShadow dx="1" /></filter></defs><g filter="url(#s)">')).toHaveLength(3);
    expect(hits(SVG_FILTER, '<rect fill="var(--viz-grid)" /> rows.filter((r) => r)')).toHaveLength(0);
    expect(hits(DROP_SHADOW, "cn('drop-shadow-md hover:drop-shadow') style={{ filter: 'drop-shadow(0 0 2px)' }}")).toHaveLength(3);
    expect(hits(DROP_SHADOW, "cn('shadow-e0 shadow-none')")).toHaveLength(0);
  });

  // @spec UI-DS-VIZ-008
  it('detect gridlines that are vertical, filled, thick or not in --viz-grid, and pass the quiet grid', () => {
    expect(gridProblems(' vertical={false} stroke="var(--viz-grid)" strokeWidth={1} ')).toEqual([]);
    expect(gridProblems(' vertical={false} className="stroke-viz-grid" ')).toEqual([]);
    expect(gridProblems(' stroke="var(--viz-grid)" ')).toEqual(['vertical gridlines are not turned off']);
    expect(gridProblems(' vertical={false} stroke="var(--border)" fill="var(--bg)" strokeWidth={2} ')).toHaveLength(3);
    expect(gridTags('<CartesianGrid vertical={false}\n stroke="var(--viz-grid)" /><Line />')).toHaveLength(1);
  });

  // @spec UI-DS-CHART-004
  it('detect colours outside the chart tokens, and pass the chart tokens', () => {
    const names = ['text', 'muted', 'surface', 'border', 'border-control', 'brand', 'brand-subtle', 'status-high-fg', 'status-danger-fg', 'viz-meets', 'viz-grid'];
    const tokens = new Set(['--text', '--text-muted', '--surface', '--border', '--brand-subtle', '--status-high-fg', '--viz-meets', '--viz-grid']);
    expect(offChartColours('<rect fill="var(--viz-meets)" className="stroke-muted fill-surface text-text" />', names, tokens)).toEqual([]);
    expect(offChartColours('<path className="stroke-viz-grid fill-status-danger-fg" />', names, tokens)).toEqual([]);
    expect(offChartColours('<rect fill="var(--status-high-fg)" className="fill-brand-subtle stroke-border" />', names, tokens)).toEqual([
      'var(--status-high-fg)',
      'fill-brand-subtle',
      'stroke-border',
    ]);
    // Sizes and widths are not colours.
    expect(offChartColours("cn('text-caption tabular-nums stroke-[1.5] border-0')", names, tokens)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Rules over the Groundline source

describe('chart grammar over the Groundline source', () => {
  // @spec UI-DS-BUILD-029, UI-DS-CHART-016, UI-DS-CHART-011
  it('imports no Recharts Legend, Pie, PieChart, RadialBar, RadialBarChart, Radar or RadarChart', () => {
    const out = [];
    for (const f of covered(codeFiles(), 20, 'Recharts imports')) {
      for (const name of forbiddenRechartsImports(stripComments(f.text))) out.push(`${f.rel}: ${name}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-BUILD-029, UI-DS-VIZ-008
  it('contains no SVG filter element and no drop-shadow utility', () => {
    const out = [];
    for (const f of covered(files(), 20, 'filters and shadows')) {
      const text = stripComments(f.text);
      for (const hit of [...hits(SVG_FILTER, text), ...hits(DROP_SHADOW, text)]) out.push(`${f.rel}: ${hit}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-CHART-016
  it('depends on and imports no other chart library and no 3D renderer', () => {
    const deps = Object.keys(allDeps(packageJson()));
    expect(deps.filter(isOtherChartPackage)).toEqual([]);
    const out = [];
    for (const f of codeFiles()) {
      for (const spec of importSpecifiers(stripComments(f.text))) if (isOtherChartPackage(packageOf(spec))) out.push(`${f.rel}: ${spec}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-CHART-006
  it('pins recharts and react-is exactly, react-is to the React version, and installs those versions', () => {
    const pkg = packageJson();
    const deps = pkg.dependencies || {};
    expect(deps.recharts, 'recharts is a runtime dependency').toMatch(EXACT);
    expect(deps['react-is'], 'react-is is a runtime dependency').toMatch(EXACT);
    expect(deps.react).toMatch(EXACT);
    expect(deps['react-is']).toBe(deps.react);

    for (const name of ['recharts', 'react-is', 'react']) {
      const manifest = `node_modules/${name}/package.json`;
      expect(repoFileExists(manifest), `${name} is installed`).toBe(true);
      expect(JSON.parse(readRepoFile(manifest)).version, `installed ${name}`).toBe(deps[name]);
    }
  });

  // @spec UI-DS-CHART-006
  it('renders charts with Recharts: Groundline chart code imports it', () => {
    const users = codeFiles().filter((f) => importSpecifiers(stripComments(f.text)).some((s) => packageOf(s) === 'recharts'));
    expect(users.map((f) => f.rel), 'files importing recharts').not.toEqual([]);
  });

  // @spec UI-DS-VIZ-008
  it('draws every Recharts grid as horizontal 1 px --viz-grid lines with no plot fill', () => {
    const out = [];
    for (const f of codeFiles()) {
      for (const attrs of gridTags(stripComments(f.text))) for (const problem of gridProblems(attrs)) out.push(`${f.rel}: ${problem}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-CHART-004, UI-DS-VIZ-006
  it('colours chart marks only from the chart tokens', () => {
    const names = colourNames();
    expect(names, 'colour utilities mapped in index.css').toContain('viz-meets');
    const tokens = colourTokenSet();
    const out = [];
    for (const f of covered(chartSourceFiles(), 2, 'chart sources')) {
      for (const hit of offChartColours(stripComments(f.text), names, tokens)) out.push(`${f.rel}: ${hit}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-VIZ-006
  it('keeps the classification fills to the classification chart: no other Insights chart draws with them', () => {
    const classification = /CLASSIFICATION_VIZ|--viz-(?:meets|medium|high|critical)\b|(?<![\w-])(?:fill|stroke|bg|text)-viz-(?:meets|medium|high|critical)(?![\w-])/;
    const charts = covered(
      codeFiles().filter((f) => f.rel.replace(/\\/g, '/').startsWith('src/insights/')),
      8,
      'Insights sources',
    );
    const out = charts.filter((f) => !/ClassificationMix\.jsx$/.test(f.rel) && classification.test(stripComments(f.text))).map((f) => f.rel);
    expect(out).toEqual([]);
    // The rule has teeth: the classification chart itself matches.
    expect(charts.some((f) => /ClassificationMix\.jsx$/.test(f.rel) && classification.test(stripComments(f.text)))).toBe(true);
  });
});
