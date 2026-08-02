// In-process Groundline server with the reporting queries (sub-slice 3c,
// area C8) for tests/api/reports/query-endpoints.test.js,
// tests/api/reports/drilldown.test.js and the work-count API test of area C4.
//
// startRptServer(options) wraps startSeededAppServer (seeded-server.js):
//   - store: a copy of a seed run's store, fullSeed() by default (13 weeks of
//     HAVEN history across every status, the START-HERE.txt accounts);
//   - components: the production assembly plus `work` and `rpt`, in the
//     order server/components/index.js lists them (rpt after notif and work):
//     server/components/work.js (3a) and server/components/rpt.js, which
//     exports `register(platform)` and registers the reporting queries on
//     collection `reports` through `platform.query` (decision G22 of
//     docs/research/slice3/decisions-3.md);
//   - clock: the manual clock frozen at SEEDED_SERVER_START_ISO (the seed
//     anchor) unless a start is given; tests move it with setClock or advance.
//
// The handle adds:
//   - sessionFor(roleKey): the signed-in seeded account of a role key
//     (`administrator`, `qas`, `qa_lead`, `ops_personnel`, `ops_lead`,
//     `program_director`), signed in once and reused;
//   - queryAs(roleKey, name, body, { headers }): POST
//     /api/reports/queries/<name> as that account, with no Idempotency-Key;
//   - metricsAs and drillAs: queryAs for `metrics` and `drilldown`;
//   - figuresAs(roleKey, body): metricsAs, throwing unless it answers 200;
//     resolves to the response body `{ data, meta }`;
//   - drillAllAs(roleKey, body, { limit }): pages a drill-down through
//     `cursor` until `meta.nextCursor` is null; resolves to
//     `{ rows, total, pages, metas }` and throws on a non-200 page;
//   - allowedKeysAs(roleKey, keys, request): the keys of `keys` the role may
//     request, found by asking for all of them and dropping each
//     `metrics.<i>.key` a 403 names (RPT-API-012);
//   - paramsFor(key): sample params for a catalog key, the seeded store's own
//     Care Navigator, Operational Personnel user and breach category where a
//     parameter names one, otherwise PARAM_SAMPLES of rpt-domain-fixtures.js;
//   - holdWriter(): holds the writer queue until `release()`;
//   - commit(work): runs `work(tx)` in a system transaction (a test seam for
//     state the real actions of a later slice would make);
//   - storeState(): `{ storeEpoch, storeRev, auditEvents, idempotencyRecords,
//     fileText }`, the committed audit events and idempotency records and the
//     store file's text, for the "queries write nothing" checks;
//   - nowIso, setClock(iso), advance(ms): the manual clock.
//
// Contract the reporting API tests fix where the reporting design leaves the
// shape open (each test file repeats the parts it relies on):
//   - the metrics request is `{ metrics: [{ key, params }], preset?,
//     fromDate?, toDate?, programCodes?, filter?, groupBy? }`, the drill-target
//     names of decision G23; `filter` is the EvaluationFilter as the plain
//     object of parameter strings decodeEvaluationFilter takes;
//   - the metrics response is `{ data: { asOfIso, values, rows? }, meta: {
//     storeEpoch, storeRev, nextChangeAtIso } }`, `values[i]` the MetricValue
//     or MetricError of `metrics[i]`; with `groupBy`, `rows` follows the
//     design's ReportResult: `[{ groupKey, groupLabel, metrics }]`;
//   - the drill-down request is the decoded drill target `{ key, params,
//     part, group?, fromDate?, toDate?, preset?, programCodes?, filter?,
//     asOfIso, storeEpoch, fp }` plus DATA's `cursor` and `limit`; the
//     response is `{ data: rows, meta: { storeEpoch, storeRev, total,
//     nextCursor, changedSinceFigure } }`.
//
// Final location: tests/helpers/server/rpt-test-server.js (imports below are
// relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic.

import { readFile } from 'node:fs/promises';

import { register as registerRpt } from '../../../server/components/rpt.js';
import { register as registerWork } from '../../../server/components/work.js';
import { METRICS } from '../../../src/domain/metrics.js';

