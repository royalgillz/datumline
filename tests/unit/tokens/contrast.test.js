// @vitest-environment node
// The token contrast test: contrast.js functions, the TOKEN_PAIRS list and the
// run over every declared pair with the values from src/ui/tokens.css.
//
// checkTokenPairs(tokens, pairs) contract exercised here: returns one result
// per pair, in order, carrying the pair's fields plus `ratio` (number),
// `threshold` (4.5 for text, 3 for non-text, null for exempt) and `result`
// ('pass', 'fail' or 'exempt'). Thresholds are applied to the unrounded ratio.
import { describe, it, expect, beforeAll } from 'vitest';
import { parseTokens, relativeLuminance, contrastRatio, checkTokenPairs } from '@/ui/contrast.js';
import { TOKEN_PAIRS } from '@/ui/tokenPairs.js';
import { readRepoFile } from '../helpers/tokens-theme-build.js';

let tokens;
let results;

beforeAll(() => {
  tokens = parseTokens(readRepoFile('src/ui/tokens.css'));
  results = checkTokenPairs(tokens, TOKEN_PAIRS);
});

const THEMES = ['light', 'dark'];
const STATUSES = ['success', 'warning', 'high', 'danger', 'info'];
const VIZ = ['--viz-meets', '--viz-medium', '--viz-high', '--viz-critical'];

const findPair = (fg, bg, theme) => TOKEN_PAIRS.find((p) => p.fg === fg && p.bg === bg && p.theme === theme);
const findResult = (fg, bg, theme) => results.find((r) => r.fg === fg && r.bg === bg && r.theme === theme);
const describePair = (r) => `${r.theme} ${r.fg} on ${r.bg} (${r.kind}): ${Number(r.ratio).toFixed(2)} vs ${r.threshold}`;

describe('contrast functions', () => {
  // @spec UI-DS-TOKEN-034
  it('relativeLuminance follows WCAG 2.2 (white 1, black 0, #808080 about 0.2159)', () => {
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 6);
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 6);
    expect(relativeLuminance('#808080')).toBeCloseTo(0.2159, 4);
    expect(relativeLuminance('#808080')).toBeCloseTo(relativeLuminance('#808080'.toLowerCase()), 10);
  });

  // @spec UI-DS-TOKEN-034
  it('contrastRatio is symmetric and matches recorded figures', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 6);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 6);
    expect(contrastRatio('#13212B', '#FFFFFF')).toBeCloseTo(16.4, 2);
    expect(contrastRatio('#5a6872', '#ffffff')).toBeCloseTo(5.74, 2);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 6);
  });

  // @spec UI-DS-TOKEN-040
  it('parseTokens returns light and dark maps, dark inheriting light and var() resolved per theme', () => {
    const css = [
      ':root {',
      '  --a: #FFFFFF; /* white */',
      '  --b: var(--a);',
      '  --c: #000000;',
      '}',
      ':root[data-theme="dark"] {',
      '  --a: #111111;',
      '}',
    ].join('\n');
    const t = parseTokens(css);
    expect(t.light['--a'].toLowerCase()).toBe('#ffffff');
    expect(t.light['--b'].toLowerCase()).toBe('#ffffff');
    expect(t.light['--c'].toLowerCase()).toBe('#000000');
    expect(t.dark['--a'].toLowerCase()).toBe('#111111');
    expect(t.dark['--b'].toLowerCase()).toBe('#111111');
    expect(t.dark['--c'].toLowerCase()).toBe('#000000');
  });

  // @spec UI-DS-TOKEN-034
  it('requires 4.5:1 for text pairs with no large-text allowance', () => {
    const t = { light: { '--pass': '#767676', '--fail': '#777777', '--large': '#949494', '--white': '#FFFFFF' }, dark: {} };
    const [pass, fail, large] = checkTokenPairs(t, [
      { fg: '--pass', bg: '--white', theme: 'light', kind: 'text' },
      { fg: '--fail', bg: '--white', theme: 'light', kind: 'text' },
      { fg: '--large', bg: '--white', theme: 'light', kind: 'text' },
    ]);
    expect(pass.threshold).toBe(4.5);
    expect(pass.ratio).toBeCloseTo(4.54, 2);
    expect(pass.result).toBe('pass');
    expect(fail.ratio).toBeCloseTo(4.48, 2);
    expect(fail.result).toBe('fail');
    // 3.03:1 would pass as large text; a token pair gets no such allowance.
    expect(large.result).toBe('fail');
  });

  // @spec UI-DS-TOKEN-035
  it('requires 3:1 for non-text pairs (WCAG 1.4.11)', () => {
    const t = { light: { '--pass': '#949494', '--fail': '#959595', '--white': '#FFFFFF' }, dark: {} };
    const [pass, fail] = checkTokenPairs(t, [
      { fg: '--pass', bg: '--white', theme: 'light', kind: 'non-text' },
      { fg: '--fail', bg: '--white', theme: 'light', kind: 'non-text' },
    ]);
    expect(pass.threshold).toBe(3);
    expect(pass.result).toBe('pass');
    expect(fail.ratio).toBeLessThan(3);
    expect(fail.result).toBe('fail');
  });

  // @spec UI-DS-TOKEN-036
  it('reports exempt pairs as exempt with their measured ratio and no threshold', () => {
    const t = { light: { '--border': '#E2E8EB', '--surface': '#FFFFFF' }, dark: {} };
    const [r] = checkTokenPairs(t, [{ fg: '--border', bg: '--surface', theme: 'light', kind: 'exempt' }]);
    expect(r.result).toBe('exempt');
    expect(r.threshold).toBeNull();
    expect(r.ratio).toBeCloseTo(1.24, 2);
  });

  // @spec UI-DS-TOKEN-037
  it('never reports a pass for a pair naming a token the theme does not declare', () => {
    const t = { light: { '--surface': '#FFFFFF' }, dark: {} };
    let outcome;
    try {
      outcome = checkTokenPairs(t, [{ fg: '--missing', bg: '--surface', theme: 'light', kind: 'text' }])[0].result;
    } catch {
      outcome = 'threw';
    }
    expect(['fail', 'threw']).toContain(outcome);
  });
});

