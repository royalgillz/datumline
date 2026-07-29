// DATA's own background jobs (data-platform design: Background Job Runner job
// table; Repository and JSON Store: Backups, Idempotency; Module Map
// `server/jobs/platform-jobs.js`).
//
// Each export returns the registration for runner.register (and
// platform.job): { name, owner, everyMs, triggers, run }.
//
//   store.backup       every config.backupIntervalMin minutes. A run writes an
//                      `interval` backup only when the newest backup is at
//                      least that old and a commit happened since it (the
//                      store's storeRev or storeEpoch differs from the
//                      backed-up file's), then prunes rolling backups to
//                      config.backupKeep. The copy runs while the job holds
//                      the writer through an empty transaction, so it is
//                      always the committed file at a known storeRev.
//   idempotency.prune  every 60 minutes; removes idempotencyRecords entries
//                      older than 24 h in one transaction, and commits nothing
//                      when none is that old.
//
// storeBackupJob(config, { fs, backupHooks }) accepts the fs/promises-compatible
// adapter createServer was given (default node:fs/promises) and the registry's
// backup hooks (an array, or a function returning the registry's
// backupHooks(), read at each run so components registered after DATA count).
// After its own backup step, every run calls each hook as
// run({ kind: "interval", nowIso, storeDir, fs }), whether or not it wrote a
// data backup; a hook that throws fails the run (DATA-JOB-039).
//
// createCommitBackups({ repo, storeDir, config, fs, logger }) is the commit
// side of the interval backup (DATA-BACKUP-003): after each successful commit,
// whatever GL_JOBS says, it writes an `interval` backup when the newest backup
// is older than config.backupIntervalMin, then prunes rolling backups. It
// remembers the newest backup's stamp, so a commit inside the interval costs
// no file operation; when one may be due it copies the file while holding the
// writer through an empty transaction (source `system`), like store.backup.
// @spec DATA-JOB-026, DATA-JOB-027, DATA-JOB-008, DATA-IDEM-015, DATA-BACKUP-003, DATA-BACKUP-008, DATA-BACKUP-010

