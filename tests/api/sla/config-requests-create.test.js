// @vitest-environment node
//
// API tests for creating SLA configuration requests (sub-slice 2d):
// POST /api/sla-configuration-requests by a Program Director (a
// `pending_approval` proposal) and by an Administrator (a direct change,
// activated at once or scheduled), the stored request fields and diff, the
// immediate activation of a direct change (subject record revision, history
// entry, audit and the single `activated` event), the role and program scope
// rules, the one-open-item rule, the validation of the proposed value and
// activation time (the shared validators give the same field paths as the
// API), the base revision check and the arithmetic bound on a proposed
// calendar.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Configuration Governance: the request field table; `proposedValue`
//     for `calendar` is `{ timezone, businessStartLocal, businessEndLocal,
//     workingDays, holidays, holidaysCoveredThroughDate }` and for
//     `sla_config` `{ allowancesBusinessHours, alertPolicy }`; bodies are
//     strict; a create is `{ programCode, subject, baseRevision,
//     proposedValue, requestReason, activationLocal }`, the actor's capability
//     deciding `direct`; `changedFields` lists one `{ field, from, to }` per
//     changed leaf; the rules One open item per subject, Validation,
//     Permission, Activation and Events; the audit codes;
//   - Program Business Calendar: `revision` 1 at creation and +1 on every
//     activation, `effectiveFromIso`, `activatedByRequestId` (null for the
//     seeded revision 1); Business-hour arithmetic rule 5 (`SlaTimeRangeError`
//     beyond two years, mapped by governance handlers to `422
//     VALIDATION_FAILED` at the offending field path);
//   - Allowances and Alert Thresholds: SLA configuration `revision`;
//   - Events emitted to NOTIF: `sla_configuration_request_<status>`, entity
//     the request, `occurrenceRef` `${id}:${status}`, no context, `actorUserId`
//     from the session, `causedByUserId` null outside job activations;
// docs/intent/data-platform/data-platform-design.md: Shared conventions
// (error envelope, check order: permission 11, component state conflicts 12.3
// with `GOVERNANCE_ITEM_OPEN` before `BASE_REVISION_CHANGED`, business
// validation 13; a program named in a create body is checked at step 13 as
// `422 VALIDATION_FAILED` on `programCode`), Audit Event Store (`changes`
// `[{ field, from, to }]`); and the IAM capability matrix
// (`governance.propose` Program Director only, `governance.approve`
// Administrator only).
//
// Times: the server clock is 2026-10-05T15:00Z (Monday 11:00 in New York,
// EDT, UTC-4). The programs were created at 2026-10-05T12:00Z, so each
// initial calendar is revision 1 effective from that instant. HAVEN's
// calendar is the default America/New_York, 09:00 to 18:00, Monday to Friday.
//
// Assumptions where no design fixes the detail:
//   - "no context" on a governance notification request is accepted as an
//     absent, null or empty `context`;
//   - `validateCalendar`, `validateSlaConfig` and `applyCategoryOperations`
//     report failures as `fields` keyed by paths relative to the value (or
//     the operations list), either on a returned `{ ok, fields }` or on a
//     thrown error; the API prefixes value paths with `proposedValue.`;
//   - an unknown request body key is reported at its own path (strict
//     bodies, data-platform Schema validation);
//   - `details.current` of BASE_REVISION_CHANGED carries the live value or
//     record of the subject, read here through `businessEndLocal`.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { validateCalendar } from '../../../src/domain/calendars.js';
import * as sla from '../../../src/domain/sla.js';

import { testUlid } from '../../helpers/server/seeded-random.js';
import { GOV_ACCOUNTS, GOV_START_ISO, PREPARE_ISO, prepareSlaGovernanceStore, withSlaGovernanceServer } from '../../helpers/server/sla-governance-server.js';
import {
  auditFor,
  calendarProposal,
  calendarValueOf,
  closeAtFive,
  createBody,
  createdRequest,
  createRequest,
  errorWithoutRequestId,
  expectedGovernanceRequest,
  governanceRequestsOf,
  hasNoContext,
  REQUEST_REASON,
  SHORT_REASON,
  slaConfigProposal,
  withoutContext,
} from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = GOV_ACCOUNTS.admin;
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });
const DIRECTOR = GOV_ACCOUNTS.director;
const SCR_ID = /^SCR-[0-9A-HJKMNP-TV-Z]{26}$/;
const SCH_ID = /^SCH-[0-9A-HJKMNP-TV-Z]{26}$/;

