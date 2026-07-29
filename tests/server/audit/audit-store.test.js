// @vitest-environment node
// Audit event store tests (Data Platform, sub-slice 2a, area 6): the audit
// event envelope, same-transaction append, actor and source rules, the named
// audit query, the absence of any update or delete path, and the audit-exempt
// registry. Most tests run on the memory store through buildRepoOnly; the job
// tests start an in-process server so the real runner writes the events.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - repo.transact(fn, { actor, source, requestId, clock }) rejects when fn
//     throws or commit validation fails, and commits nothing in that case;
//   - repo.list('auditEvents', {}) returns every committed audit event;
//   - queryAudit(view, filter) accepts a transaction as its view;
//   - a user Actor is IAM's Actor shape (buildStubActor), a job actor is
//     { system: true, jobName }, the system actor is { system: true, jobName: null }.
//
// Test data only: the MRN-like values and the patient name below are invented.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as auditStoreModule from '../../../server/audit/audit-store.js';
import { AUDIT_EXEMPT_ACTIONS, appendAuditEvent, queryAudit } from '../../../server/audit/audit-store.js';
import { buildRepoOnly, closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { buildStubActor, createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { TEST_PROGRAM_CODE, TEST_USER, buildDocument, resetBuilderIds } from '../../helpers/server/record-builders.js';
import { ulidTimeOf } from '../../helpers/server/seeded-random.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';

const AUD_ID_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const ISO_Z_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** Every field the Audit Event Store table names. */
const AUDIT_FIELDS = Object.freeze([
  'id',
  'atIso',
  'actorUserId',
  'actorRole',
  'actorNameSnapshot',
  'source',
  'jobName',
  'requestId',
  'action',
  'entityType',
  'entityId',
  'programCode',
  'reason',
  'changes',
  'details',
]);

/** Fields every stored audit event carries (jobName, requestId, reason and changes are "when applicable"). */
const REQUIRED_AUDIT_FIELDS = Object.freeze([
  'id',
  'atIso',
  'actorUserId',
  'actorRole',
  'actorNameSnapshot',
  'source',
  'action',
  'entityType',
  'entityId',
  'programCode',
  'details',
]);

const JOB_ACTOR = Object.freeze({ system: true, jobName: 'fixture.tick' });
const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });

function userActor(user) {
  return buildStubActor(user, { sessionId: `test-session-${user.id}`, provider: 'test' });
}

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? result?.records ?? [];
}

function isoOf(now) {
  if (typeof now === 'number') return new Date(now).toISOString();
  if (now instanceof Date) return now.toISOString();
  return String(now);
}

