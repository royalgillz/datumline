// The master-data record schemas in the store (data-platform design, Shared
// Domain Module, "Schema validation": record schemas in src/domain/schemas/
// are "used by the store, by the request pipeline and by the client before
// sending"; master-data design, Code modules: src/domain/schemas/master-data.js
// holds the zod schemas for program, rubric, flag, Care Navigator and
// settings.organization, and server/components/mdata.js registers the
// collections).
//
// This file covers the store half of DATA-DOMAIN-015:
//   - the collections the mdata component registers carry schemas exported by
//     src/domain/schemas/master-data.js, the same objects the client imports;
//   - repo.transact inserting a program that fails that schema is rejected
//     with INTEGRITY_VIOLATION and commits nothing;
//   - the schema file stays a shared domain file: zod is its only package,
//     and every other import is a module of src/domain (validate.js among
//     them), never server code.
//
// Module contracts this file relies on (data-platform design, Module Map),
// each read in one place:
//   - server/components/mdata.js exports register(platform);
//   - registry.collections() returns entries carrying `name`, `owner` and
//     `schema` at the top level;
//   - a program's ID is its program code and programs are not soft-deletable
//     (master-data design, Program);
//   - commit validation failures reject with IntegrityViolation
//     (code INTEGRITY_VIOLATION, status 500, details.collection and details.id).
//
// Test data only: no record holds PHI.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it } from 'vitest';

import { register as registerMdataComponent } from '../../../server/components/mdata.js';
import { createRegistry } from '../../../server/registry.js';
import { IntegrityViolation } from '../../../server/repo/repository.js';
import * as masterDataSchemas from '../../../src/domain/schemas/master-data.js';
import { validate } from '../../../src/domain/schemas/validate.js';

import { buildStubActor } from '../../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds, TEST_USER } from '../../helpers/server/record-builders.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DOMAIN_DIR = path.join(ROOT, 'src', 'domain');
const SCHEMA_FILE = path.join(DOMAIN_DIR, 'schemas', 'master-data.js');

const ADMIN = TEST_USER.admin;
const PROBE_CODE = 'SCHEMAPROBE';

const mdataComponent = Object.freeze({ key: 'mdata', register: registerMdataComponent });
const COMPONENTS = Object.freeze([dataComponent, mdataComponent]);

// ---------------------------------------------------------------------------
// Local helpers

function registeredCollections() {
  const registry = createRegistry();
  for (const component of COMPONENTS) component.register(registry);
  return registry.collections();
}

/** A store document holding an empty array for every collection the assembly registers. */
function documentForAssembly() {
  const doc = buildDocument({}, { fixtureCollections: false });
  for (const { name } of registeredCollections()) doc[name] ??= [];
  return doc;
}

