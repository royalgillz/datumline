// @vitest-environment node
//
// API tests for the SLA configuration reads (sub-slice 2d, area A10): the
// program calendar and active breach categories every role in scope reads,
// the governance data (inactive categories, `breachCategoriesRevision`, SLA
// configurations, configuration requests, change sets and history) that only
// Administrators and the program's Program Directors, QA Leads and
// Operational Leads read, the Program Director's draft change set that only
// its owner and Administrators read, and the empty-list, 404 and ignored-flag
// answers for actors without visibility.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Read Access: the read table (calendar and active categories for every
//     role in scope; inactive categories, `breachCategoriesRevision`, the SLA
//     configuration, requests, change sets and history for Administrators and
//     the assigned Program Director, QA Lead and Operational Lead; a draft
//     change set for its owner and Administrators); a role without
//     visibility gets an empty list and `404 NOT_FOUND`, a query flag it may
//     not use (`includeInactive`, `includeDeleted`) is ignored, and `403
//     FORBIDDEN` is used only for POST queries and actions on records the
//     actor can see;
//   - Interfaces, Server endpoints owned here and Code modules, Registration:
//     standard reads for calendars, requests, change sets and history; SLA's
//     own routes for SLA configurations and breach categories; the history
//     returns activated changes;
//   - SLA Configuration Governance (Activation: one `slaConfigurationHistory`
//     entry `{ id, programCode, subject, priorValue, newValue, priorRevision,
//     newRevision, sourceCollection, sourceId, activatedAtIso,
//     effectiveFromIso }`, the subject record at `revision + 1` with
//     `activatedByRequestId`) and Breach Category Governance (default list
//     Workload, Awaiting information, System issue, Other; an applied set
//     increases `breachCategoriesRevision`);
//   - SLA Configuration Governance, Permission and Decisions: approve needs
//     `governance.approve`; the preview answers `403 FORBIDDEN` with
//     `details.action: "slaConfigurationRequests.preview"` to actors holding
//     neither `governance.propose` nor `governance.approve`;
// docs/intent/identity-access/identity-access-design.md, Visibility by
// collection (`programCalendars`, `programSlaConfigs`, `breachCategories`
// trimmed to program scope; requests, change sets and history: QA Lead, Ops
// Lead, Program Director in program scope, draft change sets owner and
// Administrators only, QAS none, Operational Personnel none);
// and docs/intent/data-platform/data-platform-design.md, Shared conventions
// (read and list bodies, error envelope) and Module contracts (Standard
// reads: `includeDeleted`, top-level field filters, `404 NOT_FOUND` for a
// record `canSee` refuses).
//
// The store and governance records are made by startSlaServer
// (tests/helpers/server/sla-read-server.js): HAVEN and OTHER created through
// MDATA, an Administrator direct `sla_config` change for each program
// (qas_submission 9 to 10 for HAVEN, 9 to 12 for OTHER), an Administrator
// direct HAVEN change set deactivating "System issue", the HAVEN Program
// Director's pending calendar proposal and draft change set.
//
// Assumption where no design fixes the detail: a history entry for a breach
// category change set names the program's `breachCategoriesRevision` as
// `priorRevision` and `newRevision`.
//
// Bootstrap: SLA-READ-001's "include them in the bootstrap" needs
// `GET /api/bootstrap`, which arrives in sub-slice 2h; it is not tested here.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { idsOf, READ_ACCOUNTS, REASON, startSlaServer } from '../../helpers/server/sla-read-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const HAVEN_ROLE_KEYS = ['admin', 'qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'multi', 'director2', 'opsOther'];
const GOVERNANCE_READ_KEYS = ['admin', 'director', 'qaLead', 'opsLead', 'multi'];
const NO_GOVERNANCE_KEYS = ['qas', 'opsPersonnel', 'opsOther'];
const ACTIVE_LABELS = ['Workload', 'Awaiting information', 'Other'];
const ALL_LABELS = ['Workload', 'Awaiting information', 'System issue', 'Other'];

