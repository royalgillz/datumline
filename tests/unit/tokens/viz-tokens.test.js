// Chart tokens (sub-slice 3e, area E1): the chart-chrome tokens --viz-grid and
// --viz-band and their TOKEN_PAIRS entries, the LIVE_STATE_FILLS pairs, the
// exempt-pair rule, the classification fills with their markers, and the
// categorical palette with the dataviz colour-blindness check.
//
// Staged under tests/_pending/unit/tokens/; the 3e pre-flight moves it
// unchanged to tests/unit/tokens/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md
// (Data-visualization ramp: the classification table, the categorical
// palette sentence and the Chart chrome table; Module Map, slice 3 rows).
//
// Contract the tests fix where the design leaves the shape open:
//   - CLASSIFICATION_VIZ, exported by src/ui/charts/ChartFrame.jsx beside
//     ChartFrame, maps each classification key (`meets_standard`, `medium`,
//     `high`, `critical`) to `{ fill, marker }`: `fill` the CSS reference to
//     its --viz-* token (`var(--viz-meets)`, ...), `marker` the marker shape
//     name (`circle`, `diamond`, `triangle`, `octagon`). Charts take the
//     classification fill and marker from it only.
//   - The categorical palette is the tokens --viz-cat-1 to --viz-cat-4 in
//     src/ui/tokens.css, declared in both theme blocks, in its fixed order:
//     teal, blue, purple, grey.
//   - LIVE_STATE_FILLS (src/ui/SlaChip.jsx) values name their token as the
//     tests of tests/unit/status/SlaChip.test.jsx read them.
//
// The colour-blindness check below reproduces the dataviz skill's
// validate_palette.js check 4 exactly: Machado, Oliveira and Fernandes (2009)
// severity 1.0 protan and deutan simulation in linear sRGB, OKLab Delta E
// times 100 over adjacent palette pairs; a worst pair below 6 is the
// validator's FAIL. The 6 to 8 band is its WARN, legal with secondary
// encoding, which every chart carries (direct labels, UI-DS-CHART-005).
//
// Vitest project 'ui'. Test data only.
import { beforeAll, describe, expect, it } from 'vitest';

import { checkTokenPairs, parseTokens } from '@/ui/contrast.js';
import { TOKEN_PAIRS } from '@/ui/tokenPairs.js';
import { LIVE_STATE_FILLS } from '@/ui/SlaChip.jsx';
import { CLASSIFICATION_VIZ } from '@/ui/charts/ChartFrame.jsx';
import { hexToRgb, rawDeclarations, rawThemeBlocks, readRepoFile, sameHex } from '../helpers/tokens-theme-build.js';

const THEMES = ['light', 'dark'];

let css;
let tokens;
let results;

beforeAll(() => {
  css = readRepoFile('src/ui/tokens.css');
  tokens = parseTokens(css);
  results = checkTokenPairs(tokens, TOKEN_PAIRS);
});

const findPair = (fg, bg, theme) => TOKEN_PAIRS.find((p) => p.fg === fg && p.bg === bg && p.theme === theme);
const declaredIn = (theme) => rawDeclarations(rawThemeBlocks(css)[theme]).map((d) => d.name);

/** The token a LIVE_STATE_FILLS value names (a utility or a var() reference). */
function fillToken(value) {
  const match = String(value).match(/status-warning-fg|status-danger-fg|text-muted/);
  return match ? `--${match[0]}` : null;
}

// ---------------------------------------------------------------------------
// Chart chrome

describe('chart-chrome tokens', () => {
  // @spec UI-DS-TOKEN-052
  it.each([
    ['light', '--viz-grid', '#EDF1F3'],
    ['dark', '--viz-grid', '#253744'],
    ['light', '--viz-band', '#CDD5DB'],
    ['dark', '--viz-band', '#3D5262'],
  ])('declares %s %s as %s in its theme block', (theme, name, value) => {
    expect(declaredIn(theme), `${theme} block declares ${name}`).toContain(name);
    expect(sameHex(tokens[theme][name], value), `${theme} ${name} = ${tokens[theme][name]}`).toBe(true);
  });
});

