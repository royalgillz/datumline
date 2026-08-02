// Background job runner (data-platform design: Background Job Runner; Module
// Map `server/jobs/runner.js`; Test seams "Jobs").
//
// The runner schedules; job bodies belong to their owners. It runs in the
// server process, so jobs run with no browser open and once per schedule.
// Each job gets an in-memory run record, an overlap guard, interval
// scheduling with real timers (everyMs apart), a catch-up run when the store
// is available at start, debounced commit triggers, failure accounting with
// NOTIF's system_job_failing request after three consecutive failures, and a
// NOTIF recheck on recovery.
//
// Wiring beyond the Module Map signature (all optional):
//   - createRunner({ ..., domain, source, available, newRunId }): `domain` is
//     ctx.domain (default an empty frozen object); `source` is the
//     transaction source of job writes (`job`, or `seed` when the seed
//     generator drives the runner, which then also writes the runner's own
//     follow-up transactions, system_job_failing and the recheck, with source
//     seed instead of system); `newRunId` makes ctx.runId (default
//     crypto.randomUUID; the seed passes one drawn from its PRNG, so a seeded
//     store records the same run IDs on every run);
//     `available` defaults to `repo != null`, and an unavailable runner runs
//     nothing (unavailable mode).
//   - runner.attachHealth(health) links system health when createHealth runs
//     after createRunner (createHealth calls it itself when given the runner).
//   - runner.has(name), runner.consecutiveFailures(name) and runner.idle()
//     (resolves once no run is in progress).
//   - runner.run(name, trigger, { requestId, source }): the action entry's
//     pre-action activations pass the triggering request's ID and source.
//     ctx.trigger stays { kind } (plus changes for commit, programCode for
//     pre_action); every transaction of that run carries the request ID and,
//     when the source is seed, source seed; every log line of the run carries
//     its runId and the request ID.
// @spec DATA-JOB-001, DATA-JOB-002, DATA-JOB-003, DATA-JOB-004, DATA-JOB-005, DATA-JOB-006, DATA-JOB-007, DATA-JOB-010, DATA-JOB-011, DATA-JOB-012, DATA-JOB-013, DATA-JOB-015, DATA-JOB-028, DATA-JOB-030, DATA-JOB-031, DATA-JOB-032, DATA-JOB-033, DATA-JOB-034, DATA-JOB-035, DATA-JOB-036, DATA-JOB-037, DATA-SEAM-009

import { randomUUID } from 'node:crypto';

import { systemOccurrenceRef } from '../../src/domain/notificationRules.js';

const TRIGGER_KINDS = new Set(['startup', 'schedule', 'commit', 'manual', 'pre_action']);
const DESIGN_TRIGGER_DEBOUNCE_MS = 2000;
const FAILURE_THRESHOLD = 3;
const EMPTY_DOMAIN = Object.freeze({});

function isoOf(value, fallbackIso) {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(Date.parse(value)).toISOString();
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  return fallbackIso;
}

function describeError(error) {
  if (error && typeof error === 'object') {
    const described = { code: typeof error.code === 'string' ? error.code : null, message: String(error.message ?? error) };
    const invariant = error.details?.invariant;
    if (typeof invariant === 'string') described.invariant = invariant;
    return described;
  }
  return { code: null, message: String(error) };
}

function logLine(logger, level, message, fields) {
  const write = logger?.[level];
  if (typeof write !== 'function') return;
  try {
    write.call(logger, message, fields);
  } catch {
    // A failing log sink never takes a job or the process down.
  }
}

