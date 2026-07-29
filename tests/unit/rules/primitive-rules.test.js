// Source rules for the primitives: every primitive lives in src/ui and
// composes classes with cn(); Radix (radix-ui) and cmdk are the only
// accessible-primitive libraries; no raw button, input, select or textarea
// element appears in Groundline code outside src/ui.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const srcDir = path.join(repoRoot, 'src');
const uiDir = path.join(srcDir, 'ui');

// V1.103 client files under src/: never scanned and never edited.
const V1103_ENTRIES = new Set(['App.jsx', 'main.jsx', 'components', 'lib']);

// Module map (slice 1): primitive file -> named exports.
const PRIMITIVES = {
  'Button.jsx': ['Button', 'IconButton'],
  'Spinner.jsx': ['Spinner'],
  'Skeleton.jsx': ['Skeleton'],
  'Card.jsx': ['Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent', 'CardFooter'],
  'PageHeader.jsx': ['PageHeader'],
  'Field.jsx': ['Field', 'Label', 'FieldHint', 'FieldError', 'useField'],
  'Input.jsx': ['Input'],
  'Textarea.jsx': ['Textarea'],
  'DateTimeInput.jsx': ['DateTimeInput', 'DateInput'],
  'Select.jsx': ['Select'],
  'Combobox.jsx': ['Combobox'],
  'RadioGroup.jsx': ['RadioGroup', 'RadioGroupItem', 'SegmentedControl'],
  'Checkbox.jsx': ['Checkbox'],
  'Switch.jsx': ['Switch'],
  'Tabs.jsx': ['Tabs', 'TabsList', 'TabsTrigger', 'TabsContent'],
  'Dialog.jsx': ['Dialog', 'ConfirmDialog'],
  'Sheet.jsx': ['Sheet'],
  'Popover.jsx': ['Popover', 'PopoverTrigger', 'PopoverContent'],
  'DropdownMenu.jsx': [
    'DropdownMenu',
    'DropdownMenuTrigger',
    'DropdownMenuContent',
    'DropdownMenuItem',
    'DropdownMenuLabel',
    'DropdownMenuSeparator',
    'DropdownMenuRadioGroup',
    'DropdownMenuRadioItem',
  ],
  'Tooltip.jsx': ['TooltipProvider', 'Tooltip'],
  'Toast.jsx': ['ToastProvider', 'useToast'],
  'Banner.jsx': ['Banner'],
  'EmptyState.jsx': ['EmptyState'],
  'PreservedText.jsx': ['PreservedText'],
  'EntityLink.jsx': ['EntityLink'],
  'DateTime.jsx': ['DateTime'],
  'Encounter.jsx': ['Encounter'],
  'Score.jsx': ['Score'],
  'MrnText.jsx': ['MrnText'],
  'Kbd.jsx': ['Kbd'],
  'BrandMark.jsx': ['BrandMark', 'BrandTile'],
  'ClassificationBadge.jsx': ['ClassificationBadge'],
  'SeverityBadge.jsx': ['SeverityBadge'],
  'StatusPill.jsx': ['StatusPill'],
  'FlagTag.jsx': ['FlagTag'],
};

// Primitives the design builds on Radix, and those built on cmdk.
const RADIX_PRIMITIVES = [
  'Select.jsx',
  'Dialog.jsx',
  'Sheet.jsx',
  'Popover.jsx',
  'DropdownMenu.jsx',
  'Tabs.jsx',
  'RadioGroup.jsx',
  'Checkbox.jsx',
  'Switch.jsx',
  'Tooltip.jsx',
];
const CMDK_PRIMITIVES = ['Combobox.jsx'];

// Accessible-primitive libraries other than radix-ui and cmdk.
const FORBIDDEN_PRIMITIVE_LIBRARIES = [
  'react-aria',
  'react-aria-components',
  'react-stately',
  '@react-aria/',
  '@headlessui/react',
  '@ariakit/react',
  'ariakit',
  '@reach/',
  '@mui/base',
  '@mui/material',
  '@base-ui-components/react',
  '@base-ui/react',
  '@chakra-ui/',
  '@mantine/',
  '@ark-ui/react',
  '@zag-js/',
  'downshift',
  'react-select',
  'reakit',
  '@szhsin/react-menu',
  '@floating-ui/react',
];

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(jsx?|mjs|tsx?)$/.test(entry)) out.push(full);
  }
  return out;
}