describe('TOKEN_PAIRS', () => {
  // @spec UI-DS-TOKEN-040
  it('lists every pair once with a theme and a kind, naming tokens rather than colour values', () => {
    expect(Array.isArray(TOKEN_PAIRS)).toBe(true);
    expect(TOKEN_PAIRS.length).toBeGreaterThan(20);
    const seen = new Set();
    for (const p of TOKEN_PAIRS) {
      expect(p.fg).toMatch(/^--[\w-]+$/);
      expect(p.bg).toMatch(/^--[\w-]+$/);
      expect(THEMES).toContain(p.theme);
      expect(['text', 'non-text', 'exempt']).toContain(p.kind);
      const key = `${p.theme}|${p.fg}|${p.bg}`;
      expect(seen.has(key), `duplicate pair ${key}`).toBe(false);
      seen.add(key);
    }
  });

  // @spec UI-DS-TOKEN-040
  it('names only tokens declared in tokens.css for that theme', () => {
    for (const p of TOKEN_PAIRS) {
      expect(tokens[p.theme][p.fg], `${p.theme} ${p.fg}`).toBeDefined();
      expect(tokens[p.theme][p.bg], `${p.theme} ${p.bg}`).toBeDefined();
    }
  });

  // @spec UI-DS-TOKEN-034
  it('declares the text pairs of both themes', () => {
    for (const theme of THEMES) {
      const required = [
        ['--text', '--surface'],
        ['--text', '--bg'],
        ['--text-muted', '--surface'],
        ['--text-muted', '--bg'],
        ['--brand', '--surface'],
        ['--brand', '--bg'],
        ['--brand', '--brand-subtle'],
        ['--neutral-pill-fg', '--neutral-pill-bg'],
        ...STATUSES.flatMap((s) => [
          [`--status-${s}-fg`, `--status-${s}-bg`],
          [`--status-${s}-fg`, '--surface'],
        ]),
      ];
      for (const [fg, bg] of required) {
        const p = findPair(fg, bg, theme);
        expect(p, `${theme} ${fg} on ${bg}`).toBeDefined();
        expect(p.kind, `${theme} ${fg} on ${bg}`).toBe('text');
      }
    }
    const ink = findPair('--text', '--status-warning-fill', 'light');
    expect(ink, 'light --text on --status-warning-fill').toBeDefined();
    expect(ink.kind).toBe('text');
  });

  // @spec UI-DS-TOKEN-035
  it('declares the control boundary and non-text pairs of both themes', () => {
    for (const theme of THEMES) {
      for (const [fg, bg] of [
        ['--border-control', '--surface'],
        ['--border-control', '--bg'],
        ['--accent', '--surface'],
      ]) {
        const p = findPair(fg, bg, theme);
        expect(p, `${theme} ${fg} on ${bg}`).toBeDefined();
        expect(p.kind).toBe('non-text');
      }
    }
  });

  // @spec UI-DS-TOKEN-036, UI-DS-TOKEN-014
  it('exempts only the --border divider, the --text-disabled and the chart-chrome pairs, and checks --accent as non-text', () => {
    for (const p of TOKEN_PAIRS.filter((x) => x.kind === 'exempt')) {
      const allowed = ['--border', '--text-disabled'].includes(p.fg) || (['--viz-grid', '--viz-band'].includes(p.fg) && p.bg === '--surface');
      expect(allowed, `${p.theme} ${p.fg} on ${p.bg} is exempt`).toBe(true);
    }
    for (const p of TOKEN_PAIRS.filter((x) => x.fg === '--accent' || x.bg === '--accent')) {
      expect(p.kind, `${p.theme} ${p.fg} on ${p.bg}`).toBe('non-text');
    }
    for (const theme of THEMES) {
      expect(findPair('--border', '--surface', theme)?.kind, `${theme} --border on --surface`).toBe('exempt');
      expect(findPair('--text-disabled', '--surface', theme)?.kind, `${theme} --text-disabled on --surface`).toBe('exempt');
    }
  });

  // @spec UI-DS-TOKEN-027
  it('declares the dark primary button pair: --brand fill with --bg coloured text, at 4.5:1', () => {
    const pair = TOKEN_PAIRS.find(
      (p) => p.theme === 'dark' && p.bg === '--brand' && p.kind === 'text' && tokens.dark[p.fg]?.toLowerCase() === tokens.dark['--bg'].toLowerCase(),
    );
    expect(pair, 'a dark text pair on --brand whose foreground is the dark --bg colour').toBeDefined();
    expect(findResult(pair.fg, pair.bg, 'dark').result).toBe('pass');
  });
});

