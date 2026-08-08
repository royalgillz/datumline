// The product name lives in code, once (sub-slice 11a, area A10).
//
// Expected behavior comes from docs/intent/master-data/master-data-specs.md
// (MDATA-ORG-015: the product name "Groundline" and its logo stay in UI code
// and never in settings) and decision G276 of
// docs/research/slice11/decisions-11.md: one `PRODUCT_NAME` constant in
// src/domain/constants.js, used by the UI, the weekly brief and exports, never
// in settings. src/ui/brand.js keeps exporting `PRODUCT_NAME` (design-system
// design, Code modules) and takes it from that constant.
//
// Checks:
//   1. src/domain/constants.js exports PRODUCT_NAME "Groundline", and
//      src/ui/brand.js exports the same value.
//   2. A source scan of src/ and server/ for a second hard-coded product
//      name: a string literal whose whole content is "Groundline" (any case),
//      or a declaration of a PRODUCT_NAME binding, outside
//      src/domain/constants.js. Product prose inside longer messages ("Groundline
//      could not reach the server") and the request header names are not a
//      second product-name constant and are not flagged. Brand assets
//      (web/public/brand/*.svg) are not scanned. The V1.103 files
//      (src/App.jsx, src/main.jsx, src/lib/, src/components/,
//      server/index.cjs), server/archive/ and server/store/ are not Groundline
//      code and are skipped.
//   3. Settings never hold the product name: ORGANIZATION_DEFAULTS has no
//      product field and no "Groundline" value, and the strict
//      `settings.organization` schema refuses a product name field.
//
// Final location: tests/domain/product-name.test.js (imports below are
// relative to that location). Vitest project 'server' (node environment);
// the root config defines __APP_VERSION__, which src/ui/brand.js reads.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PRODUCT_NAME } from '../../src/domain/constants.js';
import { ORGANIZATION_DEFAULTS, organizationSettingsSchema } from '../../src/domain/schemas/master-data.js';
import { PRODUCT_NAME as BRAND_PRODUCT_NAME } from '../../src/ui/brand.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const LEGACY_FILES = new Set(['src/App.jsx', 'src/main.jsx', 'server/index.cjs']);
const SKIPPED_DIRS = new Set(['src/lib', 'src/components', 'server/archive', 'server/store', 'server/node_modules']);
const CODE_EXT_RE = /\.(?:js|jsx|mjs|cjs)$/;
const HOME = 'src/domain/constants.js';

function codeFiles(dir) {
  return readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(rel) ? [] : codeFiles(rel);
    return CODE_EXT_RE.test(entry.name) && !LEGACY_FILES.has(rel) ? [rel] : [];
  });
}

/** The source with line and block comments blanked, so a comment that names the product is not flagged. */
function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

describe('PRODUCT_NAME', () => {
  // @spec MDATA-ORG-015
  it('is the constant "Groundline" in the shared domain constants, and the UI brand module carries the same value', () => {
    expect(PRODUCT_NAME).toBe('Groundline');
    expect(BRAND_PRODUCT_NAME).toBe(PRODUCT_NAME);
  });

  // @spec MDATA-ORG-015
  it('is hard-coded once: no other module in src/ or server/ holds the name as its own literal or declares PRODUCT_NAME', () => {
    const files = [...codeFiles('src'), ...codeFiles('server')];
    expect(files).toContain(HOME);
    const literal = /(['"`])groundline\1/i;
    const declaration = /\b(?:const|let|var)\s+PRODUCT_NAME\b/;
    const offenders = files
      .filter((rel) => rel !== HOME)
      .flatMap((rel) => {
        const source = withoutComments(readFileSync(path.join(repoRoot, rel), 'utf8'));
        const found = [];
        if (literal.test(source)) found.push(`${rel}: "Groundline" literal`);
        if (declaration.test(source)) found.push(`${rel}: PRODUCT_NAME declaration`);
        return found;
      });
    expect(offenders).toEqual([]);
    expect(withoutComments(readFileSync(path.join(repoRoot, HOME), 'utf8'))).toMatch(/export\s+const\s+PRODUCT_NAME\s*=\s*(['"`])Groundline\1/);
  });

  // @spec MDATA-ORG-015
  it('never lives in settings', () => {
    expect(Object.keys(ORGANIZATION_DEFAULTS).filter((key) => /product/i.test(key))).toEqual([]);
    expect(Object.values(ORGANIZATION_DEFAULTS)).not.toContain(PRODUCT_NAME);
    expect(organizationSettingsSchema.safeParse({ ...ORGANIZATION_DEFAULTS }).success).toBe(true);
    expect(organizationSettingsSchema.safeParse({ ...ORGANIZATION_DEFAULTS, productName: PRODUCT_NAME }).success).toBe(false);
  });
});
