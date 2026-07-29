// @vitest-environment node
//
// API and job tests for the breach category change set lifecycle after the
// draft (sub-slice 2d, area A9): submission, the one-open-item rule,
// Administrator decisions, withdrawal and cancellation, Administrator direct
// sets, atomic activation (immediate and through the `sla.activations` job),
// activation failure, the configuration history entry and list revision, the
// per-operation category audit events, the change summary, the stored record
// shapes, and the governance events sent to NOTIF.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Breach Category Governance: the category and change set shapes, the
//     state diagram, Submit, Lifecycle ("after submission, the one-open-item
//     rule (subject `breach_categories`), decision reasons, scheduled
//     activation, `activation_failed`, requester-leaves rule and events are
//     those of configuration requests"; approval applies the whole set or
//     nothing and appends one `slaConfigurationHistory` entry), Administrator
//     direct sets, Request bodies (`changeSummary` and the created category's
//     `BRC-<ULID>` ID at activation), audit codes;
//   - SLA Configuration Governance: `409 GOVERNANCE_ITEM_OPEN` with
//     `details: { collection, id }`; `activationLocal` resolved in the program
//     calendar's timezone; `409 BASE_REVISION_CHANGED` with `details:
//     { baseRevision, currentRevision, current }`; activation writes the
//     history entry `{ id, programCode, subject, priorValue, newValue,
//     priorRevision, newRevision, sourceCollection, sourceId, activatedAtIso,
//     effectiveFromIso }`, `effectiveFromIso` the scheduled `activationAtIso`
//     or the approval commit time; Events: an immediate approval emits only
//     `activated`;
//   - Events emitted to NOTIF: `{ kind: "notify", type, entity, programCode,
//     occurrenceRef, actorUserId, causedByUserId, context }`, `actorUserId`
//     from the session for a direct human action and null for jobs,
//     `causedByUserId` the approving Administrator when the activation job
//     applies a scheduled item, no context for governance types;
//   - Allowances (`breachCategoriesRevision` 1 at creation, +1 per applied
//     change set);
// and docs/intent/data-platform/data-platform-design.md (error envelope,
// audit event fields `changes` and `source`, Background Job Runner and Test
// seams: `runner.run('sla.activations', trigger)` with scheduling off).
//
// Activation failure (SLA-CHANGESET-022) needs the live list to move under a
// scheduled set. The one-open-item rule refuses every governance change while
// a set is scheduled, so these tests edit the committed store file between
// two servers, as DATA's store edits for test setup do elsewhere
// (mdata-store-setup.js): one bumps `breachCategoriesRevision`, the other
// renames a category onto a label the set's operation then repeats.
//
// Every server starts from one prepared store (HAVEN and OTHER created
// through the real MDATA API with the default list and revision 1), the clock
// at CS_START_ISO (Monday 11:00 in New York). The scheduled activation is
// CS_ACTIVATION_LOCAL, 2026-10-06T09:00 New York, which is
// CS_ACTIVATION_ISO, 2026-10-06T13:00Z.
//
// Test data only. Vitest project 'api' (node environment).

import { beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  accountWith,
  approved,
  CS_ACCOUNT_LIST,
  CS_ACCOUNTS,
  CS_ACTIVATION_ISO,
  CS_ACTIVATION_LOCAL,
  CS_START_ISO,
  CS_TIMEZONE,
  createDirect,
  decide,
  DEFAULT_LABELS,
  directWith,
  draftWith,
  hasNoContext,
  labelsOf,
  prepareChangeSetStore,
  REQUEST_REASON,
  settle,
  submitDraft,
  submittedWith,
  withChangeSetServer,
} from '../../helpers/server/sla-changeset-server.js';

const DIRECTOR = CS_ACCOUNTS.director;
const ADMIN = CS_ACCOUNTS.admin;

/** SLA-CHANGESET-001: the stored change set fields (besides the record envelope). */
const CHANGE_SET_FIELDS = Object.freeze([
  'id',
  'programCode',
  'status',
  'direct',
  'baseCategoriesRevision',
  'operations',
  'priorCategories',
  'proposedCategories',
  'changeSummary',
  'requestReason',
  'requestedByUserId',
  'activationLocal',
  'timezone',
  'activationAtIso',
  'decision',
  'activatedAtIso',
  'effectiveFromIso',
  'activationError',
]);

/** SLA-CATEGORY-001: the stored breach category fields (besides the record envelope). */
const CATEGORY_FIELDS = Object.freeze(['id', 'programCode', 'label', 'active', 'order', 'kind']);

const BRC_ID = /^BRC-[0-9A-HJKMNP-TV-Z]{26}$/;
const BCS_ID = /^BCS-[0-9A-HJKMNP-TV-Z]{26}$/;

/** Before the scheduled activation instant, and later than every first-server ULID. */
const RELOAD_ISO = '2026-10-06T12:00:00.000Z';

let document;

beforeAll(async () => {
  document = await prepareChangeSetStore();
}, 60000);

function start(fn, opts = {}) {
  return withChangeSetServer({ document, ...opts }, fn);
}

function idOf(server, label) {
  return server.categoryByLabel(label).id;
}

