// The one FIFO writer (data-platform design: Writer queue and commit; Module
// Map `server/repo/writer-queue.js`).
//
// enqueue(job) calls job() when the writer is free and resolves to its result,
// so exactly one transaction runs at a time, in arrival order. A job that
// waits longer than the wait limit is removed from the queue and rejects with
// StoreBusy; it never runs later. A job that throws releases the writer.
//
// enqueue(job, { afterRelease }) calls afterRelease(result) once the job has
// succeeded and the writer is released, before the next waiting job starts
// and before the caller sees the result. The repository publishes a commit's
// change events and job triggers there (commit step 7), so every listener
// runs with the writer free and commits are published in storeRev order.
// @spec DATA-WRITE-003, DATA-WRITE-004, DATA-WRITE-005, DATA-WRITE-017

import { StoreBusy } from './errors.js';

/** The designed wait limit (10 s). */
export const DEFAULT_WAIT_LIMIT_MS = 10_000;

/**
 * Creates the writer queue.
 * @param {{ waitLimitMs?: number }} [options]
 * @returns {{ enqueue: <T>(job: () => T | Promise<T>) => Promise<T>, size: () => number, busy: () => boolean }}
 */
// @spec DATA-WRITE-003, DATA-WRITE-005
export function createWriterQueue({ waitLimitMs = DEFAULT_WAIT_LIMIT_MS } = {}) {
  const waiting = [];
  let running = false;

  function start(entry) {
    running = true;
    let result;
    try {
      result = Promise.resolve(entry.job());
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(
      (value) => {
        running = false;
        try {
          entry.afterRelease?.(value);
        } finally {
          entry.resolve(value);
          pump();
        }
      },
      (error) => {
        running = false;
        entry.reject(error);
        pump();
      },
    );
  }

  function pump() {
    if (running) return;
    const entry = waiting.shift();
    if (!entry) return;
    clearTimeout(entry.timer);
    start(entry);
  }

  /**
   * Runs `job` once the writer is free.
   * @template T
   * @param {() => T | Promise<T>} job
   * @param {{ afterRelease?: (result: T) => void }} [options]
   *   afterRelease runs once the job succeeded and the writer is released,
   *   before the next job starts and before the returned promise settles
   * @returns {Promise<T>}
   */
  function enqueue(job, { afterRelease } = {}) {
    return new Promise((resolve, reject) => {
      const entry = { job, resolve, reject, timer: null, afterRelease: typeof afterRelease === 'function' ? afterRelease : null };
      if (!running && waiting.length === 0) {
        start(entry);
        return;
      }
      entry.timer = setTimeout(() => {
        const index = waiting.indexOf(entry);
        if (index < 0) return;
        waiting.splice(index, 1);
        reject(new StoreBusy());
      }, waitLimitMs);
      waiting.push(entry);
    });
  }

  return {
    enqueue,
    /** The number of jobs waiting (not counting the running one). */
    size: () => waiting.length,
    /** True while a job holds the writer. */
    busy: () => running,
  };
}
