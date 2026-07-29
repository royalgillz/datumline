// @vitest-environment node
//
// API tests for the SLA configuration preview query (sub-slice 2d):
// POST /api/sla-configuration-requests/queries/preview returns the diff and
// one example deadline per allowance under the live and the proposed values,
// writes nothing, validates like a create, and is open only to proposers and
// approvers.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Configuration Governance, Preview: the body `{ programCode,
//     subject, proposedValue, activationLocal }`; the answer `{ changedFields,
//     exampleDeadlines }`; one row `{ stageType, severity, startedAtIso,
//     currentDeadlineIso, proposedDeadlineIso }` per allowance in the order
//     `qas_submission`, `qas_rework`, `qa_lead_review` (`critical`, `high`,
//     `medium`, `meets_standard`), `ops_coaching`, `qa_lead_verification`;
//     `severity` null outside `qa_lead_review`; `startedAtIso` the resolved
//     activation instant or the query time when `activationLocal` is null;
//     `currentDeadlineIso` under the live calendar and configuration,
//     `proposedDeadlineIso` with the subject replaced by `proposedValue`; an
//     invalid proposed value or activation is `422 VALIDATION_FAILED` with
//     every failing path; the preview writes nothing;
//   - Code modules, Registration, Permission declarations: queries are not
//     declared; the preview handler accepts actors holding
//     `governance.propose` or `governance.approve`, applies the `programCode`
//     scope rule, and answers others `403 FORBIDDEN` with `details.action:
//     "slaConfigurationRequests.preview"`;
//   - Allowances: defaults 9 business hours for `qas_submission`,
//     `qas_rework`, `ops_coaching`, `qa_lead_verification`; `qa_lead_review`
//     `critical` 2, `high` 9, `medium` 18, `meets_standard` 18;
//   - Business-hour arithmetic: a deadline that consumes exactly the rest of
//     a day lands on that day's close;
// docs/intent/data-platform/data-platform-design.md: Endpoint style (a query
// never writes and takes no `Idempotency-Key`; a read answers `{ data, meta:
// { storeEpoch, storeRev } }`) and Module contracts (Query handlers).
//
// Times: the server clock is 2026-10-05T14:00Z, Monday 10:00 in New York
// (EDT, UTC-4). HAVEN's live calendar is 09:00 to 18:00, Monday to Friday
// (9 business hours a day); the proposal closes at 17:00 (8 hours a day).
// No holiday falls between 5 and 8 October 2026. Deadlines, by hand:
//   start Monday 10:00 local
//     2 h: Monday 12:00 (16:00Z) under both calendars
//     9 h: live Monday 10-18 (8 h) + Tuesday 9-10 = Tuesday 10:00 (2026-10-06T14:00Z);
//          proposed Monday 10-17 (7 h) + Tuesday 9-11 = Tuesday 11:00 (2026-10-06T15:00Z)
//    18 h: live 8 + 9 + Wednesday 9-10 = Wednesday 10:00 (2026-10-07T14:00Z);
//          proposed 7 + 8 + Wednesday 9-12 = Wednesday 12:00 (2026-10-07T16:00Z)
//   start Tuesday 10:00 local (activationLocal 2026-10-06T10:00)
//     2 h: Tuesday 12:00 (2026-10-06T16:00Z)
//     9 h: live Wednesday 10:00 (2026-10-07T14:00Z); proposed Wednesday 11:00 (2026-10-07T15:00Z)
//    18 h: live Thursday 10:00 (2026-10-08T14:00Z); proposed Thursday 12:00 (2026-10-08T16:00Z)
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prepareSlaGovernanceStore, withSlaGovernanceServer } from '../../helpers/server/sla-governance-server.js';
import { calendarProposal, closeAtFive, errorWithoutRequestId, previewRequest, slaConfigProposal } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QUERY_ISO = '2026-10-05T14:00:00.000Z';

/** Builds the eight rows in the design order from the deadlines per allowance length. */
function rows(startedAtIso, { twoHours, nineHours, eighteenHours }) {
  const row = (stageType, severity, [currentDeadlineIso, proposedDeadlineIso]) => ({ stageType, severity, startedAtIso, currentDeadlineIso, proposedDeadlineIso });
  return [
    row('qas_submission', null, nineHours),
    row('qas_rework', null, nineHours),
    row('qa_lead_review', 'critical', twoHours),
    row('qa_lead_review', 'high', nineHours),
    row('qa_lead_review', 'medium', eighteenHours),
    row('qa_lead_review', 'meets_standard', eighteenHours),
    row('ops_coaching', null, nineHours),
    row('qa_lead_verification', null, nineHours),
  ];
}

let document;

beforeAll(async () => {
  document = await prepareSlaGovernanceStore();
}, 60_000);

afterAll(async () => {
  await closeAllTestServers();
});

function withServer(fn) {
  return withSlaGovernanceServer({ document, clockIso: QUERY_ISO }, fn);
}

/** The store revision, audit count and notification count, to show a query wrote nothing. */
function writeMarks(server) {
  return {
    storeRev: server.repo.storeRev(),
    audits: server.auditEvents().length,
    notifications: server.notifyMark(),
    requests: server.records('slaConfigurationRequests').length,
  };
}