/** The expected governance request (SLA-EVENT-007), without its context. */
function changeSetEvent(id, status, { actorUserId, causedByUserId = null }) {
  return {
    kind: 'notify',
    type: `breach_category_change_set_${status}`,
    entity: { entityType: 'breach_category_change_set', entityId: id },
    programCode: 'HAVEN',
    occurrenceRef: `${id}:${status}`,
    actorUserId,
    causedByUserId,
  };
}

function expectEvents(events, expected) {
  expect(events.map(({ _call, context, ...rest }) => rest)).toEqual(expected);
  for (const event of events) expect(hasNoContext(event), `context of ${event.type}`).toBe(true);
}

describe('submitting a draft', () => {
  // @spec SLA-CHANGESET-011, SLA-CHANGESET-030, SLA-CHANGESET-027, SLA-EVENT-007
  it('sets pending_approval with activation on approval (all three activation fields null)', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const draft = await draftWith(director, [{ op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' }]);
      const mark = server.notifyMark();

      const res = await submitDraft(director, draft.id, { baseVersion: draft.version, requestReason: REQUEST_REASON, activationLocal: null });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: draft.id,
        status: 'pending_approval',
        requestReason: REQUEST_REASON,
        requestedByUserId: DIRECTOR.id,
        activationLocal: null,
        timezone: null,
        activationAtIso: null,
        decision: null,
      });
      expect(server.auditActionsOf(draft.id).at(-1)).toBe('breach_category_change_set.submitted');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(draft.id, 'pending_approval', { actorUserId: DIRECTOR.id })]);
      // Submission changes no category.
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
    });
  });

  // @spec SLA-CHANGESET-030
  it('stores activationLocal as entered, the calendar timezone and the resolved activationAtIso', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const set = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });

      expect(set).toMatchObject({
        status: 'pending_approval',
        activationLocal: CS_ACTIVATION_LOCAL,
        timezone: CS_TIMEZONE,
        activationAtIso: CS_ACTIVATION_ISO,
      });
      expect(server.changeSet(set.id)).toMatchObject({ activationLocal: '2026-10-06T09:00', timezone: 'America/New_York', activationAtIso: '2026-10-06T13:00:00.000Z' });
    });
  });

  // @spec SLA-CHANGESET-028
  it('requires requestReason of at least 10 characters after trimming, and stores it normalized', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const draft = await draftWith(director, [{ op: 'create', label: 'Vendor delay' }]);

      const short = await submitDraft(director, draft.id, { baseVersion: draft.version, requestReason: '   too short  ' });
      const error = expectErrorEnvelope(short, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields)).toEqual(['requestReason']);
      expect(server.changeSet(draft.id)).toMatchObject({ status: 'draft', version: draft.version });

      const ok = await submitDraft(director, draft.id, { baseVersion: draft.version, requestReason: '  Line one of the reason.\r\nLine two.  ' });
      expect(ok.status).toBe(200);
      expect(server.changeSet(draft.id).requestReason).toBe('Line one of the reason.\nLine two.');
    });
  });

  // @spec SLA-CHANGESET-028
  it('requires requestReason of at least 10 characters on an Administrator direct set', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const before = server.records('breachCategoryChangeSets').length;

      const res = await createDirect(admin, { operations: [{ op: 'create', label: 'Vendor delay' }], requestReason: 'Too short' });

      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields)).toEqual(['requestReason']);
      expect(server.records('breachCategoryChangeSets')).toHaveLength(before);
    });
  });

  // @spec SLA-CHANGESET-001
  it('stores the change set in the documented shape with a BCS ID', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const set = await submittedWith(director, [{ op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' }], {
        activationLocal: CS_ACTIVATION_LOCAL,
      });

      const stored = server.changeSet(set.id);
      expect(stored.id).toMatch(BCS_ID);
      expect(Object.keys(stored)).toEqual(expect.arrayContaining(CHANGE_SET_FIELDS));
      expect(stored).toMatchObject({
        programCode: 'HAVEN',
        status: 'pending_approval',
        direct: false,
        baseCategoriesRevision: 1,
        operations: [{ op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' }],
        requestReason: REQUEST_REASON,
        requestedByUserId: DIRECTOR.id,
        activationLocal: CS_ACTIVATION_LOCAL,
        timezone: CS_TIMEZONE,
        activationAtIso: CS_ACTIVATION_ISO,
        decision: null,
        activatedAtIso: null,
        effectiveFromIso: null,
        activationError: null,
      });
      expect(labelsOf(stored.priorCategories)).toEqual(DEFAULT_LABELS);
      expect(labelsOf(stored.proposedCategories)).toEqual(['Team workload', 'Awaiting information', 'System issue', 'Other']);
    });
  });
});