let ctx;
let clients;
let gov;
let havenCalendar;
let otherCalendar;
let havenConfig;
let otherConfig;
let history;

function byOrder(categories) {
  return [...categories].sort((a, b) => a.order - b.order);
}

function list(key, path, query) {
  return clients[key].get(path, { query });
}

beforeAll(async () => {
  ctx = await startSlaServer();
  clients = ctx.clients;
  gov = ctx.governance;
  [havenCalendar] = (await list('admin', '/api/program-calendars', { programCode: 'HAVEN' })).body.data;
  [otherCalendar] = (await list('admin', '/api/program-calendars', { programCode: 'OTHER' })).body.data;
  [havenConfig] = (await list('admin', '/api/program-sla-configs', { programCode: 'HAVEN' })).body.data;
  [otherConfig] = (await list('admin', '/api/program-sla-configs', { programCode: 'OTHER' })).body.data;
  history = (await list('admin', '/api/sla-configuration-history', { programCode: 'HAVEN' })).body.data;
});

afterAll(async () => {
  await ctx?.close();
  await closeAllTestServers();
});

describe('program calendars (GET /api/program-calendars)', () => {
  // @spec SLA-READ-001, SLA-API-002, SLA-GOV-022
  it('returns the one HAVEN calendar to every role assigned to HAVEN, as a list and as a single read', async () => {
    expect(havenCalendar.programCode).toBe('HAVEN');
    expect(havenCalendar.id).toMatch(/^CAL-[0-9A-HJKMNP-TV-Z]{26}$/);
    for (const key of HAVEN_ROLE_KEYS) {
      const res = await list(key, '/api/program-calendars', { programCode: 'HAVEN' });
      const body = expectReadEnvelope(res, { list: true });
      expect(body.data.map((c) => c.id), key).toEqual([havenCalendar.id]);
      expect(body.data[0], key).toMatchObject({
        programCode: 'HAVEN',
        revision: 1,
        timezone: 'America/New_York',
        businessStartLocal: '09:00',
        businessEndLocal: '18:00',
        workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      });

      const one = await clients[key].get(`/api/program-calendars/${havenCalendar.id}`);
      expect(expectReadEnvelope(one, { list: false }).data, key).toMatchObject({ id: havenCalendar.id, programCode: 'HAVEN', revision: 1 });
    }
  });

  // @spec SLA-READ-001, SLA-READ-009, SLA-API-002
  it('gives the OTHER QAS an empty list and 404 for HAVEN, and its own program calendar', async () => {
    const haven = await list('outsider', '/api/program-calendars', { programCode: 'HAVEN' });
    expect(expectReadEnvelope(haven, { list: true }).data).toEqual([]);

    const single = await clients.outsider.get(`/api/program-calendars/${havenCalendar.id}`);
    expectErrorEnvelope(single, { status: 404, code: 'NOT_FOUND' });

    const own = await list('outsider', '/api/program-calendars', { programCode: 'OTHER' });
    expect(idsOf(own)).toEqual([otherCalendar.id]);
    expect(own.body.data[0]).toMatchObject({ programCode: 'OTHER', revision: 1, timezone: 'America/New_York' });
  });

  // @spec SLA-READ-001, SLA-API-002
  it('lists both calendars for the two-program Operational Lead and the Administrator, and one for a HAVEN-only role', async () => {
    expect(idsOf(await clients.multi.get('/api/program-calendars'))).toEqual([havenCalendar.id, otherCalendar.id].sort());
    expect(idsOf(await clients.admin.get('/api/program-calendars'))).toEqual([havenCalendar.id, otherCalendar.id].sort());
    expect(idsOf(await clients.qas.get('/api/program-calendars'))).toEqual([havenCalendar.id]);
    const otherSingle = await clients.qas.get(`/api/program-calendars/${otherCalendar.id}`);
    expectErrorEnvelope(otherSingle, { status: 404, code: 'NOT_FOUND' });
  });
});

