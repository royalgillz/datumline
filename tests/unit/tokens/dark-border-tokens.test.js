// @vitest-environment node
// The dark-theme divider, control-boundary, disabled-text and brand-subtle
// tokens (UI-DS, Colour tokens), with the usage each value carries: --border
// is a decorative divider only (never a control boundary, never a disabled
// control boundary, a fill only for the menu separator), and --text-disabled
// colours disabled controls only (the UI-DS-TOKEN-010 states, never
// placeholder-like text).
//
// The values are read through parseTokens (src/ui/contrast.js); the usage is
// scanned over the Groundline client files (src/ without the V1.103 files,
// plus web/), comments stripped.
//
// Final location: tests/unit/tokens/dark-border-tokens.test.js (Vitest
// project "ui"; imports below are relative to that location).
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

import { parseTokens } from '@/ui/contrast.js';
import {
  isMixOf,
  listGroundlineFiles,
  rawDeclarations,
  rawThemeBlocks,
  readRepoFile,
  sameHex,
  stripComments,
} from '../helpers/tokens-theme-build.js';

let css;
let tokens;

beforeAll(() => {
  css = readRepoFile('src/ui/tokens.css');
  tokens = parseTokens(css);
});

// --border on a disabled control boundary, and --border as a fill.
const DISABLED_BORDER =
  /(?<![\w-])(?:[\w-]+:)*(?:disabled|aria-disabled|data-disabled|data-\[disabled[^\]]*\]|group-disabled(?:\/[\w-]+)?|peer-disabled(?:\/[\w-]+)?):border-border(?![\w-])/g;
const BORDER_FILL = /(?<![\w-])(?:[\w-]+:)*bg-border(?![\w-])/g;
const BORDER_UTILITY = /(?<![\w-])(?:[\w-]+:)*border-border(?![\w-])/g;
// --text-disabled must sit under a disabled variant, or in a class string
// applied only while the control is disabled or unavailable.
const TEXT_DISABLED = /(?<![\w-])((?:[\w\-[\]=/]+:)*)text-disabled(?![\w-])/g;
const DISABLED_VARIANT =
  /(?:^|:)(?:disabled|aria-disabled|data-disabled|data-\[disabled[^\]]*\]|group-disabled(?:\/[\w-]+)?|peer-disabled(?:\/[\w-]+)?|group-data-\[disabled[^\]]*\](?:\/[\w-]+)?):$/;

/** The control primitives whose boundary is --border-control (UI-DS-TOKEN-007). */
const CONTROL_PRIMITIVES = ['src/ui/Input.jsx', 'src/ui/Select.jsx', 'src/ui/Checkbox.jsx', 'src/ui/RadioGroup.jsx', 'src/ui/Switch.jsx', 'src/ui/Combobox.jsx'];
/**
 * Control primitives with no decorative part of their own (Select and
 * Combobox are left out: their popup panels carry a decorative --border
 * outline; Textarea is checked on its own below, because its slash-insert
 * list is such a panel): --border never appears in them.
 */
const PURE_CONTROLS = ['src/ui/Input.jsx', 'src/ui/Checkbox.jsx', 'src/ui/RadioGroup.jsx', 'src/ui/Switch.jsx', 'src/ui/DateTimeInput.jsx'];

function matches(re, text) {
  return [...text.matchAll(new RegExp(re.source, 'g'))].map((m) => m[0]);
}

function misusedTextDisabled(code) {
  const out = [];
  for (const lit of code.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    const before = code.slice(Math.max(0, lit.index - 40), lit.index);
    const conditional = /\b(?:disabled|unavailable)\w*\s*&&\s*$/.test(before);
    for (const m of lit[2].matchAll(new RegExp(TEXT_DISABLED.source, 'g'))) {
      if (!conditional && !DISABLED_VARIANT.test(m[1])) out.push(m[0]);
    }
  }
  return out;
}

function codeFiles() {
  const list = listGroundlineFiles()
    .filter(({ rel }) => /\.(js|jsx)$/.test(rel))
    .map(({ abs, rel }) => ({ rel, text: stripComments(readFileSync(abs, 'utf8')) }));
  // Guard against a vacuous pass over an empty or missing tree.
  expect(list.length, 'Groundline code files scanned').toBeGreaterThanOrEqual(20);
  return list;
}

function cssFiles() {
  return listGroundlineFiles({ extensions: ['.css'] }).map(({ abs, rel }) => ({ rel, text: stripComments(readFileSync(abs, 'utf8')) }));
}

describe('dark theme values', () => {
  // @spec UI-DS-TOKEN-045
  it.each([
    ['--border', '#2C3E4B'],
    ['--border-control', '#728595'],
    ['--text-disabled', '#6E7F8A'],
  ])('declares dark %s as %s in the dark block', (name, value) => {
    const declared = rawDeclarations(rawThemeBlocks(css).dark).map((d) => d.name);
    expect(declared, `${name} is declared in the dark block`).toContain(name);
    expect(sameHex(tokens.dark[name], value), `${name} = ${tokens.dark[name]}`).toBe(true);
  });

  // @spec UI-DS-TOKEN-045
  it('declares dark --brand-subtle as the dark --brand at 14% over the dark --surface', () => {
    const declared = rawDeclarations(rawThemeBlocks(css).dark).map((d) => d.name);
    expect(declared).toContain('--brand-subtle');
    expect(isMixOf(tokens.dark['--brand-subtle'], tokens.dark['--brand'], tokens.dark['--surface'], 0.14)).toBe(true);
    // The dark value is its own mix, not the light one carried over.
    expect(sameHex(tokens.dark['--brand-subtle'], tokens.light['--brand-subtle'])).toBe(false);
  });
});