function unref(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function newRunRecord(name) {
  return {
    name,
    lastStartedAtIso: null,
    lastFinishedAtIso: null,
    lastOutcome: null,
    lastError: null,
    runs: 0,
    failures: 0,
    skippedOverlaps: 0,
    ranSinceStartup: false,
    warnings: [],
  };
}

function snapshotOf(record) {
  return {
    ...record,
    lastError: record.lastError ? { ...record.lastError } : null,
    warnings: record.warnings.map((w) => ({ ...w })),
  };
}

/**
 * ctx.trigger as the design defines it: { kind }, plus changes for a commit
 * trigger only and programCode for a pre_action trigger only (the program of
 * the evaluation the triggering action acts on, or null for every program).
 * Anything else a caller passes is dropped.
 */
// @spec DATA-JOB-035, DATA-JOB-041
function normalizeTrigger(trigger) {
  const given = trigger ?? { kind: 'manual' };
  if (typeof given !== 'object' || !TRIGGER_KINDS.has(given.kind)) {
    throw new TypeError(`A job trigger kind is one of ${[...TRIGGER_KINDS].join(', ')}.`);
  }
  if (given.kind === 'commit') {
    return Object.freeze({ kind: 'commit', changes: Array.isArray(given.changes) ? given.changes.map((c) => ({ ...c })) : [] });
  }
  if (given.kind === 'pre_action') {
    return Object.freeze({ kind: 'pre_action', programCode: typeof given.programCode === 'string' ? given.programCode : null });
  }
  return Object.freeze({ kind: given.kind });
}

/**
 * The run's own options: the triggering request's ID and the transaction
 * source. Older callers passed them inside the trigger; both are accepted.
 */
function runOptionsOf(trigger, options) {
  const requestId = options?.requestId ?? trigger?.requestId;
  const source = options?.source ?? trigger?.source;
  return { requestId: typeof requestId === 'string' && requestId.length > 0 ? requestId : null, source: typeof source === 'string' ? source : null };
}

/**
 * @param {{
 *   repo?: object | null, clock: { nowMs: () => number, nowIso: () => string }, health?: object | null,
 *   notifyHook?: Function | null, logger?: object | null, timings?: { triggerDebounceMs?: number },
 *   enabled?: boolean, domain?: object, source?: 'job' | 'seed', available?: boolean,
 * }} options
 */
// @spec DATA-JOB-001, DATA-JOB-002, DATA-SEAM-009, DATA-SEAM-017
export function createRunner({
  repo = null,
  clock,
  health = null,
  notifyHook = null,
  logger = null,
  timings = {},
  enabled = true,
  domain = EMPTY_DOMAIN,
  source = 'job',
  available,
  newRunId = randomUUID,
} = {}) {
  if (!clock || typeof clock.nowIso !== 'function') throw new TypeError('createRunner needs the server clock.');
  const isAvailable = available ?? repo != null;
  const debounceMs = Number.isFinite(timings?.triggerDebounceMs) ? timings.triggerDebounceMs : DESIGN_TRIGGER_DEBOUNCE_MS;
  const jobs = new Map();
  let healthRef = health;
  let started = false;
  let stopped = false;
  let unsubscribe = null;
  const reportedErrors = new WeakSet();

  const readView = repo
    ? Object.freeze({
        get: (collection, id) => repo.get(collection, id),
        list: (collection, query = {}) => repo.list(collection, query),
        storeRev: () => repo.storeRev(),
        storeEpoch: () => repo.storeEpoch(),
        storeOrigin: () => (typeof repo.storeOrigin === 'function' ? repo.storeOrigin() : null),
      })
    : null;

  function jobActor(name) {
    return { system: true, jobName: name };
  }

  /** Records a failed job transaction in system health once per error. */
  // @spec DATA-JOB-031, DATA-JOB-037
  function reportTransactionError(error) {
    if (!error || typeof error !== 'object' || reportedErrors.has(error)) return;
    reportedErrors.add(error);
    if (error.code === 'INTEGRITY_VIOLATION') {
      const details = error.details ?? {};
      const event = {
        owner: 'DATA',
        code: 'INTEGRITY_VIOLATION',
        invariant: typeof details.invariant === 'string' ? details.invariant : null,
        entityType: details.collection ?? null,
        entityId: details.id ?? null,
        source: 'job',
        requestId: null,
      };
      if (typeof healthRef?.recordCommitViolation === 'function') healthRef.recordCommitViolation(event);
      else healthRef?.recordIntegrityViolation?.({ owner: event.owner, code: event.invariant ?? event.code, entityType: event.entityType, entityId: event.entityId, source: event.source });
    } else if (error.code === 'STORE_WRITE_FAILED') {
      healthRef?.recordWrite?.({ ok: false, error });
    }
  }

  /** A transaction of the runner's own (system_job_failing, recheck), never inside a run. */
  // @spec NOTIF-SYS-002
  async function systemTransaction(name, requestsAt) {
    return repo.transact(
      async (tx) => {
        const requests = requestsAt(isoOf(tx?.now, clock.nowIso()));
        if (typeof tx.requestNotifications === 'function') tx.requestNotifications(requests);
        else if (typeof notifyHook === 'function') await notifyHook(tx, requests);
      },
      { actor: jobActor(name), source: source === 'seed' ? 'seed' : 'system', requestId: null, clock },
    );
  }

  // @spec DATA-JOB-012, NOTIF-SYS-001, NOTIF-SYS-002, NOTIF-SYS-003, NOTIF-DEDUP-019
  async function requestJobFailing(entry) {
    try {
      await systemTransaction(entry.name, (nowIso) => [
        {
          kind: 'notify',
          type: 'system_job_failing',
          entity: { entityType: 'system', entityId: entry.name },
          programCode: null,
          occurrenceRef: systemOccurrenceRef(entry.name, nowIso),
          actorUserId: null,
          causedByUserId: null,
          context: {},
        },
      ]);
      entry.failingRequestUnsent = false;
    } catch (error) {
      entry.failingRequestUnsent = true;
      reportTransactionError(error);
      logLine(logger, 'error', `The system_job_failing request for job ${entry.name} could not be written: ${describeError(error).message}`, {
        details: { jobName: entry.name },
      });
    }
  }

  // @spec DATA-JOB-034, NOTIF-SYS-005
  async function sendRecheck(entry) {
    try {
      await systemTransaction(entry.name, () => [{ kind: 'recheck', entity: { entityType: 'system', entityId: entry.name } }]);
      entry.needsRecheck = false;
    } catch (error) {
      reportTransactionError(error);
      logLine(logger, 'error', `The recheck request for job ${entry.name} could not be written: ${describeError(error).message}`, {
        details: { jobName: entry.name },
      });
    }
  }

  // @spec DATA-JOB-002, DATA-JOB-007, DATA-JOB-008, DATA-JOB-010, DATA-JOB-013, DATA-JOB-028, DATA-JOB-033, DATA-JOB-038, DATA-API-025, DATA-CHECK-017
  async function executeRun(entry, trigger, runOptions = {}) {
    const runId = newRunId();
    const nowIso = clock.nowIso();
    const record = entry.record;
    record.lastStartedAtIso = nowIso;
    const warnings = [];
    const state = { commits: 0, failedTransaction: null, openTransactions: [] };
    // A pre-action activation runs inside a request: its transactions and log
    // lines carry that request's ID. A run the seed generator drives writes
    // with source seed (DATA-JOB-007).
    const requestId = runOptions.requestId ?? null;
    const txSource = runOptions.source === 'seed' ? 'seed' : source;
    // Job writes are system effects: commit validation checks them like every
    // write, and the runner never asks IAM canPerform about them nor
    // scope-filters the job's reads (DATA-JOB-038).
    const lineFields = (extra) => ({ runId, ...(requestId ? { requestId } : {}), ...extra });

    async function transact(work) {
      if (typeof work !== 'function') throw new TypeError('ctx.transact takes a function of the transaction.');
      const revBefore = repo.storeRev();
      let result;
      try {
        result = await repo.transact(
          async (tx) => {
            state.openTransactions.push(tx);
            try {
              return await work(tx);
            } finally {
              const at = state.openTransactions.lastIndexOf(tx);
              if (at >= 0) state.openTransactions.splice(at, 1);
            }
          },
          { actor: jobActor(entry.name), source: txSource, requestId, clock },
        );
      } catch (error) {
        reportTransactionError(error);
        if (error?.code === 'INTEGRITY_VIOLATION' && !state.failedTransaction) state.failedTransaction = error;
        throw error;
      }
      const committed = result && typeof result === 'object' && 'commit' in result ? result.commit != null : repo.storeRev() !== revBefore;
      if (committed) state.commits += 1;
      return result;
    }

    function notify(requests) {
      const list = Array.isArray(requests) ? requests : [requests];
      const open = state.openTransactions[state.openTransactions.length - 1];
      if (open) {
        open.requestNotifications(list);
        return undefined;
      }
      return transact((tx) => {
        tx.requestNotifications(list);
      });
    }

    function warn(code, message) {
      warnings.push({ code: String(code), message: String(message), atIso: clock.nowIso() });
    }

    function log(message, details) {
      logLine(logger, 'info', `Job ${entry.name} run ${runId}: ${String(message)}`, lineFields({ details }));
    }

    // The runner sets source to the job's name, so a job cannot misstate it; the job removes its own duplicates.
    // @spec DATA-JOB-040
    function recordIntegrityViolation({ owner = null, code = null, entityType = null, entityId = null } = {}) {
      healthRef?.recordIntegrityViolation?.({ owner, code, entityType, entityId, source: entry.name });
    }

    const ctx = Object.freeze({ now: nowIso, repo: readView, transact, domain, notify, warn, log, recordIntegrityViolation, runId, trigger });

    let failure = null;
    try {
      await entry.run(ctx); // The returned value is ignored (DATA-JOB-028).
    } catch (error) {
      failure = error;
      reportTransactionError(error);
    }
    if (!failure && state.failedTransaction) failure = state.failedTransaction;

    record.runs += 1;
    record.lastFinishedAtIso = clock.nowIso();
    record.ranSinceStartup = true;
    record.warnings = warnings;
    if (failure) {
      record.lastOutcome = 'failed';
      record.lastError = describeError(failure);
      record.failures += 1;
      entry.consecutiveFailures += 1;
      entry.needsRecheck = true;
      logLine(logger, 'error', `Job ${entry.name} run ${runId} failed: ${record.lastError.message}`, lineFields({
        details: { jobName: entry.name, code: record.lastError.code },
      }));
    } else {
      record.lastOutcome = state.commits > 0 ? 'changed' : 'ok';
      record.lastError = null;
      entry.consecutiveFailures = 0;
      entry.failingRequestUnsent = false;
    }

    // Follow-up requests run in transactions of their own, after the run
    // (outside the overlap guard): system_job_failing on the third
    // consecutive failure, or again while an earlier one was not written;
    // a recheck on the first success after startup or after a failure.
    if (failure) {
      const reached = entry.consecutiveFailures === FAILURE_THRESHOLD;
      const again = entry.consecutiveFailures > FAILURE_THRESHOLD && entry.failingRequestUnsent;
      return reached || again ? () => requestJobFailing(entry) : null;
    }
    return entry.needsRecheck ? () => sendRecheck(entry) : null;
  }

  const followUps = new Set();

  function startRun(entry, trigger, runOptions = {}) {
    const promise = (async () => {
      let followUp = null;
      try {
        followUp = await executeRun(entry, trigger, runOptions);
      } catch (error) {
        // executeRun records every failure itself; anything left is a runner defect.
        logLine(logger, 'error', `The job runner failed while running ${entry.name}: ${describeError(error).message}`, {
          ...(runOptions.requestId ? { requestId: runOptions.requestId } : {}),
          details: { jobName: entry.name },
        });
      } finally {
        entry.running = null;
      }
      const record = snapshotOf(entry.record);
      if (!stopped && entry.rerunAfterCurrent && entry.pendingChanges.length > 0) {
        entry.rerunAfterCurrent = false;
        startCommitRun(entry);
      }
      if (followUp) {
        const pending = followUp();
        followUps.add(pending);
        try {
          await pending;
        } finally {
          followUps.delete(pending);
        }
      }
      return record;
    })();
    entry.running = promise;
    return promise;
  }

  // @spec DATA-JOB-005, DATA-JOB-035, DATA-JOB-036
  function startCommitRun(entry) {
    const changes = entry.pendingChanges.splice(0, entry.pendingChanges.length);
    startRun(entry, Object.freeze({ kind: 'commit', changes })).catch(() => {});
  }

  function fireCommitTrigger(entry) {
    entry.debounceTimer = null;
    if (stopped || entry.pendingChanges.length === 0) return;
    if (entry.running) {
      entry.rerunAfterCurrent = true;
      return;
    }
    startCommitRun(entry);
  }

  // @spec DATA-JOB-005, DATA-JOB-006
  function onCommit(event) {
    if (stopped || !event) return;
    const changes = Array.isArray(event.changes) ? event.changes : [];
    for (const entry of jobs.values()) {
      if (entry.triggers.size === 0) continue;
      if (event.jobName && event.jobName === entry.name) continue;
      const refs = changes
        .filter((c) => c && entry.triggers.has(c.collection))
        .map((c) => ({ collection: c.collection, id: c.id, version: c.version }));
      if (refs.length === 0) continue;
      entry.pendingChanges.push(...refs);
      if (!entry.debounceTimer) entry.debounceTimer = unref(setTimeout(() => fireCommitTrigger(entry), debounceMs));
    }
  }

  // @spec DATA-JOB-003
  function tick(entry) {
    if (stopped) return;
    if (entry.running) {
      entry.record.skippedOverlaps += 1;
      return;
    }
    startRun(entry, Object.freeze({ kind: 'schedule' })).catch(() => {});
  }

  function schedule(entry) {
    if (entry.intervalTimer || !Number.isFinite(entry.everyMs) || entry.everyMs <= 0) return;
    entry.intervalTimer = unref(setInterval(() => tick(entry), entry.everyMs));
  }

  function schedulingActive() {
    return started && !stopped && enabled && isAvailable;
  }

  // @spec DATA-JOB-002
  function register({ name, owner = null, everyMs = null, triggers = [], run } = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new TypeError('A job registration needs a name.');
    if (jobs.has(name)) throw new Error(`Job ${name} (owner ${owner ?? 'unknown'}) is already registered.`);
    if (typeof run !== 'function') throw new TypeError(`Job ${name} (owner ${owner ?? 'unknown'}) needs a run function.`);
    if (everyMs !== null && everyMs !== undefined && !(Number.isFinite(everyMs) && everyMs > 0)) {
      throw new TypeError(`Job ${name} (owner ${owner ?? 'unknown'}) needs a positive everyMs or none.`);
    }
    if (triggers !== undefined && triggers !== null && !Array.isArray(triggers)) {
      throw new TypeError(`Job ${name} (owner ${owner ?? 'unknown'}) lists its trigger collections as an array.`);
    }
    const entry = {
      name,
      owner,
      everyMs: everyMs ?? null,
      triggers: new Set(triggers ?? []),
      run,
      record: newRunRecord(name),
      running: null,
      consecutiveFailures: 0,
      failingRequestUnsent: false,
      needsRecheck: true,
      pendingChanges: [],
      debounceTimer: null,
      rerunAfterCurrent: false,
      intervalTimer: null,
    };
    jobs.set(name, entry);
    if (schedulingActive()) {
      schedule(entry);
      startRun(entry, Object.freeze({ kind: 'startup' })).catch(() => {});
    }
    return snapshotOf(entry.record);
  }

  /**
   * Runs one job at once under the overlap guard; resolves to its run record.
   * @param {string} name
   * @param {{ kind: string, changes?: object[], programCode?: string | null }} [trigger]
   * @param {{ requestId?: string | null, source?: 'user' | 'seed' }} [options]
   *   the triggering request of a pre-action activation
   */
  // @spec DATA-SEAM-009, DATA-JOB-003, DATA-JOB-030, DATA-JOB-035
  async function run(name, trigger, options) {
    const entry = jobs.get(name);
    if (!entry) throw new Error(`No job named ${name} is registered.`);
    const runOptions = runOptionsOf(trigger, options);
    const normalized = normalizeTrigger(trigger);
    if (!isAvailable || stopped) return snapshotOf(entry.record);
    if (entry.running) {
      if (normalized.kind === 'commit') {
        entry.pendingChanges.push(...normalized.changes);
        entry.rerunAfterCurrent = true;
      } else {
        entry.record.skippedOverlaps += 1;
      }
      return snapshotOf(entry.record);
    }
    return startRun(entry, normalized, runOptions);
  }

  // @spec DATA-JOB-004, DATA-JOB-015, DATA-JOB-030
  function start() {
    if (started) return;
    started = true;
    if (!schedulingActive()) return;
    if (repo && typeof repo.onCommit === 'function') {
      const off = repo.onCommit(onCommit);
      unsubscribe = typeof off === 'function' ? off : null;
    }
    for (const entry of jobs.values()) {
      schedule(entry);
      startRun(entry, Object.freeze({ kind: 'startup' })).catch(() => {});
    }
  }

  function stop() {
    stopped = true;
    for (const entry of jobs.values()) {
      if (entry.intervalTimer) clearInterval(entry.intervalTimer);
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.intervalTimer = null;
      entry.debounceTimer = null;
      entry.pendingChanges.length = 0;
      entry.rerunAfterCurrent = false;
    }
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch {
        // The repository may already be closed.
      }
      unsubscribe = null;
    }
  }

  // @spec DATA-JOB-028, DATA-JOB-032
  function status(name) {
    const entry = jobs.get(name);
    return entry ? snapshotOf(entry.record) : null;
  }

  function statuses() {
    return [...jobs.keys()].sort().map((name) => snapshotOf(jobs.get(name).record));
  }

  const runner = {
    register,
    run,
    start,
    stop,
    status,
    statuses,
    has: (name) => jobs.has(name),
    consecutiveFailures: (name) => jobs.get(name)?.consecutiveFailures ?? 0,
    idle: () => Promise.allSettled([...[...jobs.values()].map((e) => e.running).filter(Boolean), ...followUps]).then(() => undefined),
    attachHealth(next) {
      healthRef = next ?? null;
    },
  };
  if (healthRef && typeof healthRef.attachRunner === 'function') healthRef.attachRunner(runner);
  return runner;
}