function userOpts() {
  return { actor: buildStubActor(ADMIN), source: 'user', requestId: 'req-mdata-schema-1' };
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

/** A program record as an insert would carry it, with `overrides` applied. */
function programRecord(overrides = {}) {
  return {
    id: PROBE_CODE,
    name: 'Schema Probe Program',
    description: 'A test program for schema checks.',
    rubrics: [],
    classificationBands: [
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ],
    encounterTypes: [],
    returnReasons: [],
    status: 'inactive',
    revision: 1,
    ...overrides,
  };
}

/** The same record with the envelope commit stamps it with. */
function stamped(record) {
  return {
    ...record,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: ADMIN.id,
    updatedAtIso: START_ISO,
    updatedByUserId: ADMIN.id,
  };
}

function programsSchema() {
  return registeredCollections().find((c) => c.name === 'programs')?.schema;
}

/** Inserts `record` into programs and asserts the commit is rejected and wrote nothing. */
async function expectRejectedInsert(record) {
  const { repo, store } = await buildRepoOnly({ document: documentForAssembly(), registryComponents: COMPONENTS });
  const revBefore = await repo.storeRev();
  const docBefore = structuredClone(await store.load());
  const error = await rejectionOf(repo.transact((tx) => tx.insert('programs', record), userOpts()));
  expect(error, 'the commit should be rejected').toBeInstanceOf(IntegrityViolation);
  expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
  expect(error.details).toMatchObject({ collection: 'programs', id: PROBE_CODE });
  expect(await repo.storeRev()).toBe(revBefore);
  expect(await store.load()).toEqual(docBefore);
  expect(await repo.get('programs', PROBE_CODE)).toBeNull();
  expect(await repo.list('programs', {})).toEqual([]);
}

function importSpecifiers(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
  const found = [];
  const patterns = [
    /\bimport\s+(?:[\w$*{}\s,]+?\s+from\s+)?(['"])([^'"\n]+)\1/g,
    /\bexport\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+(['"])([^'"\n]+)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g,
  ];
  for (const re of patterns) for (const m of withoutComments.matchAll(re)) found.push(m[2]);
  return found;
}

beforeEach(() => {
  resetBuilderIds();
});

// ---------------------------------------------------------------------------

describe('master-data schemas used by the store (DATA-DOMAIN-015)', () => {
  // @spec DATA-DOMAIN-015
  it('registers every MDATA collection, programs included, with a schema exported by src/domain/schemas/master-data.js', () => {
    const exported = new Set(Object.values(masterDataSchemas));
    const mdataCollections = registeredCollections().filter((c) => c.owner === 'MDATA');
    expect(mdataCollections.map((c) => c.name)).toEqual(expect.arrayContaining(['programs', 'rubrics', 'flags', 'careNavigators']));
    expect(mdataCollections.filter((c) => !exported.has(c.schema)).map((c) => c.name)).toEqual([]);
  });

  // @spec DATA-DOMAIN-015
  it('rejects a program insert whose name is not text with INTEGRITY_VIOLATION and commits nothing', async () => {
    const record = programRecord({ name: 42 });
    const check = validate(programsSchema(), stamped(record));
    expect(check.ok).toBe(false);
    expect(Object.keys(check.fields)).toContain('name');
    await expectRejectedInsert(record);
  });

  // @spec DATA-DOMAIN-015
  it('rejects a program insert carrying a key the strict schema does not know, and commits nothing', async () => {
    const record = programRecord({ programName: 'Haven' });
    const check = validate(programsSchema(), stamped(record));
    expect(check.ok).toBe(false);
    expect(Object.keys(check.fields)).toContain('programName');
    await expectRejectedInsert(record);
  });

  // @spec DATA-DOMAIN-015
  it('keeps the schema file a shared domain file: zod and validate.js are imported, nothing from outside src/domain', () => {
    const specifiers = importSpecifiers(readFileSync(SCHEMA_FILE, 'utf8'));
    expect(specifiers).toEqual(expect.arrayContaining(['zod', './validate.js']));
    const outside = specifiers.filter((specifier) => {
      if (specifier === 'zod') return false;
      if (!/^\.\.?\//.test(specifier) || !specifier.endsWith('.js')) return true;
      const target = path.resolve(path.dirname(SCHEMA_FILE), specifier);
      return path.relative(DOMAIN_DIR, target).startsWith('..');
    });
    expect(outside).toEqual([]);
  });
});

describe('classification bands in the store hold only key and minScore (MDATA-BAND-007)', () => {
  // @spec MDATA-BAND-007
  it.each([
    ['label', { label: 'Meets standard' }],
    ['color', { color: '#2E7D32' }],
    ['tone', { tone: 'success' }],
  ])('rejects a program insert whose meets_standard band carries a %s with INTEGRITY_VIOLATION and commits nothing', async (_name, extra) => {
    const record = programRecord();
    record.classificationBands = record.classificationBands.map((band) => (band.key === 'meets_standard' ? { ...band, ...extra } : band));
    const check = validate(programsSchema(), stamped(record));
    expect(check.ok).toBe(false);
    expect(Object.keys(check.fields)).toContain('classificationBands');
    await expectRejectedInsert(record);
  });
});

describe('the program code is the program ID, immutable after creation (DATA-ID-008)', () => {
  // The repository refuses an update that would change a record's id, so a
  // program's code can never change after its create (data-platform design,
  // ID formats; master-data design, Program: "chosen at creation and
  // immutable").
  // @spec DATA-ID-008, MDATA-PROG-005
  it("refuses tx.update('programs', code, { ...record, id: other }) with INTEGRITY_VIOLATION id_changed and commits nothing", async () => {
    const { repo, store } = await buildRepoOnly({ document: documentForAssembly(), registryComponents: COMPONENTS });
    await repo.transact((tx) => tx.insert('programs', programRecord()), userOpts());
    const stored = await repo.get('programs', PROBE_CODE);
    expect(stored).toMatchObject({ id: PROBE_CODE, version: 1 });
    const revBefore = await repo.storeRev();
    const docBefore = structuredClone(await store.load());

    const error = await rejectionOf(
      repo.transact((tx) => {
        const current = tx.get('programs', PROBE_CODE);
        return tx.update('programs', PROBE_CODE, { ...current, id: `${PROBE_CODE}2` });
      }, userOpts()),
    );

    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
    expect(error.details).toMatchObject({ invariant: 'id_changed', collection: 'programs', id: PROBE_CODE });
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await store.load()).toEqual(docBefore);
    expect(await repo.get('programs', PROBE_CODE)).toEqual(stored);
    expect(await repo.get('programs', `${PROBE_CODE}2`)).toBeNull();
    expect((await repo.list('programs', {})).map((p) => p.id)).toEqual([PROBE_CODE]);
  });

  // @spec DATA-ID-008
  it('also refuses an update that drops the id or changes only its case, keeping the stored program', async () => {
    const { repo } = await buildRepoOnly({ document: documentForAssembly(), registryComponents: COMPONENTS });
    await repo.transact((tx) => tx.insert('programs', programRecord()), userOpts());
    const stored = await repo.get('programs', PROBE_CODE);
    const revBefore = await repo.storeRev();

    for (const next of [{ id: PROBE_CODE.toLowerCase() }, { id: undefined }]) {
      const error = await rejectionOf(
        repo.transact((tx) => tx.update('programs', PROBE_CODE, { ...tx.get('programs', PROBE_CODE), ...next }), userOpts()),
      );
      expect(error).toBeInstanceOf(IntegrityViolation);
      expect(error.details).toMatchObject({ invariant: 'id_changed', collection: 'programs', id: PROBE_CODE });
    }
    expect(await repo.storeRev()).toBe(revBefore);
    expect(await repo.get('programs', PROBE_CODE)).toEqual(stored);
  });
});
