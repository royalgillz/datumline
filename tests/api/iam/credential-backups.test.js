// @vitest-environment node
//
// IAM's interval credential backups on the store's backup schedule
// (sub-slice 2b), against the in-process server with the real IAM component.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-specs.md
// (IAM-CRED-003: rolling credential backups named
// credentials-<yyyymmddThhmmssZ>-<kind>.json, kinds startup and interval) and
// docs/intent/data-platform/data-platform-design.md (Backups: IAM registers
// the one backup hook through platform.backupHook; the `store.backup` job
// calls it on every run with { kind: "interval", nowIso, storeDir, fs }, and
// the hook decides whether its file changed; Module Map `server/iam/`: the
// credential backup registered through platform.backupHook):
//   - after a credential change, a `store.backup` run writes
//     <storeDir>/backups/credentials-<stamp of the run>-interval.json, a copy
//     of the committed credentials.json;
//   - there is no second backup timer: without a `store.backup` run no
//     interval credential backup appears;
//   - starting the server with a credentials.json present writes
//     <storeDir>/backups/credentials-<stamp of the start>-startup.json, a copy
//     of credentials.json as loaded (identity-access design, Credentials
//     Store: rolling backups of kinds `startup` and `interval`).
//
// Test data only: every user below is fictional.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { sendRequest } from '../../helpers/server/api-client.js';
import { bumpSessionEpoch, isoAfterStart, PIPELINE_USERS, startPipelineServer } from '../../helpers/server/iam-pipeline-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const MANUAL = Object.freeze({ kind: 'manual' });
const INTERVAL_RE = /^credentials-(\d{8}T\d{6}Z)-interval\.json$/;
const QAS = PIPELINE_USERS.qas;

afterEach(async () => {
  await closeAllTestServers();
});

function stampOf(iso) {
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

async function intervalCredentialBackups(server) {
  let names = [];
  try {
    names = await readdir(join(server.dir, 'backups'));
  } catch {
    names = [];
  }
  return names.filter((n) => INTERVAL_RE.test(n)).sort();
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

describe('interval credential backups', () => {
  // @spec IAM-CRED-003, DATA-JOB-039
  it('writes credentials-<stamp>-interval.json from the store.backup run after a credential change, a copy of credentials.json', async () => {
    const server = await startPipelineServer();
    expect(await intervalCredentialBackups(server)).toEqual([]);

    server.clock.set(isoAfterStart(5 * 60 * 1000));
    await bumpSessionEpoch(server, QAS.id);
    // No timer of IAM's own writes an interval backup.
    expect(await intervalCredentialBackups(server)).toEqual([]);

    const runIso = isoAfterStart(15 * 60 * 1000);
    server.clock.set(runIso);
    await server.runner.run('store.backup', MANUAL);

    const backups = await intervalCredentialBackups(server);
    expect(backups).toEqual([`credentials-${stampOf(runIso)}-interval.json`]);
    const current = await readJson(join(server.dir, 'credentials.json'));
    expect(await readJson(join(server.dir, 'backups', backups[0]))).toEqual(current);
    expect(current.credentials.find((c) => c.userId === QAS.id).sessionEpoch).toBe(2);
  });
});

describe('startup credential backup', () => {
  // @spec IAM-CRED-003
  it('writes credentials-<stamp of the start>-startup.json at server start, a copy of credentials.json', async () => {
    const server = await startPipelineServer();
    // Every IAM route waits for IAM's load, which writes the startup backup.
    const config = await sendRequest(server.url, 'GET', '/api/auth/config');
    expect(config.status).toBe(200);

    const names = (await readdir(join(server.dir, 'backups'))).filter((n) => n.startsWith('credentials-')).sort();
    expect(names).toEqual([`credentials-${stampOf(START_ISO)}-startup.json`]);
    const current = await readJson(join(server.dir, 'credentials.json'));
    expect(await readJson(join(server.dir, 'backups', names[0]))).toEqual(current);
    expect(current.credentials.length).toBeGreaterThan(0);
  });
});