import { PARAM_SAMPLES, paramNamesOf } from './rpt-domain-fixtures.js';
import { fullSeed } from './seed-runner.js';
import { SEEDED_SERVER_START_ISO, startSeededAppServer } from './seeded-server.js';

export { SEEDED_SERVER_START_ISO };

/** The reporting component as an assembly entry. */
export const rptComponent = Object.freeze({ key: 'rpt', register: registerRpt });

/** The My Work component (3a) as an assembly entry; rpt is assembled after it. */
export const workComponent = Object.freeze({ key: 'work', register: registerWork });

/** The collection the reporting queries are registered on. */
export const REPORTS_COLLECTION = 'reports';

/** The seeded role keys whose Actor holds `reports.read` (IAM capability matrix). */
export const REPORT_READER_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']);

/** Every seeded role key. */
export const ALL_ROLE_KEYS = Object.freeze(['qas', 'ops_personnel', ...REPORT_READER_ROLE_KEYS]);

/** A period covering the whole seeded window (seed anchor 2026-10-08, 13 weeks of history). */
export const SEEDED_PERIOD = Object.freeze({ fromDate: '2026-07-01', toDate: '2026-10-08' });

/** The transaction options of a test-seam commit. */
export const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: 'test.rpt' }), requestId: null });

const MINUTE_MS = 60 * 1000;

/** `iso` truncated down to the whole minute. */
export function minuteOf(iso) {
  const ms = Date.parse(iso);
  return new Date(ms - (ms % MINUTE_MS)).toISOString();
}

/** The indexes named by `metrics.<i>.key` paths of an error's fields. */
export function forbiddenIndexes(fields) {
  return Object.keys(fields ?? {})
    .map((path) => /^metrics\.(\d+)\.key$/.exec(path))
    .filter(Boolean)
    .map((match) => Number(match[1]));
}

/**
 * The drill-down request body for one part of a figure: the figure's key,
 * params, period, programs and filter, its asOfIso, the response's storeEpoch
 * and the part's fingerprint.
 * @param {{ meta: object }} figureBody the metrics response body
 * @param {object} value the MetricValue (from data.values or a group's metrics)
 * @param {string} part
 * @param {{ request?: object, group?: string }} [options] request: the metrics request the figure came from
 */
export function drillBodyFor(figureBody, value, part, { request = {}, group } = {}) {
  const body = { key: value.key, params: value.params ?? {}, part };
  if (group !== undefined) body.group = group;
  if (request.preset !== undefined) body.preset = request.preset;
  if (value.basis?.fromDate) body.fromDate = value.basis.fromDate;
  if (value.basis?.toDate) body.toDate = value.basis.toDate;
  if (request.programCodes !== undefined) body.programCodes = request.programCodes;
  if (request.filter !== undefined) body.filter = request.filter;
  body.asOfIso = value.asOfIso;
  body.storeEpoch = figureBody.meta.storeEpoch;
  body.fp = value.drill.fingerprints[part];
  return body;
}

/** The figure a drill part must reproduce: numerator, denominator or n. */
export function expectedTotalOf(value, part) {
  if (part === 'numerator') return value.numerator;
  if (part === 'denominator') return value.denominator;
  return value.n;
}

/**
 * Starts the seeded assembly with the reporting queries.
 * @param {{ run?: object, clockIso?: string }} [options] run: fullSeed() (default) or masterSeed()
 */
