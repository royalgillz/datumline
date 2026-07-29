// Unit tests for the role's My Work query set, src/shell/myWorkQueries.js
// (shell-and-navigation design: Boot and Session States, The role's My Work
// queries; Modules added in later slices).
//
// Expected behavior:
//   - from build slice 3, myWorkQueriesFor(roleKey) returns ['myWork'] for
//     each of the six role keys (myWorkQueries-slice3.test.js holds the
//     per-role cases and the first-boot gate);
//   - the client takes the set for the first-boot gate only from this module:
//     the client data layer (or the app that wires it) imports it.
//
// Vitest project 'ui'. Test data only.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { myWorkQueriesFor } from '../../../src/shell/myWorkQueries.js';
import { REPO_ROOT, stripComments } from '../helpers/tokens-theme-build.js';

function filesUnder(rel) {
  const out = [];
  const walk = (abs) => {
    for (const name of readdirSync(abs)) {
      const child = path.join(abs, name);
      if (statSync(child).isDirectory()) walk(child);
      else if (/\.(js|jsx)$/.test(name)) out.push(child);
    }
  };
  walk(path.join(REPO_ROOT, rel));
  return out;
}

describe('myWorkQueriesFor', () => {
  // @spec UI-NAV-WORKQ-001
  it('covers the six role keys', () => {
    expect([...ROLE_KEYS]).toEqual(['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator']);
  });

  // @spec UI-NAV-WORKQ-001
  it('returns an array the caller cannot use to change the declaration', () => {
    const first = myWorkQueriesFor('qas');
    expect(Array.isArray(first)).toBe(true);
    try {
      first.push('extra');
    } catch {
      // a frozen array refuses the push, which is also correct
    }
    expect(myWorkQueriesFor('qas')).toEqual(['myWork']);
  });

  // @spec UI-NAV-WORKQ-001
  it('is the module the client data layer takes the first-boot set from', () => {
    const importers = [...filesUnder('src/data'), ...filesUnder('src/app')].filter((abs) =>
      /from\s*['"][^'"]*shell\/myWorkQueries(\.js)?['"]/.test(stripComments(readFileSync(abs, 'utf8'))),
    );
    expect(importers.length).toBeGreaterThan(0);
  });
});