async function settle(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Every function name reachable on an object, own and inherited (Object.prototype excluded). */
function functionNames(obj) {
  const names = new Set();
  let current = obj;
  while (current && current !== Object.prototype && current !== Function.prototype) {
    for (const name of Object.getOwnPropertyNames(current)) {
      if (name === 'constructor') continue;
      const descriptor = Object.getOwnPropertyDescriptor(current, name);
      if (descriptor && typeof descriptor.value === 'function') names.add(name);
    }
    current = Object.getPrototypeOf(current);
  }
  return [...names];
}

/** Action names held by the exempt registry, whatever its container shape. */
function exemptNames(registry) {
  const entries = registry instanceof Set || registry instanceof Map ? [...registry.keys()] : Array.isArray(registry) ? registry : Object.keys(registry ?? {});
  return entries.map((entry) => (typeof entry === 'string' ? entry : entry?.name ?? entry?.action)).sort();
}

function exemptEntries(registry) {
  if (registry instanceof Set) return [...registry];
  if (registry instanceof Map) return [...registry.entries()].map(([name, value]) => (typeof value === 'object' ? { name, ...value } : name));
  if (Array.isArray(registry)) return [...registry];
  return Object.entries(registry ?? {}).map(([name, value]) => (typeof value === 'object' && value !== null ? { name, ...value } : name));
}

/**
 * Runs the fixture's register against the platform and returns the request
 * schemas of the actions it declared, keyed `<collection>.<name>`, so a test
 * component can reuse one without building a schema of its own.
 */
function registerCapturingSchemas(fixture, platform) {
  const schemas = {};
  const recorder = new Proxy(platform, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'action' && typeof value === 'function') {
        return (spec) => {
          schemas[`${spec.collection}.${spec.name}`] = spec.schema;
          return value.call(target, spec);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  fixture.register(recorder);
  return schemas;
}

// ---------------------------------------------------------------------------
// Memory-store repository with the data component, stub IAM and NOTIF, and the fixture

let ctx;

async function buildAuditRepo() {
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const built = await buildRepoOnly({
    registryComponents: [dataComponent, iam.component, notify.component, fixture],
    document: buildDocument(),
    notifyHook: notify.notify,
  });
  return { ...built, iam };
}

function transact(fn, { actor = userActor(TEST_USER.qas), source = 'user', requestId = 'req-audit-0001' } = {}) {
  return ctx.repo.transact(fn, { actor, source, requestId, clock: ctx.clock });
}

async function insertWidget(tx, { code, name = 'Audit widget', programCode = TEST_PROGRAM_CODE } = {}) {
  const id = await tx.allocateId('WID');
  const stageId = await tx.allocateId('WST');
  const nowIso = isoOf(tx.now);
  await tx.insert('widgets', {
    id,
    deleted: null,
    code,
    name,
    status: 'draft',
    programCode,
    parentWidgetId: null,
    tags: [],
    notes: [],
    stages: [{ id: stageId, name: 'draft', startedAtIso: nowIso, completedAtIso: null }],
  });
  return id;
}

async function insertGadget(tx, name = 'Audit gadget') {
  const id = await tx.allocateId('GAD');
  await tx.insert('gadgets', { id, name, widgetId: null });
  return id;
}

function widgetEvent(entityId, overrides = {}) {
  return { action: 'widget.created', entityType: 'widget', entityId, programCode: TEST_PROGRAM_CODE, details: {}, ...overrides };
}

async function committedAuditEvents() {
  return toArray(await ctx.repo.list('auditEvents', {}));
}

async function committedWidgets() {
  return toArray(await ctx.repo.list('widgets', { includeDeleted: true }));
}

beforeEach(async () => {
  resetBuilderIds();
  ctx = await buildAuditRepo();
});

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('audit event envelope', () => {
  // @spec DATA-AUDIT-004
  it('gives an appended event an AUD-<ULID> id and the commit time as atIso', async () => {
    ctx.clock.set('2026-10-05T14:03:07.250Z');
    let widgetId;
    await transact(async (tx) => {
      widgetId = await insertWidget(tx, { code: 'AU04' });
      await tx.appendAudit(widgetEvent(widgetId));
    });

    const events = await committedAuditEvents();
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.id).toMatch(AUD_ID_RE);
    expect(event.atIso).toBe('2026-10-05T14:03:07.250Z');
    expect(ulidTimeOf(event.id)).toBe(Date.parse('2026-10-05T14:03:07.250Z'));

    const widget = await ctx.repo.get('widgets', widgetId);
    expect(widget.createdAtIso).toBe(event.atIso);
  });

  // @spec DATA-AUDIT-004
  it('gives every event of one transaction a distinct AUD id and the same commit time', async () => {
    ctx.clock.set('2026-10-05T16:45:00.000Z');
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU41' });
      await tx.appendAudit(widgetEvent(id));
      await tx.appendAudit(widgetEvent(id, { action: 'widget.activated', details: { from: 'draft', to: 'active' } }));
    });

    const events = await committedAuditEvents();
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.id)).size).toBe(2);
    for (const event of events) {
      expect(event.id).toMatch(AUD_ID_RE);
      expect(event.atIso).toBe('2026-10-05T16:45:00.000Z');
    }
  });

  // @spec DATA-AUDIT-004, DATA-AUDIT-009
  it('stores the designed audit fields and no others', async () => {
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU42' });
      await tx.appendAudit(widgetEvent(id));
    });

    const [event] = await committedAuditEvents();
    for (const field of REQUIRED_AUDIT_FIELDS) expect(Object.keys(event)).toContain(field);
    for (const field of Object.keys(event)) expect(AUDIT_FIELDS).toContain(field);
    expect(event.atIso).toMatch(ISO_Z_RE);
    expect(event.details).toEqual({});
  });
});