let document;

beforeAll(async () => {
  document = await prepareSlaGovernanceStore();
}, 60_000);

afterAll(async () => {
  await closeAllTestServers();
});

function withServer(fn, opts = {}) {
  return withSlaGovernanceServer({ document, ...opts }, fn);
}

/** Field paths a shared validator reports, from a returned result or a thrown error. */
function validatorFields(fn, ...args) {
  try {
    const result = fn(...args);
    return result?.fields ?? {};
  } catch (error) {
    return error?.fields ?? {};
  }
}

function prefixed(fields, prefix) {
  return Object.fromEntries(Object.entries(fields).map(([path, message]) => [`${prefix}${path}`, message]));
}

describe('a Program Director proposal', () => {
  // @spec SLA-GOV-002, SLA-GOV-005, SLA-GOV-009
  it('stores a pending_approval calendar request with base revision, prior and proposed values and the changedFields diff', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');

      const res = await createRequest(director, createBody({ proposedValue: closeAtFive(calendar) }));

      expect(res.status).toBe(201);
      const request = res.body.data;
      expect(request.id).toMatch(SCR_ID);
      expect(request).toMatchObject({
        programCode: 'HAVEN',
        subject: 'calendar',
        direct: false,
        status: 'pending_approval',
        baseRevision: 1,
        priorValue: calendarValueOf(calendar),
        proposedValue: closeAtFive(calendar),
        changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }],
        requestReason: REQUEST_REASON,
        decision: null,
      });
      expect(server.record('slaConfigurationRequests', request.id)).toMatchObject({
        status: 'pending_approval',
        direct: false,
        changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }],
      });
      // A proposal changes nothing live.
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
    });
  });

  // @spec SLA-GOV-006
  it('stores the requester, the request time and the normalized multiline rationale', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const director = await server.signInAs('director');

      const request = await createdRequest(director, {
        proposedValue: closeAtFive(calendar),
        requestReason: '  Close at five from next week.\r\nThe late shift is moving to the evening team.  ',
      });

      expect(request.requestReason).toBe('Close at five from next week.\nThe late shift is moving to the evening team.');
      expect(request.requestedByUserId).toBe(DIRECTOR.id);
      expect(request.requestedAtIso).toBe(GOV_START_ISO);
    });
  });

  // @spec SLA-GOV-006
  it('rejects a rationale shorter than 10 characters after trimming at requestReason and stores nothing', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const res = await createRequest(director, createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')), requestReason: SHORT_REASON }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toEqual(['requestReason']);
      expect(server.records('slaConfigurationRequests')).toEqual([]);
    });
  });

  // @spec SLA-GOV-007
  it('stores activationLocal as entered with the program timezone and the resolved activationAtIso, or all three null', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const onApproval = await createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });
      expect(onApproval).toMatchObject({ activationLocal: null, timezone: null, activationAtIso: null });

      const december = await createdRequest(director, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.critical': 3 }),
        activationLocal: '2026-12-01T09:00',
      });
      // 09:00 on 1 December 2026 in New York is EST (UTC-5).
      expect(december).toMatchObject({ activationLocal: '2026-12-01T09:00', timezone: 'America/New_York', activationAtIso: '2026-12-01T14:00:00.000Z' });
    });
  });

  // @spec SLA-GOV-007
  it('resolves an October activationLocal in daylight saving time (UTC-4)', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const request = await createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: '2026-10-07T09:00' });

      expect(request).toMatchObject({ activationLocal: '2026-10-07T09:00', timezone: 'America/New_York', activationAtIso: '2026-10-07T13:00:00.000Z' });
    });
  });

  // @spec SLA-GOV-044, SLA-GOV-042, SLA-EVENT-006, SLA-EVENT-008
  it('writes sla_configuration_request.submitted and emits exactly one pending_approval event with the director as actor', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const mark = server.notifyMark();

      const request = await createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });

      const requests = server.notifyCallsSince(mark).flatMap((c) => c.requests);
      expect(requests).toHaveLength(1);
      expect(governanceRequestsOf(server.notifyCallsSince(mark))).toHaveLength(1);
      expect(withoutContext(requests[0])).toEqual(expectedGovernanceRequest(request.id, 'pending_approval', { actorUserId: DIRECTOR.id }));
      expect(hasNoContext(requests[0])).toBe(true);

      const submitted = auditFor(server.auditEvents(), 'sla_configuration_request.submitted', request.id);
      expect(submitted).toHaveLength(1);
      expect(submitted[0]).toMatchObject({
        entityType: 'sla_configuration_request',
        entityId: request.id,
        programCode: 'HAVEN',
        actorUserId: DIRECTOR.id,
        source: 'user',
      });
    });
  });

  // @spec SLA-EVENT-008
  it('never takes the actor from the request body: an actorUserId key is an unknown field', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const mark = server.notifyMark();

      const res = await createRequest(director, { ...createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')) }), actorUserId: ADMIN.id });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('actorUserId');
      expect(server.records('slaConfigurationRequests')).toEqual([]);
      expect(server.notifyCallsSince(mark)).toEqual([]);
    });
  });
});

