// The server logger (data-platform design: Module Map `server/logger.js`).
//
// createLogger({ sink }) offers info, warn and error. Each call becomes one
// log line object, { level, atIso, message, requestId?, runId?, details? },
// handed to sink(line). A line written for a request carries its request ID
// and a line written by a job run carries the run's runId, so a request or a
// run can be traced through the log (DATA-API-025, DATA-JOB-010). The default
// sink writes each line as one JSON line to standard output.
//
// Calls take (message, { requestId, runId, details }). A failing sink never
// fails the caller.
// @spec DATA-API-025

import { createClock } from './clock.js';

const LEVELS = Object.freeze(['info', 'warn', 'error']);

/** The default sink: one JSON line per log line on standard output. */
function stdoutSink(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

function textOf(message) {
  if (typeof message === 'string') return message;
  if (message instanceof Error) return message.message;
  return String(message);
}

function isPresent(value) {
  return value !== undefined && value !== null && value !== '';
}

/**
 * Builds a logger.
 * @param {{ sink?: (line: object) => void, clock?: { nowIso(): string } }} [options]
 *   sink receives one object per log line; clock stamps atIso (default the server clock)
 * @returns {{ info: Function, warn: Function, error: Function }}
 */
// @spec DATA-API-025
export function createLogger({ sink = stdoutSink, clock = createClock({}) } = {}) {
  const write = typeof sink === 'function' ? sink : stdoutSink;

  function log(level, message, fields = {}) {
    const extra = fields && typeof fields === 'object' ? fields : {};
    const line = { level, atIso: clock.nowIso(), message: textOf(message) };
    if (isPresent(extra.requestId)) line.requestId = String(extra.requestId);
    if (isPresent(extra.runId)) line.runId = String(extra.runId);
    if (extra.details !== undefined) line.details = extra.details;
    try {
      write(line);
    } catch {
      // Logging never takes a request, a job or the process down.
    }
    return line;
  }

  return Object.freeze(Object.fromEntries(LEVELS.map((level) => [level, (message, fields) => log(level, message, fields)])));
}