describe('same transaction as the change', () => {
  // @spec DATA-AUDIT-003
  it('commits the event and the change it describes in one storeRev', async () => {
    const revBefore = ctx.repo.storeRev();
    let widgetId;
    await transact(async (tx) => {
      widgetId = await insertWidget(tx, { code: 'AU03' });
      await tx.appendAudit(widgetEvent(widgetId));
    });

    expect(ctx.repo.storeRev()).toBe(revBefore + 1);
    const events = await committedAuditEvents();
    expect(events.map((e) => e.entityId)).toEqual([widgetId]);
    expect(await ctx.repo.get('widgets', widgetId)).not.toBeNull();
  });

  // @spec DATA-AUDIT-003
  it('discards an appended event when the transaction throws after appending it', async () => {
    const revBefore = ctx.repo.storeRev();
    const outcome = await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU31' });
        await tx.appendAudit(widgetEvent(id));
        throw new Error('The test aborts this transaction after the append.');
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(ctx.repo.storeRev()).toBe(revBefore);
    expect(await committedAuditEvents()).toEqual([]);
    expect(await committedWidgets()).toEqual([]);
  });

  // @spec DATA-AUDIT-003
  it('discards an appended event when commit validation rejects the change', async () => {
    const revBefore = ctx.repo.storeRev();
    const outcome = await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU32', name: 42 });
        await tx.appendAudit(widgetEvent(id));
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(ctx.repo.storeRev()).toBe(revBefore);
    expect(await committedAuditEvents()).toEqual([]);
  });

  // @spec DATA-AUDIT-003
  it('leaves no event behind when the change is discarded but keeps events of other commits', async () => {
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU33' });
      await tx.appendAudit(widgetEvent(id));
    });
    await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU34' });
        await tx.appendAudit(widgetEvent(id));
        throw new Error('The test aborts the second transaction.');
      }),
    );

    const events = await committedAuditEvents();
    const widgets = await committedWidgets();
    expect(events).toHaveLength(1);
    expect(widgets.map((w) => w.code)).toEqual(['AU33']);
    expect(events[0].entityId).toBe(widgets[0].id);
  });
});