describe('the one-open-item rule', () => {
  // @spec SLA-CHANGESET-014
  it('refuses another submit and an Administrator direct set while a set is pending_approval, and while it is scheduled', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const directorTwo = await server.signIn('directorTwo');
      const admin = await server.signIn('admin');
      const open = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });
      const other = await draftWith(directorTwo, [{ op: 'create', label: 'Caller unreachable' }]);
      const openItem = { collection: 'breachCategoryChangeSets', id: open.id };

      expectErrorEnvelope(await submitDraft(directorTwo, other.id, { baseVersion: other.version }), {
        status: 409,
        code: 'GOVERNANCE_ITEM_OPEN',
        details: openItem,
      });
      expectErrorEnvelope(await createDirect(admin, { operations: [{ op: 'create', label: 'Staffing gap' }] }), {
        status: 409,
        code: 'GOVERNANCE_ITEM_OPEN',
        details: openItem,
      });

      const scheduled = await approved(admin, open);
      expect(scheduled.status).toBe('scheduled');
      expectErrorEnvelope(await createDirect(admin, { operations: [{ op: 'create', label: 'Staffing gap' }] }), {
        status: 409,
        code: 'GOVERNANCE_ITEM_OPEN',
        details: openItem,
      });
      expect(server.changeSet(other.id)).toMatchObject({ status: 'draft', version: other.version });
      expect(server.records('breachCategoryChangeSets').filter((c) => c.direct === true)).toEqual([]);
    });
  });
});

describe('Administrator decisions', () => {
  // @spec SLA-CHANGESET-015, SLA-CHANGESET-027, SLA-EVENT-007, SLA-CATEGORY-002
  it('approves a set with a future activation to scheduled and changes no category before activation', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const set = await submittedWith(director, [{ op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' }], {
        activationLocal: CS_ACTIVATION_LOCAL,
      });
      const categoriesBefore = structuredClone(server.categories());
      const mark = server.notifyMark();

      const res = await decide(admin, set.id, 'approve', { baseVersion: set.version, reason: 'Approved for the Tuesday rollout.' });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'scheduled',
        activationAtIso: CS_ACTIVATION_ISO,
        activatedAtIso: null,
        decision: { byUserId: ADMIN.id, atIso: CS_START_ISO, reason: 'Approved for the Tuesday rollout.' },
      });
      expect(server.categories()).toEqual(categoriesBefore);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      expect(server.categoryHistory()).toEqual([]);
      expect(server.auditActionsOf(set.id).at(-1)).toBe('breach_category_change_set.approved');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'scheduled', { actorUserId: ADMIN.id })]);
    });
  });

  // @spec SLA-CHANGESET-016, SLA-CHANGESET-023, SLA-CHANGESET-027, SLA-EVENT-007, SLA-ALLOW-003, SLA-CATEGORY-011
  it('activates a set approved with no activation time inside the approving transaction, emitting only activated', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      const set = await submittedWith(director, [{ op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' }]);
      const mark = server.notifyMark();
      const storeRevBefore = server.repo.storeRev();

      const res = await decide(admin, set.id, 'approve', { baseVersion: set.version });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'activated', activatedAtIso: CS_START_ISO, effectiveFromIso: CS_START_ISO });
      // One commit: the decision and the activation.
      expect(server.repo.storeRev()).toBe(storeRevBefore + 1);
      expect(labelsOf(server.categories())).toEqual(['Team workload', 'Awaiting information', 'System issue', 'Other']);
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);

      const history = server.categoryHistory();
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        programCode: 'HAVEN',
        subject: 'breach_categories',
        priorRevision: 1,
        newRevision: 2,
        sourceCollection: 'breachCategoryChangeSets',
        sourceId: set.id,
        activatedAtIso: CS_START_ISO,
        effectiveFromIso: CS_START_ISO,
      });

      const actions = server.auditActionsOf(set.id);
      expect(actions).toEqual(expect.arrayContaining(['breach_category_change_set.approved', 'breach_category_change_set.activated']));
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'activated', { actorUserId: ADMIN.id })]);
    });
  });

  // @spec SLA-CHANGESET-017, SLA-CHANGESET-027, SLA-EVENT-007
  it('rejects a pending set to rejected and applies nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const set = await submittedWith(director, [{ op: 'deactivate', breachCategoryId: idOf(server, 'System issue') }]);
      const mark = server.notifyMark();

      const res = await decide(admin, set.id, 'reject', { baseVersion: set.version, reason: 'System issue is still in use this quarter.' });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'rejected',
        decision: { byUserId: ADMIN.id, atIso: CS_START_ISO, reason: 'System issue is still in use this quarter.' },
      });
      expect(server.categoryByLabel('System issue').active).toBe(true);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      expect(server.auditActionsOf(set.id).at(-1)).toBe('breach_category_change_set.rejected');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'rejected', { actorUserId: ADMIN.id })]);
    });
  });

  // @spec SLA-CHANGESET-019, SLA-CHANGESET-027, SLA-EVENT-007
  it('cancels a scheduled set to canceled, and the activation job then applies nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const set = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });
      const scheduled = await approved(admin, set);
      const mark = server.notifyMark();

      const res = await decide(admin, set.id, 'cancel', { baseVersion: scheduled.version, reason: 'The vendor contract ended early.' });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'canceled', decision: { byUserId: ADMIN.id, reason: 'The vendor contract ended early.' } });
      expect(server.auditActionsOf(set.id).at(-1)).toBe('breach_category_change_set.canceled');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'canceled', { actorUserId: ADMIN.id })]);

      await server.runActivationsAt(CS_ACTIVATION_ISO);
      expect(server.changeSet(set.id).status).toBe('canceled');
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
    });
  });
});

