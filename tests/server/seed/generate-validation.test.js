// @vitest-environment node
// The seed generator's final validation (data-platform design: Seed
// generator step 5; Validation severity): after the last plan step it runs
// the same checks and severity table as server startup with every finding
// blocking, warnings included; any finding stops it with an error listing the
// findings, and it then writes neither the store file nor the credential
// file. During that validation `context.readSiblingFile('credentials.json')`
// returns the credential document the generator is about to write, before
// any such file exists on disk.
//
// Module contracts this file relies on: runValidation(document, registry,
// { mode, readSiblingFile }) in server/repo/validate-store.js; the registry
// assembled as createServer assembles it (createRegistry, forComponent,
// resolveUses); runSeed, seedComponents, seedProbeComponent, masterSeed and
// fullSeed in tests/helpers/server/seed-runner.js (generate's `components`
// seam is the full assembly).

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';
import { createRegistry } from '../../../server/registry.js';
import { runValidation } from '../../../server/repo/validate-store.js';
import {
  fullSeed,
  masterSeed,
  runSeed,
  seedComponents,
  seedProbeComponent,
  SEED_HOOK_TIMEOUT_MS,
  SEED_PROBE_CODE,
  SEED_TEST_TIMEOUT_MS,
} from '../../helpers/server/seed-runner.js';
import { makeTempStoreDir, snapshotDir, writeStoreFile } from '../../helpers/server/temp-store.js';

const PROBE_FINDING = Object.freeze({ message: 'Seed probe finding raised for the strict validation test.' });

const cleanups = [];
afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function freshDir() {
  const temp = await makeTempStoreDir({ prefix: 'groundline-seed-valid-' });
  cleanups.push(temp.cleanup);
  return temp;
}

/** The production registry, assembled the way createServer assembles it. */
function productionRegistry(dataPath) {
  const registry = createRegistry({ config: loadConfig({ NODE_ENV: 'test', GL_DATA_PATH: dataPath }) });
  const components = seedComponents();
  for (const component of components) component.register(registry.forComponent(component.key));
  registry.resolveUses(components.map((c) => c.key));
  return registry;
}

async function strictValidation(seed) {
  const registry = productionRegistry(seed.dataPath);
  return runValidation(structuredClone(seed.document), registry, {
    mode: 'strict',
    readSiblingFile: async (name) => (name === 'credentials.json' ? structuredClone(seed.credentials) : null),
  });
}

describe('the seeded stores under the startup checks with every finding blocking', () => {
  let full;
  let master;
  beforeAll(async () => {
    master = await masterSeed();
    full = await fullSeed();
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-SEED-021
  it('the full default store has no blocking finding and no warning', async () => {
    expect(full.document.evaluations.length).toBeGreaterThan(0);
    const result = await strictValidation(full);
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([]);
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-SEED-021
  it('the master-only default store has no blocking finding and no warning', async () => {
    const result = await strictValidation(master);
    expect(result).toEqual({ blocking: [], warnings: [] });
  }, SEED_TEST_TIMEOUT_MS);
});

describe('a component check registered as warning for startup', () => {
  // @spec DATA-SEED-053, DATA-SEED-021
  it('stops the generator with an error naming the finding, and leaves no store, credential, lock or temporary file', async () => {
    const { dir } = await freshDir();
    const probe = seedProbeComponent({ startupSeverity: 'warning', findings: [PROBE_FINDING] });

    let error = null;
    try {
      await runSeed({ masterOnly: true, dir, components: seedComponents({ extra: [probe] }) });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain(SEED_PROBE_CODE);
    expect(probe.observations).toHaveLength(1);
    expect(await snapshotDir(dir)).toEqual([]);
  }, SEED_TEST_TIMEOUT_MS);

  // @spec DATA-SEED-053
  it('with --force leaves the existing store file and credential file byte for byte unchanged', async () => {
    const master = await masterSeed();
    const { dir, dataPath } = await freshDir();
    await writeStoreFile(dataPath, master.text);
    await writeFile(join(dir, 'credentials.json'), master.credentialsText, 'utf8');
    const storeBefore = await readFile(dataPath);
    const credentialsBefore = await readFile(join(dir, 'credentials.json'));
    const probe = seedProbeComponent({ startupSeverity: 'warning', findings: [PROBE_FINDING] });

    await expect(runSeed({ masterOnly: true, force: true, dir, components: seedComponents({ extra: [probe] }) })).rejects.toThrow(SEED_PROBE_CODE);

    expect((await readFile(dataPath)).equals(storeBefore)).toBe(true);
    expect((await readFile(join(dir, 'credentials.json'))).equals(credentialsBefore)).toBe(true);
    const files = await snapshotDir(dir);
    expect(files.filter((name) => name === 'data.json.lock' || /\.tmp-/.test(name))).toEqual([]);
  }, SEED_TEST_TIMEOUT_MS);
});

// @spec DATA-START-019, DATA-SEED-025
it('gives a check, through context.readSiblingFile, the credential document about to be written before the file exists', async () => {
  const { dir } = await freshDir();
  const credentialsPath = join(dir, 'credentials.json');
  const probe = seedProbeComponent({
    onCheck: async (document, context) => ({
      sibling: await context.readSiblingFile('credentials.json'),
      onDisk: existsSync(credentialsPath),
      userIds: document.users.map((u) => u.id).sort(),
    }),
  });

  const run = await runSeed({ masterOnly: true, dir, components: seedComponents({ extra: [probe] }) });

  const seen = probe.observations.at(-1);
  expect(seen.onDisk).toBe(false);
  expect(seen.sibling.schemaVersion).toBe(1);
  expect(seen.sibling.credentials).toHaveLength(6);
  expect(seen.sibling.credentials.map((c) => c.userId).sort()).toEqual(seen.userIds);
  expect(seen.sibling).toEqual(run.credentials);
}, SEED_TEST_TIMEOUT_MS);
