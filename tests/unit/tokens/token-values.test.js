// @vitest-environment node
// Token values in src/ui/tokens.css, read through parseTokens.
//
// parseTokens(cssText) contract exercised here: returns { light, dark }, each a
// map from custom property name (with its leading "--") to its value. `light`
// holds the `:root` declarations; `dark` holds the light declarations
// overridden by the `:root[data-theme="dark"]` declarations, as the cascade
// paints them. var(--x) references are resolved within the same theme.
// Hex values are compared case-insensitively.
import { describe, it, expect, beforeAll } from 'vitest';
import { parseTokens } from '@/ui/contrast.js';
import {
  readRepoFile,
  repoFileExists,
  rawThemeBlocks,
  rawDeclarations,
  isOpaqueHex,
  isMixOf,
  isMixInRange,
  hue,
  ratio,
  luminance,
  sameHex,
} from '../helpers/tokens-theme-build.js';

const TOKENS_CSS = 'src/ui/tokens.css';

let css;
let tokens;

beforeAll(() => {
  css = readRepoFile(TOKENS_CSS);
  tokens = parseTokens(css);
});

const STATUS_TINTED = ['success', 'warning', 'danger', 'info'];

describe('tokens.css structure', () => {
  // @spec UI-DS-TOKEN-001
  it('declares the light tokens on :root and the dark tokens on :root[data-theme="dark"]', () => {
    expect(repoFileExists(TOKENS_CSS)).toBe(true);
    const blocks = rawThemeBlocks(css);
    expect(blocks.light, ':root block').not.toBeNull();
    expect(blocks.dark, ':root[data-theme="dark"] block').not.toBeNull();
    expect(rawDeclarations(blocks.light).length).toBeGreaterThan(20);
    expect(rawDeclarations(blocks.dark).length).toBeGreaterThan(10);
    expect(Object.keys(tokens.light).length).toBeGreaterThan(20);
    expect(Object.keys(tokens.dark).length).toBeGreaterThanOrEqual(Object.keys(tokens.light).length);
  });

  // @spec UI-DS-TOKEN-039
  it('stores every derived token as an opaque hex value with a comment naming its derivation, never color-mix()', () => {
    expect(css).not.toMatch(/color-mix\s*\(/i);
    const blocks = rawThemeBlocks(css);
    const derived = (name) => name === '--brand-subtle' || /^--status-[\w-]+-bg$/.test(name);
    for (const theme of ['light', 'dark']) {
      const decls = rawDeclarations(blocks[theme]).filter((d) => derived(d.name));
      const names = decls.map((d) => d.name);
      for (const required of ['--brand-subtle', ...STATUS_TINTED.map((s) => `--status-${s}-bg`), '--status-high-bg']) {
        expect(names, `${theme} declares ${required}`).toContain(required);
      }
      for (const d of decls) {
        expect(isOpaqueHex(d.value), `${theme} ${d.name} is opaque hex, got ${d.value}`).toBe(true);
        const commented = /\/\*.*\*\//.test(d.line) || /\/\*.*\*\/\s*$/.test(d.previousLine);
        expect(commented, `${theme} ${d.name} has a derivation comment`).toBe(true);
      }
    }
  });
});

describe('light theme values', () => {
  // @spec UI-DS-TOKEN-004, UI-DS-TOKEN-005, UI-DS-TOKEN-006, UI-DS-TOKEN-007, UI-DS-TOKEN-008, UI-DS-TOKEN-009, UI-DS-TOKEN-010, UI-DS-TOKEN-011, UI-DS-TOKEN-013, UI-DS-TOKEN-016, UI-DS-TOKEN-017, UI-DS-TOKEN-018, UI-DS-TOKEN-019, UI-DS-TOKEN-020, UI-DS-TOKEN-021
  it.each([
    ['--bg', '#F5F7F8'],
    ['--surface', '#FFFFFF'],
    ['--border', '#E2E8EB'],
    ['--border-control', '#7C8798'],
    ['--text', '#13212B'],
    ['--text-muted', '#5A6872'],
    ['--text-disabled', '#7F8C95'],
    ['--brand', '#0F5E6E'],
    ['--accent', '#E0773C'],
    ['--status-success-fg', '#1E7A4C'],
    ['--status-warning-fg', '#8F5B00'],
    ['--status-warning-fill', '#F0A21A'],
    ['--status-high-fg', '#9A3412'],
    ['--status-high-bg', '#FFEDD5'],
    ['--status-danger-fg', '#B3261E'],
    ['--status-info-fg', '#1B61C9'],
  ])('light %s is %s', (name, value) => {
    expect(tokens.light[name], name).toBeDefined();
    expect(sameHex(tokens.light[name], value), `${name} = ${tokens.light[name]}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-012
  it('light --brand-subtle is --brand at 10% over white', () => {
    expect(isOpaqueHex(tokens.light['--brand-subtle'])).toBe(true);
    expect(isMixOf(tokens.light['--brand-subtle'], '#0F5E6E', '#FFFFFF', 0.1)).toBe(true);
  });

  // @spec UI-DS-TOKEN-022
  it('light --status-{success,warning,danger,info}-bg are their --status-*-fg foreground at 10% over white', () => {
    // One derivation rule for every tint: the foreground hue, never the
    // warning badge fill.
    for (const s of STATUS_TINTED) {
      const tint = tokens.light[`--status-${s}-bg`];
      const fg = tokens.light[`--status-${s}-fg`];
      expect(isOpaqueHex(tint), `--status-${s}-bg is hex`).toBe(true);
      expect(isMixOf(tint, fg, '#FFFFFF', 0.1), `--status-${s}-bg ${tint} is ${fg} at 10% over white`).toBe(true);
    }
  });

  // @spec UI-DS-TOKEN-023
  it('--neutral-pill-fg resolves to --text-muted and --neutral-pill-bg to --bg, in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const t = tokens[theme];
      expect(t['--neutral-pill-fg'], `${theme} --neutral-pill-fg`).toBeDefined();
      expect(sameHex(t['--neutral-pill-fg'], t['--text-muted'])).toBe(true);
      expect(sameHex(t['--neutral-pill-bg'], t['--bg'])).toBe(true);
    }
  });

  // @spec UI-DS-TOKEN-015
  it('--focus-ring is declared and resolves to the theme --brand colour', () => {
    for (const theme of ['light', 'dark']) {
      const ring = tokens[theme]['--focus-ring'];
      expect(ring, `${theme} --focus-ring`).toBeDefined();
      expect(String(ring).toLowerCase()).toContain(String(tokens[theme]['--brand']).toLowerCase());
    }
  });
});

describe('dark theme values', () => {
  // @spec UI-DS-TOKEN-024, UI-DS-TOKEN-025, UI-DS-TOKEN-026, UI-DS-TOKEN-028, UI-DS-TOKEN-029
  it.each([
    ['--bg', '#13212B'],
    ['--surface', '#1C2C38'],
    ['--text', '#E6EDF0'],
    ['--text-muted', '#9FB0BA'],
    ['--brand', '#5FC1CF'],
    ['--accent', '#F29A62'],
    ['--status-success-fg', '#4CC38A'],
    ['--status-warning-fg', '#F5B342'],
    ['--status-danger-fg', '#FF7B72'],
    ['--status-info-fg', '#6EA8FE'],
  ])('dark %s is %s', (name, value) => {
    const declared = rawDeclarations(rawThemeBlocks(css).dark).map((d) => d.name);
    expect(declared, `${name} is declared in the dark block`).toContain(name);
    expect(sameHex(tokens.dark[name], value), `${name} = ${tokens.dark[name]}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-030
  it('dark --status-*-bg tints are their status hue at 14 to 18% over the dark --surface', () => {
    const surface = tokens.dark['--surface'];
    for (const s of [...STATUS_TINTED, 'high']) {
      const tint = tokens.dark[`--status-${s}-bg`];
      const fg = tokens.dark[`--status-${s}-fg`];
      expect(isOpaqueHex(tint), `dark --status-${s}-bg is hex`).toBe(true);
      expect(isMixInRange(tint, fg, surface, 0.14, 0.18), `dark --status-${s}-bg ${tint} is ${fg} at 14-18% over ${surface}`).toBe(true);
    }
  });

  // @spec UI-DS-TOKEN-031
  it('dark --status-high-fg is an orange between dark warning and dark danger reaching 4.5:1 on dark --bg and --surface', () => {
    const high = tokens.dark['--status-high-fg'];
    expect(isOpaqueHex(high), `dark --status-high-fg is hex, got ${high}`).toBe(true);
    expect(sameHex(high, tokens.light['--status-high-fg']), 'dark high differs from the light value').toBe(false);
    const hWarning = hue('#F5B342');
    const hDanger = hue('#FF7B72');
    const hHigh = hue(high);
    expect(hHigh).toBeGreaterThan(Math.min(hWarning, hDanger));
    expect(hHigh).toBeLessThan(Math.max(hWarning, hDanger));
    expect(ratio(high, tokens.dark['--bg'])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(high, tokens.dark['--surface'])).toBeGreaterThanOrEqual(4.5);
  });

  // @spec UI-DS-TOKEN-032
  it('dark --border-control is declared for the dark theme and reaches 3:1 against the dark --surface', () => {
    const declared = rawDeclarations(rawThemeBlocks(css).dark).map((d) => d.name);
    expect(declared).toContain('--border-control');
    expect(ratio(tokens.dark['--border-control'], tokens.dark['--surface'])).toBeGreaterThanOrEqual(3);
  });

  // @spec UI-DS-TOKEN-033
  it('dark elevation is a lighter surface: --surface is lighter than --bg and no dark shadow token draws a shadow', () => {
    expect(luminance(tokens.dark['--surface'])).toBeGreaterThan(luminance(tokens.dark['--bg']));
    const shadowTokens = Object.entries(tokens.dark).filter(([name]) => /shadow|elevation/.test(name));
    for (const [name, value] of shadowTokens) {
      expect(String(value).trim(), `dark ${name}`).toBe('none');
    }
  });
});

describe('ink, raised surface, scrim and elevation tokens', () => {
  // @spec UI-DS-TOKEN-042
  it('--on-brand is #FFFFFF in the light theme and the dark --bg in the dark theme', () => {
    expect(sameHex(tokens.light['--on-brand'], '#FFFFFF'), `light --on-brand = ${tokens.light['--on-brand']}`).toBe(true);
    expect(sameHex(tokens.dark['--on-brand'], tokens.dark['--bg']), `dark --on-brand = ${tokens.dark['--on-brand']}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-043
  it('--on-danger is #FFFFFF in the light theme and the dark --bg in the dark theme', () => {
    expect(sameHex(tokens.light['--on-danger'], '#FFFFFF'), `light --on-danger = ${tokens.light['--on-danger']}`).toBe(true);
    expect(sameHex(tokens.dark['--on-danger'], tokens.dark['--bg']), `dark --on-danger = ${tokens.dark['--on-danger']}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-044
  it('declares --elevation-e0..e3: e0 none, e1 to e3 shadows of growing size in the light theme, and none in the dark theme', () => {
    expect(String(tokens.light['--elevation-e0']).trim()).toBe('none');
    for (const level of ['e1', 'e2', 'e3']) {
      const value = String(tokens.light[`--elevation-${level}`] ?? '').trim();
      expect(value, `light --elevation-${level}`).not.toBe('');
      expect(value).not.toBe('none');
      // Shadows are drawn in the --text ink (#13212B = rgb 19 33 43).
      expect(value).toMatch(/rgb\(19 33 43 \/ 0?\.\d+\)/);
    }
    const blurOf = (v) => Math.max(...[...String(v).matchAll(/\d+px\s+(\d+)px/g)].map((m) => Number(m[1])));
    expect(blurOf(tokens.light['--elevation-e2'])).toBeGreaterThan(blurOf(tokens.light['--elevation-e1']));
    expect(blurOf(tokens.light['--elevation-e3'])).toBeGreaterThan(blurOf(tokens.light['--elevation-e2']));
    for (const level of ['e0', 'e1', 'e2', 'e3']) {
      expect(String(tokens.dark[`--elevation-${level}`]).trim(), `dark --elevation-${level}`).toBe('none');
    }
  });

  // @spec UI-DS-TOKEN-045
  it.each([
    ['--border', '#2C3E4B'],
    ['--border-control', '#728595'],
    ['--text-disabled', '#6E7F8A'],
  ])('dark %s is %s', (name, value) => {
    const declared = rawDeclarations(rawThemeBlocks(css).dark).map((d) => d.name);
    expect(declared, `${name} is declared in the dark block`).toContain(name);
    expect(sameHex(tokens.dark[name], value), `${name} = ${tokens.dark[name]}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-045
  it('dark --brand-subtle is the dark --brand at 14% over the dark --surface', () => {
    expect(isMixOf(tokens.dark['--brand-subtle'], tokens.dark['--brand'], tokens.dark['--surface'], 0.14)).toBe(true);
  });

  // @spec UI-DS-TOKEN-046, UI-DS-TOKEN-033
  it('--surface-raised is #FFFFFF in the light theme and #243642, lighter than the dark --surface, in the dark theme', () => {
    expect(sameHex(tokens.light['--surface-raised'], '#FFFFFF')).toBe(true);
    expect(sameHex(tokens.dark['--surface-raised'], '#243642'), `dark --surface-raised = ${tokens.dark['--surface-raised']}`).toBe(true);
    expect(luminance(tokens.dark['--surface-raised'])).toBeGreaterThan(luminance(tokens.dark['--surface']));
  });

  // @spec UI-DS-TOKEN-048
  it('--scrim is #13212B at 48% opacity, the same in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const value = String(tokens[theme]['--scrim'] ?? '').trim();
      expect(value, `${theme} --scrim`).toMatch(/^#13212B[0-9A-F]{2}$/i);
      expect(Math.round((parseInt(value.slice(7), 16) / 255) * 100), `${theme} --scrim opacity %`).toBe(48);
    }
  });
});

describe('data-visualization fills', () => {
  // @spec UI-DS-TOKEN-041
  it.each([
    ['light', '--viz-meets', '#16A34A'],
    ['light', '--viz-medium', '#A16207'],
    ['light', '--viz-high', '#EA580C'],
    ['light', '--viz-critical', '#DC2626'],
    ['dark', '--viz-meets', '#22C55E'],
    ['dark', '--viz-medium', '#FACC15'],
    ['dark', '--viz-high', '#FB923C'],
    ['dark', '--viz-critical', '#EF4444'],
  ])('%s %s is %s', (theme, name, value) => {
    expect(tokens[theme][name], `${theme} ${name}`).toBeDefined();
    expect(sameHex(tokens[theme][name], value), `${theme} ${name} = ${tokens[theme][name]}`).toBe(true);
  });
});