describe('actor, source, job name and request ID', () => {
  // @spec DATA-AUDIT-005
  it('takes actorUserId and actorRole from the transaction actor of a user request', async () => {
    await transact(
      async (tx) => {
        const id = await insertWidget(tx, { code: 'AU05' });
        await tx.appendAudit(widgetEvent(id));
      },
      { actor: userActor(TEST_USER.qaLead) },
    );

    const [event] = await committedAuditEvents();
    expect(event.actorUserId).toBe(TEST_USER.qaLead.id);
    expect(event.actorRole).toBe('qa_lead');
    expect(typeof event.actorNameSnapshot).toBe('string');
    expect(event.actorNameSnapshot).not.toBe('System');
  });

  // @spec DATA-AUDIT-006
  it.each([
    ['job', JOB_ACTOR],
    ['system', SYSTEM_ACTOR],
  ])('records a null actor and "System" for an event written by the %s', async (source, actor) => {
    await transact(
      async (tx) => {
        const id = await insertGadget(tx);
        await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
      },
      { actor, source, requestId: null },
    );

    const [event] = await committedAuditEvents();
    expect(event.actorUserId).toBeNull();
    expect(event.actorRole).toBeNull();
    expect(event.actorNameSnapshot).toBe('System');
  });

  // @spec DATA-AUDIT-007
  it.each([
    ['user', userActor(TEST_USER.qas), 'req-audit-0007'],
    ['job', JOB_ACTOR, null],
    ['seed', userActor(TEST_USER.qas), 'seed-1-7'],
    ['system', SYSTEM_ACTOR, null],
  ])('sets source to the transaction source "%s"', async (source, actor, requestId) => {
    await transact(
      async (tx) => {
        const id = await insertGadget(tx);
        await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
      },
      { actor, source, requestId },
    );

    const [event] = await committedAuditEvents();
    expect(event.source).toBe(source);
  });

  // @spec DATA-AUDIT-008
  it('records jobName on an event a job writes', async () => {
    await transact(
      async (tx) => {
        const id = await insertGadget(tx);
        await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
      },
      { actor: JOB_ACTOR, source: 'job', requestId: null },
    );

    const [event] = await committedAuditEvents();
    expect(event.jobName).toBe('fixture.tick');
    expect(event.requestId ?? null).toBeNull();
  });

  // @spec DATA-AUDIT-008
  it('records requestId on an event a request writes', async () => {
    await transact(
      async (tx) => {
        const id = await insertWidget(tx, { code: 'AU08' });
        await tx.appendAudit(widgetEvent(id));
      },
      { requestId: 'req-audit-0008' },
    );

    const [event] = await committedAuditEvents();
    expect(event.requestId).toBe('req-audit-0008');
    expect(event.jobName ?? null).toBeNull();
  });

  // @spec DATA-AUDIT-014, DATA-AUDIT-007
  it('records a null actor and "System" for a systemEffect event in a user transaction and keeps source "user"', async () => {
    await transact(
      async (tx) => {
        const id = await insertWidget(tx, { code: 'AU14' });
        await tx.appendAudit(widgetEvent(id));
        await tx.appendAudit(widgetEvent(id, { action: 'widget.tagged', details: { tag: 'auto' } }), { systemEffect: true });
      },
      { actor: userActor(TEST_USER.qaLead), requestId: 'req-audit-0014' },
    );

    const events = await committedAuditEvents();
    const own = events.find((e) => e.action === 'widget.created');
    const effect = events.find((e) => e.action === 'widget.tagged');
    expect(own.actorUserId).toBe(TEST_USER.qaLead.id);
    expect(own.actorRole).toBe('qa_lead');
    expect(own.source).toBe('user');
    expect(effect.actorUserId).toBeNull();
    expect(effect.actorRole).toBeNull();
    expect(effect.actorNameSnapshot).toBe('System');
    expect(effect.source).toBe('user');
    expect(effect.requestId).toBe('req-audit-0014');
  });

  // @spec DATA-AUDIT-014, DATA-AUDIT-007
  it('keeps source "seed" for a systemEffect event in a seed transaction', async () => {
    await transact(
      async (tx) => {
        const id = await insertWidget(tx, { code: 'AU15' });
        await tx.appendAudit(widgetEvent(id, { action: 'widget.tagged', details: { tag: 'auto' } }), { systemEffect: true });
      },
      { actor: userActor(TEST_USER.qas), source: 'seed', requestId: 'seed-1-15' },
    );

    const [event] = await committedAuditEvents();
    expect(event.source).toBe('seed');
    expect(event.actorUserId).toBeNull();
    expect(event.actorRole).toBeNull();
    expect(event.actorNameSnapshot).toBe('System');
  });

  // @spec DATA-AUDIT-015
  it('never stores actor values a handler places on the event itself', async () => {
    const forged = { actorUserId: TEST_USER.admin.id, actorRole: 'administrator', actorNameSnapshot: 'Forged Name' };
    const outcome = await settle(
      transact(
        async (tx) => {
          const id = await insertWidget(tx, { code: 'AU51' });
          await tx.appendAudit(widgetEvent(id, forged));
        },
        { actor: userActor(TEST_USER.qas) },
      ),
    );

    const events = await committedAuditEvents();
    expect(events.some((e) => e.actorUserId === TEST_USER.admin.id)).toBe(false);
    expect(events.some((e) => e.actorNameSnapshot === 'Forged Name')).toBe(false);
    if (outcome.ok) {
      expect(events).toHaveLength(1);
      expect(events[0].actorUserId).toBe(TEST_USER.qas.id);
      expect(events[0].actorRole).toBe('qas');
    } else {
      expect(events).toEqual([]);
    }
  });

  // @spec DATA-AUDIT-015
  it('never stores a source or actor override passed on the event or in append options', async () => {
    const outcome = await settle(
      transact(
        async (tx) => {
          const id = await insertWidget(tx, { code: 'AU52' });
          await tx.appendAudit(widgetEvent(id, { source: 'system', jobName: 'forged.job' }), {
            source: 'job',
            actor: JOB_ACTOR,
            actorUserId: null,
          });
        },
        { actor: userActor(TEST_USER.qas), source: 'user' },
      ),
    );

    const events = await committedAuditEvents();
    expect(events.some((e) => e.source !== 'user')).toBe(false);
    expect(events.some((e) => e.jobName === 'forged.job' || e.jobName === 'fixture.tick')).toBe(false);
    if (outcome.ok) {
      expect(events).toHaveLength(1);
      expect(events[0].actorUserId).toBe(TEST_USER.qas.id);
    } else {
      expect(events).toEqual([]);
    }
  });
});