describe('withdrawal by the requester', () => {
  // @spec SLA-CHANGESET-018, SLA-CHANGESET-027, SLA-EVENT-007
  it('withdraws the requester own pending set to withdrawn; another Program Director gets 403 FORBIDDEN', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const directorTwo = await server.signIn('directorTwo');
      const set = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }]);

      const notMine = await settle(directorTwo, set.id, 'withdraw', { baseVersion: set.version });
      expectErrorEnvelope(notMine, { status: 403, code: 'FORBIDDEN' });
      expect(server.changeSet(set.id)).toMatchObject({ status: 'pending_approval', version: set.version });

      const mark = server.notifyMark();
      const res = await settle(director, set.id, 'withdraw', { baseVersion: set.version });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('withdrawn');
      expect(server.auditActionsOf(set.id).at(-1)).toBe('breach_category_change_set.withdrawn');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'withdrawn', { actorUserId: DIRECTOR.id })]);
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
    });
  });
});

describe('Administrator direct sets', () => {
  // @spec SLA-CHANGESET-020, SLA-EVENT-007
  it('activates a direct set with no activation time immediately', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const mark = server.notifyMark();

      const set = await directWith(admin, [{ op: 'rename', breachCategoryId: idOf(server, 'Awaiting information'), label: 'Waiting on caller' }]);

      expect(set).toMatchObject({
        status: 'activated',
        direct: true,
        requestedByUserId: ADMIN.id,
        activationLocal: null,
        timezone: null,
        activationAtIso: null,
        activatedAtIso: CS_START_ISO,
        effectiveFromIso: CS_START_ISO,
      });
      expect(labelsOf(server.categories())).toEqual(['Workload', 'Waiting on caller', 'System issue', 'Other']);
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'activated', { actorUserId: ADMIN.id })]);
    });
  });

  // @spec SLA-CHANGESET-020, SLA-EVENT-007
  it('schedules a direct set with a future activation, and the activation job applies it at that time', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const mark = server.notifyMark();

      const set = await directWith(admin, [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });

      expect(set).toMatchObject({ status: 'scheduled', direct: true, activationAtIso: CS_ACTIVATION_ISO, activatedAtIso: null });
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'scheduled', { actorUserId: ADMIN.id })]);

      // Not yet due.
      await server.runActivationsAt('2026-10-06T12:59:00.000Z');
      expect(server.changeSet(set.id).status).toBe('scheduled');

      const jobMark = server.notifyMark();
      await server.runActivationsAt(CS_ACTIVATION_ISO);
      expect(server.changeSet(set.id)).toMatchObject({ status: 'activated', activatedAtIso: CS_ACTIVATION_ISO, effectiveFromIso: CS_ACTIVATION_ISO });
      expect(server.categories().map((c) => c.label).sort()).toEqual([...DEFAULT_LABELS, 'Vendor delay'].sort());
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);
      const events = server.changeSetEvents(jobMark);
      expectEvents(events, [changeSetEvent(set.id, 'activated', { actorUserId: null, causedByUserId: ADMIN.id })]);
      expect(events[0]._call).toEqual({ source: 'job', jobName: 'sla.activations' });
    });
  });

  // @spec SLA-CHANGESET-029
  it('answers a direct set on a stale base with 409 BASE_REVISION_CHANGED and details { baseRevision, currentRevision, current }', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      await directWith(admin, [{ op: 'rename', breachCategoryId: idOf(server, 'System issue'), label: 'Platform outage' }]);
      const before = server.records('breachCategoryChangeSets').length;

      const res = await createDirect(admin, { baseCategoriesRevision: 1, operations: [{ op: 'create', label: 'Vendor delay' }] });

      const error = expectErrorEnvelope(res, { status: 409, code: 'BASE_REVISION_CHANGED', details: { baseRevision: 1, currentRevision: 2 } });
      expect(labelsOf(error.details.current)).toEqual(['Workload', 'Awaiting information', 'Platform outage', 'Other']);
      expect(server.records('breachCategoryChangeSets')).toHaveLength(before);
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);
    });
  });

  // @spec SLA-CATEGORY-004, SLA-CATEGORY-005, SLA-CATEGORY-007, SLA-CATEGORY-008
  it('refuses a direct set that breaks a category rule with 422 VALIDATION_FAILED at operations.<n>', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const otherId = idOf(server, 'Other');

      const cases = [
        { operations: [{ op: 'deactivate', breachCategoryId: otherId }], index: 0 },
        { operations: [{ op: 'create', label: 'Vendor delay' }, { op: 'rename', breachCategoryId: otherId, label: 'Anything else' }], index: 1 },
        { operations: [{ op: 'create', label: '  ab  ' }], index: 0, path: 'operations.0.label' },
        { operations: [{ op: 'create', label: 'workload' }], index: 0, path: 'operations.0.label' },
      ];
      for (const { operations, index, path } of cases) {
        const error = expectErrorEnvelope(await createDirect(admin, { operations }), { status: 422, code: 'VALIDATION_FAILED' });
        const paths = Object.keys(error.fields);
        if (path) expect(paths).toEqual([path]);
        else {
          expect(paths.length).toBeGreaterThan(0);
          expect(paths.every((p) => p === `operations.${index}` || p.startsWith(`operations.${index}.`))).toBe(true);
        }
      }
      expect(server.records('breachCategoryChangeSets')).toEqual([]);
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
    });
  });
});