describe('pairs on the raised surface', () => {
  // @spec UI-DS-TOKEN-049, UI-DS-TOKEN-047
  it('declares and passes, in both themes, the text, status, control-boundary and focus pairs painted on --surface-raised', () => {
    for (const theme of THEMES) {
      const required = [
        ['--text', 'text'],
        ['--text-muted', 'text'],
        ['--brand', 'text'],
        ...STATUSES.map((s) => [`--status-${s}-fg`, 'text']),
        ['--border-control', 'non-text'],
        ['--focus-ring', 'non-text'],
      ];
      for (const [fg, kind] of required) {
        const p = findPair(fg, '--surface-raised', theme);
        expect(p, `${theme} ${fg} on --surface-raised is declared`).toBeDefined();
        expect(p.kind, `${theme} ${fg} on --surface-raised`).toBe(kind);
        const r = findResult(fg, '--surface-raised', theme);
        expect(r.result, describePair(r)).toBe('pass');
      }
      expect(findPair('--text-disabled', '--surface-raised', theme)?.kind).toBe('exempt');
      expect(findPair('--border', '--surface-raised', theme)?.kind).toBe('exempt');
    }
  });
});

describe('accent and placeholder pairs', () => {
  // @spec UI-DS-TOKEN-050, UI-DS-BRAND-025
  it('declares --accent on --surface as a passing non-text pair in both themes, and every declared accent pair passes 3:1', () => {
    for (const theme of THEMES) {
      const p = findPair('--accent', '--surface', theme);
      expect(p, `${theme} --accent on --surface is declared`).toBeDefined();
      expect(p.kind).toBe('non-text');
    }
    const accent = results.filter((r) => r.fg === '--accent');
    expect(accent.length).toBeGreaterThanOrEqual(2);
    for (const r of accent) {
      expect(r.kind, describePair(r)).toBe('non-text');
      expect(r.result, describePair(r)).toBe('pass');
    }
  });

  // @spec UI-DS-TOKEN-050, UI-DS-BRAND-025
  it('keeps the colour mark off the light --bg, where the light --accent stays below 3:1, so no such pair is declared', () => {
    expect(contrastRatio(tokens.light['--accent'], tokens.light['--bg'])).toBeLessThan(3);
    expect(findPair('--accent', '--bg', 'light')).toBeUndefined();
  });

  // @spec UI-DS-TOKEN-051
  it('declares --text-muted, the placeholder token, as a passing text pair on the control fills of both themes', () => {
    for (const theme of THEMES) {
      // --surface is every control's fill; --bg is the read-only fill.
      for (const bg of ['--surface', '--bg']) {
        const p = findPair('--text-muted', bg, theme);
        expect(p, `${theme} --text-muted on ${bg} is declared`).toBeDefined();
        expect(p.kind).toBe('text');
        const r = findResult('--text-muted', bg, theme);
        expect(r.result, describePair(r)).toBe('pass');
      }
    }
  });
});