describe('an Administrator direct change with no activation time', () => {
  // @spec SLA-CAL-003, SLA-CAL-013
  it('starts from the seeded revision 1 with no producing request', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      expect(calendar).toMatchObject({ revision: 1, effectiveFromIso: PREPARE_ISO, activatedByRequestId: null });
      expect(server.slaConfigOf('HAVEN')).toMatchObject({ revision: 1, effectiveFromIso: PREPARE_ISO, activatedByRequestId: null });
    });
  });

  // @spec SLA-GOV-008, SLA-GOV-011, SLA-GOV-035, SLA-GOV-037, SLA-CAL-003, SLA-CAL-013
  it('is direct and activated in its own transaction: the calendar moves to revision 2, effective from the commit time, naming the request', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');

      const res = await createRequest(admin, createBody({ proposedValue: closeAtFive(before) }));

      expect(res.status).toBe(201);
      const request = res.body.data;
      expect(request).toMatchObject({
        direct: true,
        status: 'activated',
        requestedByUserId: ADMIN.id,
        activatedAtIso: GOV_START_ISO,
        effectiveFromIso: GOV_START_ISO,
      });
      const after = server.calendarOf('HAVEN');
      expect(after).toMatchObject({
        id: before.id,
        revision: 2,
        businessEndLocal: '17:00',
        effectiveFromIso: GOV_START_ISO,
        activatedByRequestId: request.id,
      });
      expect(after.version).toBe(before.version + 1);
      expect(calendarValueOf(after)).toEqual(closeAtFive(before));
    });
  });

  // @spec SLA-GOV-036
  it('appends one slaConfigurationHistory entry with both values and revisions, the source and both instants', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');

      const request = await createdRequest(admin, { proposedValue: closeAtFive(before) });

      const history = server.records('slaConfigurationHistory');
      expect(history).toHaveLength(1);
      expect(history[0].id).toMatch(SCH_ID);
      expect(history[0]).toMatchObject({
        programCode: 'HAVEN',
        subject: 'calendar',
        priorValue: calendarValueOf(before),
        newValue: closeAtFive(before),
        priorRevision: 1,
        newRevision: 2,
        sourceCollection: 'slaConfigurationRequests',
        sourceId: request.id,
        activatedAtIso: GOV_START_ISO,
        effectiveFromIso: GOV_START_ISO,
      });

      const read = await admin.get('/api/sla-configuration-history', { query: { programCode: 'HAVEN', subject: 'calendar' } });
      expect(read.status).toBe(200);
      expect(read.body.data.map((entry) => entry.id)).toEqual([history[0].id]);
    });
  });

  // @spec SLA-GOV-045, SLA-GOV-044
  it('writes program_calendar.revised with the changed field and sla_configuration_request.activated', async () => {
    await withServer(async (server) => {
      const before = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');

      const request = await createdRequest(admin, { proposedValue: closeAtFive(before) });

      const revised = auditFor(server.auditEvents(), 'program_calendar.revised', before.id).filter((e) => e.atIso === GOV_START_ISO);
      expect(revised).toHaveLength(1);
      expect(revised[0]).toMatchObject({ entityType: 'program_calendar', programCode: 'HAVEN', actorUserId: ADMIN.id });
      expect(revised[0].changes).toContainEqual({ field: 'businessEndLocal', from: '18:00', to: '17:00' });

      const activated = auditFor(server.auditEvents(), 'sla_configuration_request.activated', request.id);
      expect(activated).toHaveLength(1);
      expect(activated[0]).toMatchObject({ entityType: 'sla_configuration_request', programCode: 'HAVEN', actorUserId: ADMIN.id });
    });
  });

  // @spec SLA-GOV-043, SLA-GOV-042, SLA-EVENT-006, SLA-EVENT-008
  it('emits only the activated event, with the Administrator as actor', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const mark = server.notifyMark();

      const request = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });

      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map((r) => r.type)).toEqual(['sla_configuration_request_activated']);
      expect(withoutContext(governance[0])).toEqual(expectedGovernanceRequest(request.id, 'activated', { actorUserId: ADMIN.id }));
      expect(hasNoContext(governance[0])).toBe(true);
    });
  });

  // @spec SLA-ALLOW-002, SLA-GOV-001, SLA-GOV-005, SLA-GOV-045
  it('moves the SLA configuration to revision 2 for an sla_config change and leaves breachCategoriesRevision and the calendar alone', async () => {
    await withServer(async (server) => {
      const config = server.slaConfigOf('HAVEN');
      const calendar = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');

      const request = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(config, { 'allowancesBusinessHours.qa_lead_review.critical': 3 }),
      });

      expect(request.changedFields).toEqual([{ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 }]);
      const after = server.slaConfigOf('HAVEN');
      expect(after).toMatchObject({
        revision: 2,
        breachCategoriesRevision: config.breachCategoriesRevision,
        effectiveFromIso: GOV_START_ISO,
        activatedByRequestId: request.id,
      });
      expect(after.allowancesBusinessHours.qa_lead_review).toEqual({ critical: 3, high: 9, medium: 18, meets_standard: 18 });
      expect(server.calendarOf('HAVEN')).toEqual(calendar);

      const revised = auditFor(server.auditEvents(), 'program_sla_config.revised', config.id).filter((e) => e.atIso === GOV_START_ISO);
      expect(revised).toHaveLength(1);
      expect(revised[0].changes).toContainEqual({ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 });
    });
  });
});