describe('an Administrator direct set that changes nothing', () => {
  // @spec SLA-CHANGESET-033
  it('refuses a direct set with no operations, or whose operations leave the list as it is, with 422 "Nothing to change." and writes nothing', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const workload = idOf(server, 'Workload');
      const revBefore = server.slaConfig().breachCategoriesRevision;
      const setsBefore = server.records('breachCategoryChangeSets').length;

      for (const operations of [[], [{ op: 'deactivate', breachCategoryId: workload }, { op: 'activate', breachCategoryId: workload }]]) {
        const error = expectErrorEnvelope(await createDirect(admin, { operations }), { status: 422, code: 'VALIDATION_FAILED' });
        expect(error.fields.operations).toBe('Nothing to change.');
      }

      expect(server.records('breachCategoryChangeSets')).toHaveLength(setsBefore);
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expect(server.slaConfig().breachCategoriesRevision).toBe(revBefore);
    });
  });
});

describe('activation', () => {
  // @spec SLA-CHANGESET-021, SLA-CHANGESET-023, SLA-CHANGESET-024, SLA-CATEGORY-001, SLA-CATEGORY-002, SLA-CATEGORY-003, SLA-ALLOW-003, SLA-CATEGORY-011, SLA-EVENT-007
  it('applies every operation of a scheduled set through sla.activations and records each one', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const workloadId = idOf(server, 'Workload');
      const systemId = idOf(server, 'System issue');
      const set = await submittedWith(
        director,
        [
          { op: 'rename', breachCategoryId: workloadId, label: 'Team workload' },
          { op: 'deactivate', breachCategoryId: systemId },
          { op: 'create', label: 'Vendor delay' },
        ],
        { activationLocal: CS_ACTIVATION_LOCAL },
      );
      await approved(admin, set);
      const idsBefore = server.categories().map((c) => c.id);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      const mark = server.notifyMark();

      await server.runActivationsAt(CS_ACTIVATION_ISO);

      const stored = server.changeSet(set.id);
      expect(stored).toMatchObject({ status: 'activated', activatedAtIso: CS_ACTIVATION_ISO, effectiveFromIso: CS_ACTIVATION_ISO, activationError: null });

      // Every operation applied.
      const categories = server.categories();
      expect(categories).toHaveLength(5);
      expect(server.categoryByLabel('Team workload')).toMatchObject({ id: workloadId, active: true, kind: 'standard', order: 1 });
      expect(server.categoryByLabel('System issue')).toMatchObject({ id: systemId, active: false, kind: 'standard' });
      const created = categories.find((c) => !idsBefore.includes(c.id));
      expect(created).toMatchObject({ programCode: 'HAVEN', label: 'Vendor delay', active: true, kind: 'standard' });
      expect(created.id).toMatch(BRC_ID);
      for (const category of categories) {
        expect(Object.keys(category)).toEqual(expect.arrayContaining(CATEGORY_FIELDS));
        expect(category.id).toMatch(BRC_ID);
        expect(['standard', 'other']).toContain(category.kind);
      }
      expect(categories.filter((c) => c.kind === 'other').map((c) => c.label)).toEqual(['Other']);

      // One history entry and the list revision 1 -> 2.
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);
      expect(server.categoryHistory()).toEqual([
        expect.objectContaining({
          subject: 'breach_categories',
          priorRevision: 1,
          newRevision: 2,
          sourceCollection: 'breachCategoryChangeSets',
          sourceId: set.id,
          activatedAtIso: CS_ACTIVATION_ISO,
          effectiveFromIso: CS_ACTIVATION_ISO,
        }),
      ]);

      // One breach_category audit event with changes per applied operation.
      expect(server.auditOf(workloadId).filter((e) => e.action === 'breach_category.updated')).toEqual([
        expect.objectContaining({ entityType: 'breach_category', programCode: 'HAVEN', changes: [{ field: 'label', from: 'Workload', to: 'Team workload' }] }),
      ]);
      expect(server.auditOf(systemId).filter((e) => e.action === 'breach_category.updated')).toEqual([
        expect.objectContaining({ entityType: 'breach_category', changes: [{ field: 'active', from: true, to: false }] }),
      ]);
      const createdEvents = server.auditOf(created.id).filter((e) => e.action === 'breach_category.created');
      expect(createdEvents).toHaveLength(1);
      expect(createdEvents[0]).toMatchObject({ entityType: 'breach_category', programCode: 'HAVEN', source: 'job', actorUserId: null });
      expect(createdEvents[0].changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'label', to: 'Vendor delay' })]));

      expect(server.auditActionsOf(set.id).at(-1)).toBe('breach_category_change_set.activated');
      expectEvents(server.changeSetEvents(mark), [changeSetEvent(set.id, 'activated', { actorUserId: null, causedByUserId: ADMIN.id })]);
    });
  });

  // @spec SLA-CHANGESET-024, SLA-CHANGESET-032, SLA-ALLOW-003
  it('reorders and reactivates through direct sets, raising the revision once per set', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');
      const ids = Object.fromEntries(DEFAULT_LABELS.map((l) => [l, idOf(server, l)]));

      await directWith(admin, [{ op: 'deactivate', breachCategoryId: ids['System issue'] }]);
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);

      const set = await directWith(
        admin,
        [
          { op: 'activate', breachCategoryId: ids['System issue'] },
          { op: 'reorder', breachCategoryIds: [ids['System issue'], ids.Workload, ids['Awaiting information'], ids.Other] },
        ],
        { baseCategoriesRevision: 2 },
      );

      expect(set.changeSummary).toEqual([
        { op: 'activate', breachCategoryId: ids['System issue'], labelBefore: 'System issue', labelAfter: 'System issue' },
        { op: 'reorder', breachCategoryId: null, labelBefore: null, labelAfter: null },
      ]);
      expect(server.slaConfig().breachCategoriesRevision).toBe(3);
      expect(server.categoryHistory().map((h) => [h.priorRevision, h.newRevision])).toEqual([
        [1, 2],
        [2, 3],
      ]);
      expect(labelsOf(server.categories())).toEqual(['System issue', 'Workload', 'Awaiting information', 'Other']);
      expect(server.categoryByLabel('System issue').active).toBe(true);
      const orderEvents = server.auditOf(ids.Workload).filter((e) => e.action === 'breach_category.updated');
      expect(orderEvents).toEqual([expect.objectContaining({ changes: [{ field: 'order', from: 1, to: 2 }] })]);
      // The deactivate of the first set, then the activate and the reorder of the second.
      expect(server.auditOf(ids['System issue']).filter((e) => e.action === 'breach_category.updated').map((e) => e.changes)).toEqual([
        [{ field: 'active', from: true, to: false }],
        [{ field: 'active', from: false, to: true }],
        [{ field: 'order', from: 3, to: 1 }],
      ]);
    });
  });

  // @spec SLA-CHANGESET-032
  it('stores changeSummary as one { op, breachCategoryId, labelBefore, labelAfter } per operation in order', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const workloadId = idOf(server, 'Workload');
      const systemId = idOf(server, 'System issue');

      const set = await submittedWith(director, [
        { op: 'rename', breachCategoryId: workloadId, label: 'Team workload' },
        { op: 'create', label: 'Vendor delay' },
        { op: 'deactivate', breachCategoryId: systemId },
      ]);

      const expected = [
        { op: 'rename', breachCategoryId: workloadId, labelBefore: 'Workload', labelAfter: 'Team workload' },
        { op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: 'Vendor delay' },
        { op: 'deactivate', breachCategoryId: systemId, labelBefore: 'System issue', labelAfter: 'System issue' },
      ];
      expect(set.changeSummary).toEqual(expected);
      expect(server.changeSet(set.id).changeSummary).toEqual(expected);
    });
  });

  // @spec SLA-CHANGESET-021
  it('applies nothing when one operation of a direct set fails, and stores no change set', async () => {
    await start(async (server) => {
      const admin = await server.signIn('admin');

      const res = await createDirect(admin, {
        operations: [
          { op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' },
          { op: 'create', label: 'awaiting INFORMATION' },
        ],
      });

      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields)).toEqual(['operations.1.label']);
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      expect(server.categoryHistory()).toEqual([]);
      expect(server.records('breachCategoryChangeSets')).toEqual([]);
    });
  });
});

