// Source rules for the router context and entity references (UI-NAV, Router
// context and Entity references): only src/shell/router.jsx touches
// location.hash, and only src/shell/routes.js builds record URLs.
// V1.103 files are outside Groundline and are not scanned.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const V1103_PATHS = ['src/main.jsx', 'src/App.jsx', 'src/lib/', 'src/components/'];
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.html']);
const ROUTER_FILE = 'src/shell/router.jsx';
const ROUTES_FILE = 'src/shell/routes.js';

function toPosix(relative) {
  return relative.split(path.sep).join('/');
}

function isV1103(relative) {
  return V1103_PATHS.some((p) => (p.endsWith('/') ? relative.startsWith(p) : relative === p));
}

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist-web') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (SOURCE_EXTENSIONS.has(path.extname(name))) {
      out.push(toPosix(path.relative(repoRoot, full)));
    }
  }
  return out;
}

/** Groundline source files: src (minus V1.103) and the web entry. */
function groundlineFiles() {
  const files = [...walk(path.join(repoRoot, 'src'), []), ...walk(path.join(repoRoot, 'web'), [])];
  return files.filter((f) => !isV1103(f)).sort();
}

/** Source text without block comments and line comments. */
function codeOf(relative) {
  const text = readFileSync(path.join(repoRoot, relative), 'utf8');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const HASH_ACCESS = [/\blocation\s*\.\s*hash\b/, /\blocation\s*\[\s*['"`]hash['"`]\s*\]/, /['"`]hashchange['"`]/];

// A record URL written by hand: a record route prefix followed by an ID part.
// The literal routes #/evaluations/new and #/reports/builder are not records.
const HAND_BUILT_RECORD_URL = [
  /#\/(?:evaluations|recurrence|care-navigators|users|programs|reports)\/(?!new\b|builder\b)/,
  /#\/governance\/(?:sla-configuration-requests|breach-category-change-sets)\//,
  /#\/admin\/health\?job=/,
];

describe('router context is the only access to location.hash', () => {
  // @spec UI-NAV-ROUTE-032
  it('scans the Groundline router, route table and app files', () => {
    const files = groundlineFiles();
    expect(files).toContain(ROUTER_FILE);
    expect(files).toContain(ROUTES_FILE);
    expect(files).toContain('src/app/App.jsx');
    expect(files).toContain('src/shell/RoutedPage.jsx');
    expect(files.some((f) => isV1103(f))).toBe(false);
  });

  // @spec UI-NAV-ROUTE-032
  it('finds no read, write or hashchange listener of location.hash outside src/shell/router.jsx', () => {
    const offenders = [];
    const files = groundlineFiles();
    // Guard against a vacuous pass on an empty tree.
    expect(files.length, 'files scanned').toBeGreaterThanOrEqual(20);
    for (const file of files) {
      if (file === ROUTER_FILE) continue;
      const code = codeOf(file);
      for (const pattern of HASH_ACCESS) {
        if (pattern.test(code)) offenders.push(`${file}: ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('record URLs come only from routeFor', () => {
  // @spec UI-NAV-LINK-001
  it('finds no hand-built record URL outside src/shell/routes.js', () => {
    const files = groundlineFiles();
    expect(files).toContain(ROUTES_FILE);
    // Guard against a vacuous pass on an almost empty tree.
    expect(files.length, 'files scanned').toBeGreaterThanOrEqual(20);
    const offenders = [];
    for (const file of files) {
      if (file === ROUTES_FILE) continue;
      const code = codeOf(file);
      for (const pattern of HAND_BUILT_RECORD_URL) {
        if (pattern.test(code)) offenders.push(`${file}: ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