// Groundline source files outside src/ui (src/app, src/shell, src/domain,
// src/data and the screen folders of later slices).
function groundlineFilesOutsideUi() {
  if (!existsSync(srcDir)) return [];
  return readdirSync(srcDir)
    .filter((entry) => !V1103_ENTRIES.has(entry) && entry !== 'ui')
    .flatMap((entry) => {
      const full = path.join(srcDir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
}

function uiPrimitiveFiles() {
  return walk(uiDir).filter((f) => f.endsWith('.jsx') && !f.includes(`${path.sep}dev${path.sep}`));
}

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function importsOf(code) {
  const specs = [];
  const re = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|import\s+|require\(\s*)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(code))) specs.push(m[1]);
  return specs;
}

const RAW_ELEMENT = /<(button|input|select|textarea)(?=[\s/>])/;
const RAW_CREATE_ELEMENT = /createElement\(\s*['"](button|input|select|textarea)['"]/;

function rel(file) {
  return path.relative(repoRoot, file).split(path.sep).join('/');
}

describe('primitive source rules', () => {
  // @spec UI-DS-PRIM-001
  it('places every primitive of the module map in src/ui', () => {
    const missing = Object.keys(PRIMITIVES).filter((file) => !existsSync(path.join(uiDir, file)));
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-PRIM-001
  it('defines each primitive export in its own src/ui file and re-exports it from src/ui/index.js', () => {
    const indexFile = path.join(uiDir, 'index.js');
    expect(existsSync(indexFile)).toBe(true);
    const index = readFileSync(indexFile, 'utf8');
    const problems = [];
    for (const [file, names] of Object.entries(PRIMITIVES)) {
      const full = path.join(uiDir, file);
      const code = existsSync(full) ? readFileSync(full, 'utf8') : '';
      for (const name of names) {
        const defined = new RegExp(
          `export\\s+(?:const|function|class|let)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`,
        ).test(code);
        if (!defined) problems.push(`${file} does not export ${name}`);
        if (!new RegExp(`\\b${name}\\b`).test(index)) problems.push(`index.js does not re-export ${name}`);
      }
    }
    expect(/\bcn\b/.test(index)).toBe(true);
    expect(problems).toEqual([]);
  });

  // @spec UI-DS-PRIM-001
  it('defines no primitive outside src/ui', () => {
    const files = groundlineFilesOutsideUi();
    // Guard against a vacuous pass on an empty tree: src/app, src/shell and
    // src/domain hold well over ten files from slice 1 on.
    expect(files.length, 'files scanned outside src/ui').toBeGreaterThanOrEqual(10);
    const names = Object.values(PRIMITIVES).flat();
    const offenders = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      for (const name of names) {
        if (new RegExp(`(?:function|const|class|let)\\s+${name}\\s*[=(<{]`).test(code)) {
          offenders.push(`${rel(file)} defines ${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-PRIM-002
  it('composes classes with cn() in every src/ui primitive that sets a className', () => {
    const files = uiPrimitiveFiles();
    expect(files.length).toBeGreaterThanOrEqual(Object.keys(PRIMITIVES).length);
    const offenders = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      if (!/className/.test(code)) continue;
      const importsCn = importsOf(code).some((spec) => /(^|\/)cn(\.js)?$/.test(spec));
      if (!importsCn) offenders.push(`${rel(file)} sets className without importing cn`);
      if (!/\bcn\(/.test(code)) offenders.push(`${rel(file)} never calls cn()`);
      // Classes concatenated by hand instead of merged by cn().
      if (/className=\{\s*`[^`]*\$\{/.test(code)) offenders.push(`${rel(file)} builds className with a template literal`);
      if (/className=\{\s*['"][^'"]*['"]\s*\+/.test(code)) offenders.push(`${rel(file)} builds className with +`);
    }
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-PRIM-002
  it('defines cn as twMerge(clsx(...))', () => {
    const file = path.join(uiDir, 'cn.js');
    expect(existsSync(file)).toBe(true);
    const code = readFileSync(file, 'utf8');
    expect(importsOf(code)).toEqual(expect.arrayContaining(['clsx', 'tailwind-merge']));
    expect(code).toMatch(/twMerge\(\s*clsx\(/);
  });

  // @spec UI-DS-PRIM-016
  it('depends on radix-ui and cmdk and on no second accessible-primitive library', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps['radix-ui']).toBeTruthy();
    expect(deps.cmdk).toBeTruthy();
    const forbidden = Object.keys(deps).filter((name) =>
      FORBIDDEN_PRIMITIVE_LIBRARIES.some((lib) => (lib.endsWith('/') ? name.startsWith(lib) : name === lib)),
    );
    expect(forbidden).toEqual([]);
  });

  // @spec UI-DS-PRIM-016
  it('builds Select, Dialog, Sheet, Popover, DropdownMenu, Tabs, RadioGroup, Checkbox, Switch and Tooltip on radix-ui', () => {
    const offenders = [];
    for (const file of RADIX_PRIMITIVES) {
      const full = path.join(uiDir, file);
      if (!existsSync(full)) {
        offenders.push(`${file} is missing`);
        continue;
      }
      const specs = importsOf(readFileSync(full, 'utf8'));
      // Directly from radix-ui, or from a sibling primitive that is itself Radix-based.
      const radix = specs.some(
        (s) =>
          s === 'radix-ui' ||
          s.startsWith('radix-ui/') ||
          RADIX_PRIMITIVES.some((p) => s.replace(/^\.\/|^@\/ui\//, '') === p.replace('.jsx', '')),
      );
      if (!radix) offenders.push(`${file} does not build on radix-ui`);
    }
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-PRIM-016
  it('builds Combobox on cmdk inside a Radix Popover', () => {
    for (const file of CMDK_PRIMITIVES) {
      const full = path.join(uiDir, file);
      expect(existsSync(full)).toBe(true);
      const specs = importsOf(readFileSync(full, 'utf8'));
      expect(specs).toContain('cmdk');
      expect(
        specs.some((s) => s === 'radix-ui' || /(^|\/)Popover(\.jsx)?$/.test(s)),
      ).toBe(true);
    }
  });

  // @spec UI-DS-PRIM-016
  it('imports no second accessible-primitive library anywhere in Groundline code', () => {
    const files = [...walk(uiDir), ...groundlineFilesOutsideUi()];
    // Guard against a vacuous pass: the scan must cover the slice 1 tree.
    expect(files.length, 'files scanned').toBeGreaterThanOrEqual(20);
    const offenders = [];
    for (const file of files) {
      for (const spec of importsOf(readFileSync(file, 'utf8'))) {
        const bad = FORBIDDEN_PRIMITIVE_LIBRARIES.some((lib) =>
          lib.endsWith('/') ? spec.startsWith(lib) : spec === lib || spec.startsWith(`${lib}/`),
        );
        if (bad) offenders.push(`${rel(file)} imports ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-PRIM-017
  it('detects raw button, input, select and textarea elements (rule self-check)', () => {
    expect(RAW_ELEMENT.test('<button onClick={go}>Go</button>')).toBe(true);
    expect(RAW_ELEMENT.test('<input type="text" />')).toBe(true);
    expect(RAW_ELEMENT.test('<select>')).toBe(true);
    expect(RAW_ELEMENT.test('<textarea rows={3} />')).toBe(true);
    expect(RAW_CREATE_ELEMENT.test("createElement('button', null)")).toBe(true);
    expect(RAW_ELEMENT.test('<Button>Save</Button>')).toBe(false);
    expect(RAW_ELEMENT.test('<Input />')).toBe(false);
    expect(RAW_ELEMENT.test('<inputGroup>')).toBe(false);
  });

  // @spec UI-DS-PRIM-017
  it('renders no raw button, input, select or textarea element outside src/ui', () => {
    // The scan must cover the Groundline app and shell code of slice 1.
    expect(existsSync(path.join(srcDir, 'app'))).toBe(true);
    expect(existsSync(path.join(srcDir, 'shell'))).toBe(true);
    const files = groundlineFilesOutsideUi();
    const scanned = files.map(rel);
    expect(scanned).toEqual(expect.arrayContaining(['src/app/App.jsx', 'src/shell/AppShell.jsx']));
    const offenders = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      const lines = code.split('\n');
      lines.forEach((line, i) => {
        if (RAW_ELEMENT.test(line) || RAW_CREATE_ELEMENT.test(line)) {
          offenders.push(`${rel(file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