import * as nodeFs from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { pruneRolling, writeBackup } from '../repo/backups.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_BACKUP_INTERVAL_MIN = 10;
const DEFAULT_BACKUP_KEEP = 50;
const BACKUP_NAME_RE = /^data-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([a-z]+)\.json$/;

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function stampOf(iso) {
  return new Date(Date.parse(iso)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

async function newestBackup(storeDir, fs) {
  let names;
  try {
    names = await fs.readdir(join(storeDir, 'backups'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  let newest = null;
  for (const name of names) {
    const m = BACKUP_NAME_RE.exec(String(name));
    if (!m) continue;
    const stampMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    if (!newest || stampMs > newest.stampMs || (stampMs === newest.stampMs && name > newest.name)) {
      newest = { name: String(name), path: join(storeDir, 'backups', String(name)), stampMs };
    }
  }
  return newest;
}

async function backedUpState(path, fs) {
  try {
    const document = JSON.parse(await fs.readFile(path, 'utf8'));
    return { storeRev: document?.storeRev ?? null, storeEpoch: document?.meta?.storeEpoch ?? null };
  } catch {
    return null;
  }
}

/**
 * The `store.backup` job registration.
 * @param {{ backupIntervalMin?: number, backupKeep?: number, storeDir?: string, dataPath?: string }} config
 * @param {{ fs?: object, backupHooks?: Array<{ run: Function, owner: string|null }> | (() => Array<{ run: Function, owner: string|null }>) }} [options]
 */
// @spec DATA-JOB-026, DATA-JOB-039, DATA-BACKUP-003, DATA-BACKUP-008, DATA-BACKUP-010
export function storeBackupJob(config, { fs, backupHooks } = {}) {
  const intervalMin = Number.isFinite(config?.backupIntervalMin) && config.backupIntervalMin > 0 ? config.backupIntervalMin : DEFAULT_BACKUP_INTERVAL_MIN;
  const keep = Number.isFinite(config?.backupKeep) && config.backupKeep > 0 ? config.backupKeep : DEFAULT_BACKUP_KEEP;
  const everyMs = intervalMin * MINUTE_MS;
  const storeDir = config?.storeDir ?? (config?.dataPath ? dirname(config.dataPath) : null);
  const files = fs ?? nodeFs;
  // The newest backup this job knows the content of: { name, storeRev, storeEpoch }.
  let known = null;

  async function run(ctx) {
    if (!storeDir) throw new Error('store.backup needs config.storeDir or config.dataPath.');
    await backupStore(ctx);
    // DATA-JOB-039: every run calls each registered hook, whether or not the
    // step above wrote a data backup. A hook that throws fails the run.
    const hooks = typeof backupHooks === 'function' ? backupHooks() : (backupHooks ?? []);
    for (const hook of hooks) {
      await hook.run({ kind: 'interval', nowIso: ctx.now, storeDir, fs: files });
    }
  }

  async function backupStore(ctx) {
    const nowIso = ctx.now;
    const nowMs = Date.parse(nowIso);
    const tooYoung = (newest) => newest !== null && nowMs - newest.stampMs < everyMs;
    if (tooYoung(await newestBackup(storeDir, files))) return;

    await ctx.transact(async () => {
      const newest = await newestBackup(storeDir, files);
      if (tooYoung(newest)) return;

      const storeRev = ctx.repo.storeRev();
      const storeEpoch = ctx.repo.storeEpoch();
      if (newest) {
        const content = known?.name === newest.name ? known : await backedUpState(newest.path, files);
        if (content) known = { name: newest.name, storeRev: content.storeRev, storeEpoch: content.storeEpoch };
        if (content && content.storeRev === storeRev && content.storeEpoch === storeEpoch) return;
      }

      await writeBackup({ storeDir, kind: 'interval', nowIso, ...(fs ? { fs } : {}) });
      known = { name: `data-${stampOf(nowIso)}-interval.json`, storeRev, storeEpoch };
      await pruneRolling({ storeDir, keep, ...(fs ? { fs } : {}) });
      ctx.log(`Wrote the interval backup ${known.name} at storeRev ${storeRev}.`);
    });
  }

  return { name: 'store.backup', owner: 'DATA', everyMs, triggers: [], run };
}

/**
 * The commit side of the interval backup (DATA-BACKUP-003).
 * @param {{ repo: object, storeDir: string, config?: { backupIntervalMin?: number, backupKeep?: number }, fs?: object, logger?: object }} options
 * @returns {{ afterCommit: (commit: { atIso?: string, requestId?: string | null }) => void, knowBackup: (stampIso: string) => void, idle: () => Promise<void> }}
 */
// @spec DATA-BACKUP-003
export function createCommitBackups({ repo, storeDir, config, fs, logger } = {}) {
  const intervalMin = Number.isFinite(config?.backupIntervalMin) && config.backupIntervalMin > 0 ? config.backupIntervalMin : DEFAULT_BACKUP_INTERVAL_MIN;
  const keep = Number.isFinite(config?.backupKeep) && config.backupKeep > 0 ? config.backupKeep : DEFAULT_BACKUP_KEEP;
  const intervalMs = intervalMin * MINUTE_MS;
  const files = fs ?? nodeFs;
  // Stamp (ms) of the newest backup this process knows of, or null when unknown.
  let newestMs = null;
  let pending = null;

  function knowBackup(stampIso) {
    const ms = Date.parse(stampIso);
    if (Number.isFinite(ms) && (newestMs === null || ms > newestMs)) newestMs = ms;
  }

  async function backUp(tx) {
    const nowIso = tx.now;
    const nowMs = Date.parse(nowIso);
    const newest = await newestBackup(storeDir, files);
    newestMs = newest ? newest.stampMs : null;
    if (newest && nowMs - newest.stampMs < intervalMs) return;
    const written = await writeBackup({ storeDir, kind: 'interval', nowIso, fs: files });
    knowBackup(written.stampIso);
    await pruneRolling({ storeDir, keep, fs: files });
  }

  function afterCommit(commit) {
    if (pending || !storeDir || !repo) return;
    const atMs = Date.parse(commit?.atIso ?? '');
    if (newestMs !== null && Number.isFinite(atMs) && atMs - newestMs < intervalMs) return;
    const requestId = commit?.requestId ?? null;
    pending = repo
      .transact((tx) => backUp(tx), { actor: { system: true, jobName: null }, source: 'system', requestId })
      .catch((error) => {
        logger?.warn?.('The interval backup after a commit could not be written.', {
          requestId,
          details: { message: String(error?.message ?? error) },
        });
      })
      .finally(() => {
        pending = null;
      });
  }

  return {
    afterCommit,
    knowBackup,
    /** Resolves once no backup started by a commit is in progress. */
    idle: () => (pending ? pending.then(() => undefined) : Promise.resolve()),
  };
}

/**
 * The `idempotency.prune` job registration. Removal goes through the
 * transaction's tx.pruneIdempotencyRecords(beforeIso), the one removal the
 * store allows (DATA-STORE-006, DATA-STORE-020).
 */
// @spec DATA-JOB-027, DATA-IDEM-015, DATA-JOB-008
export function idempotencyPruneJob() {
  async function run(ctx) {
    const nowMs = Date.parse(ctx.now);
    const beforeIso = new Date(nowMs - DAY_MS).toISOString();
    const isOld = (record) => {
      const createdMs = Date.parse(record?.createdAtIso ?? '');
      return Number.isFinite(createdMs) && createdMs < nowMs - DAY_MS;
    };
    if (!toArray(ctx.repo.list('idempotencyRecords', {})).some(isOld)) return;
    await ctx.transact(async (tx) => {
      if (typeof tx.pruneIdempotencyRecords !== 'function') {
        throw new Error('The repository transaction offers no pruneIdempotencyRecords for the idempotency.prune job.');
      }
      await tx.pruneIdempotencyRecords(beforeIso);
    });
  }

  return { name: 'idempotency.prune', owner: 'DATA', everyMs: HOUR_MS, triggers: [], run };
}
