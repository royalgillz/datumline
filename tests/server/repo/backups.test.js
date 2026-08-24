// @vitest-environment node
// Backups: files in <store directory>/backups named
// data-<yyyymmddThhmmssZ>-<kind>.json, each a copy of the committed store
// file; a startup backup after successful validation; interval backups after
// commits once the newest backup is older than DL_BACKUP_INTERVAL_MIN; rolling
// retention of DL_BACKUP_KEEP; preseed, premigration and prerestore never
// pruned; and the newest parsable backup for a corrupt store.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - writeBackup copies <storeDir>/data.json;
//   - newestParsableBackup resolves to null, a path string, or an object with
//     a `path`, `file` or `name` naming the backup;
//   - interval backups are written by the `store.backup` job (DATA-JOB-026),
//     run here with runner.run('store.backup', { kind: 'manual' }) because
//     scheduling is off in tests.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';
import { newestParsableBackup, pruneRolling, writeBackup } from '../../../server/repo/backups.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { buildDocument, buildWidget, corruptDocument } from '../../helpers/server/record-builders.js';
import {
  listBackups,
  makeTempStoreDir,
  readStoreFile,
  readStoreText,
  snapshotDir,
  writeSiblingFile,
  writeStoreFile,
} from '../../helpers/server/temp-store.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const SYSTEM = Object.freeze({ actor: { system: true, jobName: null }, source: 'system', requestId: null });
const MANUAL = Object.freeze({ kind: 'manual' });
const TMP_NAME = `data.json.tmp-${process.pid}`;
const START_STAMP = '20261005T140000Z';
const ALL_KINDS = ['startup', 'interval', 'preseed', 'premigration', 'prerestore'];

const temps = [];

afterEach(async () => {
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

async function tempStore() {
  const temp = await makeTempStoreDir();
  temps.push(temp);
  return temp;
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(predicate, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > until) throw new Error(`Condition not met in ${timeoutMs} ms.`);
    await delay(5);
  }
}

/** Writes backup files with the given names into <dir>/backups. */
async function seedBackups(backupsDir, names, content = '{"seeded":true}') {
  await mkdir(backupsDir, { recursive: true });
  for (const name of names) await writeFile(join(backupsDir, name), content, 'utf8');
}

function rollingName(day, kind = 'interval') {
  return `data-202610${String(day).padStart(2, '0')}T120000Z-${kind}.json`;
}

/** Starts a test server on a store directory the test prepared itself. */
function startInDir(temp, opts = {}) {
  return startTestServer({
    ...opts,
    store: 'missing',
    siblingFiles: {},
    config: { dataPath: temp.dataPath, storeDir: temp.dir, ...(opts.config ?? {}) },
  });
}

function insertGadget(repo, name, out = {}) {
  return repo
    .transact(async (tx) => {
      out.id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id: out.id, name, widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: out.id, programCode: null, details: {} });
    }, SYSTEM)
    .then(() => out.id);
}

async function backupsOfKind(dir, kind) {
  return (await listBackups(dir)).filter((b) => b.kind === kind);
}

function backupNameOf(result) {
  if (result == null) return null;
  if (typeof result === 'string') return basename(result);
  return basename(result.path ?? result.file ?? result.name);
}