describe('event content', () => {
  // @spec DATA-AUDIT-009
  it('records entityType, entityId and programCode of the record acted on', async () => {
    let widgetId;
    let gadgetId;
    await transact(async (tx) => {
      widgetId = await insertWidget(tx, { code: 'AU09' });
      gadgetId = await insertGadget(tx);
      await tx.appendAudit(widgetEvent(widgetId));
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: gadgetId, programCode: null, details: {} });
    });

    const events = await committedAuditEvents();
    const widgetEv = events.find((e) => e.entityId === widgetId);
    const gadgetEv = events.find((e) => e.entityId === gadgetId);
    expect(widgetEv).toMatchObject({ entityType: 'widget', entityId: widgetId, programCode: 'HAVEN' });
    expect(gadgetEv).toMatchObject({ entityType: 'gadget', entityId: gadgetId, programCode: null });
  });

  // @spec DATA-AUDIT-009
  it('stores entityId and programCode as null for an event that concerns no stored record', async () => {
    await transact(async (tx) => {
      const id = await insertGadget(tx);
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
      await tx.appendAudit({ action: 'fixture_secret.changed', entityType: 'fixture_secret', entityId: null, programCode: null, details: {} });
    });

    const event = (await committedAuditEvents()).find((e) => e.action === 'fixture_secret.changed');
    expect(event).toBeDefined();
    expect(event.entityType).toBe('fixture_secret');
    expect(event.entityId).toBeNull();
    expect(event.programCode).toBeNull();
  });

  // @spec DATA-AUDIT-010
  it('stores a required reason verbatim', async () => {
    const reason = 'Duplicate of widget W001.\nKeep the older record, it has the full stage history.';
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU10' });
      await tx.appendAudit(widgetEvent(id, { action: 'widget.deleted', reason }));
    });

    const [event] = await committedAuditEvents();
    expect(event.reason).toBe(reason);
  });

  // @spec DATA-AUDIT-011
  it('stores a governed field edit as changes: [{ field, from, to }]', async () => {
    const changes = [
      { field: 'name', from: 'Audit widget', to: 'Renamed widget' },
      { field: 'tags', from: [], to: ['blue'] },
      { field: 'parentWidgetId', from: null, to: null },
    ];
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU11' });
      await tx.appendAudit(widgetEvent(id, { action: 'widget.updated', changes }));
    });

    const [event] = await committedAuditEvents();
    expect(event.changes).toEqual(changes);
    for (const change of event.changes) expect(Object.keys(change).sort()).toEqual(['field', 'from', 'to']);
  });

  // @spec DATA-AUDIT-012
  it('never stores an MRN value in changes', async () => {
    const outcome = await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU12' });
        await tx.appendAudit(
          widgetEvent(id, {
            action: 'widget.updated',
            changes: [
              { field: 'mrn', from: 'MRN0048213', to: 'MRN0099120' },
              { field: 'content.mrn', from: 'MRN0011223', to: 'MRN0044556' },
              { field: 'name', from: 'Old name', to: 'New name' },
            ],
          }),
        );
      }),
    );

    const text = JSON.stringify(await committedAuditEvents());
    for (const value of ['MRN0048213', 'MRN0099120', 'MRN0011223', 'MRN0044556']) expect(text).not.toContain(value);
    if (outcome.ok) {
      const [event] = await committedAuditEvents();
      expect(event.changes).toContainEqual({ field: 'name', from: 'Old name', to: 'New name' });
    }
  });

  // @spec DATA-AUDIT-013
  it('never stores an MRN or a patient name placed in details, while keeping summary data', async () => {
    const outcome = await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU13' });
        await tx.appendAudit(widgetEvent(id, { details: { mrn: 'MRN0048213', patientName: 'Jane Testpatient', ratingCount: 3 } }));
      }),
    );

    const text = JSON.stringify(await committedAuditEvents());
    expect(text).not.toContain('MRN0048213');
    expect(text).not.toContain('Jane Testpatient');
    if (outcome.ok) {
      const [event] = await committedAuditEvents();
      expect(event.details.ratingCount).toBe(3);
    }
  });

  // @spec DATA-AUDIT-001
  it.each([
    'widget.created',
    'widget.note_added',
    'widget.returned_for_rework',
    'fixture_secret.changed',
  ])('accepts the action code %s', async (action) => {
    const entityType = action.slice(0, action.indexOf('.'));
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU01' });
      await tx.appendAudit({ action, entityType, entityId: entityType === 'widget' ? id : null, programCode: entityType === 'widget' ? TEST_PROGRAM_CODE : null, details: {} });
    });

    const [event] = await committedAuditEvents();
    expect(event.action).toBe(action);
  });

  // @spec DATA-AUDIT-001
  it.each([
    'WidgetCreated',
    'widget.Created',
    'Widget.created',
    'widget-created',
    'widget created',
    'widget.created.twice',
    '.created',
    'widget.',
  ])('rejects the malformed action code %j and writes nothing', async (action) => {
    const revBefore = ctx.repo.storeRev();
    const outcome = await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU02' });
        await tx.appendAudit(widgetEvent(id, { action }));
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(ctx.repo.storeRev()).toBe(revBefore);
    expect(await committedAuditEvents()).toEqual([]);
  });

  // @spec DATA-AUDIT-002
  it('never stores an event whose entityType differs from the entity of its action', async () => {
    await settle(
      transact(async (tx) => {
        const id = await insertWidget(tx, { code: 'AU21' });
        await tx.appendAudit(widgetEvent(id, { action: 'widget.created', entityType: 'gadget' }));
      }),
    );

    const events = await committedAuditEvents();
    for (const event of events) expect(event.entityType).toBe(event.action.slice(0, event.action.indexOf('.')));
  });
});