describe('activation failure', () => {
  /**
   * Prepares a store holding one scheduled set (approved by the
   * Administrator for CS_ACTIVATION_LOCAL) and applies `edit` to the
   * committed store document. Resolves to { document, set }.
   */
  async function storeWithScheduledSet(operationsOf, edit) {
    const { stored, set } = await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const submitted = await submittedWith(director, operationsOf(server), { activationLocal: CS_ACTIVATION_LOCAL });
      const scheduled = await approved(admin, submitted);
      expect(scheduled.status).toBe('scheduled');
      return { stored: await server.readStore(), set: scheduled };
    });
    edit(stored);
    return { document: stored, set };
  }

  function bump(record) {
    record.version += 1;
    record.updatedAtIso = '2026-10-05T16:00:00.000Z';
  }

  // @spec SLA-CHANGESET-022, SLA-CHANGESET-021, SLA-CHANGESET-027, SLA-EVENT-007, SLA-EVENT-009
  it('fails without applying anything when an operation no longer validates at activation', async () => {
    const prepared = await storeWithScheduledSet(
      (server) => [
        { op: 'rename', breachCategoryId: idOf(server, 'Awaiting information'), label: 'Waiting on caller' },
        { op: 'rename', breachCategoryId: idOf(server, 'Workload'), label: 'Team workload' },
      ],
      (doc) => {
        // The live list now holds the label the second operation would set.
        const system = doc.breachCategories.find((c) => c.programCode === 'HAVEN' && c.label === 'System issue');
        system.label = 'Team workload';
        bump(system);
      },
    );

    await withChangeSetServer({ document: prepared.document, clockIso: RELOAD_ISO }, async (server) => {
      const before = structuredClone(server.categories());
      const mark = server.notifyMark();

      await server.runActivationsAt(CS_ACTIVATION_ISO);

      const stored = server.changeSet(prepared.set.id);
      expect(stored.status).toBe('activation_failed');
      expect(typeof stored.activationError).toBe('string');
      expect(stored.activationError.length).toBeGreaterThan(0);
      expect(stored.activatedAtIso).toBeNull();
      // All or nothing: the first, still valid, rename was not applied either.
      expect(server.categories()).toEqual(before);
      expect(server.categoryByLabel('Awaiting information').id).toBeDefined();
      expect(server.slaConfig().breachCategoriesRevision).toBe(1);
      expect(server.categoryHistory()).toEqual([]);
      expect(server.auditActionsOf(prepared.set.id).at(-1)).toBe('breach_category_change_set.activation_failed');
      // A failed activation applies nothing, so causedByUserId is null (SLA-EVENT-009).
      const events = server.changeSetEvents(mark);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: 'notify',
        type: 'breach_category_change_set_activation_failed',
        entity: { entityType: 'breach_category_change_set', entityId: prepared.set.id },
        programCode: 'HAVEN',
        occurrenceRef: `${prepared.set.id}:activation_failed`,
        actorUserId: null,
        causedByUserId: null,
      });
      expect(hasNoContext(events[0])).toBe(true);
      expect(events[0]._call).toEqual({ source: 'job', jobName: 'sla.activations' });
    });
  });

  // @spec SLA-CHANGESET-022
  it('fails without applying anything when the live revision moved from the base', async () => {
    const prepared = await storeWithScheduledSet(
      (server) => [{ op: 'create', label: 'Vendor delay' }],
      (doc) => {
        const config = doc.programSlaConfigs.find((c) => c.programCode === 'HAVEN');
        config.breachCategoriesRevision = 2;
        bump(config);
      },
    );

    await withChangeSetServer({ document: prepared.document, clockIso: RELOAD_ISO }, async (server) => {
      const mark = server.notifyMark();

      await server.runActivationsAt(CS_ACTIVATION_ISO);

      expect(server.changeSet(prepared.set.id)).toMatchObject({ status: 'activation_failed', activatedAtIso: null });
      expect(server.changeSet(prepared.set.id).activationError).toEqual(expect.any(String));
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
      expect(server.slaConfig().breachCategoriesRevision).toBe(2);
      expect(server.changeSetEvents(mark).map((e) => [e.type, e.occurrenceRef])).toEqual([
        ['breach_category_change_set_activation_failed', `${prepared.set.id}:activation_failed`],
      ]);
    });
  });
});