describe('writeBackup', () => {
  // @spec DATA-BACKUP-009
  it.each(ALL_KINDS)('names a %s backup data-<yyyymmddThhmmssZ>-<kind>.json', async (kind) => {
    const { dir, dataPath } = await tempStore();
    await writeStoreFile(dataPath, buildDocument());
    await writeBackup({ storeDir: dir, kind, nowIso: '2026-10-05T14:03:07.000Z', fs: createFaultyFs() });
    expect(await snapshotDir(join(dir, 'backups'))).toEqual([`data-20261005T140307Z-${kind}.json`]);
  });

  // @spec DATA-BACKUP-010
  it('copies the committed store file byte for byte', async () => {
    const { dir, dataPath } = await tempStore();
    await writeStoreFile(dataPath, buildDocument({ widgets: [buildWidget({ name: 'Backed up' })] }));
    const committed = await readStoreText(dataPath);
    await writeBackup({ storeDir: dir, kind: 'interval', nowIso: START_ISO, fs: createFaultyFs() });
    expect(await readFile(join(dir, 'backups', `data-${START_STAMP}-interval.json`), 'utf8')).toBe(committed);
  });

  // @spec DATA-BACKUP-005
  it('writes a premigration backup of the store file through the shared API the migrate script uses', async () => {
    const { dir, dataPath } = await tempStore();
    await writeStoreFile(dataPath, corruptDocument('oldSchema'));
    const committed = await readStoreText(dataPath);
    await writeBackup({ storeDir: dir, kind: 'premigration', nowIso: '2026-10-06T09:15:00.000Z', fs: createFaultyFs() });
    const backups = await listBackups(dir);
    expect(backups).toEqual([{ name: 'data-20261006T091500Z-premigration.json', kind: 'premigration', stampIso: '2026-10-06T09:15:00.000Z' }]);
    expect(await readFile(join(dir, 'backups', backups[0].name), 'utf8')).toBe(committed);
  });

  // @spec DATA-BACKUP-001, DATA-SEAM-004
  it('writes into the backups directory of the store directory through the injected adapter', async () => {
    const { dir, dataPath, backupsDir } = await tempStore();
    await writeStoreFile(dataPath, buildDocument());
    const fs = createFaultyFs();
    await writeBackup({ storeDir: dir, kind: 'startup', nowIso: START_ISO, fs });
    const written = fs.calls.filter((c) => ['writeFile', 'copyFile', 'cp', 'rename'].includes(c.op) || (c.op === 'open' && c.flags !== 'r'));
    expect(written.length).toBeGreaterThan(0);
    for (const call of written) {
      const target = call.to ?? call.path;
      expect(resolve(target).startsWith(resolve(backupsDir))).toBe(true);
    }
  });
});

describe('rolling retention', () => {
  // @spec DATA-BACKUP-008
  it('defaults DL_BACKUP_KEEP to 50 and DL_BACKUP_INTERVAL_MIN to 10, and reads both from the environment', () => {
    const defaults = loadConfig({});
    expect(defaults.backupKeep).toBe(50);
    expect(defaults.backupIntervalMin).toBe(10);
    const set = loadConfig({ DL_BACKUP_KEEP: '7', DL_BACKUP_INTERVAL_MIN: '3' });
    expect(set.backupKeep).toBe(7);
    expect(set.backupIntervalMin).toBe(3);
  });

  // @spec DATA-BACKUP-008
  it('keeps only the newest 50 rolling backups', async () => {
    const { dir, backupsDir } = await tempStore();
    const names = [];
    for (let i = 0; i < 53; i += 1) {
      const minute = String(i % 60).padStart(2, '0');
      const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
      names.push(`data-20261005T${hour}${minute}00Z-${i % 3 === 0 ? 'startup' : 'interval'}.json`);
    }
    await seedBackups(backupsDir, names);
    await pruneRolling({ storeDir: dir, keep: 50, fs: createFaultyFs() });
    const left = (await listBackups(dir)).map((b) => b.name);
    expect(left).toEqual([...names].sort().slice(3));
  });

  // @spec DATA-BACKUP-007, DATA-BACKUP-008
  it('never prunes preseed, premigration or prerestore backups', async () => {
    const { dir, backupsDir } = await tempStore();
    const kept = ['data-20260901T120000Z-preseed.json', 'data-20260902T120000Z-premigration.json', 'data-20260903T120000Z-prerestore.json'];
    const rolling = [rollingName(1, 'startup'), rollingName(2), rollingName(3), rollingName(4)];
    await seedBackups(backupsDir, [...kept, ...rolling]);
    await pruneRolling({ storeDir: dir, keep: 2, fs: createFaultyFs() });
    const left = (await listBackups(dir)).map((b) => b.name);
    expect(left).toEqual([...kept, rollingName(3), rollingName(4)].sort());
  });

  // @spec DATA-BACKUP-008
  it('prunes rolling backups to DL_BACKUP_KEEP when the server writes its startup backup', async () => {
    const temp = await tempStore();
    await writeStoreFile(temp.dataPath, buildDocument());
    await writeSiblingFile(temp.dataPath, 'fixture.json', { ok: true });
    const preseed = 'data-20260930T120000Z-preseed.json';
    await seedBackups(temp.backupsDir, [preseed, rollingName(1, 'startup'), rollingName(2), rollingName(3), rollingName(4)]);

    await startInDir(temp, { config: { backupKeep: 3 } });
    const expected = [preseed, rollingName(3), rollingName(4), `data-${START_STAMP}-startup.json`].sort();
    await waitUntil(async () => (await listBackups(temp.dir)).some((b) => b.kind === 'startup' && b.name.includes(START_STAMP)));
    await waitUntil(async () => (await listBackups(temp.dir)).length === expected.length);
    expect((await listBackups(temp.dir)).map((b) => b.name)).toEqual(expected);
  });
});