describe('an Administrator direct change that changes nothing', () => {
  // @spec SLA-GOV-058
  it.each(['calendar', 'sla_config'])('refuses a direct %s change equal to the live value with 422 "Nothing to change." and writes nothing', async (subject) => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const calendar = server.calendarOf('HAVEN');
      const slaConfig = server.slaConfigOf('HAVEN');
      const proposedValue = subject === 'calendar' ? calendarValueOf(calendar) : slaConfigProposal(slaConfig);
      const auditBefore = server.auditEvents().length;

      const res = await createRequest(admin, createBody({ subject, proposedValue }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.fields.proposedValue).toBe('Nothing to change.');
      expect(server.records('slaConfigurationRequests')).toEqual([]);
      expect(server.records('slaConfigurationHistory')).toEqual([]);
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      expect(server.slaConfigOf('HAVEN')).toEqual(slaConfig);
      expect(server.auditEvents()).toHaveLength(auditBefore);
    });
  });
});

describe('an Administrator direct change with a future activation', () => {
  // @spec SLA-GOV-010, SLA-GOV-042, SLA-EVENT-006
  it('is scheduled, changes nothing live, writes no history and emits only the scheduled event', async () => {
    await withServer(async (server) => {
      const calendar = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');
      const mark = server.notifyMark();

      const request = await createdRequest(admin, { proposedValue: closeAtFive(calendar), activationLocal: '2026-10-06T09:00' });

      expect(request).toMatchObject({ direct: true, status: 'scheduled', activationAtIso: '2026-10-06T13:00:00.000Z' });
      expect(server.calendarOf('HAVEN')).toEqual(calendar);
      expect(server.records('slaConfigurationHistory')).toEqual([]);
      const governance = governanceRequestsOf(server.notifyCallsSince(mark));
      expect(governance.map((r) => withoutContext(r))).toEqual([expectedGovernanceRequest(request.id, 'scheduled', { actorUserId: ADMIN.id })]);
      expect(hasNoContext(governance[0])).toBe(true);
    });
  });
});