describe('SLA configurations (GET /api/program-sla-configs)', () => {
  // @spec SLA-READ-002, SLA-API-003
  it('returns every program configuration to the Administrator, with the activated revision and breach category revision', async () => {
    expect(havenConfig).toMatchObject({
      programCode: 'HAVEN',
      revision: 2,
      breachCategoriesRevision: 2,
      activatedByRequestId: gov.havenSlaConfigRequest.record.id,
      alertPolicy: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    });
    expect(havenConfig.allowancesBusinessHours).toEqual({
      qas_submission: 10,
      qas_rework: 9,
      qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
      ops_coaching: 9,
      qa_lead_verification: 9,
    });
    expect(otherConfig).toMatchObject({ programCode: 'OTHER', revision: 2, breachCategoriesRevision: 1, activatedByRequestId: gov.otherSlaConfigRequest.record.id });
    expect(otherConfig.allowancesBusinessHours.qas_submission).toBe(12);

    const one = await clients.admin.get(`/api/program-sla-configs/${otherConfig.id}`);
    expect(expectReadEnvelope(one, { list: false }).data).toMatchObject({ id: otherConfig.id, programCode: 'OTHER', revision: 2 });
  });

  // @spec SLA-READ-003, SLA-API-003
  it('returns the HAVEN configuration to the HAVEN Program Director, QA Lead and Operational Lead', async () => {
    for (const key of ['director', 'qaLead', 'opsLead', 'multi']) {
      const res = await list(key, '/api/program-sla-configs', { programCode: 'HAVEN' });
      const body = expectReadEnvelope(res, { list: true });
      expect(body.data.map((c) => c.id), key).toEqual([havenConfig.id]);
      expect(body.data[0], key).toMatchObject({ revision: 2, breachCategoriesRevision: 2 });
      expect(body.data[0].allowancesBusinessHours.qas_submission, key).toBe(10);

      const one = await clients[key].get(`/api/program-sla-configs/${havenConfig.id}`);
      expect(expectReadEnvelope(one, { list: false }).data.id, key).toBe(havenConfig.id);
    }
  });

  // @spec SLA-READ-003, SLA-READ-009, SLA-API-003
  it('limits governance roles to their assigned programs', async () => {
    for (const key of ['director', 'qaLead', 'opsLead']) {
      const res = await list(key, '/api/program-sla-configs', { programCode: 'OTHER' });
      expect(expectReadEnvelope(res, { list: true }).data, key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/program-sla-configs/${otherConfig.id}`), { status: 404, code: 'NOT_FOUND' });
    }
    // The Operational Lead assigned to both programs reads both.
    expect(idsOf(await clients.multi.get('/api/program-sla-configs'))).toEqual([havenConfig.id, otherConfig.id].sort());
  });

  // @spec SLA-READ-004, SLA-READ-009, SLA-API-003, SLA-GOV-022
  it('gives QAS and Operational Personnel an empty list and 404 for their own program', async () => {
    for (const key of NO_GOVERNANCE_KEYS) {
      const res = await list(key, '/api/program-sla-configs', { programCode: 'HAVEN' });
      expect(expectReadEnvelope(res, { list: true }).data, key).toEqual([]);
      expect(idsOf(await clients[key].get('/api/program-sla-configs')), key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/program-sla-configs/${havenConfig.id}`), { status: 404, code: 'NOT_FOUND' });
    }
    expect(idsOf(await list('outsider', '/api/program-sla-configs', { programCode: 'OTHER' }))).toEqual([]);
  });
});

