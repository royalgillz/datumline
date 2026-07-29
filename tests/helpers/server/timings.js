// Shared timing constants for the data platform tests (sub-slice 2a).
// TEST_TIMINGS is passed as createServer's options.timings under NODE_ENV=test;
// DESIGN_TIMINGS holds the designed values the server must use in every other
// environment, so a test can assert that the overrides are ignored there.
// @spec DATA-SEAM-005

/** Shortened timings applied only when NODE_ENV=test. */
export const TEST_TIMINGS = Object.freeze({
  writerWaitLimitMs: 200,
  triggerDebounceMs: 50,
  heartbeatMs: 100,
  renameRetryDelaysMs: Object.freeze([1, 2, 4, 8, 16]),
});

/** The designed timings (writer wait 10 s, debounce 2 s, heartbeat 25 s, rename retries 20 to 320 ms). */
export const DESIGN_TIMINGS = Object.freeze({
  writerWaitLimitMs: 10000,
  triggerDebounceMs: 2000,
  heartbeatMs: 25000,
  renameRetryDelaysMs: Object.freeze([20, 40, 80, 160, 320]),
});

/** The manual clock's default start instant for server tests. */
export const START_ISO = '2026-10-05T14:00:00.000Z';

/** START_ISO in epoch milliseconds. */
export const START_MS = Date.parse(START_ISO);