describe('role matrix and program scope', () => {
  // @spec SLA-GOV-023, SLA-GOV-021, SLA-GOV-022
  it('answers 403 FORBIDDEN with details.action slaConfigurationRequests.create to QAS, QA Lead, Operational Lead and Operational Personnel', async () => {
    await withServer(async (server) => {
      const body = createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')) });
      for (const key of ['qas', 'qaLead', 'opsLead', 'opsPersonnel']) {
        const client = await server.signInAs(key);
        const res = await createRequest(client, body);
        expect(res.status, key).toBe(403);
        expect(res.body.error.code, key).toBe('FORBIDDEN');
        expect(res.body.error.details.action, key).toBe('slaConfigurationRequests.create');
      }
      expect(server.records('slaConfigurationRequests')).toEqual([]);
    });
  });

  // @spec SLA-GOV-020, SLA-GOV-024
  it('answers a director the same 422 on programCode for a program outside their scope and for an unknown program', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const value = closeAtFive(server.calendarOf('OTHER'));

      const outOfScope = await createRequest(director, createBody({ programCode: 'OTHER', proposedValue: value }));
      const unknown = await createRequest(director, createBody({ programCode: 'NOPE', proposedValue: value }));

      expect(outOfScope.status).toBe(422);
      expect(outOfScope.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(outOfScope.body.error.fields)).toEqual(['programCode']);
      expect(unknown.status).toBe(422);
      expect(errorWithoutRequestId(unknown.body)).toEqual(errorWithoutRequestId(outOfScope.body));
      expect(server.records('slaConfigurationRequests')).toEqual([]);
    });
  });

  // @spec SLA-GOV-019
  it('lets an Administrator change any program directly', async () => {
    await withServer(async (server) => {
      const haven = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');

      const request = await createdRequest(admin, { programCode: 'OTHER', proposedValue: closeAtFive(server.calendarOf('OTHER')) });

      expect(request).toMatchObject({ programCode: 'OTHER', direct: true, status: 'activated' });
      expect(server.calendarOf('OTHER')).toMatchObject({ revision: 2, businessEndLocal: '17:00' });
      expect(server.calendarOf('HAVEN')).toEqual(haven);
    });
  });
});

describe('one open item per program and subject', () => {
  // @spec SLA-GOV-025
  it('refuses a second calendar item for HAVEN while one is pending_approval, from an Administrator or a director, and allows other subjects and programs', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const open = await createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')) });

      const admin = await server.signInAs('admin');
      const fromAdmin = await createRequest(admin, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), { businessStartLocal: '08:30' }) }));
      const director2 = await server.signInAs('director2');
      const fromDirector2 = await createRequest(director2, createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')) }));

      for (const res of [fromAdmin, fromDirector2]) {
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('GOVERNANCE_ITEM_OPEN');
        expect(res.body.error.details).toMatchObject({ collection: 'slaConfigurationRequests', id: open.id });
      }

      const otherSubject = await createRequest(director, createBody({
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.ops_coaching': 12 }),
      }));
      expect(otherSubject.status).toBe(201);
      const otherProgram = await createRequest(admin, createBody({ programCode: 'OTHER', proposedValue: closeAtFive(server.calendarOf('OTHER')) }));
      expect(otherProgram.status).toBe(201);
      expect(server.records('slaConfigurationRequests').filter((r) => r.programCode === 'HAVEN' && r.subject === 'calendar')).toHaveLength(1);
    });
  });

  // @spec SLA-GOV-025
  it('counts a scheduled Administrator direct item as open', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const scheduled = await createdRequest(admin, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: '2026-10-08T09:00' });
      expect(scheduled.status).toBe('scheduled');

      const director = await server.signInAs('director');
      const res = await createRequest(director, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), { businessStartLocal: '08:00' }) }));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('GOVERNANCE_ITEM_OPEN');
      expect(res.body.error.details).toMatchObject({ collection: 'slaConfigurationRequests', id: scheduled.id });
    });
  });
});