describe('breach categories (GET /api/breach-categories)', () => {
  // @spec SLA-READ-001, SLA-READ-004, SLA-READ-009, SLA-API-005, SLA-GOV-022
  it('gives QAS and Operational Personnel the active categories only, ignoring includeInactive', async () => {
    for (const key of ['qas', 'opsPersonnel', 'opsOther']) {
      for (const query of [{ programCode: 'HAVEN' }, { programCode: 'HAVEN', includeInactive: 'true' }]) {
        const res = await list(key, '/api/breach-categories', query);
        const body = expectReadEnvelope(res, { list: true });
        const sorted = byOrder(body.data);
        expect(sorted.map((c) => c.label), `${key} ${JSON.stringify(query)}`).toEqual(ACTIVE_LABELS);
        expect(sorted.map((c) => c.kind)).toEqual(['standard', 'standard', 'other']);
        expect(body.data.map((c) => c.id)).not.toContain(gov.systemIssue.id);
        for (const category of body.data) {
          expect(category.id).toMatch(/^BRC-[0-9A-HJKMNP-TV-Z]{26}$/);
          expect(Number.isInteger(category.order)).toBe(true);
        }
      }
    }
  });

  // @spec SLA-READ-001, SLA-API-005
  it('gives every governance read role the active categories without includeInactive', async () => {
    for (const key of [...GOVERNANCE_READ_KEYS, 'director2']) {
      const res = await list(key, '/api/breach-categories', { programCode: 'HAVEN' });
      expect(byOrder(expectReadEnvelope(res, { list: true }).data).map((c) => c.label), key).toEqual(ACTIVE_LABELS);
    }
  });

  // @spec SLA-READ-002, SLA-READ-003, SLA-API-005
  it('adds the inactive category for governance read roles when includeInactive=true', async () => {
    for (const key of GOVERNANCE_READ_KEYS) {
      const res = await list(key, '/api/breach-categories', { programCode: 'HAVEN', includeInactive: 'true' });
      const sorted = byOrder(expectReadEnvelope(res, { list: true }).data);
      expect(sorted.map((c) => c.label), key).toEqual(ALL_LABELS);
      const systemIssue = sorted.find((c) => c.label === 'System issue');
      expect(systemIssue, key).toMatchObject({ id: gov.systemIssue.id, active: false, kind: 'standard' });
      expect(sorted.filter((c) => c.label !== 'System issue').every((c) => c.active === true), key).toBe(true);
    }
  });

  // @spec SLA-READ-003, SLA-READ-009, SLA-API-005
  it('returns an empty list for a program outside the actor scope, with or without includeInactive', async () => {
    expect(idsOf(await list('outsider', '/api/breach-categories', { programCode: 'HAVEN' }))).toEqual([]);
    expect(idsOf(await list('outsider', '/api/breach-categories', { programCode: 'HAVEN', includeInactive: 'true' }))).toEqual([]);
    expect(idsOf(await list('qaLead', '/api/breach-categories', { programCode: 'OTHER', includeInactive: 'true' }))).toEqual([]);
    expect(idsOf(await list('qas', '/api/breach-categories', { programCode: 'OTHER' }))).toEqual([]);
    // OTHER's own default list for its QAS: three standard categories and Other, all active.
    const own = await list('outsider', '/api/breach-categories', { programCode: 'OTHER' });
    expect(byOrder(own.body.data).map((c) => c.label)).toEqual(ALL_LABELS);
  });
});

