// Brand constants in src/ui/brand.js (UI-DS, Brand).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as brand from '@/ui/brand.js';
import { PRODUCT_NAME, APP_VERSION, BRAND_ASSETS } from '@/ui/brand.js';
import { REPO_ROOT } from '../helpers/formatting.js';

const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) allStrings(v, out);
  return out;
}

describe('brand constants', () => {
  // @spec UI-DS-BRAND-001
  it('defines the product name "Groundline" as the code constant PRODUCT_NAME', () => {
    expect(PRODUCT_NAME).toBe('Groundline');
  });

  // @spec UI-DS-BRAND-006
  it('exports no default organization name or endorsement line', () => {
    const exportNames = Object.keys(brand);
    expect(exportNames.filter((name) => /org|endorse|tenant|client|company/i.test(name))).toEqual([]);
    const strings = allStrings({ ...brand });
    expect(strings.filter((s) => /one\s*-?\s*health|call\s+quality/i.test(s))).toEqual([]);
  });

  // @spec UI-DS-BUILD-022
  it('exports APP_VERSION from the package.json version', () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  // @spec UI-DS-BRAND-010, UI-DS-BRAND-018
  it('points BRAND_ASSETS at the G1 files under /brand/ and never at a lockup', () => {
    expect(BRAND_ASSETS).toMatchObject({
      mark: '/brand/g1-mark.svg',
      markMono: '/brand/g1-mark-mono.svg',
      favicon: '/brand/g1-favicon.svg',
      appIcon: '/brand/g1-appicon.svg',
    });
    expect(allStrings(BRAND_ASSETS).filter((s) => s.includes('lockup'))).toEqual([]);
  });
});