describe('chart-chrome and live-state pairs', () => {
  // @spec UI-DS-TOKEN-053
  it('declares --viz-grid and --viz-band on --surface as exempt, and --text on each as non-text, in both themes', () => {
    for (const theme of THEMES) {
      for (const chrome of ['--viz-grid', '--viz-band']) {
        expect(findPair(chrome, '--surface', theme)?.kind, `${theme} ${chrome} on --surface`).toBe('exempt');
        expect(findPair('--text', chrome, theme)?.kind, `${theme} --text on ${chrome}`).toBe('non-text');
      }
    }
  });

  // @spec UI-DS-TOKEN-053
  it('declares each LIVE_STATE_FILLS colour on --viz-grid, --surface and --bg as non-text, in both themes', () => {
    const fills = [...new Set(Object.values(LIVE_STATE_FILLS).map(fillToken))].sort();
    expect(fills).toEqual(['--status-danger-fg', '--status-warning-fg', '--text-muted']);
    for (const theme of THEMES) {
      for (const fg of fills) {
        for (const bg of ['--viz-grid', '--surface', '--bg']) {
          // --text-muted on --surface and --bg is also a text pair; one entry per pair, so text counts.
          const pair = findPair(fg, bg, theme);
          expect(pair, `${theme} ${fg} on ${bg} is declared`).toBeDefined();
          if (bg === '--viz-grid') expect(pair.kind, `${theme} ${fg} on ${bg}`).toBe('non-text');
          else expect(['non-text', 'text'], `${theme} ${fg} on ${bg}`).toContain(pair.kind);
        }
      }
    }
  });

  // @spec UI-DS-TOKEN-053
  it('every declared chart-chrome and live-state pair passes its threshold or is exempt', () => {
    const chart = results.filter((r) => ['--viz-grid', '--viz-band'].includes(r.bg) || ['--viz-grid', '--viz-band'].includes(r.fg));
    expect(chart.length).toBeGreaterThanOrEqual(2 * (2 + 2 + 3));
    for (const r of chart) {
      const expected = r.kind === 'exempt' ? 'exempt' : 'pass';
      expect(r.result, `${r.theme} ${r.fg} on ${r.bg} (${r.kind}) ${Number(r.ratio).toFixed(2)}`).toBe(expected);
    }
  });

  // @spec UI-DS-TOKEN-054
  it('declares --surface on each inside-segment fill as a text pair that passes 4.5:1, in both themes', () => {
    const fills = ['--viz-cat-1', '--status-danger-fg', '--status-warning-fg'];
    for (const theme of THEMES) {
      for (const fill of fills) {
        expect(findPair('--surface', fill, theme)?.kind, `${theme} --surface on ${fill}`).toBe('text');
        const r = results.find((x) => x.theme === theme && x.fg === '--surface' && x.bg === fill);
        expect(r?.result, `${theme} --surface on ${fill} ${Number(r?.ratio).toFixed(2)}`).toBe('pass');
      }
    }
  });

  // @spec UI-DS-TOKEN-054
  it('writes SLA by stage segment counts only in --surface, on a declared inside-segment fill', () => {
    const source = readRepoFile('src/insights/charts/SlaByStage.jsx');
    const counts = source.slice(source.indexOf('function CountLabel'), source.indexOf('/**', source.indexOf('function CountLabel')));
    expect(counts).toContain('fill="var(--surface)"');
    const segmentFills = [...source.matchAll(/fill: 'var\((--[a-z0-9-]+)\)'/g)].map((m) => m[1]);
    expect(segmentFills.sort()).toEqual(['--status-danger-fg', '--status-warning-fg', '--viz-cat-1']);
  });

  // @spec UI-DS-TOKEN-036
  it('exempts only the --border, --text-disabled and chart-chrome pairs, and checks --accent as non-text', () => {
    for (const p of TOKEN_PAIRS.filter((x) => x.kind === 'exempt')) {
      const allowed = ['--border', '--text-disabled'].includes(p.fg) || (['--viz-grid', '--viz-band'].includes(p.fg) && p.bg === '--surface');
      expect(allowed, `${p.theme} ${p.fg} on ${p.bg} is exempt`).toBe(true);
    }
    for (const theme of THEMES) {
      for (const fg of ['--viz-grid', '--viz-band']) expect(findPair(fg, '--surface', theme)?.kind).toBe('exempt');
    }
    for (const p of TOKEN_PAIRS.filter((x) => x.fg === '--accent' || x.bg === '--accent')) {
      expect(p.kind, `${p.theme} ${p.fg} on ${p.bg}`).toBe('non-text');
    }
  });
});

// ---------------------------------------------------------------------------
// Classification fills and markers