describe('validation of the proposal', () => {
  // @spec SLA-GOV-002
  it('accepts only the subjects calendar and sla_config', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const res = await createRequest(director, createBody({ subject: 'breach_categories', proposedValue: closeAtFive(server.calendarOf('HAVEN')) }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('subject');
      expect(server.records('slaConfigurationRequests')).toEqual([]);
    });
  });

  // @spec SLA-GOV-003
  it('requires the complete calendar value and nothing else', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const { holidaysCoveredThroughDate, ...incomplete } = closeAtFive(server.calendarOf('HAVEN'));
      expect(holidaysCoveredThroughDate).toBe('2027-12-31');

      const missing = await createRequest(director, createBody({ proposedValue: incomplete }));
      const extra = await createRequest(director, createBody({ proposedValue: { ...closeAtFive(server.calendarOf('HAVEN')), revision: 2 } }));

      expect(missing.status).toBe(422);
      expect(Object.keys(missing.body.error.fields)).toContain('proposedValue.holidaysCoveredThroughDate');
      expect(extra.status).toBe(422);
      expect(Object.keys(extra.body.error.fields)).toContain('proposedValue.revision');
      expect(server.records('slaConfigurationRequests')).toEqual([]);
    });
  });

  // @spec SLA-GOV-004
  it('requires an sla_config value of allowancesBusinessHours and alertPolicy', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const { alertPolicy, ...withoutPolicy } = slaConfigProposal(server.slaConfigOf('HAVEN'));
      expect(alertPolicy).toEqual({ dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null });

      const missing = await createRequest(director, createBody({ subject: 'sla_config', proposedValue: withoutPolicy }));
      const calendarShaped = await createRequest(director, createBody({ subject: 'sla_config', proposedValue: closeAtFive(server.calendarOf('HAVEN')) }));

      expect(missing.status).toBe(422);
      expect(Object.keys(missing.body.error.fields)).toContain('proposedValue.alertPolicy');
      expect(calendarShaped.status).toBe(422);
      expect(Object.keys(calendarShaped.body.error.fields)).toContain('proposedValue.allowancesBusinessHours');
    });
  });

  // @spec SLA-GOV-026, SLA-GOV-053
  it('lists every failing calendar path, the same paths and messages validateCalendar reports', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const proposedValue = calendarProposal(server.calendarOf('HAVEN'), { timezone: 'Europe/London', businessEndLocal: '17:10', workingDays: [] });

      const res = await createRequest(director, createBody({ proposedValue }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields).sort()).toEqual([
        'proposedValue.businessEndLocal',
        'proposedValue.timezone',
        'proposedValue.workingDays',
      ]);
      expect(res.body.error.fields).toEqual(prefixed(validatorFields(validateCalendar, proposedValue), 'proposedValue.'));
    });
  });

  // @spec SLA-GOV-026, SLA-GOV-053
  it('lists every failing sla_config path, the same paths and messages validateSlaConfig reports', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const proposedValue = slaConfigProposal(server.slaConfigOf('HAVEN'), {
        'allowancesBusinessHours.qa_lead_review.critical': 0,
        'allowancesBusinessHours.ops_coaching': 2.1,
        'alertPolicy.dueSoonRemainingFraction': 1.5,
      });

      const res = await createRequest(director, createBody({ subject: 'sla_config', proposedValue }));

      expect(res.status).toBe(422);
      expect(Object.keys(res.body.error.fields).sort()).toEqual([
        'proposedValue.alertPolicy.dueSoonRemainingFraction',
        'proposedValue.allowancesBusinessHours.ops_coaching',
        'proposedValue.allowancesBusinessHours.qa_lead_review.critical',
      ]);
      expect(res.body.error.fields).toEqual(prefixed(validatorFields(sla.validateSlaConfig, proposedValue), 'proposedValue.'));
    });
  });

  // @spec SLA-GOV-053
  it('reports the failing breach category operations of a direct change set at the paths applyCategoryOperations reports', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const categories = server.records('breachCategories').filter((c) => c.programCode === 'HAVEN');
      const operations = [
        { op: 'create', label: 'ab' },
        { op: 'deactivate', breachCategoryId: `BRC-${testUlid(999, Date.parse('2026-01-01T00:00:00.000Z'))}` },
      ];

      const res = await admin.create('breachCategoryChangeSets', {
        programCode: 'HAVEN',
        baseCategoriesRevision: server.slaConfigOf('HAVEN').breachCategoriesRevision,
        operations,
        requestReason: REQUEST_REASON,
        activationLocal: null,
      });

      const expected = validatorFields(sla.applyCategoryOperations, categories, operations);
      expect(Object.keys(expected).sort()).toEqual(['operations.0.label', 'operations.1.breachCategoryId']);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.fields).toEqual(expected);
    });
  });

  // @spec SLA-GOV-027
  it('rejects an activationLocal in the past, more than one year ahead, or malformed at activationLocal, and accepts one 51 weeks ahead', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const proposedValue = closeAtFive(server.calendarOf('HAVEN'));

      // 10:00 local on the same day is one hour before the server clock (11:00 local).
      for (const activationLocal of ['2026-10-05T10:00', '2027-11-05T09:00', '2026-10-07 09:00']) {
        const res = await createRequest(director, createBody({ proposedValue, activationLocal }));
        expect(res.status, activationLocal).toBe(422);
        expect(res.body.error.code, activationLocal).toBe('VALIDATION_FAILED');
        expect(Object.keys(res.body.error.fields), activationLocal).toEqual(['activationLocal']);
      }
      expect(server.records('slaConfigurationRequests')).toEqual([]);

      const accepted = await createdRequest(director, { proposedValue, activationLocal: '2027-09-27T09:00' });
      expect(accepted).toMatchObject({ status: 'pending_approval', activationAtIso: '2027-09-27T13:00:00.000Z' });
    });
  });

  // @spec SLA-GOV-028
  it('answers 409 BASE_REVISION_CHANGED with the base and current revisions and the current value when the base revision is no longer live', async () => {
    await withServer(async (server) => {
      const original = server.calendarOf('HAVEN');
      const admin = await server.signInAs('admin');
      await createdRequest(admin, { proposedValue: closeAtFive(original) });
      expect(server.calendarOf('HAVEN').revision).toBe(2);

      const director = await server.signInAs('director');
      const stale = await createRequest(director, createBody({ baseRevision: 1, proposedValue: calendarProposal(original, { businessStartLocal: '08:00' }) }));

      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('BASE_REVISION_CHANGED');
      expect(stale.body.error.details).toMatchObject({ baseRevision: 1, currentRevision: 2 });
      expect(stale.body.error.details.current.businessEndLocal).toBe('17:00');

      // A state conflict ranks before business validation (check order 12 before 13).
      const staleAndInvalid = await createRequest(director, createBody({ baseRevision: 1, proposedValue: calendarProposal(original, { businessEndLocal: '17:10' }) }));
      expect(staleAndInvalid.status).toBe(409);
      expect(staleAndInvalid.body.error.code).toBe('BASE_REVISION_CHANGED');
      expect(server.records('slaConfigurationRequests').filter((r) => r.requestedByUserId === DIRECTOR.id)).toEqual([]);
    });
  });
});

