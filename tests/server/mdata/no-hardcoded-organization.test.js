// @vitest-environment node
//
// No organization name is hard-coded in the server (master-data design,
// Organization settings: "Server messages use settings.organization.name; no
// organization name is hard-coded", and Configuration Snapshot:
// buildConfigSnapshot(draftConfig, organizationName, takenAtIso)).
//
// Two checks:
//   1. A source scan of server/ for the literal CARE NETWORK. The only place it
//      may appear is MDATA's defaults module, the module that holds the
//      settings.organization defaults (MDATA-ORG-007). The designs place
//      MDATA's server code in server/services/master-data.js without naming a
//      separate defaults file, so the allowance covers that file and a
//      defaults file beside it (server/services/master-data-*.js or
//      server/services/master-data/*.js). The V1.103 app (server/index.cjs,
//      server/data.json, server/test-users.json), its archive
//      (server/archive/) and the runtime store directory (server/store/) are
//      not Groundline server code and are skipped.
//   2. buildConfigSnapshot takes the organization name from its argument (the
//      caller passes settings.organization.name), never from a constant, and
//      its module holds no organization name.
//
// This is partial coverage of MDATA-ORG-011: the server messages that name
// the organization arrive with later components and are covered there.
//
// Test data only: every name below is fictional.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildConfigSnapshot } from '../../../src/domain/configSnapshot.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SERVER_DIR = path.join(repoRoot, 'server');

const LEGACY_FILES = new Set(['server/index.cjs', 'server/data.json', 'server/test-users.json']);
const SKIPPED_DIRS = new Set(['server/archive', 'server/store', 'server/node_modules']);
const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.json']);
const DEFAULTS_MODULE_RE = /^server\/services\/master-data(?:\.js|-[a-z0-9-]+\.js|\/[a-z0-9-]+\.js)$/;

function toRepoPath(absolute) {
  return path.relative(repoRoot, absolute).split(path.sep).join('/');
}

function serverSourceFiles(dir = SERVER_DIR) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    const rel = toRepoPath(absolute);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(rel)) files.push(...serverSourceFiles(absolute));
    } else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name)) && !LEGACY_FILES.has(rel)) {
      files.push(rel);
    }
  }
  return files.sort();
}

function draftConfig() {
  return {
    programCode: 'HAVEN',
    programName: 'Haven',
    programStatus: 'active',
    programRevision: 2,
    complete: true,
    configRevision: 'cfg-3f9a1c0b7d2e5a48',
    rubrics: [
      {
        rubricId: `RUB-${testUlid(401)}`,
        code: 'L1',
        name: 'Greeting',
        description: 'Opens the call with name and purpose.',
        category: 'Opening',
        weight: 100,
        ratingGuidance: { 1: 'Not done.', 2: 'Major gaps.', 3: 'Minor gaps.', 4: 'Done well.', 5: 'Exemplary.' },
        naCriteria: '',
        revision: 1,
      },
    ],
    classificationBands: [
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ],
    offeredFlags: [
      {
        flagId: `FLG-${testUlid(402)}`,
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The navigator did not schedule the promised callback.',
        severity: 'high',
        relatedRubricCode: null,
        revision: 1,
      },
    ],
    careNavigators: [{ careNavigatorId: `CN-${testUlid(403)}`, name: 'Jordan Rivers' }],
    encounterTypes: [{ encounterTypeId: `ENT-${testUlid(404)}`, label: 'Inbound call' }],
  };
}

describe('no hard-coded organization name', () => {
  // @spec MDATA-ORG-011
  it('finds the literal CARE NETWORK in no server file outside MDATA\'s defaults module', () => {
    const files = serverSourceFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain('server/server.js');
    const offenders = files.filter((rel) => !DEFAULTS_MODULE_RE.test(rel) && readFileSync(path.join(repoRoot, rel), 'utf8').includes('CARE NETWORK'));
    expect(offenders).toEqual([]);
  });

  // The defaults are defined once, as ORGANIZATION_DEFAULTS in
  // src/domain/schemas/master-data.js, and every reader takes them from there
  // (master-data design, Organization settings, Defaults), so no server file
  // and no other shared domain file holds the literal.
  // @spec MDATA-ORG-018, MDATA-ORG-011
  it('holds the literal CARE NETWORK only in src/domain/schemas/master-data.js, in no server file and no other domain file', () => {
    const serverOffenders = serverSourceFiles().filter((rel) => readFileSync(path.join(repoRoot, rel), 'utf8').includes('CARE NETWORK'));
    expect(serverOffenders).toEqual([]);

    const domainFiles = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(absolute);
        else if (entry.isFile() && entry.name.endsWith('.js')) domainFiles.push(toRepoPath(absolute));
      }
    };
    walk(path.join(repoRoot, 'src', 'domain'));
    const holders = domainFiles.filter((rel) => readFileSync(path.join(repoRoot, rel), 'utf8').includes('CARE NETWORK'));
    expect(holders).toEqual(['src/domain/schemas/master-data.js']);
  });

  // @spec MDATA-ORG-011
  it('takes the snapshot organizationName from the argument the caller reads from settings', () => {
    const takenAtIso = '2026-10-05T14:00:00.000Z';
    expect(buildConfigSnapshot(draftConfig(), 'ACME Health', takenAtIso).organizationName).toBe('ACME Health');
    expect(buildConfigSnapshot(draftConfig(), 'Northwind Care', takenAtIso).organizationName).toBe('Northwind Care');
  });

  // @spec MDATA-ORG-011
  it('keeps the organization name out of the snapshot module source', () => {
    const source = readFileSync(path.join(repoRoot, 'src', 'domain', 'configSnapshot.js'), 'utf8');
    expect(source.includes('CARE NETWORK')).toBe(false);
  });
});
