// An fs/promises-compatible adapter that can fail chosen operations and logs
// every call in order. The JSON store, backups and lockfile take it through
// their `fs` option, so a test can make a write, fsync or rename fail and check
// the order write, fsync, rename and the deletion of the temp file.
// @spec DATA-SEAM-004, DATA-WRITE-011, DATA-WRITE-012, DATA-WRITE-013

import * as nodeFs from 'node:fs/promises';

/** Operations a fail rule may target. `fsync` is FileHandle.sync()/datasync(). */
export const FAILABLE_OPS = Object.freeze(['open', 'writeFile', 'fsync', 'rename', 'unlink', 'readFile']);

/** Error codes a fail rule may raise. */
export const FAULT_CODES = Object.freeze(['EPERM', 'EBUSY', 'EACCES', 'ENOSPC']);

const ERRNO = { EPERM: -4048, EBUSY: -4082, EACCES: -4092, ENOSPC: -4055 };

// FileHandle methods that are logged; the value is the op name used in .calls
// and for fail rules.
const HANDLE_OPS = {
  write: 'writeFile',
  writeFile: 'writeFile',
  appendFile: 'writeFile',
  writev: 'writeFile',
  sync: 'fsync',
  datasync: 'fsync',
  close: 'close',
  readFile: 'readFile',
};

function pathOf(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof URL) return arg.pathname;
  if (Buffer.isBuffer(arg)) return arg.toString();
  return null;
}

function makeFsError(op, code, path) {
  const error = new Error(`${code}: simulated failure, ${op} '${path}'`);
  error.code = code;
  error.errno = ERRNO[code];
  error.syscall = op;
  error.path = path;
  return error;
}

/**
 * Normalizes one rule or an array of rules for an op.
 * Rule: { times = 1, code, match = () => true }.
 */
function normalizeRules(op, value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((rule) => {
    if (!FAULT_CODES.includes(rule.code)) {
      throw new TypeError(`Fail rule for ${op} needs code one of ${FAULT_CODES.join(', ')}.`);
    }
    const times = rule.times ?? 1;
    return { code: rule.code, match: rule.match ?? (() => true), times, initialTimes: times };
  });
}

/**
 * Creates the adapter.
 * @param {{ base?: object, fail?: Partial<Record<'open'|'writeFile'|'fsync'|'rename'|'unlink'|'readFile', object|object[]>> }} [options]
 * @returns {object} an fs/promises-compatible object with `.calls`, `.reset()`, `.setFail(op, rule)` and `.failures`
 */
export function createFaultyFs({ base = nodeFs, fail = {} } = {}) {
  for (const op of Object.keys(fail)) {
    if (!FAILABLE_OPS.includes(op)) throw new TypeError(`Unknown fail op: ${op}`);
  }
  let rules = Object.fromEntries(FAILABLE_OPS.map((op) => [op, normalizeRules(op, fail[op])]));
  const calls = [];
  let failures = 0;

  function maybeFail(op, path) {
    for (const rule of rules[op] ?? []) {
      if (rule.times > 0 && rule.match(path)) {
        rule.times -= 1;
        failures += 1;
        return makeFsError(op, rule.code, path);
      }
    }
    return null;
  }

  function record(entry) {
    calls.push(entry);
    return entry;
  }

  function wrapHandle(handle, path) {
    return new Proxy(handle, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        const op = HANDLE_OPS[prop];
        if (!op) return value.bind(target);
        return async (...args) => {
          const entry = record({ op, path, via: 'handle', method: String(prop) });
          const error = maybeFail(op, path);
          if (error) {
            entry.failed = error.code;
            throw error;
          }
          return value.apply(target, args);
        };
      },
    });
  }

  const adapter = {};
  for (const [name, value] of Object.entries(base)) {
    if (typeof value !== 'function') {
      adapter[name] = value;
      continue;
    }
    if (name === 'watch') {
      // Returns an async iterator synchronously; passed through unlogged.
      adapter[name] = value.bind(base);
      continue;
    }
    adapter[name] = async (...args) => {
      const path = pathOf(args[0]);
      const entry = { op: name, path };
      if (name === 'rename' || name === 'copyFile' || name === 'cp' || name === 'link' || name === 'symlink') {
        entry.to = pathOf(args[1]);
      }
      if (name === 'open') entry.flags = args[1] ?? 'r';
      record(entry);
      if (FAILABLE_OPS.includes(name)) {
        const error = maybeFail(name, path);
        if (error) {
          entry.failed = error.code;
          throw error;
        }
      }
      const result = await value.apply(base, args);
      return name === 'open' ? wrapHandle(result, path) : result;
    };
  }

  Object.defineProperties(adapter, {
    calls: { value: calls, enumerable: false },
    failures: { get: () => failures, enumerable: false },
    /** Clears the call log and restores every rule's remaining `times`. */
    reset: {
      value() {
        calls.length = 0;
        failures = 0;
        for (const op of FAILABLE_OPS) for (const rule of rules[op]) rule.times = rule.initialTimes;
      },
      enumerable: false,
    },
    /** Replaces the rules for one op (null removes them). */
    setFail: {
      value(op, rule) {
        if (!FAILABLE_OPS.includes(op)) throw new TypeError(`Unknown fail op: ${op}`);
        rules = { ...rules, [op]: normalizeRules(op, rule) };
      },
      enumerable: false,
    },
    /** The ops of .calls in order, optionally only those matching `pred`. */
    opsInOrder: {
      value(pred = () => true) {
        return calls.filter(pred).map((c) => c.op);
      },
      enumerable: false,
    },
  });
  return adapter;
}