describe('configuration history (GET /api/sla-configuration-history)', () => {
  // @spec SLA-API-004, SLA-READ-002
  it('lists one entry per activated change of the program, filtered by subject', async () => {
    expect(history.map((h) => h.subject).sort()).toEqual(['breach_categories', 'sla_config']);

    const slaConfig = await list('admin', '/api/sla-configuration-history', { programCode: 'HAVEN', subject: 'sla_config' });
    const [entry] = expectReadEnvelope(slaConfig, { list: true }).data;
    expect(slaConfig.body.data).toHaveLength(1);
    expect(entry).toMatchObject({
      programCode: 'HAVEN',
      subject: 'sla_config',
      priorRevision: 1,
      newRevision: 2,
      sourceCollection: 'slaConfigurationRequests',
      sourceId: gov.havenSlaConfigRequest.record.id,
    });
    expect(entry.id).toMatch(/^SCH-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(entry.priorValue.allowancesBusinessHours.qas_submission).toBe(9);
    expect(entry.newValue.allowancesBusinessHours.qas_submission).toBe(10);

    const categories = await list('admin', '/api/sla-configuration-history', { programCode: 'HAVEN', subject: 'breach_categories' });
    expect(categories.body.data).toHaveLength(1);
    expect(categories.body.data[0]).toMatchObject({
      programCode: 'HAVEN',
      subject: 'breach_categories',
      priorRevision: 1,
      newRevision: 2,
      sourceCollection: 'breachCategoryChangeSets',
      sourceId: gov.directChangeSet.record.id,
    });
  });

  // @spec SLA-API-004
  it('leaves out changes that have not activated (the pending calendar proposal)', async () => {
    expect(gov.directorCalendarRequest.record.status).toBe('pending_approval');
    const calendar = await list('admin', '/api/sla-configuration-history', { programCode: 'HAVEN', subject: 'calendar' });
    expect(expectReadEnvelope(calendar, { list: true }).data).toEqual([]);
    const other = await list('admin', '/api/sla-configuration-history', { programCode: 'OTHER' });
    expect(other.body.data.map((h) => [h.subject, h.sourceId])).toEqual([['sla_config', gov.otherSlaConfigRequest.record.id]]);
  });

  // @spec SLA-READ-003, SLA-API-004
  it('returns the HAVEN history to the HAVEN governance roles and nothing of OTHER', async () => {
    for (const key of ['director', 'qaLead', 'opsLead']) {
      expect(idsOf(await list(key, '/api/sla-configuration-history', { programCode: 'HAVEN' })), key).toEqual(history.map((h) => h.id).sort());
      expect(idsOf(await list(key, '/api/sla-configuration-history', { programCode: 'OTHER' })), key).toEqual([]);
    }
    expect(idsOf(await list('multi', '/api/sla-configuration-history', { programCode: 'OTHER' }))).toHaveLength(1);
  });

  // @spec SLA-READ-004, SLA-READ-009
  it('gives QAS and Operational Personnel an empty list and 404', async () => {
    for (const key of NO_GOVERNANCE_KEYS) {
      expect(idsOf(await list(key, '/api/sla-configuration-history', { programCode: 'HAVEN' })), key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/sla-configuration-history/${history[0].id}`), { status: 404, code: 'NOT_FOUND' });
    }
  });
});

describe('configuration requests and change sets (standard reads)', () => {
  // @spec SLA-API-009, SLA-READ-002
  it('lists every request and change set of HAVEN, the draft included, to the Administrator', async () => {
    const requests = await list('admin', '/api/sla-configuration-requests', { programCode: 'HAVEN' });
    expectReadEnvelope(requests, { list: true });
    expect(idsOf(requests)).toEqual(
      [gov.havenSlaConfigRequest.record.id, gov.directorCalendarRequest.record.id].sort(),
    );
    const changeSets = await list('admin', '/api/breach-category-change-sets', { programCode: 'HAVEN' });
    expect(idsOf(changeSets)).toEqual([gov.directChangeSet.record.id, gov.directorDraft.record.id].sort());

    const request = await clients.admin.get(`/api/sla-configuration-requests/${gov.directorCalendarRequest.record.id}`);
    expect(expectReadEnvelope(request, { list: false }).data).toMatchObject({
      programCode: 'HAVEN',
      subject: 'calendar',
      status: 'pending_approval',
      direct: false,
      requestedByUserId: READ_ACCOUNTS.director.id,
    });
    const otherRequests = await list('admin', '/api/sla-configuration-requests', { programCode: 'OTHER' });
    expect(idsOf(otherRequests)).toEqual([gov.otherSlaConfigRequest.record.id]);
  });

  // @spec SLA-API-009, SLA-READ-003
  it('lists the non-draft HAVEN items to the QA Lead, Operational Lead and Program Directors, and nothing of OTHER', async () => {
    expect(gov.otherChangeSet.record).toMatchObject({ programCode: 'OTHER', direct: true, status: 'scheduled' });
    for (const key of ['qaLead', 'opsLead', 'director', 'director2']) {
      expect(idsOf(await list(key, '/api/sla-configuration-requests', { programCode: 'HAVEN' })), key).toEqual(
        [gov.havenSlaConfigRequest.record.id, gov.directorCalendarRequest.record.id].sort(),
      );
      // The director also sees the own draft (SLA-READ-005).
      const ownDraft = key === 'director' ? [gov.directorDraft.record.id] : [];
      expect(idsOf(await list(key, '/api/breach-category-change-sets', { programCode: 'HAVEN' })), key).toEqual([gov.directChangeSet.record.id, ...ownDraft].sort());
      expect(idsOf(await list(key, '/api/sla-configuration-requests', { programCode: 'OTHER' })), key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/sla-configuration-requests/${gov.otherSlaConfigRequest.record.id}`), {
        status: 404,
        code: 'NOT_FOUND',
      });
      expect(idsOf(await list(key, '/api/breach-category-change-sets', { programCode: 'OTHER' })), key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/breach-category-change-sets/${gov.otherChangeSet.record.id}`), {
        status: 404,
        code: 'NOT_FOUND',
      });

      const request = await clients[key].get(`/api/sla-configuration-requests/${gov.havenSlaConfigRequest.record.id}`);
      expect(expectReadEnvelope(request, { list: false }).data, key).toMatchObject({ programCode: 'HAVEN', subject: 'sla_config' });

      const changeSet = await clients[key].get(`/api/breach-category-change-sets/${gov.directChangeSet.record.id}`);
      expect(expectReadEnvelope(changeSet, { list: false }).data, key).toMatchObject({ status: 'activated', direct: true, programCode: 'HAVEN' });
    }

    // The Operational Lead assigned to both programs sees the OTHER set.
    expect(idsOf(await list('multi', '/api/breach-category-change-sets', { programCode: 'OTHER' }))).toEqual([gov.otherChangeSet.record.id]);
    const otherSet = await clients.multi.get(`/api/breach-category-change-sets/${gov.otherChangeSet.record.id}`);
    expect(expectReadEnvelope(otherSet, { list: false }).data).toMatchObject({ programCode: 'OTHER', status: 'scheduled' });
  });

  // @spec SLA-READ-005, SLA-API-009
  it('shows the Program Director draft to its owner and the Administrator only', async () => {
    const draftId = gov.directorDraft.record.id;
    for (const key of ['director', 'admin']) {
      const res = await clients[key].get(`/api/breach-category-change-sets/${draftId}`);
      expect(expectReadEnvelope(res, { list: false }).data, key).toMatchObject({
        id: draftId,
        status: 'draft',
        programCode: 'HAVEN',
        requestedByUserId: READ_ACCOUNTS.director.id,
        baseCategoriesRevision: 2,
        operations: [],
      });
    }
    expect(idsOf(await list('director', '/api/breach-category-change-sets', { programCode: 'HAVEN' }))).toEqual(
      [gov.directChangeSet.record.id, draftId].sort(),
    );

    for (const key of ['director2', 'qaLead', 'opsLead', 'multi']) {
      expectErrorEnvelope(await clients[key].get(`/api/breach-category-change-sets/${draftId}`), { status: 404, code: 'NOT_FOUND' });
      expect(idsOf(await list(key, '/api/breach-category-change-sets', { programCode: 'HAVEN' })), key).toEqual([gov.directChangeSet.record.id]);
    }
    const byIds = await clients.director2.get('/api/breach-category-change-sets', { query: { ids: [gov.directChangeSet.record.id, draftId] } });
    expect(expectReadEnvelope(byIds, { list: true }).data.map((c) => c.id)).toEqual([gov.directChangeSet.record.id]);
    expect(byIds.body.meta.missing).toEqual([draftId]);
  });

  // @spec SLA-READ-004, SLA-READ-005, SLA-READ-009, SLA-API-009, SLA-GOV-022
  it('gives QAS and Operational Personnel empty lists and 404 for requests and change sets', async () => {
    for (const key of [...NO_GOVERNANCE_KEYS, 'outsider']) {
      expect(idsOf(await list(key, '/api/sla-configuration-requests', { programCode: 'HAVEN' })), key).toEqual([]);
      expect(idsOf(await clients[key].get('/api/sla-configuration-requests')), key).toEqual([]);
      expect(idsOf(await list(key, '/api/breach-category-change-sets', { programCode: 'HAVEN' })), key).toEqual([]);
      expectErrorEnvelope(await clients[key].get(`/api/sla-configuration-requests/${gov.directorCalendarRequest.record.id}`), {
        status: 404,
        code: 'NOT_FOUND',
      });
      expectErrorEnvelope(await clients[key].get(`/api/breach-category-change-sets/${gov.directChangeSet.record.id}`), {
        status: 404,
        code: 'NOT_FOUND',
      });
      expectErrorEnvelope(await clients[key].get(`/api/breach-category-change-sets/${gov.directorDraft.record.id}`), {
        status: 404,
        code: 'NOT_FOUND',
      });
    }
  });
});

describe('flags and 403 for actors without visibility', () => {
  // @spec SLA-READ-009
  it('ignores includeDeleted on standard SLA reads instead of refusing it', async () => {
    const requests = await list('qas', '/api/sla-configuration-requests', { programCode: 'HAVEN', includeDeleted: 'true' });
    expect(expectReadEnvelope(requests, { list: true }).data).toEqual([]);
    const historyRes = await list('opsPersonnel', '/api/sla-configuration-history', { programCode: 'HAVEN', includeDeleted: 'true' });
    expect(expectReadEnvelope(historyRes, { list: true }).data).toEqual([]);
    const calendars = await list('qas', '/api/program-calendars', { programCode: 'HAVEN', includeDeleted: 'true' });
    expect(idsOf(calendars)).toEqual([havenCalendar.id]);
  });

  // @spec SLA-READ-009
  it('answers 404, not 403, to an action on a request the QAS cannot see', async () => {
    const id = gov.directorCalendarRequest.record.id;
    const res = await clients.qas.action('slaConfigurationRequests', id, 'approve', { baseVersion: gov.directorCalendarRequest.record.version, reason: REASON });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect((await clients.admin.get(`/api/sla-configuration-requests/${id}`)).body.data.status).toBe('pending_approval');
  });

  // @spec SLA-READ-009
  it('answers 403 FORBIDDEN to an action on a request the QA Lead can see but may not decide', async () => {
    const id = gov.directorCalendarRequest.record.id;
    const seen = await clients.qaLead.get(`/api/sla-configuration-requests/${id}`);
    const { version } = expectReadEnvelope(seen, { list: false }).data;
    const res = await clients.qaLead.action('slaConfigurationRequests', id, 'approve', { baseVersion: version, reason: REASON });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'slaConfigurationRequests.approve' } });
    expect((await clients.admin.get(`/api/sla-configuration-requests/${id}`)).body.data.status).toBe('pending_approval');
  });

  // @spec SLA-READ-009
  it('answers 403 FORBIDDEN to the preview query from a QAS', async () => {
    const res = await clients.qas.query('slaConfigurationRequests', 'preview', {
      programCode: 'HAVEN',
      subject: 'calendar',
      proposedValue: gov.directorCalendarRequest.body.proposedValue,
      activationLocal: null,
    });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'slaConfigurationRequests.preview' } });
  });
});