describe('token contrast run over tokens.css', () => {
  // @spec UI-DS-TOKEN-037, UI-DS-TOKEN-034, UI-DS-TOKEN-035
  it('fails the run when any declared pair fails', () => {
    expect(results).toHaveLength(TOKEN_PAIRS.length);
    for (const r of results) {
      if (r.kind === 'text') expect(r.threshold).toBe(4.5);
      if (r.kind === 'non-text') expect(r.threshold).toBe(3);
      if (r.kind === 'exempt') expect(r.result).toBe('exempt');
    }
    const failures = results.filter((r) => r.result !== 'pass' && r.result !== 'exempt').map(describePair);
    expect(failures).toEqual([]);
  });

  // @spec UI-DS-TOKEN-038, UI-DS-TOKEN-031, UI-DS-TOKEN-032
  it('passes every pair that gates use: brand on brand-subtle, status fg on tints, dark high, dark control boundary, dark chart fills', () => {
    const gating = [
      ['--brand', '--brand-subtle', 'light'],
      ['--brand', '--brand-subtle', 'dark'],
      ...THEMES.flatMap((theme) => STATUSES.map((s) => [`--status-${s}-fg`, `--status-${s}-bg`, theme])),
      ['--status-high-fg', '--bg', 'dark'],
      ['--status-high-fg', '--surface', 'dark'],
      ['--border-control', '--surface', 'dark'],
      ...VIZ.map((v) => [v, '--surface', 'dark']),
    ];
    for (const [fg, bg, theme] of gating) {
      const r = findResult(fg, bg, theme);
      expect(r, `${theme} ${fg} on ${bg} is declared`).toBeDefined();
      expect(r.result, describePair(r)).toBe('pass');
    }
  });

  // @spec UI-DS-VIZ-005
  it('requires each classification chart fill to reach 3:1 against the chart surface of its theme', () => {
    for (const theme of THEMES) {
      for (const v of VIZ) {
        const r = findResult(v, '--surface', theme);
        expect(r, `${theme} ${v} on --surface`).toBeDefined();
        expect(r.kind).toBe('non-text');
        expect(r.threshold).toBe(3);
        expect(r.result, describePair(r)).toBe('pass');
      }
    }
  });
});
