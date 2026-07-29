// Server clock and manual test clock (data-platform design: Module Map
// `server/clock.js`, Background Job Runner "Clock", Test seams "Clock").
//
// Every server read of the current time goes through a clock built here.
// createClock applies the offset and frozen instant it is given; the
// environment gate (honor GL_CLOCK_OFFSET_MS and GL_CLOCK_FROZEN_ISO only under
// NODE_ENV=test or GL_ALLOW_CLOCK_OFFSET=1) lives in loadConfig, which reports
// a zero offset and a null frozen instant otherwise.
// @spec DATA-SEAM-002, DATA-JOB-014

function parseInstant(iso, label) {
  if (typeof iso !== 'string' || iso.length === 0) {
    throw new TypeError(`${label} must be an ISO 8601 instant string.`);
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new TypeError(`${label} is not a valid ISO 8601 instant: ${iso}`);
  return ms;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

/**
 * The server clock.
 * @param {{ offsetMs?: number | null, frozenIso?: string | null }} [options]
 * @returns {{ nowMs: () => number, nowIso: () => string }}
 */
// @spec DATA-SEAM-002, DATA-JOB-014
export function createClock({ offsetMs = 0, frozenIso = null } = {}) {
  const offset = offsetMs === null || offsetMs === undefined ? 0 : Number(offsetMs);
  if (!Number.isFinite(offset)) throw new TypeError('The clock offset must be a finite number of milliseconds.');

  if (frozenIso !== null && frozenIso !== undefined) {
    const frozenMs = parseInstant(frozenIso, 'The frozen clock instant');
    const nowMs = () => frozenMs;
    return Object.freeze({ nowMs, nowIso: () => toIso(nowMs()) });
  }

  const nowMs = () => Date.now() + offset;
  return Object.freeze({ nowMs, nowIso: () => toIso(nowMs()) });
}

/**
 * A clock that moves only when told to: set(iso) and advance(ms).
 * @param {string} startIso
 * @returns {{ nowMs: () => number, nowIso: () => string, set: (iso: string) => void, advance: (ms: number) => void }}
 */
// @spec DATA-SEAM-002
export function createManualClock(startIso) {
  let current = parseInstant(startIso, 'The manual clock start instant');
  const nowMs = () => current;
  return Object.freeze({
    nowMs,
    nowIso: () => toIso(nowMs()),
    set(iso) {
      current = parseInstant(iso, 'The manual clock instant');
    },
    advance(ms) {
      const step = Number(ms);
      if (!Number.isFinite(step)) throw new TypeError('The manual clock advances by a finite number of milliseconds.');
      current += step;
    },
  });
}
