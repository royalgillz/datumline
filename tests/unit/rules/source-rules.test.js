// @vitest-environment node
// Source rules over the Groundline client files (src/ without the V1.103
// client files, plus web/). Each rule is first checked against known-bad and
// known-good snippets, then run over the real files.
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { REPO_ROOT, repoPath, listGroundlineFiles, stripComments, relFromRepo, toPosix, V1103_IMPORT_TARGETS } from '../helpers/tokens-theme-build.js';

const EM_DASH = String.fromCharCode(0x2014);

const files = () => listGroundlineFiles().map(({ abs, rel }) => ({ abs, rel, text: readFileSync(abs, 'utf8') }));
const codeFiles = () => files().filter((f) => /\.(js|jsx)$/.test(f.rel));

// --- rule matchers ---------------------------------------------------------

const HEX = /(?<![\w&#/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const PALETTE_NAMES = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const PALETTE_PREFIXES = 'bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|shadow|accent|caret|placeholder|inset-shadow|inset-ring';
const PALETTE = new RegExp(`(?<![\\w-])(?:[\\w-]+:)*(?:${PALETTE_PREFIXES})-(?:(?:${PALETTE_NAMES})-(?:50|[1-9]00|950)|black|white)(?:\\/\\d+)?(?![\\w-])`, 'g');
// Date and time formatting. A bare toLocaleString() or one given date or time
// options formats a date; toLocaleString("en-US") on a count does not.
const DATE_FORMAT = /\.toLocale(?:Date|Time)String\s*\(|\.toLocaleString\(\s*\)|\.toLocaleString\([^)]*(?:timeZone|dateStyle|timeStyle|hour|minute|month|weekday)|\bIntl\.(?:DateTimeFormat|RelativeTimeFormat)\b|\.to(?:Date|Time|UTC|GMT)String\s*\(/g;
const UNDERSCORE_TO_TEXT = /\.replace(?:All)?\(\s*(?:(['"`])_\1|\/_\/g?)\s*,|\.split\(\s*(['"`])_\2\s*\)\s*\.join\(/g;
const RAW_CONTROL = /<(?:button|input|select|textarea)\b|createElement\(\s*(['"`])(?:button|input|select|textarea)\1/g;
const ACCENT_USE = /var\(--accent\)|(?<![\w-])(?:[\w-]+:)*(?:bg|text|border|fill|stroke|ring|outline|from|via|to|decoration)-accent(?![\w-])/g;
// Colour functions and arbitrary colour utilities: a colour written as a
// value instead of a token.
const COLOUR_LITERAL = /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color-mix)\(|(?<![\w-])(?:[\w-]+:)*(?:bg|text|border(?:-[trblxyse])?|fill|stroke|ring|outline|shadow|from|via|to|decoration|caret|accent|placeholder|divide)-\[[^\]]*\]/g;
// Tailwind's default shadow scale and arbitrary shadows; only shadow-e0..e3
// (the elevation tokens) and shadow-none may be used.
const DEFAULT_SHADOW = /(?<![\w-])(?:[\w-]+:)*shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner|\[[^\]]*\])(?![\w-])/g;
// Margin, padding, gap and space utilities off the 4 px scale (4, 8, 12, 16,
// 20, 24, 32, 40, 48, 64 px, that is 1, 2, 3, 4, 5, 6, 8, 10, 12, 16).
const SPACING_UTILITY = /(?<![\w-])(?:[\w-]+:)*-?(?:m|mx|my|mt|mr|mb|ml|ms|me|p|px|py|pt|pr|pb|pl|ps|pe|gap|gap-x|gap-y|space-x|space-y)-([\w.]+|\[[^\]]*\])(?![\w-])/g;
const ON_SCALE_STEPS = new Set(['0', '1', '2', '3', '4', '5', '6', '8', '10', '12', '16', 'auto']);
const offScaleSpacing = (text) =>
  [...text.matchAll(new RegExp(SPACING_UTILITY.source, 'g'))].filter((m) => !ON_SCALE_STEPS.has(m[1])).map((m) => m[0]);
// --border on a disabled control boundary, and --border as a fill.
const DISABLED_BORDER = /(?<![\w-])(?:[\w-]+:)*(?:disabled|aria-disabled|data-disabled|data-\[disabled[^\]]*\]|group-disabled(?:\/[\w-]+)?|peer-disabled(?:\/[\w-]+)?):border-border(?![\w-])/g;
const BORDER_FILL = /(?<![\w-])(?:[\w-]+:)*bg-border(?![\w-])/g;
// --text-disabled is for disabled controls only: as a utility it must sit
// under a disabled variant, or in a class string applied only while the
// control is disabled or unavailable. Placeholder-like text uses --text-muted.
const TEXT_DISABLED = /(?<![\w-])((?:[\w\-[\]=/]+:)*)text-disabled(?![\w-])/g;
const DISABLED_VARIANT = /(?:^|:)(?:disabled|aria-disabled|data-disabled|data-\[disabled[^\]]*\]|group-disabled(?:\/[\w-]+)?|peer-disabled(?:\/[\w-]+)?|group-data-\[disabled[^\]]*\](?:\/[\w-]+)?):$/;
// A text colour utility under a placeholder variant (input placeholders and
// the data-placeholder state of the Select and Combobox triggers).
const PLACEHOLDER_TEXT = /(?<![\w-])(?:[\w\-[\]=/]+:)*(?:placeholder|data-placeholder):text-(?!xs|sm|base|lg|xl|\d)([\w-]+)(?![\w-])/g;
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

const IMPORT_SPECIFIERS = /(?:import|export)\s[^'"`;]*?from\s*(['"])([^'"]+)\1|import\s*\(\s*(['"])([^'"]+)\3\s*\)|import\s*(['"])([^'"]+)\5|require\(\s*(['"])([^'"]+)\7\s*\)/g;

// V1.103 files covered by the byte-for-byte baseline. server/data.json and
// server/test-users.json are written by the V1.103 server and setup script at
// run time, so their content is not part of the baseline.
const V1103_BASELINE_ROOTS = ['index.html', 'vite.config.js', 'src/main.jsx', 'src/App.jsx', 'src/lib', 'src/components', 'server/index.cjs', 'scripts/hash-users.cjs'];

function v1103Hashes() {
  const out = {};
  const walk = (rel) => {
    const abs = path.join(REPO_ROOT, rel);
    if (statSync(abs).isDirectory()) {
      for (const name of readdirSync(abs)) walk(`${rel}/${name}`);
    } else {
      out[rel] = createHash('sha256').update(readFileSync(abs)).digest('hex');
    }
  };
  for (const rel of V1103_BASELINE_ROOTS) walk(rel);
  return out;
}

function matches(re, text) {
  return [...text.matchAll(new RegExp(re.source, re.flags))].map((m) => m[0]);
}

function importSpecifiers(text) {
  return [...text.matchAll(new RegExp(IMPORT_SPECIFIERS.source, 'g'))].map((m) => m[2] ?? m[4] ?? m[6] ?? m[8]);
}

function resolveSpecifier(spec, fromAbs) {
  if (spec.startsWith('@/')) return relFromRepo(path.join(repoPath('src'), spec.slice(2)));
  if (spec.startsWith('.')) return relFromRepo(path.resolve(path.dirname(fromAbs), spec));
  if (spec.startsWith('/')) return toPosix(spec.slice(1));
  return null;
}

function importsV1103(spec, fromAbs) {
  const rel = resolveSpecifier(spec, fromAbs);
  if (!rel) return false;
  const bare = rel.replace(/\.(jsx?|cjs|mjs)$/, '');
  return V1103_IMPORT_TARGETS.some((t) => {
    const tb = t.replace(/\.(jsx?|cjs|mjs)$/, '');
    return bare === tb || rel === t || rel.startsWith(`${t}/`);
  });
}

// Guards against a vacuous pass: a negative scan over an empty or missing
// tree finds nothing, so each scan must cover at least this many files.
const MIN_SCANNED_FILES = 20;

function covered(list, min, what) {
  expect(list.length, `${what}: files scanned`).toBeGreaterThanOrEqual(min);
  return list;
}

function violations(filterFn, re, transform = (t) => t, min = MIN_SCANNED_FILES) {
  const out = [];
  for (const f of covered(files().filter(filterFn), min, String(re).slice(0, 40))) {
    for (const hit of matches(re, transform(f.text))) out.push(`${f.rel}: ${hit}`);
  }
  return out;
}

// --- matcher self-checks ---------------------------------------------------

describe('rule matchers', () => {
  // @spec UI-DS-BUILD-027, UI-DS-TOKEN-003
  it('detect raw hex colours and Tailwind palette classes, and pass tokens, hash routes and ids', () => {
    expect(matches(HEX, "color: '#0F5E6E'; c = '#fff'; x = '#FFFFFF80'")).toHaveLength(3);
    expect(matches(HEX, "href='#/dev/gallery' id='#main-content' 'EV-1034' '&#1234;'")).toHaveLength(0);
    expect(matches(PALETTE, 'className="bg-slate-50 text-gray-700 hover:border-red-500 text-white bg-black/50"')).toHaveLength(5);
    expect(matches(PALETTE, 'className="bg-surface text-muted border-control text-status-danger-fg"')).toHaveLength(0);
  });

  // @spec UI-DS-BUILD-027
  it('detect dates formatted by hand, keys turned into text, raw controls, em dashes and V1.103 imports', () => {
    expect(matches(DATE_FORMAT, 'd.toLocaleString(); d.toLocaleDateString("en-US"); new Intl.DateTimeFormat("en-US")')).toHaveLength(3);
    expect(matches(DATE_FORMAT, 'formatDateTime(iso, { timeZone }); count.toLocaleString("en-US")')).toHaveLength(0);
    expect(matches(UNDERSCORE_TO_TEXT, 'k.replaceAll("_", " "); k.replace(/_/g, " "); k.split("_").join(" ")')).toHaveLength(3);
    expect(matches(UNDERSCORE_TO_TEXT, 'label(STATUS_LABELS, key)')).toHaveLength(0);
    expect(matches(RAW_CONTROL, '<button type="button"> <input /> <select> <textarea>')).toHaveLength(4);
    expect(matches(RAW_CONTROL, '<Button> <Input /> <Select> <Textarea>')).toHaveLength(0);
    expect(`a ${EM_DASH} b`.includes(EM_DASH)).toBe(true);
    const from = repoPath('src/ui/Example.jsx');
    expect(importsV1103('../App.jsx', from)).toBe(true);
    expect(importsV1103('@/components/ui/button', from)).toBe(true);
    expect(importsV1103('../lib/api.js', from)).toBe(true);
    expect(importsV1103('../main', from)).toBe(true);
    expect(importsV1103('../../server/index.cjs', from)).toBe(true);
    expect(importsV1103('./Button.jsx', from)).toBe(false);
    expect(importsV1103('@/app/main.jsx', from)).toBe(false);
    expect(importSpecifiers("import a from '../App.jsx';\nimport('@/lib/api.js');\nimport './x.css';\nexport { b } from \"./b.js\";")).toEqual(['../App.jsx', '@/lib/api.js', './x.css', './b.js']);
  });

  // @spec UI-DS-TOKEN-003
  it('detect colour functions and arbitrary colour utilities, and pass token utilities and arbitrary sizes', () => {
    expect(matches(COLOUR_LITERAL, "bg-[var(--scrim,rgb(19_33_43/0.48))] c = 'rgba(0,0,0,.5)' hsl(10 20% 30%) oklch(0.5 0.1 200) text-[#fff] border-[red]")).toHaveLength(6);
    expect(matches(COLOUR_LITERAL, "bg-text/48 dark:bg-bg/48 text-muted max-h-[calc(100dvh-2rem)] before:w-[3px] shadow-e2")).toHaveLength(0);
  });

  // @spec UI-DS-STYLE-012, UI-DS-TOKEN-033
  it('detect default and arbitrary shadows, and pass the elevation tokens', () => {
    expect(matches(DEFAULT_SHADOW, 'shadow-md focus:shadow-lg shadow-[0_1px_2px_black] shadow-sm')).toHaveLength(4);
    expect(matches(DEFAULT_SHADOW, 'shadow-e0 shadow-e1 hover:shadow-e2 shadow-e3 shadow-none')).toHaveLength(0);
  });

  // @spec UI-DS-STYLE-007
  it('detect margin, padding and gap utilities off the 4 px scale, and pass on-scale ones', () => {
    expect(offScaleSpacing('mt-0.5 -mb-px px-2.5 gap-7 p-[3px] sm:py-1.5 space-y-9')).toHaveLength(7);
    expect(offScaleSpacing('mt-1 -mx-1 px-3 py-2 gap-x-6 gap-y-3 mx-auto sm:p-6 m-0 space-y-4 -my-1')).toHaveLength(0);
    // Positioning offsets and sizes are not spacing.
    expect(offScaleSpacing("after:-inset-px h-5 w-[3px] translate-x-0.5 size-3.5")).toHaveLength(0);
  });

  // @spec UI-DS-TOKEN-006, UI-DS-TOKEN-007
  it('detect --border on disabled control boundaries and as a fill', () => {
    expect(matches(DISABLED_BORDER, 'disabled:border-border aria-disabled:border-border group-disabled/checkbox:border-border')).toHaveLength(3);
    expect(matches(DISABLED_BORDER, 'border-b border-border disabled:bg-bg border-control')).toHaveLength(0);
    expect(matches(BORDER_FILL, 'h-px bg-border')).toHaveLength(1);
    expect(matches(BORDER_FILL, 'border-border bg-bg')).toHaveLength(0);
  });

  // @spec UI-DS-TOKEN-010, UI-DS-TOKEN-051
  it('detect --text-disabled outside disabled use, placeholders included', () => {
    expect(misusedTextDisabled("cn('text-disabled'); x = 'hover:text-disabled'")).toHaveLength(2);
    expect(misusedTextDisabled("cn('placeholder:text-disabled data-placeholder:text-disabled')")).toHaveLength(2);
    expect(
      misusedTextDisabled(
        "cn('disabled:text-disabled aria-disabled:text-disabled data-[disabled]:text-disabled group-disabled/checkbox:text-disabled', disabled && 'text-disabled', unavailable && 'cursor-not-allowed text-disabled')",
      ),
    ).toHaveLength(0);
  });

  // @spec UI-DS-TOKEN-051
  it('detect placeholder text colours other than --text-muted', () => {
    const colours = (text) => [...text.matchAll(new RegExp(PLACEHOLDER_TEXT.source, 'g'))].map((m) => m[1]);
    expect(colours("cn('placeholder:text-disabled data-placeholder:text-text placeholder:text-muted data-placeholder:text-muted')")).toEqual([
      'disabled',
      'text',
      'muted',
      'muted',
    ]);
    expect(colours("cn('placeholder:text-sm text-muted')")).toEqual([]);
  });
});

// --- rules over the Groundline files ---------------------------------------

describe('Groundline source rules', () => {
  // @spec UI-DS-BUILD-023
  it('keeps Groundline client code in the named src/ folders, with no other top-level file or folder', () => {
    for (const dir of ['src/app', 'src/ui', 'src/shell', 'src/domain']) {
      expect(existsSync(repoPath(dir)) && statSync(repoPath(dir)).isDirectory(), `${dir}/ exists`).toBe(true);
    }
    // V1.103 entries, then the Groundline folders the workspace-ui design
    // names (app, ui, shell, domain, data) and its screen folders.
    const allowedFiles = new Set(['App.jsx', 'main.jsx']);
    const allowedDirs = new Set(['lib', 'components', 'app', 'ui', 'shell', 'domain', 'data', 'work', 'evaluation', 'scoring', 'insights', 'recurrence', 'governance', 'admin']);
    const unexpected = readdirSync(repoPath('src')).filter((n) => {
      const isDir = statSync(path.join(repoPath('src'), n)).isDirectory();
      return isDir ? !allowedDirs.has(n) : !allowedFiles.has(n);
    });
    expect(unexpected).toEqual([]);
  });

  // @spec UI-DS-BUILD-002, UI-DS-BUILD-023
  it('leaves every V1.103 file byte-identical to the recorded baseline, with no file added or removed', () => {
    const baseline = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests/unit/build/v1103-baseline.json'), 'utf8'));
    expect(baseline.algorithm).toBe('sha256');
    const current = v1103Hashes();
    expect(Object.keys(current).length, 'V1.103 files hashed').toBeGreaterThanOrEqual(10);
    expect(Object.keys(current).sort()).toEqual(Object.keys(baseline.files).sort());
    const changed = Object.keys(current).filter((rel) => current[rel] !== baseline.files[rel]);
    expect(changed).toEqual([]);
  });

  // @spec UI-DS-TOKEN-003, UI-DS-BUILD-027
  it('uses no raw hex colour outside src/ui/tokens.css', () => {
    expect(listGroundlineFiles().some((f) => f.rel === 'src/ui/tokens.css'), 'tokens.css exists').toBe(true);
    const out = violations((f) => f.rel !== 'src/ui/tokens.css' && !f.rel.startsWith('web/public/brand/'), HEX, stripComments);
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-003, UI-DS-BUILD-027
  it('uses no Tailwind palette class', () => {
    expect(violations(() => true, PALETTE)).toEqual([]);
  });

  // @spec UI-DS-TOKEN-003
  it('writes no colour as a value (colour functions or arbitrary colour utilities) outside src/ui/tokens.css', () => {
    expect(violations((f) => f.rel !== 'src/ui/tokens.css' && !f.rel.startsWith('web/public/brand/'), COLOUR_LITERAL, stripComments)).toEqual([]);
  });

  // @spec UI-DS-STYLE-012, UI-DS-TOKEN-033
  it('uses only the elevation tokens shadow-e0..e3 (or shadow-none) in src/ui, src/app, src/work, src/evaluation, src/scoring, src/insights, src/admin, src/governance, src/recurrence and web', () => {
    // src/shell is held to the same rule by its own segment.
    const inScope = (f) => ['src/ui/', 'src/app/', 'src/work/', 'src/evaluation/', 'src/scoring/', 'src/insights/', 'src/admin/', 'src/governance/', 'src/recurrence/', 'web/'].some((dir) => f.rel.startsWith(dir));
    expect(violations(inScope, DEFAULT_SHADOW, stripComments)).toEqual([]);
  });

  // @spec UI-DS-STYLE-007
  it('uses only on-scale margin, padding and gap utilities', () => {
    const out = [];
    for (const f of covered(files().filter((x) => /\.(js|jsx|html)$/.test(x.rel)), MIN_SCANNED_FILES, 'spacing')) {
      for (const hit of offScaleSpacing(stripComments(f.text))) out.push(`${f.rel}: ${hit}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-006, UI-DS-TOKEN-007
  it('keeps --border for dividers: never a disabled control boundary, and a fill only for the menu separator', () => {
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel), DISABLED_BORDER, stripComments)).toEqual([]);
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel) && f.rel !== 'src/ui/DropdownMenu.jsx', BORDER_FILL, stripComments)).toEqual([]);
  });

  // @spec UI-DS-TOKEN-010
  it('uses --text-disabled only for disabled controls', () => {
    const out = [];
    for (const f of covered(codeFiles(), MIN_SCANNED_FILES, 'text-disabled')) {
      for (const hit of misusedTextDisabled(stripComments(f.text))) out.push(`${f.rel}: ${hit}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-TOKEN-051
  it('colours every placeholder-like text with --text-muted', () => {
    const out = [];
    let seen = 0;
    for (const f of codeFiles()) {
      for (const m of stripComments(f.text).matchAll(new RegExp(PLACEHOLDER_TEXT.source, 'g'))) {
        seen += 1;
        if (m[1] !== 'muted') out.push(`${f.rel}: ${m[0]}`);
      }
    }
    // Input, Select and the Combobox trigger and search field style a placeholder state.
    expect(seen).toBeGreaterThanOrEqual(4);
    expect(out).toEqual([]);
  });

  // @spec UI-DS-STYLE-021
  it('uses the nav-label style only for the sidebar group labels (and its gallery specimen)', () => {
    const NAV_LABEL = /(?<![\w-])(?:[\w-]+:)*(?:nav-label|text-nav-label)(?![\w-])/g;
    const allowed = (rel) => rel === 'src/shell/Sidebar.jsx' || rel.startsWith('src/ui/dev/');
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel) && !allowed(f.rel), NAV_LABEL, stripComments)).toEqual([]);
  });

  // @spec UI-DS-TOKEN-014
  it('uses the --accent token only in the token files, the brand mark and the dev gallery, never as text colour', () => {
    const allowedAccent = (rel) =>
      ['src/ui/tokens.css', 'src/ui/index.css', 'src/ui/tokenPairs.js', 'src/ui/BrandMark.jsx'].includes(rel) || rel.startsWith('src/ui/dev/');
    expect(violations((f) => !allowedAccent(f.rel), ACCENT_USE, stripComments)).toEqual([]);
    expect(violations(() => true, /(?<![\w-])(?:[\w-]+:)*text-accent(?![\w-])/g)).toEqual([]);
  });

  // src/domain/dates.js holds DATA's formatterFor, the one cached
  // Intl.DateTimeFormat per zone and options shared by time-zone arithmetic and
  // display formatting; it formats nothing itself (data-platform design, Shared
  // Domain Module, Date helpers; DATA-DOMAIN-013).
  // @spec UI-DS-BUILD-027
  it('formats no date or time outside src/ui/format.js', () => {
    const exempt = new Set(['src/ui/format.js', 'src/domain/dates.js']);
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel) && !exempt.has(f.rel), DATE_FORMAT, stripComments)).toEqual([]);
  });

  // @spec UI-DS-BUILD-027
  it('never turns a key into text by replacing underscores', () => {
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel), UNDERSCORE_TO_TEXT, stripComments)).toEqual([]);
  });

  // @spec UI-DS-BUILD-027
  it('renders no raw button, input, select or textarea element outside src/ui/', () => {
    expect(violations((f) => /\.(js|jsx)$/.test(f.rel) && !f.rel.startsWith('src/ui/'), RAW_CONTROL, stripComments, 10)).toEqual([]);
  });

  // @spec UI-DS-BUILD-027
  it('contains no em dash character', () => {
    const groundlineConfigs = ['vite.web.config.js', 'vitest.config.js', 'playwright.config.js'].map((rel) => ({ rel, text: readFileSync(path.join(REPO_ROOT, rel), 'utf8') }));
    const offenders = [...covered(files(), MIN_SCANNED_FILES, 'em dash'), ...groundlineConfigs].filter((f) => f.text.includes(EM_DASH)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-BUILD-002, UI-DS-BUILD-023, UI-DS-BUILD-027
  it('imports nothing from the V1.103 files', () => {
    const out = [];
    for (const f of covered(codeFiles(), MIN_SCANNED_FILES, 'V1.103 imports')) {
      for (const spec of importSpecifiers(f.text)) if (importsV1103(spec, f.abs)) out.push(`${f.rel}: ${spec}`);
    }
    for (const f of covered(files().filter((x) => x.rel.endsWith('.html')), 1, 'HTML entry')) {
      for (const m of f.text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) if (importsV1103(m[1], f.abs)) out.push(`${f.rel}: ${m[1]}`);
    }
    expect(out).toEqual([]);
  });

  // @spec UI-DS-BUILD-002
  it('reuses no V1.103 markup: no Tailwind CDN script and no V1.103 product title in Groundline files', () => {
    const offenders = covered(files(), MIN_SCANNED_FILES, 'V1.103 markup')
      .filter((f) => /cdn\.tailwindcss\.com|CARE NETWORK QA Local Test/.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});
