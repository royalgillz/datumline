// SLA's own read routes (SLA design: Read Access; Interfaces > Server
// endpoints owned here; Code modules, Registration: `programSlaConfigs` and
// `breachCategories` have no standard reads, so SLA serves them with the role
// rules of Read Access on top of IAM `canSee`; data-platform design: Shared
// conventions, read and list bodies).
//
//   GET /api/program-sla-configs?programCode=     and /:id
//   GET /api/breach-categories?programCode=&includeInactive=
//   GET /api/sla-attempts?programCode=&stageType=&liveState=&outcome=&fromIso=&toIso=
//
// A record the actor cannot see is left out of a list and is 404 on a single
// read; a flag the actor may not use (`includeInactive` outside the
// governance read roles) and any other unknown parameter are ignored.
// Calendars, requests, change sets and history are the platform's standard
// reads.
// Test data only: this module holds no record and no PHI.

import { listBody, metaFor, readBody } from '../http/envelope.js';
import { AppError } from '../http/errors.js';
import { isIsoInstant } from '../../src/domain/dates.js';
import { attemptLiveState, slaAttemptOutcome } from '../../src/domain/sla.js';

/** The values of a query parameter (a comma list or repeated), or null when absent. */
function paramValues(raw) {
  if (raw === undefined) return null;
  return (Array.isArray(raw) ? raw : [raw]).flatMap((value) => String(value).split(',')).map((value) => value.trim());
}

const matches = (wanted, value) => wanted === null || wanted.includes(value);

function handle(fn) {
  return (req, res, next) => {
    try {
      fn(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
}

/**
 * Builds SLA's read routes.
 * @param {import('express').Router} router
 * @param {{ repo: object, clock: { nowIso(): string }, use(name: string): Function | null }} services
 */
// @spec SLA-API-001, SLA-API-003, SLA-API-005, SLA-READ-001, SLA-READ-002, SLA-READ-003, SLA-READ-004, SLA-READ-006, SLA-READ-009, SLA-READ-010, SLA-GOV-022
export function slaRoutes(router, services) {
  const { repo } = services;
  const canSee = (actor, collection, record) => services.use('iam.canSee')(actor, collection, record) === true;
  const project = (collection, record, actor) => services.use('iam.project')(collection, record, actor, {});
  const visible = (actor, collection) => repo.list(collection, { includeDeleted: true }).filter((record) => canSee(actor, collection, record));
  const sendList = (res, data) => res.status(200).json(listBody(data, { ...metaFor(repo), nextCursor: null }));

  router.get(
    '/api/program-sla-configs',
    handle((req, res) => {
      const programCodes = paramValues(req.query.programCode);
      const data = visible(req.actor, 'programSlaConfigs').filter((record) => matches(programCodes, record.programCode));
      sendList(res, data.map((record) => project('programSlaConfigs', record, req.actor)));
    }),
  );

  router.get(
    '/api/program-sla-configs/:id',
    handle((req, res) => {
      const record = repo.get('programSlaConfigs', req.params.id);
      if (!record || !canSee(req.actor, 'programSlaConfigs', record)) throw notFound();
      res.status(200).json(readBody(project('programSlaConfigs', record, req.actor), metaFor(repo)));
    }),
  );

  // @spec SLA-API-005, SLA-READ-001, SLA-READ-004
  router.get(
    '/api/breach-categories',
    handle((req, res) => {
      const programCodes = paramValues(req.query.programCode);
      const withInactive = req.actor?.capabilities?.has('governance.read') === true && req.query.includeInactive === 'true';
      const data = visible(req.actor, 'breachCategories')
        .filter((record) => matches(programCodes, record.programCode) && (withInactive || record.active === true))
        .sort((a, b) => (a.programCode === b.programCode ? a.order - b.order : a.programCode < b.programCode ? -1 : 1));
      sendList(res, data.map((record) => project('breachCategories', record, req.actor)));
    }),
  );

  // Rows are the stored attempts of the evaluations the actor can read, as
  // the evaluation read projects them, each with its evaluationId. The
  // period is fromIso <= startedAtIso < toIso (SLA design, Read Access).
  // @spec SLA-API-001, SLA-READ-006, SLA-READ-010
  router.get(
    '/api/sla-attempts',
    handle((req, res) => {
      const q = req.query;
      const fields = {};
      for (const name of ['fromIso', 'toIso']) if (q[name] !== undefined && !isIsoInstant(q[name])) fields[`query.${name}`] = 'Use an ISO 8601 UTC date and time ending in Z.';
      if (Object.keys(fields).length > 0) throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some list parameters need attention.', fields });
      const now = services.clock.nowIso();
      const [programCodes, stageTypes, liveStates, outcomes] = ['programCode', 'stageType', 'liveState', 'outcome'].map((name) => paramValues(q[name]));
      const fromMs = q.fromIso === undefined ? -Infinity : Date.parse(q.fromIso);
      const toMs = q.toIso === undefined ? Infinity : Date.parse(q.toIso);
      const rows = [];
      for (const evaluation of visible(req.actor, 'evaluations')) {
        for (const attempt of project('evaluations', evaluation, req.actor)?.slaAttempts ?? []) {
          const startedMs = Date.parse(attempt.startedAtIso);
          if (
            matches(programCodes, attempt.programCode) &&
            matches(stageTypes, attempt.stageType) &&
            matches(liveStates, attemptLiveState(attempt, now)) &&
            matches(outcomes, slaAttemptOutcome(attempt, now)) &&
            startedMs >= fromMs &&
            startedMs < toMs
          ) {
            rows.push({ ...attempt, evaluationId: evaluation.id });
          }
        }
      }
      sendList(res, rows);
    }),
  );

  return router;
}
