// @vitest-environment node
// The browser never runs SLA scans, missing-owner checks or configuration
// activations (SLA-SCAN-004; sla design, Scan and Jobs; data-platform
// design, Background Job Runner). They exist only as the server jobs
// `sla.scan` and `sla.activations`, registered by server/components/sla.js
// over server/services/sla/. This rule scans every file under src/ and web/
// (the browser code, with nothing excluded) and fails on any import, static,
// dynamic or require, that resolves into server/: the SLA job modules above
// and every other server module, which no browser module may load. The
// shared pure functions under src/domain/ (attemptLiveState,
// missingOwnerReason) are display reads, not the jobs, and stay allowed.
//
// The matcher is first checked against known-bad and known-good snippets.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { REPO_ROOT, relFromRepo } from '../helpers/tokens-theme-build.js';

const BROWSER_DIRS = ['src', 'web'];
const CODE = /\.(?:js|jsx|mjs|cjs|ts|tsx|html)$/;
const SPECIFIERS = /(?:import|export)\s[^'"`;]*?from\s*(['"])([^'"]+)\1|import\s*\(\s*(['"])([^'"]+)\3\s*\)|import\s*(['"])([^'"]+)\5|require\(\s*(['"])([^'"]+)\7\s*\)|<script[^>]*\ssrc=(['"])([^'"]+)\9/g;
const SLA_JOB_MODULES = ['server/components/sla.js', 'server/services/sla/'];
// Guards against a vacuous pass over an empty or missing tree.
const MIN_SCANNED_FILES = 200;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (CODE.test(name)) out.push(abs);
  }
  return out;
}

function specifiers(text) {
  return [...text.matchAll(SPECIFIERS)].map((m) => m[2] ?? m[4] ?? m[6] ?? m[8] ?? m[10]);
}

/** The repository path an import specifier names from a file, or null for a package or URL. */
function resolved(spec, fromAbs) {
  if (spec.startsWith('@/')) return relFromRepo(path.join(REPO_ROOT, 'src', spec.slice(2)));
  if (spec.startsWith('.')) return relFromRepo(path.resolve(path.dirname(fromAbs), spec));
  if (spec.startsWith('/') && !spec.startsWith('//')) return spec.slice(1);
  return null;
}

/** The server modules a browser file imports, as repository paths. */
function serverImports(text, fromAbs) {
  return specifiers(text)
    .map((spec) => resolved(spec, fromAbs))
    .filter((rel) => rel !== null && (rel === 'server' || rel.startsWith('server/')));
}

describe('the SLA jobs never run in a browser', () => {
  // @spec SLA-SCAN-004
  it('detects static, dynamic and require imports of the server SLA job code and passes the shared domain module', () => {
    const from = path.join(REPO_ROOT, 'src', 'work', 'Example.jsx');
    expect(serverImports("import { runScan } from '../../server/services/sla/scan.js';", from)).toEqual(['server/services/sla/scan.js']);
    expect(serverImports("const { runActivations } = await import('../../server/services/sla/activation.js');", from)).toEqual(['server/services/sla/activation.js']);
    expect(serverImports("const sla = require('../../server/components/sla.js');", from)).toEqual(['server/components/sla.js']);
    expect(serverImports("export { checkOwnerEpisode } from '/server/services/sla/owner-episodes.js';", from)).toEqual(['server/services/sla/owner-episodes.js']);
    expect(serverImports("import { attemptLiveState, missingOwnerReason } from '@/domain/sla.js';", from)).toEqual([]);
    expect(serverImports("import { attemptLiveState } from '../domain/sla.js'; import React from 'react';", from)).toEqual([]);
  });

  // @spec SLA-SCAN-004
  it('finds no file under src/ or web/ that imports the server SLA job modules or any other server module', () => {
    const files = BROWSER_DIRS.flatMap((dir) => walk(path.join(REPO_ROOT, dir)));
    expect(files.length, 'browser files scanned').toBeGreaterThanOrEqual(MIN_SCANNED_FILES);
    const hits = [];
    for (const abs of files) {
      for (const rel of serverImports(readFileSync(abs, 'utf8'), abs)) hits.push(`${relFromRepo(abs)} imports ${rel}`);
    }
    expect(hits.filter((hit) => SLA_JOB_MODULES.some((m) => hit.endsWith(m) || hit.includes(` imports ${m}`))), 'SLA job modules').toEqual([]);
    expect(hits, 'server modules').toEqual([]);
  });
});