describe('server backups', () => {
  // @spec DATA-BACKUP-001
  it('places backups under server/store/backups by default, beside the default store', () => {
    const config = loadConfig({});
    expect(resolve(config.storeDir).endsWith(join('server', 'store'))).toBe(true);
    expect(resolve(config.dataPath)).toBe(resolve(config.storeDir, 'data.json'));
  });

  // @spec DATA-BACKUP-001, DATA-BACKUP-002
  it('writes a startup backup into <store directory>/backups after successful validation', async () => {
    const server = await startTestServer();
    await waitUntil(async () => (await listBackups(server.dir)).length > 0);
    const backups = await listBackups(server.dir);
    expect(backups).toEqual([{ name: `data-${START_STAMP}-startup.json`, kind: 'startup', stampIso: START_ISO }]);
    expect(await readFile(join(server.backupsDir, backups[0].name), 'utf8')).toBe(await readStoreText(server.dataPath));
    expect((await snapshotDir(server.dir)).filter((f) => f.startsWith('backups/'))).toEqual([`backups/data-${START_STAMP}-startup.json`]);
  });

  // @spec DATA-BACKUP-002
  it.each([
    ['a missing store', 'missing'],
    ['a corrupt store', 'corrupt'],
    ['a store with a blocking finding', corruptDocument('duplicateIds')],
  ])('writes no startup backup for %s', async (_label, store) => {
    const server = await startTestServer({ store });
    expect((await server.api.get('/api/health')).body.status).toBe('unavailable');
    await delay(50);
    expect(await listBackups(server.dir)).toEqual([]);
  });

  // @spec DATA-BACKUP-003
  it('writes an interval backup after a commit once the newest backup is older than 10 minutes', async () => {
    const server = await startTestServer();
    await waitUntil(async () => (await backupsOfKind(server.dir, 'startup')).length === 1);

    server.clock.set('2026-10-05T14:01:00.000Z');
    await insertGadget(server.repo, 'Committed after startup');

    server.clock.set('2026-10-05T14:09:00.000Z');
    await server.runner.run('store.backup', MANUAL);
    expect(await backupsOfKind(server.dir, 'interval')).toEqual([]);

    server.clock.set('2026-10-05T14:10:01.000Z');
    await server.runner.run('store.backup', MANUAL);
    const interval = await backupsOfKind(server.dir, 'interval');
    expect(interval).toEqual([{ name: 'data-20261005T141001Z-interval.json', kind: 'interval', stampIso: '2026-10-05T14:10:01.000Z' }]);
    expect(await readFile(join(server.backupsDir, interval[0].name), 'utf8')).toBe(await readStoreText(server.dataPath));
  });

  // @spec DATA-BACKUP-003
  it('writes no interval backup when no commit happened since the newest backup', async () => {
    const server = await startTestServer();
    await waitUntil(async () => (await backupsOfKind(server.dir, 'startup')).length === 1);
    server.clock.set('2026-10-05T14:30:00.000Z');
    await server.runner.run('store.backup', MANUAL);
    expect(await backupsOfKind(server.dir, 'interval')).toEqual([]);
  });

  // @spec DATA-BACKUP-003
  it('uses DL_BACKUP_INTERVAL_MIN for the interval', async () => {
    const server = await startTestServer({ config: { backupIntervalMin: 5 } });
    await waitUntil(async () => (await backupsOfKind(server.dir, 'startup')).length === 1);
    server.clock.set('2026-10-05T14:01:00.000Z');
    await insertGadget(server.repo, 'Committed');

    server.clock.set('2026-10-05T14:04:30.000Z');
    await server.runner.run('store.backup', MANUAL);
    expect(await backupsOfKind(server.dir, 'interval')).toEqual([]);

    server.clock.set('2026-10-05T14:05:01.000Z');
    await server.runner.run('store.backup', MANUAL);
    expect((await backupsOfKind(server.dir, 'interval')).map((b) => b.name)).toEqual(['data-20261005T140501Z-interval.json']);
  });

  // @spec DATA-BACKUP-010
  it('backs up the committed file, never the in-memory state of a write that failed', async () => {
    const fs = createFaultyFs();
    const server = await startTestServer({ fs });
    await waitUntil(async () => (await backupsOfKind(server.dir, 'startup')).length === 1);

    server.clock.set('2026-10-05T14:01:00.000Z');
    const saved = await insertGadget(server.repo, 'Saved');

    server.clock.set('2026-10-05T14:11:00.000Z');
    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: (p) => typeof p === 'string' && basename(p) === TMP_NAME });
    const lost = {};
    await insertGadget(server.repo, 'Lost', lost).then(
      () => {
        throw new Error('The failing write was expected to reject.');
      },
      () => undefined,
    );

    await server.runner.run('store.backup', MANUAL);
    const interval = await backupsOfKind(server.dir, 'interval');
    expect(interval.map((b) => b.name)).toEqual(['data-20261005T141100Z-interval.json']);
    const text = await readFile(join(server.backupsDir, interval[0].name), 'utf8');
    expect(text).toBe(await readStoreText(server.dataPath));
    const backedUp = JSON.parse(text);
    expect(backedUp.gadgets.map((g) => g.id)).toEqual([saved]);
    expect(text).not.toContain(lost.id);
  });

  // @spec DATA-BACKUP-010
  it('backs up exactly the store file the server committed after a successful commit', async () => {
    const server = await startTestServer();
    await waitUntil(async () => (await backupsOfKind(server.dir, 'startup')).length === 1);
    server.clock.set('2026-10-05T14:20:00.000Z');
    const id = await insertGadget(server.repo, 'Committed then backed up');
    await server.runner.run('store.backup', MANUAL);
    const [interval] = await backupsOfKind(server.dir, 'interval');
    expect(interval).toBeDefined();
    const backedUp = JSON.parse(await readFile(join(server.backupsDir, interval.name), 'utf8'));
    expect(backedUp).toEqual(await readStoreFile(server.dataPath));
    expect(backedUp.gadgets.map((g) => g.id)).toEqual([id]);
  });
});

describe('newestParsableBackup', () => {
  // @spec DATA-START-004
  it('returns the newest backup that parses, skipping newer ones that do not', async () => {
    const { dir, backupsDir } = await tempStore();
    await mkdir(backupsDir, { recursive: true });
    const valid = JSON.stringify(buildDocument(), null, 2);
    await writeFile(join(backupsDir, rollingName(1, 'startup')), valid, 'utf8');
    await writeFile(join(backupsDir, rollingName(2)), valid, 'utf8');
    await writeFile(join(backupsDir, rollingName(3)), '{ "schemaVersion": 1, ', 'utf8');
    const result = await newestParsableBackup({ storeDir: dir, fs: createFaultyFs() });
    expect(backupNameOf(result)).toBe(rollingName(2));
  });

  // @spec DATA-START-004
  it('returns null when no backup parses', async () => {
    const { dir, backupsDir } = await tempStore();
    await seedBackups(backupsDir, [rollingName(1)], 'not json');
    expect(await newestParsableBackup({ storeDir: dir, fs: createFaultyFs() })).toBeNull();
    const empty = await tempStore();
    expect(await newestParsableBackup({ storeDir: empty.dir, fs: createFaultyFs() })).toBeNull();
  });
});