describe('--border: decorative dividers only', () => {
  // @spec UI-DS-TOKEN-045
  it('the scans detect a disabled boundary, a fill and a border-border utility (self-check)', () => {
    expect(matches(DISABLED_BORDER, 'disabled:border-border aria-disabled:border-border group-disabled/checkbox:border-border')).toHaveLength(3);
    expect(matches(DISABLED_BORDER, 'border-b border-border border-control')).toHaveLength(0);
    expect(matches(BORDER_FILL, 'h-px bg-border')).toHaveLength(1);
    expect(matches(BORDER_UTILITY, 'border-b border-border hover:border-border border-control')).toHaveLength(2);
  });

  // @spec UI-DS-TOKEN-045
  it('never draws a disabled control boundary with --border', () => {
    const out = [];
    for (const f of codeFiles()) for (const hit of matches(DISABLED_BORDER, f.text)) out.push(`${f.rel}: ${hit}`);
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-045
  it('uses --border as a fill only for the menu separator', () => {
    const out = [];
    for (const f of codeFiles()) {
      if (f.rel === 'src/ui/DropdownMenu.jsx') continue;
      for (const hit of matches(BORDER_FILL, f.text)) out.push(`${f.rel}: ${hit}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-045
  it('draws control boundaries with --border-control and never with --border', () => {
    for (const rel of CONTROL_PRIMITIVES) {
      expect(readRepoFile(rel), `${rel} uses border-control`).toMatch(/(?<![\w-])border-control(?![\w-])/);
    }
    for (const rel of PURE_CONTROLS) {
      expect(matches(BORDER_UTILITY, stripComments(readRepoFile(rel))), rel).toEqual([]);
      expect(stripComments(readRepoFile(rel)), rel).not.toMatch(/var\(--border\)/);
    }
    // Textarea's one --border is the outline of its slash-insert list, a raised e2 panel like the
    // Select and Combobox popups (UI-DS, Slash insert); the field boundary itself never uses it.
    const textarea = stripComments(readRepoFile('src/ui/Textarea.jsx'));
    expect(matches(BORDER_UTILITY, textarea), 'src/ui/Textarea.jsx').toEqual(['border-border']);
    expect(textarea).toMatch(/border border-border bg-surface-raised[^"]*shadow-e2/);
    expect(textarea).not.toMatch(/var\(--border\)/);
  });

  // @spec UI-DS-TOKEN-045
  it('reads var(--border) in CSS only for the token mapping and the base layer default border colour', () => {
    const out = [];
    for (const f of cssFiles()) {
      for (const line of f.text.split('\n')) {
        if (!/var\(--border\)/.test(line)) continue;
        if (/^\s*--color-border:\s*var\(--border\);\s*$/.test(line)) continue;
        if (/^\s*border-color:\s*var\(--border\);\s*$/.test(line)) continue;
        out.push(`${f.rel}: ${line.trim()}`);
      }
    }
    expect(out).toEqual([]);
  });
});

describe('--text-disabled: disabled controls only', () => {
  // @spec UI-DS-TOKEN-045
  it('the scan passes disabled states and catches other uses (self-check)', () => {
    expect(misusedTextDisabled("cn('text-disabled'); x = 'hover:text-disabled'")).toHaveLength(2);
    expect(misusedTextDisabled("cn('placeholder:text-disabled data-placeholder:text-disabled')")).toHaveLength(2);
    expect(
      misusedTextDisabled(
        "cn('disabled:text-disabled aria-disabled:text-disabled data-[disabled]:text-disabled group-disabled/checkbox:text-disabled', disabled && 'text-disabled', unavailable && 'cursor-not-allowed text-disabled')",
      ),
    ).toHaveLength(0);
  });

  // @spec UI-DS-TOKEN-045
  it('uses --text-disabled only in the UI-DS-TOKEN-010 disabled states', () => {
    const out = [];
    let seen = 0;
    for (const f of codeFiles()) {
      seen += matches(TEXT_DISABLED, f.text).length;
      for (const hit of misusedTextDisabled(f.text)) out.push(`${f.rel}: ${hit}`);
    }
    // Button, Checkbox, Combobox and DropdownMenu style a disabled state.
    expect(seen).toBeGreaterThanOrEqual(4);
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-045
  it('never colours placeholder-like text with --text-disabled, in classes or in CSS', () => {
    const out = [];
    for (const f of codeFiles()) {
      for (const hit of matches(/(?<![\w-])(?:[\w\-[\]=/]+:)*(?:placeholder|data-placeholder):text-disabled(?![\w-])/g, f.text)) {
        out.push(`${f.rel}: ${hit}`);
      }
    }
    for (const f of cssFiles()) {
      for (const m of f.text.matchAll(/([^{}]*)\{([^}]*)\}/g)) {
        if (/placeholder/.test(m[1]) && /var\(--text-disabled\)/.test(m[2])) out.push(`${f.rel}: ${m[1].trim()}`);
      }
    }
    expect(out).toEqual([]);
  });
});