describe('named audit query', () => {
  async function seedEvents() {
    const ids = {};
    await transact(async (tx) => {
      ids.a = await insertWidget(tx, { code: 'AQ01' });
      ids.b = await insertWidget(tx, { code: 'AQ02' });
      ids.g = await insertGadget(tx);
      await tx.appendAudit(widgetEvent(ids.a));
      await tx.appendAudit(widgetEvent(ids.b));
      await tx.appendAudit(widgetEvent(ids.a, { action: 'widget.updated', changes: [{ field: 'name', from: 'Audit widget', to: 'A2' }] }));
      await tx.appendAudit(widgetEvent(ids.a, { action: 'widget.breached', details: { chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E2F', stageType: 'qa_lead_review' } }));
      await tx.appendAudit(widgetEvent(ids.b, { action: 'widget.breached', details: { chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E30' } }));
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: ids.g, programCode: null, details: {} });
    });
    return ids;
  }

  async function queryInTransaction(filter) {
    let result;
    await transact(async (tx) => {
      result = toArray(await queryAudit(tx, filter));
    });
    return result;
  }

  // @spec DATA-AUDIT-017
  it('exports queryAudit and appendAuditEvent as functions', () => {
    expect(typeof queryAudit).toBe('function');
    expect(typeof appendAuditEvent).toBe('function');
  });

  // @spec DATA-AUDIT-017
  it('treats every filter field as optional and combines the fields given', async () => {
    const ids = await seedEvents();

    expect(await queryInTransaction({})).toHaveLength(6);
    expect(await queryInTransaction({ entityType: 'widget' })).toHaveLength(5);
    expect(await queryInTransaction({ entityType: 'gadget' })).toHaveLength(1);
    expect((await queryInTransaction({ entityId: ids.a })).map((e) => e.action).sort()).toEqual([
      'widget.breached',
      'widget.created',
      'widget.updated',
    ]);
    expect((await queryInTransaction({ action: 'widget.created' })).map((e) => e.entityId).sort()).toEqual([ids.a, ids.b].sort());
    const combined = await queryInTransaction({ entityType: 'widget', entityId: ids.a, action: 'widget.updated' });
    expect(combined).toHaveLength(1);
    expect(combined[0].changes).toEqual([{ field: 'name', from: 'Audit widget', to: 'A2' }]);
  });

  // @spec DATA-AUDIT-017
  it('matches chainRootAttemptId against details.chainRootAttemptId', async () => {
    const ids = await seedEvents();

    const found = await queryInTransaction({ chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E2F' });
    expect(found).toHaveLength(1);
    expect(found[0].entityId).toBe(ids.a);
    expect(found[0].details.chainRootAttemptId).toBe('ATT-01JA4M2Q7X9K3T5V8B0C6D1E2F');

    const scoped = await queryInTransaction({ action: 'widget.breached', chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E30' });
    expect(scoped.map((e) => e.entityId)).toEqual([ids.b]);

    expect(await queryInTransaction({ chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E99' })).toEqual([]);
  });

  // @spec DATA-AUDIT-018
  it("includes the transaction's own uncommitted appends", async () => {
    await seedEvents();
    let seen;
    let newId;
    await transact(async (tx) => {
      newId = await insertWidget(tx, { code: 'AQ03' });
      await tx.appendAudit(widgetEvent(newId, { action: 'widget.breached', details: { chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E31' } }));
      seen = {
        byEntity: toArray(await queryAudit(tx, { entityId: newId })),
        byChain: toArray(await queryAudit(tx, { chainRootAttemptId: 'ATT-01JA4M2Q7X9K3T5V8B0C6D1E31' })),
        all: toArray(await queryAudit(tx, {})),
      };
    });

    expect(seen.byEntity.map((e) => e.action)).toEqual(['widget.breached']);
    expect(seen.byChain.map((e) => e.entityId)).toEqual([newId]);
    expect(seen.all).toHaveLength(7);
  });

  // @spec DATA-AUDIT-018
  it('does not show appends of a discarded transaction to a later query', async () => {
    let discardedId;
    let insideCount = null;
    const outcome = await settle(
      transact(async (tx) => {
        discardedId = await insertWidget(tx, { code: 'AQ04' });
        await tx.appendAudit(widgetEvent(discardedId));
        insideCount = toArray(await queryAudit(tx, { entityId: discardedId })).length;
        throw new Error('The test discards this transaction.');
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(insideCount).toBe(1);
    expect(await queryInTransaction({ entityId: discardedId })).toEqual([]);
  });
});

describe('no update or delete path', () => {
  const MUTATING_NAME_RE = /(update|delete|remove|edit|replace|clear|purge|prune|truncate|reset|overwrite)/i;

  // @spec DATA-AUDIT-016
  it('exports only append and query operations from the audit store module', () => {
    const exported = Object.keys(auditStoreModule);
    expect(exported).toEqual(expect.arrayContaining(['appendAuditEvent', 'queryAudit', 'AUDIT_EXEMPT_ACTIONS']));
    const mutating = exported.filter((name) => typeof auditStoreModule[name] === 'function' && MUTATING_NAME_RE.test(name));
    expect(mutating).toEqual([]);
  });

  // @spec DATA-AUDIT-016
  it('offers appendAudit on a transaction and no audit update, audit delete or record delete', async () => {
    let names;
    await transact(async (tx) => {
      names = functionNames(tx);
    });

    expect(names).toContain('appendAudit');
    const auditFunctions = names.filter((name) => /audit/i.test(name));
    for (const name of auditFunctions) expect(['appendAudit', 'queryAudit']).toContain(name);
    for (const name of ['delete', 'remove', 'deleteAudit', 'removeAudit', 'updateAudit']) expect(names).not.toContain(name);
  });

  // @spec DATA-AUDIT-016
  it('offers no audit write path on the repository outside a transaction', () => {
    const names = functionNames(ctx.repo);
    const auditWriters = names.filter((name) => /audit/i.test(name) && !/^(query|list|get|find)/i.test(name));
    expect(auditWriters).toEqual([]);
    for (const name of ['delete', 'remove']) expect(names).not.toContain(name);
  });

  // @spec DATA-AUDIT-016
  it('rejects a transaction that updates a stored audit event and leaves the event unchanged', async () => {
    await transact(async (tx) => {
      const id = await insertWidget(tx, { code: 'AU16' });
      await tx.appendAudit(widgetEvent(id));
    });
    const [before] = await committedAuditEvents();
    const revBefore = ctx.repo.storeRev();

    const outcome = await settle(
      transact(async (tx) => {
        const current = await tx.get('auditEvents', before.id);
        await tx.update('auditEvents', before.id, { ...structuredClone(current), details: { edited: true } }, {});
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(ctx.repo.storeRev()).toBe(revBefore);
    const after = await committedAuditEvents();
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(before);
  });
});

describe('reads', () => {
  // @spec DATA-AUDIT-021
  it('appends no audit event when records are read', async () => {
    let widgetId;
    await transact(async (tx) => {
      widgetId = await insertWidget(tx, { code: 'AU21' });
      await tx.appendAudit(widgetEvent(widgetId));
    });
    const revBefore = ctx.repo.storeRev();
    const countBefore = (await committedAuditEvents()).length;

    await ctx.repo.get('widgets', widgetId);
    await ctx.repo.list('widgets', { ids: [widgetId] });
    await ctx.repo.list('widgets', {});
    await transact(async (tx) => {
      await tx.get('widgets', widgetId);
      await tx.list('widgets', {});
    });

    expect(ctx.repo.storeRev()).toBe(revBefore);
    expect(await committedAuditEvents()).toHaveLength(countBefore);
  });
});

describe('audit-exempt registry', () => {
  // @spec DATA-AUDIT-024
  it('holds only markRead and markAllRead', () => {
    expect(exemptNames(AUDIT_EXEMPT_ACTIONS)).toEqual(['markAllRead', 'markRead']);
    for (const entry of exemptEntries(AUDIT_EXEMPT_ACTIONS)) {
      if (typeof entry === 'object' && entry !== null && 'collection' in entry) expect(entry.collection).toBe('notifications');
    }
  });

  // @spec DATA-AUDIT-024
  it('is unchanged after components register, including one that asks to exempt its own action', async () => {
    const fixture = createFixtureComponent();
    const wantsExemption = {
      ...fixture,
      register(platform) {
        const schemas = registerCapturingSchemas(fixture, platform);
        try {
          platform.action({
            collection: 'widgets',
            name: 'quietTouch',
            kind: 'record',
            schema: schemas['widgets.restore'],
            auditExempt: true,
            handler: async () => ({ primary: null }),
          });
        } catch {
          // A registry that refuses the unknown option is also correct.
        }
      },
    };
    const iam = createStubIam();
    const notify = createStubNotify();
    await settle(
      buildRepoOnly({ registryComponents: [dataComponent, iam.component, notify.component, wantsExemption], document: buildDocument() }),
    );

    expect(exemptNames(AUDIT_EXEMPT_ACTIONS)).toEqual(['markAllRead', 'markRead']);
  });

  // @spec DATA-AUDIT-024
  it('cannot be extended by code that imports it', () => {
    const attempts = [
      () => AUDIT_EXEMPT_ACTIONS.push?.('quietTouch'),
      () => AUDIT_EXEMPT_ACTIONS.add?.('quietTouch'),
      () => AUDIT_EXEMPT_ACTIONS.set?.('quietTouch', { collection: 'widgets' }),
      () => {
        AUDIT_EXEMPT_ACTIONS.quietTouch = true;
      },
    ];
    for (const attempt of attempts) {
      try {
        attempt();
      } catch {
        // Refusing the change by throwing is correct.
      }
    }

    expect(exemptNames(AUDIT_EXEMPT_ACTIONS)).toEqual(['markAllRead', 'markRead']);
  });
});

describe('events written by the job runner', () => {
  // @spec DATA-AUDIT-006, DATA-AUDIT-007, DATA-AUDIT-008
  it('records the job actor, source "job" and jobName on events a job run writes', async () => {
    const server = await startTestServer();
    server.fixture.job.setMode('change');

    await server.runner.run('fixture.tick', { kind: 'manual' });

    const doc = await readStoreFile(server.dataPath);
    const events = doc.auditEvents.filter((e) => e.action === 'gadget.created');
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.actorUserId).toBeNull();
    expect(event.actorRole).toBeNull();
    expect(event.actorNameSnapshot).toBe('System');
    expect(event.source).toBe('job');
    expect(event.jobName).toBe('fixture.tick');
    expect(event.requestId ?? null).toBeNull();
    expect(event.id).toMatch(AUD_ID_RE);
  });
});