describe('classification chart fills and markers', () => {
  const ROWS = [
    ['UI-DS-VIZ-001', 'meets_standard', '--viz-meets', '#16A34A', '#22C55E', 'circle'],
    ['UI-DS-VIZ-002', 'medium', '--viz-medium', '#A16207', '#FACC15', 'diamond'],
    ['UI-DS-VIZ-003', 'high', '--viz-high', '#EA580C', '#FB923C', 'triangle'],
    ['UI-DS-VIZ-004', 'critical', '--viz-critical', '#DC2626', '#EF4444', 'octagon'],
  ];

  // @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004
  it.each(ROWS)('%s: charts %s with %s (light %s, dark %s) and a %s marker', (_id, key, token, light, dark, marker) => {
    expect(sameHex(tokens.light[token], light), `light ${token} = ${tokens.light[token]}`).toBe(true);
    expect(declaredIn('dark')).toContain(token);
    expect(sameHex(tokens.dark[token], dark), `dark ${token} = ${tokens.dark[token]}`).toBe(true);
    expect(CLASSIFICATION_VIZ[key]).toMatchObject({ fill: `var(${token})`, marker });
  });

  // @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004
  it('maps exactly the four classifications, each to its own marker', () => {
    expect(Object.keys(CLASSIFICATION_VIZ).sort()).toEqual(['critical', 'high', 'medium', 'meets_standard']);
    const markers = Object.values(CLASSIFICATION_VIZ).map((v) => v.marker);
    expect(new Set(markers).size).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Categorical palette

const CATEGORICAL = ['--viz-cat-1', '--viz-cat-2', '--viz-cat-3', '--viz-cat-4'];
const CLASSIFICATION_TOKENS = ['--viz-meets', '--viz-medium', '--viz-high', '--viz-critical'];

/** HSL hue (degrees) and saturation (0..1) of a hex colour. */
function hsl(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return { h: h < 0 ? h + 360 : h, s, l };
}

const FAMILIES = [
  ['teal', ({ h, s }) => s >= 0.25 && h >= 160 && h < 200],
  ['blue', ({ h, s }) => s >= 0.25 && h >= 200 && h < 250],
  ['purple', ({ h, s }) => s >= 0.25 && h >= 250 && h < 310],
  ['grey', ({ s }) => s < 0.25],
];

// The dataviz validator's colour maths (validate_palette.js, check 4).
const MACHADO = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
};
const s2lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linOf = (hex) => hexToRgb(hex).map((c) => s2lin(c / 255));
function oklabFromLin([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function simulate(hex, kind) {
  const [r, g, b] = linOf(hex);
  const M = MACHADO[kind];
  const clamp = (c) => Math.max(0, Math.min(1, c));
  return M.map((row) => clamp(row[0] * r + row[1] * g + row[2] * b));
}
function cvdDeltaE(a, b, kind) {
  const p = oklabFromLin(simulate(a, kind));
  const q = oklabFromLin(simulate(b, kind));
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
const CVD_FAIL_BELOW = 6.0;

describe('categorical chart palette', () => {
  // @spec UI-DS-VIZ-006
  it('declares the categorical palette in both themes, in the teal, blue, purple and grey families, in that order', () => {
    for (const theme of THEMES) {
      CATEGORICAL.forEach((token, i) => {
        expect(declaredIn(theme), `${theme} block declares ${token}`).toContain(token);
        const [family, test] = FAMILIES[i];
        expect(test(hsl(tokens[theme][token])), `${theme} ${token} ${tokens[theme][token]} is ${family}`).toBe(true);
      });
    }
  });

  // @spec UI-DS-VIZ-006
  it('never reuses a classification fill as a categorical colour', () => {
    for (const theme of THEMES) {
      const fills = CLASSIFICATION_TOKENS.map((t) => tokens[theme][t].toLowerCase());
      for (const token of CATEGORICAL) {
        expect(fills, `${theme} ${token}`).not.toContain(tokens[theme][token].toLowerCase());
      }
    }
  });

  // @spec UI-DS-VIZ-007
  it('the oracle reproduces the validator: identical colours fail, distinct hues pass', () => {
    expect(cvdDeltaE('#257DE0', '#257DE0', 'deutan')).toBeCloseTo(0, 6);
    // Red and green collapse under deuteranopia far more than blue and orange.
    expect(cvdDeltaE('#DC2626', '#16A34A', 'deutan')).toBeLessThan(cvdDeltaE('#257DE0', '#F47230', 'deutan'));
    expect(cvdDeltaE('#257DE0', '#F47230', 'protan')).toBeGreaterThanOrEqual(8);
  });

  // @spec UI-DS-VIZ-007
  it('passes the dataviz colour-blindness check in both themes (adjacent pairs, protan and deutan)', () => {
    for (const theme of THEMES) {
      const palette = CATEGORICAL.map((t) => tokens[theme][t]);
      const failures = [];
      for (let i = 0; i + 1 < palette.length; i += 1) {
        for (const kind of ['protan', 'deutan']) {
          const d = cvdDeltaE(palette[i], palette[i + 1], kind);
          if (d < CVD_FAIL_BELOW) failures.push(`${theme} ${CATEGORICAL[i]} ${palette[i]} vs ${CATEGORICAL[i + 1]} ${palette[i + 1]} (${kind}): ${d.toFixed(1)}`);
        }
      }
      expect(failures).toEqual([]);
    }
  });
});