describe('preview of a calendar proposal', () => {
  // @spec SLA-GOV-052, SLA-GOV-056
  it('returns the diff and the eight example deadlines from the query time when activationLocal is null', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const before = writeMarks(server);

      const res = await previewRequest(director, { programCode: 'HAVEN', subject: 'calendar', proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: null });

      expect(res.status).toBe(200);
      expect(res.body.data.changedFields).toEqual([{ field: 'businessEndLocal', from: '18:00', to: '17:00' }]);
      expect(res.body.data.exampleDeadlines).toEqual(
        rows(QUERY_ISO, {
          twoHours: ['2026-10-05T16:00:00.000Z', '2026-10-05T16:00:00.000Z'],
          nineHours: ['2026-10-06T14:00:00.000Z', '2026-10-06T15:00:00.000Z'],
          eighteenHours: ['2026-10-07T14:00:00.000Z', '2026-10-07T16:00:00.000Z'],
        }),
      );
      expect(writeMarks(server)).toEqual(before);
      expect(res.body.meta.storeRev).toBe(before.storeRev);
    });
  });

  // @spec SLA-GOV-056
  it('starts the example deadlines at the resolved activation instant', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');

      const res = await previewRequest(director, {
        programCode: 'HAVEN',
        subject: 'calendar',
        proposedValue: closeAtFive(server.calendarOf('HAVEN')),
        activationLocal: '2026-10-06T10:00',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.exampleDeadlines).toEqual(
        rows('2026-10-06T14:00:00.000Z', {
          twoHours: ['2026-10-06T16:00:00.000Z', '2026-10-06T16:00:00.000Z'],
          nineHours: ['2026-10-07T14:00:00.000Z', '2026-10-07T15:00:00.000Z'],
          eighteenHours: ['2026-10-08T14:00:00.000Z', '2026-10-08T16:00:00.000Z'],
        }),
      );
    });
  });
});

describe('preview of an SLA configuration proposal', () => {
  // @spec SLA-GOV-052, SLA-GOV-056
  it('changes only the deadlines of the changed allowance and writes nothing for an Administrator either', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const config = server.slaConfigOf('HAVEN');
      const before = writeMarks(server);

      const res = await previewRequest(admin, {
        programCode: 'HAVEN',
        subject: 'sla_config',
        proposedValue: slaConfigProposal(config, { 'allowancesBusinessHours.qa_lead_review.critical': 4 }),
        activationLocal: null,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.changedFields).toEqual([{ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 4 }]);
      const expected = rows(QUERY_ISO, {
        twoHours: ['2026-10-05T16:00:00.000Z', '2026-10-05T16:00:00.000Z'],
        nineHours: ['2026-10-06T14:00:00.000Z', '2026-10-06T14:00:00.000Z'],
        eighteenHours: ['2026-10-07T14:00:00.000Z', '2026-10-07T14:00:00.000Z'],
      });
      // The critical review row: 4 hours from Monday 10:00 is Monday 14:00 (18:00Z).
      expected[2].proposedDeadlineIso = '2026-10-05T18:00:00.000Z';
      expect(res.body.data.exampleDeadlines).toEqual(expected);
      expect(writeMarks(server)).toEqual(before);
      expect(server.slaConfigOf('HAVEN')).toEqual(config);
    });
  });
});

describe('preview validation', () => {
  // @spec SLA-GOV-052
  it('answers an invalid proposed value or activation like a create, with every failing path, and writes nothing', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const before = writeMarks(server);

      const invalidValue = await previewRequest(director, {
        programCode: 'HAVEN',
        subject: 'calendar',
        proposedValue: calendarProposal(server.calendarOf('HAVEN'), { businessEndLocal: '17:10', timezone: 'Europe/London' }),
        activationLocal: null,
      });
      expect(invalidValue.status).toBe(422);
      expect(invalidValue.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(invalidValue.body.error.fields).sort()).toEqual(['proposedValue.businessEndLocal', 'proposedValue.timezone']);

      // 09:00 local is one hour before the query time.
      const pastActivation = await previewRequest(director, {
        programCode: 'HAVEN',
        subject: 'calendar',
        proposedValue: closeAtFive(server.calendarOf('HAVEN')),
        activationLocal: '2026-10-05T09:00',
      });
      expect(pastActivation.status).toBe(422);
      expect(Object.keys(pastActivation.body.error.fields)).toEqual(['activationLocal']);

      expect(writeMarks(server)).toEqual(before);
    });
  });
});

describe('who may preview', () => {
  // @spec SLA-GOV-055
  it('answers actors holding neither governance.propose nor governance.approve 403 FORBIDDEN with details.action slaConfigurationRequests.preview', async () => {
    await withServer(async (server) => {
      const body = { programCode: 'HAVEN', subject: 'calendar', proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: null };

      for (const key of ['qas', 'opsPersonnel', 'qaLead', 'opsLead']) {
        const client = await server.signInAs(key);
        const res = await previewRequest(client, body);
        expect(res.status, key).toBe(403);
        expect(res.body.error.code, key).toBe('FORBIDDEN');
        expect(res.body.error.details.action, key).toBe('slaConfigurationRequests.preview');
      }
    });
  });

  // @spec SLA-GOV-055, SLA-GOV-024
  it('applies the programCode scope rule: the same 422 for a program outside a director\'s scope and an unknown program', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const proposedValue = closeAtFive(server.calendarOf('OTHER'));

      const outOfScope = await previewRequest(director, { programCode: 'OTHER', subject: 'calendar', proposedValue, activationLocal: null });
      const unknown = await previewRequest(director, { programCode: 'NOPE', subject: 'calendar', proposedValue, activationLocal: null });

      expect(outOfScope.status).toBe(422);
      expect(outOfScope.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(outOfScope.body.error.fields)).toEqual(['programCode']);
      expect(errorWithoutRequestId(unknown.body)).toEqual(errorWithoutRequestId(outOfScope.body));
    });
  });
});