describe('arithmetic bounds on a proposed calendar', () => {
  // Sunday only, 09:00 to 09:15: a quarter of a business hour per week.
  const SUNDAY_QUARTER_HOUR = { workingDays: ['sun'], businessStartLocal: '09:00', businessEndLocal: '09:15' };

  // @spec SLA-HOURS-007
  it('accepts a Sunday quarter-hour calendar while every allowance stays within the two-year bound (18 h is 72 weeks)', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const res = await createRequest(director, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), SUNDAY_QUARTER_HOUR) }));

      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('pending_approval');
    });
  });

  // @spec SLA-HOURS-007
  it('answers 422 VALIDATION_FAILED at a proposedValue path when a 90-hour allowance would need 360 weeks under the proposed calendar', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const raised = await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.medium': 90 }),
      });
      expect(raised.status).toBe('activated');

      const director = await server.signInAs('director');
      const res = await createRequest(director, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), SUNDAY_QUARTER_HOUR) }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const paths = Object.keys(res.body.error.fields);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.every((path) => path.startsWith('proposedValue.'))).toBe(true);
      expect(server.records('slaConfigurationRequests').filter((r) => r.subject === 'calendar')).toEqual([]);
    });
  });

  // SLA design, Business-hour arithmetic rule 5: a calendar proposal names each changed field among businessStartLocal,
  // businessEndLocal, workingDays and holidays (the fields that set the weekly business time).
  // @spec SLA-HOURS-007
  it('names exactly the changed weekly-time fields of a calendar proposal that fails the bound', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      // Sunday 09:00 to 09:15 under a 90-hour allowance: workingDays and businessEndLocal changed (the live start is 09:00).
      const admin = await server.signInAs('admin');
      await createdRequest(admin, {
        subject: 'sla_config',
        proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.medium': 90 }),
      });
      const both = await createRequest(director, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), SUNDAY_QUARTER_HOUR) }));
      expect(both.status).toBe(422);
      expect(Object.keys(both.body.error.fields).sort()).toEqual(['proposedValue.businessEndLocal', 'proposedValue.workingDays']);

      // Only the start moves, to 17:59: one minute a weekday, so 9 hours need 108 weeks.
      const start = await createRequest(director, createBody({ proposedValue: calendarProposal(server.calendarOf('HAVEN'), { businessStartLocal: '17:59' }) }));
      expect(start.status).toBe(422);
      expect(start.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(start.body.error.fields)).toEqual(['proposedValue.businessStartLocal']);
    });
  });

  // @spec SLA-HOURS-007
  it('names the overflowing allowance, or the follow-up alone, for an SLA configuration proposal under a live Sunday quarter-hour calendar', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const calendar = await createdRequest(admin, { subject: 'calendar', proposedValue: calendarProposal(server.calendarOf('HAVEN'), SUNDAY_QUARTER_HOUR) });
      expect(calendar.status).toBe('activated');
      const director = await server.signInAs('director');

      // 90 hours need 360 weeks of quarter-hour Sundays.
      const allowance = await createRequest(
        director,
        createBody({ subject: 'sla_config', proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'allowancesBusinessHours.qa_lead_review.medium': 90 }) }),
      );
      expect(allowance.status).toBe(422);
      expect(allowance.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(allowance.body.error.fields)).toEqual(['proposedValue.allowancesBusinessHours.qa_lead_review.medium']);

      // Every allowance fits (18 hours is 72 weeks); 18 plus a 9-hour follow-up needs 108 weeks, past the two years.
      const followUp = await createRequest(
        director,
        createBody({ subject: 'sla_config', proposedValue: slaConfigProposal(server.slaConfigOf('HAVEN'), { 'alertPolicy.followUpAfterOverdueBusinessHours': 9 }) }),
      );
      expect(followUp.status).toBe(422);
      expect(followUp.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(followUp.body.error.fields)).toEqual(['proposedValue.alertPolicy.followUpAfterOverdueBusinessHours']);
      expect(server.records('slaConfigurationRequests').filter((r) => r.subject === 'sla_config')).toEqual([]);
    });
  });

  // @spec SLA-HOURS-007
  it('names proposedValue itself when a calendar proposal that fails the bound changes none of the weekly-time fields', async () => {
    await withServer(async (server) => {
      // A live pair no request could make: Sunday 09:00 to 09:15 with a 90-hour allowance already overflows.
      await server.repo.transact(async (tx) => {
        const calendar = tx.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN');
        tx.update('programCalendars', calendar.id, { ...structuredClone(calendar), ...SUNDAY_QUARTER_HOUR });
        const config = tx.list('programSlaConfigs', {}).find((c) => c.programCode === 'HAVEN');
        tx.update('programSlaConfigs', config.id, {
          ...structuredClone(config),
          allowancesBusinessHours: { ...structuredClone(config.allowancesBusinessHours), qa_lead_review: { ...config.allowancesBusinessHours.qa_lead_review, medium: 90 } },
        });
      }, SYSTEM_TX);
      const live = server.calendarOf('HAVEN');
      expect(live).toMatchObject(SUNDAY_QUARTER_HOUR);
      expect(live.timezone).not.toBe('America/Chicago');

      const director = await server.signInAs('director');
      const res = await createRequest(director, createBody({ proposedValue: calendarProposal(live, { timezone: 'America/Chicago' }) }));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toEqual(['proposedValue']);
      expect(server.records('slaConfigurationRequests').filter((r) => r.subject === 'calendar')).toEqual([]);
    });
  });
});