export async function startRptServer({ run, clockIso = SEEDED_SERVER_START_ISO } = {}) {
  const seed = run ?? (await fullSeed());
  const server = await startSeededAppServer({ run: seed, clockIso, extra: [workComponent, rptComponent] });
  const sessions = new Map();

  async function sessionFor(roleKey) {
    if (!sessions.has(roleKey)) sessions.set(roleKey, await server.signInAs(roleKey));
    return sessions.get(roleKey);
  }

  async function queryAs(roleKey, name, body, { headers } = {}) {
    return (await sessionFor(roleKey)).client.query(REPORTS_COLLECTION, name, body, { headers });
  }

  async function figuresAs(roleKey, body) {
    const res = await queryAs(roleKey, 'metrics', body);
    if (res.status !== 200) throw new Error(`metrics as ${roleKey} answered ${res.status}: ${res.text}`);
    return res.body;
  }

  async function drillAllAs(roleKey, body, { limit = 200 } = {}) {
    const rows = [];
    const metas = [];
    let cursor;
    let pages = 0;
    do {
      const res = await queryAs(roleKey, 'drilldown', { ...body, limit, ...(cursor ? { cursor } : {}) });
      if (res.status !== 200) throw new Error(`drilldown ${body.key} ${body.part} as ${roleKey} answered ${res.status}: ${res.text}`);
      rows.push(...res.body.data);
      metas.push(res.body.meta);
      cursor = res.body.meta.nextCursor;
      pages += 1;
      if (pages > 500) throw new Error('The drill-down never returned a null nextCursor.');
    } while (cursor);
    return { rows, total: metas[0].total, pages, metas };
  }

  async function allowedKeysAs(roleKey, keys, request = {}) {
    let remaining = [...keys];
    for (let round = 0; round < keys.length + 1 && remaining.length > 0; round += 1) {
      const res = await queryAs(roleKey, 'metrics', { ...request, metrics: remaining.map((key) => ({ key, params: paramsFor(key) })) });
      if (res.status === 200) return remaining;
      if (res.status !== 403) throw new Error(`metrics as ${roleKey} answered ${res.status}: ${res.text}`);
      const denied = new Set(forbiddenIndexes(res.body?.error?.fields));
      if (denied.size === 0) throw new Error(`403 named no metrics.<i>.key path: ${res.text}`);
      remaining = remaining.filter((_, i) => !denied.has(i));
    }
    return remaining;
  }

  let seededSamples = null;
  function seededParamSamples() {
    if (seededSamples) return seededSamples;
    const live = (records) => records.filter((record) => !record.deleted);
    const careNavigator = live(server.records('careNavigators'))[0];
    const opsUser = server.records('users').find((user) => user.role === 'ops_personnel');
    const category = live(server.records('breachCategories'))[0];
    if (!careNavigator || !opsUser || !category) throw new Error('The seeded store lacks a Care Navigator, Operational Personnel user or breach category.');
    seededSamples = Object.freeze({ ...PARAM_SAMPLES, careNavigatorId: careNavigator.id, opsUserId: opsUser.id, breachCategoryId: category.id });
    return seededSamples;
  }

  function paramsFor(key) {
    const entry = METRICS[key];
    if (!entry) throw new Error(`No catalog entry ${key}`);
    const samples = seededParamSamples();
    return Object.fromEntries(
      paramNamesOf(entry).map((name) => {
        if (!(name in samples)) throw new Error(`Add a sample value for the parameter ${name} of ${key}.`);
        return [name, samples[name]];
      }),
    );
  }

  async function holdWriter() {
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    let started = false;
    const done = server.repo.transact(
      async () => {
        started = true;
        await gate;
      },
      { actor: { system: true, jobName: 'test.hold' }, source: 'system', requestId: null },
    );
    const until = Date.now() + 2000;
    while (!started) {
      if (Date.now() > until) throw new Error('The test could not acquire the writer.');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return {
      async release() {
        open();
        await done;
      },
    };
  }

  return {
    ...server,
    seed,
    sessionFor,
    queryAs,
    metricsAs: (roleKey, body, opts) => queryAs(roleKey, 'metrics', body, opts),
    drillAs: (roleKey, body, opts) => queryAs(roleKey, 'drilldown', body, opts),
    figuresAs,
    drillAllAs,
    allowedKeysAs,
    seededParamSamples,
    paramsFor,
    holdWriter,
    /** Runs `work(tx)` in one system transaction; resolves to the transaction result. */
    commit(work) {
      return server.repo.transact(work, SYSTEM_TX);
    },
    async storeState() {
      return {
        storeEpoch: server.repo.storeEpoch(),
        storeRev: server.repo.storeRev(),
        auditEvents: structuredClone(server.records('auditEvents')),
        idempotencyRecords: server.records('idempotencyRecords').length,
        fileText: await readFile(server.dataPath, 'utf8'),
      };
    },
    nowIso() {
      return server.clock.nowIso();
    },
    setClock(iso) {
      server.clock.set(iso);
    },
    advance(ms) {
      server.clock.advance(ms);
    },
  };
}
