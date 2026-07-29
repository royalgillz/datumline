// @vitest-environment node
//
// Backup hooks (sub-slice 2b on DATA's side; data-platform design: Component
// registration, Backup hooks; Repository and JSON Store, Backups; Module Map
// `server/registry.js` backupHooks() and `server/jobs/platform-jobs.js`
// storeBackupJob(config, { fs, backupHooks })).
//
// A component registers a backup of a file it keeps beside the store through
// `platform.backupHook(run)`. The `store.backup` job calls every registered
// hook on each of its runs as `run({ kind: "interval", nowIso, storeDir, fs })`,
// whether or not that run wrote a data backup, and a hook that throws fails
// the run like any job error.
//
// The job is driven through the in-process server's runner
// (`server.runner.run("store.backup", { kind: "manual" })`), so this file
// does not depend on how storeBackupJob receives the hooks. The `hookfix`
// test component registers the hook; the rest of the assembly is the data
// component, the stub IAM and NOTIF, and the fixture component.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - registry.forComponent(key).backupHook(run) registers a hook and
//     registry.backupHooks() lists the registered hooks, each with its
//     component key as `owner`;
//   - runner.status(name) returns the run record with `lastOutcome`
//     ('failed' after a run that threw) and `lastError.message`.
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';

import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { resetBuilderIds } from '../../helpers/server/record-builders.js';
import { listBackups } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const MANUAL = Object.freeze({ kind: 'manual' });
const BACKUP = 'store.backup';
const HOOK_KEY = 'hookfix';
const HOOK_FAILURE = 'The fictional hook could not write its backup.';

/** A test component that registers one backup hook and records each call. */
function createHookComponent({ fail = false } = {}) {
  const calls = [];
  const component = {
    key: HOOK_KEY,
    register(platform) {
      platform.backupHook(async (args) => {
        calls.push(args);
        if (fail) throw new Error(HOOK_FAILURE);
      });
    },
  };
  return { component, calls };
}

async function startWithHook(opts = {}) {
  const hook = createHookComponent(opts);
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const server = await startTestServer({
    iam,
    notify,
    fixture,
    components: [dataComponent, iam.component, notify.component, fixture, hook.component],
    config: { backupIntervalMin: 1 },
  });
  return { server, hook };
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('platform.backupHook registration', () => {
  // @spec DATA-SEAM-013
  it('lists a registered hook through registry.backupHooks() with its component key as owner', () => {
    const registry = createRegistry();
    expect(registry.backupHooks()).toEqual([]);
    const run = async () => {};
    registry.forComponent(HOOK_KEY).backupHook(run);
    const hooks = registry.backupHooks();
    expect(hooks).toHaveLength(1);
    expect(hooks[0].owner).toBe(HOOK_KEY);
  });
});

describe('store.backup calls the backup hooks', () => {
  // @spec DATA-JOB-039, DATA-SEAM-013
  it('calls the hook on every run with { kind: "interval", nowIso, storeDir, fs }, also when the run writes no data backup', async () => {
    const { server, hook } = await startWithHook();
    const before = await listBackups(server.dir);

    // No commit since the startup backup: the run writes no data backup, yet
    // the hook is called.
    server.clock.advance(60_000);
    await server.runner.run(BACKUP, MANUAL);
    expect(await listBackups(server.dir)).toEqual(before);
    expect(hook.calls).toHaveLength(1);
    const [first] = hook.calls;
    expect(Object.keys(first).sort()).toEqual(['fs', 'kind', 'nowIso', 'storeDir']);
    expect(first.kind).toBe('interval');
    expect(first.nowIso).toBe(new Date(Date.parse(START_ISO) + 60_000).toISOString());
    expect(first.storeDir).toBe(server.dir);
    expect(typeof first.fs.writeFile).toBe('function');
    expect(typeof first.fs.readdir).toBe('function');

    // A run that writes a data backup calls the hook as well.
    const created = await server.api.create('widgets', { code: 'HOOK1', name: 'Hooked widget' });
    expect(created.status).toBe(201);
    server.clock.advance(60_000);
    await server.runner.run(BACKUP, MANUAL);
    expect(hook.calls).toHaveLength(2);
    expect(hook.calls[1].kind).toBe('interval');
    expect(hook.calls[1].nowIso).toBe(new Date(Date.parse(START_ISO) + 120_000).toISOString());

    const status = await server.runner.status(BACKUP);
    expect(status.lastOutcome).not.toBe('failed');
    expect(status.lastError).toBeNull();
  });

  // @spec DATA-JOB-039
  it('fails the run when a hook throws, recording the error in the job run record', async () => {
    const { server, hook } = await startWithHook({ fail: true });
    server.clock.advance(60_000);
    await server.runner.run(BACKUP, MANUAL);
    expect(hook.calls).toHaveLength(1);
    const status = await server.runner.status(BACKUP);
    expect(status.lastOutcome).toBe('failed');
    expect(status.lastError.message).toContain(HOOK_FAILURE);
    expect(status.failures).toBe(1);
  });
});