describe('the governance rules change sets share with configuration requests', () => {
  /** 2026-10-04 09:00 New York, before CS_START_ISO. */
  const PAST_LOCAL = '2026-10-04T09:00';
  /** Thirteen months after CS_START_ISO. */
  const TOO_FAR_LOCAL = '2027-11-05T09:00';
  const SHORT_REASON = '  Too sho  ';

  // @spec SLA-GOV-027
  it('answers 422 on activationLocal alone for a submit and a direct set whose activation is past or more than one year ahead', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const draft = await draftWith(director, [{ op: 'create', label: 'Vendor delay' }]);

      for (const activationLocal of [PAST_LOCAL, TOO_FAR_LOCAL]) {
        const submitted = await submitDraft(director, draft.id, { baseVersion: draft.version, activationLocal });
        const error = expectErrorEnvelope(submitted, { status: 422, code: 'VALIDATION_FAILED' });
        expect(Object.keys(error.fields), activationLocal).toEqual(['activationLocal']);
        expect(server.changeSet(draft.id)).toMatchObject({ status: 'draft', version: draft.version });
      }

      for (const activationLocal of [PAST_LOCAL, TOO_FAR_LOCAL]) {
        const direct = await createDirect(admin, { operations: [{ op: 'create', label: 'Staffing gap' }], activationLocal });
        const error = expectErrorEnvelope(direct, { status: 422, code: 'VALIDATION_FAILED' });
        expect(Object.keys(error.fields), activationLocal).toEqual(['activationLocal']);
      }
      expect(server.records('breachCategoryChangeSets').filter((c) => c.direct === true)).toEqual([]);
      expect(labelsOf(server.categories())).toEqual(DEFAULT_LABELS);
    });
  });

  // @spec SLA-GOV-029
  it('answers 422 on reason for an approve, reject or cancel whose reason is under 10 characters, changing nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const pending = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });

      for (const name of ['approve', 'reject']) {
        const error = expectErrorEnvelope(await decide(admin, pending.id, name, { baseVersion: pending.version, reason: SHORT_REASON }), {
          status: 422,
          code: 'VALIDATION_FAILED',
        });
        expect(Object.keys(error.fields), name).toEqual(['reason']);
        expect(server.changeSet(pending.id)).toMatchObject({ status: 'pending_approval', version: pending.version, decision: null });
      }

      const scheduled = await approved(admin, pending);
      const error = expectErrorEnvelope(await decide(admin, pending.id, 'cancel', { baseVersion: scheduled.version, reason: SHORT_REASON }), {
        status: 422,
        code: 'VALIDATION_FAILED',
      });
      expect(Object.keys(error.fields)).toEqual(['reason']);
      expect(server.changeSet(pending.id)).toMatchObject({ status: 'scheduled', version: scheduled.version, decision: scheduled.decision });
    });
  });

  // @spec SLA-GOV-032
  it('answers 409 INVALID_TRANSITION to a decision or withdrawal the status does not allow, changing nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const expectInvalid = (res, label) => {
        expect(res.status, label).toBe(409);
        expect(res.body.error.code, label).toBe('INVALID_TRANSITION');
      };

      const pending = await submittedWith(director, [{ op: 'create', label: 'Vendor delay' }]);
      expectInvalid(await decide(admin, pending.id, 'cancel', { baseVersion: pending.version }), 'cancel pending');
      expect(server.changeSet(pending.id)).toMatchObject({ status: 'pending_approval', version: pending.version });

      const rejectedRes = await decide(admin, pending.id, 'reject', { baseVersion: pending.version });
      expect(rejectedRes.status).toBe(200);
      const rejected = rejectedRes.body.data;
      expect(rejected.status).toBe('rejected');
      expectInvalid(await decide(admin, rejected.id, 'approve', { baseVersion: rejected.version }), 'approve rejected');
      expectInvalid(await decide(admin, rejected.id, 'reject', { baseVersion: rejected.version }), 'reject rejected');
      expectInvalid(await settle(director, rejected.id, 'withdraw', { baseVersion: rejected.version }), 'withdraw rejected');
      expect(server.changeSet(rejected.id)).toMatchObject({ status: 'rejected', version: rejected.version });

      const next = await submittedWith(director, [{ op: 'create', label: 'Staffing gap' }], { activationLocal: CS_ACTIVATION_LOCAL });
      const scheduled = await approved(admin, next);
      expectInvalid(await settle(director, scheduled.id, 'withdraw', { baseVersion: scheduled.version }), 'withdraw scheduled');
      expect(server.changeSet(scheduled.id)).toMatchObject({ status: 'scheduled', version: scheduled.version });
    });
  });

  // @spec SLA-GOV-041
  it("keeps a deactivated or unassigned requester's pending and scheduled sets decidable by an Administrator", async () => {
    const pendingStore = await start(async (server) => {
      const set = await submittedWith(await server.signIn('director'), [{ op: 'create', label: 'Vendor delay' }]);
      return { document: await server.readStore(), set };
    });
    const scheduledStore = await start(async (server) => {
      const set = await submittedWith(await server.signIn('director'), [{ op: 'create', label: 'Vendor delay' }], { activationLocal: CS_ACTIVATION_LOCAL });
      const scheduled = await approved(await server.signIn('admin'), set);
      return { document: await server.readStore(), set: scheduled };
    });
    expect(scheduledStore.set.status).toBe('scheduled');
    const later = '2026-10-05T16:00:00.000Z';

    for (const change of [{ status: 'inactive' }, { programCodes: ['OTHER'] }]) {
      const accounts = CS_ACCOUNT_LIST.map((a) => (a.key === 'director' ? accountWith(a, change) : a));

      await withChangeSetServer({ document: pendingStore.document, accounts, clockIso: later }, async (server) => {
        const admin = await server.signIn('admin');
        const res = await decide(admin, pendingStore.set.id, 'approve', { baseVersion: pendingStore.set.version });
        expect(res.status, JSON.stringify(change)).toBe(200);
        expect(res.body.data.status).toBe('activated');
        expect(labelsOf(server.categories())).toContain('Vendor delay');
      });

      await withChangeSetServer({ document: scheduledStore.document, accounts, clockIso: later }, async (server) => {
        const admin = await server.signIn('admin');
        const res = await decide(admin, scheduledStore.set.id, 'cancel', { baseVersion: scheduledStore.set.version });
        expect(res.status, JSON.stringify(change)).toBe(200);
        expect(res.body.data.status).toBe('canceled');
      });
    }
  });
});

describe('the status events of one change set', () => {
  // @spec SLA-EVENT-007
  it('emits one breach_category_change_set_<status> per status reached, with occurrenceRef `${id}:${status}`', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const mark = server.notifyMark();

      const draft = await draftWith(director, [{ op: 'create', label: 'Vendor delay' }]);
      expect(server.changeSetEvents(mark)).toEqual([]);
      const set = (await submitDraft(director, draft.id, { baseVersion: draft.version, activationLocal: CS_ACTIVATION_LOCAL })).body.data;
      await approved(admin, set);
      await server.runActivationsAt(CS_ACTIVATION_ISO);

      const events = server.changeSetEvents(mark);
      expect(events.map((e) => e.occurrenceRef)).toEqual([`${set.id}:pending_approval`, `${set.id}:scheduled`, `${set.id}:activated`]);
      expectEvents(events, [
        changeSetEvent(set.id, 'pending_approval', { actorUserId: DIRECTOR.id }),
        changeSetEvent(set.id, 'scheduled', { actorUserId: ADMIN.id }),
        changeSetEvent(set.id, 'activated', { actorUserId: null, causedByUserId: ADMIN.id }),
      ]);
    });
  });
});
