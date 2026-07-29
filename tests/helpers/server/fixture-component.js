// The fixture component and the stub siblings that platform tests in
// sub-slice 2a assemble with the `data` component (Module Map, Test seams).
// None of this is in the production component list.
//
// The contracts it follows are the data-platform design's Module Map
// (Component registration, Module contracts):
//   - action and bulk handlers are called as handler(tx, ctx) with
//     ctx = { input, record, targetId, item, actor } and return
//     { primary: ref | null, data? }; a per-item bulk handler receives one
//     item in ctx.item;
//   - query handlers are called as handler(view, { input, actor }), where
//     view offers get, list and now;
//   - job bodies receive ctx = { now, repo, transact, domain, notify, warn, log, runId, trigger };
//   - errors are thrown as AppError instances (see fixtureError) and several
//     failures are combined with pickWinningError(failures);
//   - collections opt in to the platform's standard reads with reads: true;
//   - stub siblings provide one function per name with
//     platform.provide('<key>.<function>', fn): the IAM functions the data
//     component uses (sessionMiddleware, canSee, canPerform, project,
//     scopeFilter, userById, buildActor), IAM's `directory` (read by SLA's
//     scan, IAM-IFACE-010) and notif.notify.
//
//   - the platform refuses every action on a soft-deleted widget except its
//     registered restoreAction (`restore`) before the handler runs, so the
//     handlers below do not check deletion themselves; newly set references
//     are checked with the platform's tx.referenceFailure, and status
//     failures are built with the platform's invalidTransition.
//
// Test data only: no record holds PHI.
// @spec DATA-SEAM-007

import { z } from 'zod';

import { AppError, invalidTransition as platformInvalidTransition, pickWinningError } from '../../../server/http/errors.js';
import { TEST_PROGRAM_CODE, TEST_USERS } from './record-builders.js';

export const FIXTURE_KEY = 'fixture';
export const FIXTURE_OWNER = 'FIXTURE';

/** ID prefixes the fixture registers: records and embedded elements. */
export const FIXTURE_PREFIXES = Object.freeze({
  WID: 'Fixture widget',
  WNT: 'Fixture widget note',
  WST: 'Fixture widget stage',
  GAD: 'Fixture gadget',
});

/** A Care Navigator ID shape for the gadget's careNavigatorId field (no careNavigators collection in 2a). */
export const CARE_NAVIGATOR_ID_RE = /^CN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Widget status keys and the transition table of the `transition` action. */
export const WIDGET_STATUSES = Object.freeze(['draft', 'active', 'archived']);
export const WIDGET_TRANSITIONS = Object.freeze({ draft: ['active'], active: ['archived'], archived: [] });

/** Owners whose ranking DATA-CHECK-016 fixes, in that order. */
export const RANKED_OWNERS = Object.freeze(['IAM', 'MDATA', 'SLA', 'EVAL', 'RECUR', 'NOTIF', 'RPT']);

/**
 * One 409 and one 422 code per fake owner, in registration order.
 * @param {string[]} owners
 */
export function fixtureErrorCodes(owners = RANKED_OWNERS) {
  return owners.map((owner) => ({
    owner,
    codes: [
      { code: `FIXTURE_${owner}_CONFLICT`, status: 409 },
      { code: `FIXTURE_${owner}_INVALID`, status: 422 },
    ],
  }));
}

/** The job's run behaviors. A function may be passed instead: async (ctx) => {}. */
export const JOB_MODES = Object.freeze([
  'ok',
  'change',
  'throw',
  'warn',
  'slow',
  'notify',
  'readAll',
  'touchWidget',
  'writeEvaluation',
  'updateEvaluation',
]);

/** Handler defects the `update` action can simulate, for commit-invariant tests. */
export const UPDATE_DEFECTS = Object.freeze([
  'editNote',
  'removeNote',
  'editCompletedStage',
  'danglingRef',
  'badId',
  'duplicateCode',
  'editAudit',
  'schema',
  'throw',
]);

// ---------------------------------------------------------------------------
// Shared small helpers

/**
 * Builds the error a handler throws. The only place the AppError constructor
 * shape is assumed.
 */
export function fixtureError(code, message, { status, fields = {}, details = {} } = {}) {
  return new AppError({ code, status, message, fields, details });
}

function isoOf(now) {
  if (typeof now === 'number') return new Date(now).toISOString();
  if (now instanceof Date) return now.toISOString();
  return String(now);
}

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function clone(record) {
  return structuredClone(record);
}

function actorUserId(tx, ctx) {
  if (ctx?.actor?.system) return null;
  return ctx?.actor?.userId ?? (tx.actor?.system ? null : tx.actor?.userId ?? null);
}

function widgetRef(id) {
  return { collection: 'widgets', id };
}

function invalidTransition(record, allowedFrom) {
  return platformInvalidTransition(record, allowedFrom, {
    message: record.deleted ? 'This widget is deleted. Restore it first.' : 'This widget cannot make that change in its current status.',
  });
}

function throwIfAny(failures) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw pickWinningError(failures);
}

// ---------------------------------------------------------------------------
// Schemas (strict: unknown keys are failing paths)

const isoInstant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const widgetCode = z.string().regex(/^[A-Z0-9]{2,16}$/);
const nullableUserId = z.string().nullable();

const envelopeShape = {
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: isoInstant,
  createdByUserId: nullableUserId,
  updatedAtIso: isoInstant,
  updatedByUserId: nullableUserId,
};

const deletedShape = z.strictObject({ atIso: isoInstant, byUserId: nullableUserId, reason: z.string() }).nullable();

export const widgetSchema = z.strictObject({
  ...envelopeShape,
  deleted: deletedShape,
  code: widgetCode,
  name: z.string().min(1).max(100),
  status: z.enum(WIDGET_STATUSES),
  programCode: z.string().nullable(),
  parentWidgetId: z.string().nullable(),
  tags: z.array(z.string()),
  notes: z.array(z.strictObject({ id: z.string(), text: z.string(), atIso: isoInstant, byUserId: nullableUserId })),
  stages: z.array(
    z.strictObject({ id: z.string(), name: z.string(), startedAtIso: isoInstant, completedAtIso: isoInstant.nullable() }),
  ),
});

const wallTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const ianaTimezone = z.string().regex(/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const careNavigatorId = z.string().regex(CARE_NAVIGATOR_ID_RE);

// A gadget may carry a wall-clock time with its IANA timezone, a calendar
// date and a Care Navigator reference, so the naming walk has a Local, a
// Date and a careNavigatorId field to check (DATA-NAME-003, 004, 008).
export const gadgetSchema = z.strictObject({
  ...envelopeShape,
  name: z.string().min(1).max(100),
  widgetId: z.string().nullable(),
  scheduledLocal: wallTime.optional(),
  timezone: ianaTimezone.optional(),
  dueDate: calendarDate.optional(),
  careNavigatorId: careNavigatorId.optional(),
});

export const evaluationStubSchema = z.looseObject({
  ...envelopeShape,
  status: z.string(),
  programCode: z.string(),
});

function failInput(codes) {
  return z.array(z.enum(codes)).max(20).optional();
}

function buildInputSchemas(failableCodes) {
  const fail = failInput(failableCodes);
  const baseVersion = z.number().int();
  const items = z.array(z.strictObject({ id: z.string(), baseVersion })).min(1).max(50);
  return {
    create: z.strictObject({
      code: widgetCode,
      name: z.string().min(1).max(100),
      programCode: z.string().optional(),
      parentWidgetId: z.string().nullable().optional(),
      tags: z.array(z.string().min(1).max(40)).max(20).optional(),
      fail,
    }),
    update: z.strictObject({
      baseVersion,
      name: z.string().min(1).max(100).optional(),
      parentWidgetId: z.string().nullable().optional(),
      tags: z.array(z.string().min(1).max(40)).max(20).optional(),
      notify: z.number().int().min(0).max(10).optional(),
      defect: z.enum(UPDATE_DEFECTS).optional(),
      fail,
    }),
    addNote: z.strictObject({ baseVersion, text: z.string().min(1).max(2000) }),
    softDelete: z.strictObject({ baseVersion, reason: z.string().min(1).max(500) }),
    restore: z.strictObject({ baseVersion }),
    transition: z.strictObject({ baseVersion, to: z.enum(WIDGET_STATUSES), fail }),
    bulk: z.strictObject({ items, tag: z.string().min(1).max(40) }),
    setSecret: z.strictObject({ secret: z.string().min(8).max(200) }),
    preview: z.strictObject({ code: widgetCode, name: z.string().min(1).max(100) }),
    gadgetCreate: z
      .strictObject({
        name: z.string().min(1).max(100),
        widgetId: z.string().nullable().optional(),
        scheduledLocal: wallTime.optional(),
        timezone: ianaTimezone.optional(),
        dueDate: calendarDate.optional(),
        careNavigatorId: careNavigatorId.optional(),
      })
      .refine((body) => (body.scheduledLocal === undefined) === (body.timezone === undefined), {
        message: 'Send scheduledLocal together with its timezone.',
        path: ['timezone'],
      }),
    evaluationCreate: z.strictObject({ programCode: z.string(), failAfterAllocate: z.boolean().optional() }),
  };
}

// ---------------------------------------------------------------------------
// Fake participant (a store kept outside the store document)

/**
 * A fake file participant for DATA-WRITE-023 to 027 and DATA-IDEM-020.
 * Each fail flag is a boolean or a count of calls that fail.
 * @param {{ failValidate?: boolean|number, failWrite?: boolean|number, failRollback?: boolean|number, invariant?: string }} [flags]
 * @returns {{ participant: object, participantFor: (value: string) => object, log: object[], state: { value: string|null }, configure: (flags: object) => void }}
 */
export function createFakeParticipant({ failValidate = false, failWrite = false, failRollback = false, invariant = 'fixture_secret_without_commit' } = {}) {
  const log = [];
  const state = { value: null };
  const flags = { failValidate, failWrite, failRollback };

  function shouldFail(name) {
    const flag = flags[name];
    if (flag === true) return true;
    if (typeof flag === 'number' && flag > 0) {
      flags[name] = flag - 1;
      return true;
    }
    return false;
  }

  function participantFor(value) {
    let previous = null;
    let wrote = false;
    return {
      invariant,
      async validate() {
        log.push({ op: 'validate' });
        if (shouldFail('failValidate')) throw new Error('The fixture participant rejected the change.');
      },
      async write() {
        log.push({ op: 'write' });
        if (shouldFail('failWrite')) throw new Error('The fixture participant could not write its file.');
        previous = state.value;
        state.value = value;
        wrote = true;
      },
      async rollback() {
        log.push({ op: 'rollback', wrote });
        if (shouldFail('failRollback')) throw new Error('The fixture participant could not roll back.');
        if (wrote) state.value = previous;
      },
    };
  }

  return {
    participant: participantFor('fixture-secret-value'),
    participantFor,
    log,
    state,
    configure(next) {
      Object.assign(flags, next);
    },
  };
}

// ---------------------------------------------------------------------------
// Job control

function createJobControl(initialMode) {
  let releaser = null;
  const control = {
    mode: initialMode,
    queue: [],
    runs: [],
    reads: [],
    slowMs: 500,
    setMode(mode) {
      control.mode = mode;
    },
    /** Queues one-shot modes used before `mode`. */
    once(...modes) {
      control.queue.push(...modes);
    },
    /** Ends a run that is waiting in `slow` mode. */
    release() {
      const r = releaser;
      releaser = null;
      r?.();
    },
    /** Resolves once at least `count` runs have started. */
    async waitForRuns(count = 1, timeoutMs = 2000) {
      const until = Date.now() + timeoutMs;
      while (control.runs.length < count) {
        if (Date.now() > until) throw new Error(`fixture.tick started ${control.runs.length} of ${count} runs in ${timeoutMs} ms.`);
        await new Promise((r) => setTimeout(r, 5));
      }
      return control.runs[count - 1];
    },
    reset() {
      control.mode = initialMode;
      control.queue.length = 0;
      control.runs.length = 0;
      control.reads.length = 0;
      control.release();
    },
    waitSlow() {
      return new Promise((resolve) => {
        releaser = resolve;
        if (control.slowMs != null) setTimeout(resolve, control.slowMs);
      });
    },
  };
  return control;
}

async function insertTickGadget(tx, ctx) {
  const id = await tx.allocateId('GAD');
  await tx.insert('gadgets', { id, name: 'Tick', widgetId: null });
  await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: { runId: ctx.runId ?? null } });
  return id;
}

async function runJob(control, ctx) {
  const mode = control.queue.length > 0 ? control.queue.shift() : control.mode;
  const entry = { runId: ctx.runId, trigger: ctx.trigger, now: ctx.now, mode: typeof mode === 'function' ? 'custom' : mode, finished: false };
  control.runs.push(entry);
  try {
    if (typeof mode === 'function') return await mode(ctx);
    switch (mode) {
      case 'ok':
        return undefined;
      case 'change':
        await ctx.transact(async (tx) => {
          await insertTickGadget(tx, ctx);
        });
        return undefined;
      case 'notify':
        await ctx.transact(async (tx) => {
          const id = await insertTickGadget(tx, ctx);
          // A job's request carries a null actorUserId (DATA-REPO-017).
          ctx.notify([{ kind: 'recheck', entity: { entityType: 'gadget', entityId: id }, actorUserId: null }]);
        });
        return undefined;
      case 'throw':
        throw new Error('The fixture job failed on purpose.');
      case 'warn':
        ctx.warn('FIXTURE_JOB_WARNING', 'The fixture job raised a warning.');
        return undefined;
      case 'slow':
        await control.waitSlow();
        return undefined;
      case 'readAll':
        await ctx.transact(async (tx) => {
          const widgets = toArray(await tx.list('widgets', { includeDeleted: true }));
          control.reads.push(widgets.map((w) => w.id));
        });
        return undefined;
      case 'touchWidget':
        await ctx.transact(async (tx) => {
          const widgets = toArray(await tx.list('widgets', {})).filter((w) => !w.deleted);
          if (widgets.length === 0) return;
          const next = clone(widgets[0]);
          next.tags = [...next.tags.filter((t) => !t.startsWith('tick-')), `tick-${control.runs.length}`];
          await tx.update('widgets', next.id, next, {});
          await tx.appendAudit({ action: 'widget.updated', entityType: 'widget', entityId: next.id, programCode: next.programCode, details: {} });
        });
        return undefined;
      case 'writeEvaluation':
        await ctx.transact(async (tx) => {
          const id = await tx.allocateId('evaluation');
          await tx.insert('evaluations', { id, status: 'draft', programCode: TEST_PROGRAM_CODE });
        });
        return undefined;
      case 'updateEvaluation':
        await ctx.transact(async (tx) => {
          const evaluations = toArray(await tx.list('evaluations', {}));
          if (evaluations.length === 0) throw new Error('updateEvaluation needs an evaluation in the store.');
          const next = { ...clone(evaluations[0]), status: 'touched_by_job' };
          await tx.update('evaluations', next.id, next, {});
        });
        return undefined;
      default:
        throw new Error(`Unknown fixture job mode: ${String(mode)}`);
    }
  } finally {
    entry.finished = true;
  }
}

// ---------------------------------------------------------------------------
// The fixture component

/**
 * @param {{
 *   evaluationsStub?: boolean,
 *   errorOwners?: string[],
 *   validationSeverity?: 'blocking' | 'warning',
 *   jobMode?: string | Function,
 *   jobEveryMs?: number,
 *   participant?: ReturnType<typeof createFakeParticipant>,
 * }} [opts]
 */
export function createFixtureComponent(opts = {}) {
  const {
    evaluationsStub = false,
    errorOwners = RANKED_OWNERS,
    validationSeverity = 'warning',
    jobMode = 'ok',
    jobEveryMs = 60000,
    preAction = null,
  } = opts;
  const fake = opts.participant ?? createFakeParticipant();
  const job = createJobControl(jobMode);
  // The pre-action activation job (SLA's sla.activations in production) and
  // an attempt-changing action, registered when opts.preAction is given:
  // { mode: 'log' | 'write' | 'throw' }.
  const preActionControl = { mode: preAction?.mode ?? 'log', runs: [] };
  const health = {
    section: { ok: true, note: 'fixture section' },
    condition: { degraded: false, message: null, details: {} },
  };
  const errorCodes = fixtureErrorCodes(errorOwners);
  const statusOf = new Map(errorCodes.flatMap((g) => g.codes.map((c) => [c.code, c.status])));
  statusOf.set('VALIDATION_FAILED', 422);
  const schemas = buildInputSchemas([...statusOf.keys()]);

  function forcedFailures(fail = []) {
    return fail.map((code, index) =>
      fixtureError(code, `The fixture raised ${code} on purpose.`, {
        status: statusOf.get(code),
        fields: { [`fail.${index}`]: 'This failure was requested by the test.' },
        details: { forced: code },
      }),
    );
  }

  async function loadWidget(tx, ctx) {
    const id = ctx.targetId ?? ctx.record?.id;
    const record = ctx.record ?? (await tx.get('widgets', id));
    if (!record) throw fixtureError('NOT_FOUND', 'This widget was not found.', { status: 404 });
    return record;
  }

  /** A newly set parent must be a widget that exists, is not deleted and is not the widget itself. */
  function parentFailure(tx, parentWidgetId, selfId) {
    return tx.referenceFailure('widgets', parentWidgetId, {
      field: 'parentWidgetId',
      eligible: (parent) => !parent.deleted && parent.id !== selfId,
      message: 'Choose a parent widget that exists.',
    });
  }

  async function codeTaken(tx, code, selfId) {
    const widgets = toArray(await tx.list('widgets', { includeDeleted: true }));
    return widgets.some((w) => w.code === code && w.id !== selfId);
  }

  async function applyDefect(tx, record, next, defect) {
    switch (defect) {
      case 'editNote':
        if (next.notes.length === 0) throw new Error('The editNote defect needs a widget with a note.');
        next.notes[0] = { ...next.notes[0], text: `${next.notes[0].text} (edited)` };
        return;
      case 'removeNote':
        if (next.notes.length === 0) throw new Error('The removeNote defect needs a widget with a note.');
        next.notes = next.notes.slice(1);
        return;
      case 'editCompletedStage': {
        const index = next.stages.findIndex((s) => s.completedAtIso != null);
        if (index < 0) throw new Error('The editCompletedStage defect needs a completed stage.');
        next.stages[index] = { ...next.stages[index], name: `${next.stages[index].name} (edited)` };
        return;
      }
      case 'danglingRef':
        next.parentWidgetId = await tx.allocateId('WID');
        return;
      case 'badId':
        await tx.insert('gadgets', { id: 'GAD-not-a-ulid', name: 'Bad ID', widgetId: null });
        return;
      case 'duplicateCode': {
        const widgets = toArray(await tx.list('widgets', { includeDeleted: true }));
        const other = widgets.find((w) => w.id !== record.id);
        if (!other) throw new Error('The duplicateCode defect needs a second widget.');
        next.code = other.code;
        return;
      }
      case 'editAudit': {
        const events = toArray(await tx.list('auditEvents', {}));
        if (events.length === 0) throw new Error('The editAudit defect needs an audit event.');
        await tx.update('auditEvents', events[0].id, { ...clone(events[0]), details: { edited: true } }, {});
        return;
      }
      case 'schema':
        next.name = 42;
        return;
      case 'throw':
        throw new Error('Simulated fixture handler defect.');
      default:
        throw new Error(`Unknown defect: ${defect}`);
    }
  }

  // --- handlers -----------------------------------------------------------

  async function createWidget(tx, ctx) {
    const { input } = ctx;
    const failures = [];
    const parent = await parentFailure(tx, input.parentWidgetId, null);
    if (parent) failures.push(parent);
    failures.push(...forcedFailures(input.fail));
    if (await codeTaken(tx, input.code, null)) {
      failures.push(
        fixtureError('DUPLICATE_KEY', 'This widget code is already in use.', {
          status: 409,
          fields: { code: 'This widget code is already in use.' },
          details: { collection: 'widgets', key: 'code' },
        }),
      );
    }
    throwIfAny(failures);
    const nowIso = isoOf(tx.now);
    const id = await tx.allocateId('WID');
    const stageId = await tx.allocateId('WST');
    await tx.insert('widgets', {
      id,
      deleted: null,
      code: input.code,
      name: input.name,
      status: 'draft',
      programCode: input.programCode ?? TEST_PROGRAM_CODE,
      parentWidgetId: input.parentWidgetId ?? null,
      tags: input.tags ?? [],
      notes: [],
      stages: [{ id: stageId, name: 'draft', startedAtIso: nowIso, completedAtIso: null }],
    });
    await tx.appendAudit({
      action: 'widget.created',
      entityType: 'widget',
      entityId: id,
      programCode: input.programCode ?? TEST_PROGRAM_CODE,
      details: {},
    });
    return { primary: widgetRef(id) };
  }

  async function updateWidget(tx, ctx) {
    const { input } = ctx;
    const record = await loadWidget(tx, ctx);
    const failures = [...forcedFailures(input.fail)];
    if ('parentWidgetId' in input && input.parentWidgetId !== record.parentWidgetId) {
      const parent = await parentFailure(tx, input.parentWidgetId, record.id);
      if (parent) failures.push(parent);
    }
    throwIfAny(failures);

    const next = clone(record);
    const changes = [];
    if (input.name !== undefined && input.name !== record.name) {
      changes.push({ field: 'name', from: record.name, to: input.name });
      next.name = input.name;
    }
    if (input.tags !== undefined && JSON.stringify(input.tags) !== JSON.stringify(record.tags)) {
      changes.push({ field: 'tags', from: record.tags, to: input.tags });
      next.tags = [...input.tags];
    }
    if ('parentWidgetId' in input && input.parentWidgetId !== record.parentWidgetId) {
      changes.push({ field: 'parentWidgetId', from: record.parentWidgetId, to: input.parentWidgetId ?? null });
      next.parentWidgetId = input.parentWidgetId ?? null;
    }
    if (input.notify) {
      // Queued in two calls so a test can check notify receives all of them once.
      const requests = Array.from({ length: input.notify }, (_, i) => ({
        kind: 'notify',
        type: 'fixture_widget_updated',
        entity: { entityType: 'widget', entityId: record.id },
        programCode: record.programCode,
        occurrenceRef: `${record.id}:${i}`,
        actorUserId: actorUserId(tx, ctx),
        causedByUserId: null,
        context: {},
      }));
      const half = Math.ceil(requests.length / 2);
      tx.requestNotifications(requests.slice(0, half));
      if (requests.length > half) tx.requestNotifications(requests.slice(half));
    }
    if (input.defect) {
      await applyDefect(tx, record, next, input.defect);
      changes.push({ field: 'defect', from: null, to: input.defect });
    }
    if (changes.length === 0) return { primary: widgetRef(record.id) };
    await tx.update('widgets', record.id, next, { baseVersion: input.baseVersion });
    await tx.appendAudit({
      action: 'widget.updated',
      entityType: 'widget',
      entityId: record.id,
      programCode: record.programCode,
      changes: changes.filter((c) => c.field !== 'defect'),
      details: {},
    });
    return { primary: widgetRef(record.id) };
  }

  async function addNote(tx, ctx) {
    const { input } = ctx;
    const record = await loadWidget(tx, ctx);
    const next = clone(record);
    next.notes.push({ id: await tx.allocateId('WNT'), text: input.text, atIso: isoOf(tx.now), byUserId: actorUserId(tx, ctx) });
    await tx.update('widgets', record.id, next, { baseVersion: input.baseVersion });
    await tx.appendAudit({ action: 'widget.note_added', entityType: 'widget', entityId: record.id, programCode: record.programCode, details: {} });
    return { primary: widgetRef(record.id) };
  }

  async function softDelete(tx, ctx) {
    const { input } = ctx;
    const record = await loadWidget(tx, ctx);
    const next = clone(record);
    next.deleted = { atIso: isoOf(tx.now), byUserId: actorUserId(tx, ctx), reason: input.reason };
    await tx.update('widgets', record.id, next, { baseVersion: input.baseVersion });
    await tx.appendAudit({
      action: 'widget.deleted',
      entityType: 'widget',
      entityId: record.id,
      programCode: record.programCode,
      reason: input.reason,
      details: {},
    });
    return { primary: widgetRef(record.id) };
  }

  async function restore(tx, ctx) {
    const { input } = ctx;
    const record = await loadWidget(tx, ctx);
    if (!record.deleted) throw invalidTransition(record, []);
    const next = clone(record);
    next.deleted = null;
    await tx.update('widgets', record.id, next, { baseVersion: input.baseVersion });
    await tx.appendAudit({ action: 'widget.restored', entityType: 'widget', entityId: record.id, programCode: record.programCode, details: {} });
    return { primary: widgetRef(record.id) };
  }

  async function transition(tx, ctx) {
    const { input } = ctx;
    const record = await loadWidget(tx, ctx);
    const allowedFrom = Object.keys(WIDGET_TRANSITIONS).filter((s) => WIDGET_TRANSITIONS[s].includes(input.to));
    if (!allowedFrom.includes(record.status)) throw invalidTransition(record, allowedFrom);
    throwIfAny(forcedFailures(input.fail));
    const nowIso = isoOf(tx.now);
    const next = clone(record);
    next.stages = next.stages.map((s) => (s.completedAtIso == null ? { ...s, completedAtIso: nowIso } : s));
    next.stages.push({ id: await tx.allocateId('WST'), name: input.to, startedAtIso: nowIso, completedAtIso: null });
    next.status = input.to;
    await tx.update('widgets', record.id, next, { baseVersion: input.baseVersion });
    await tx.appendAudit({
      action: input.to === 'active' ? 'widget.activated' : 'widget.archived',
      entityType: 'widget',
      entityId: record.id,
      programCode: record.programCode,
      details: { from: record.status, to: input.to },
    });
    return { primary: widgetRef(record.id) };
  }

  async function tagOne(tx, item, tag) {
    const record = await tx.get('widgets', item.id);
    if (!record) throw fixtureError('NOT_FOUND', 'This widget was not found.', { status: 404 });
    if (record.status === 'archived') throw invalidTransition(record, ['draft', 'active']);
    if (record.tags.includes(tag)) return null;
    const next = clone(record);
    next.tags = [...record.tags, tag];
    await tx.update('widgets', record.id, next, { baseVersion: item.baseVersion });
    await tx.appendAudit({ action: 'widget.tagged', entityType: 'widget', entityId: record.id, programCode: record.programCode, details: { tag } });
    return widgetRef(record.id);
  }

  async function bulkTagAll(tx, ctx) {
    for (const item of ctx.input.items) await tagOne(tx, item, ctx.input.tag);
    return { primary: null };
  }

  async function bulkTagEach(tx, ctx) {
    if (ctx.item) {
      await tagOne(tx, ctx.item, ctx.input.tag);
      return { primary: widgetRef(ctx.item.id) };
    }
    for (const item of ctx.input.items) await tagOne(tx, item, ctx.input.tag);
    return { primary: null };
  }

  async function setSecret(tx, ctx) {
    tx.addParticipant(fake.participantFor(ctx.input.secret));
    await tx.appendAudit({ action: 'fixture_secret.changed', entityType: 'fixture_secret', entityId: null, programCode: null, details: {} });
    // No secret in the response data: the idempotency record stores it.
    return { primary: null, data: { changed: true } };
  }

  async function preview(view, { input }) {
    const widgets = toArray(await view.list('widgets', { includeDeleted: true }));
    return { code: input.code, name: input.name.trim(), codeTaken: widgets.some((w) => w.code === input.code) };
  }

  async function createGadget(tx, ctx) {
    const id = await tx.allocateId('GAD');
    const optional = {};
    for (const key of ['scheduledLocal', 'timezone', 'dueDate', 'careNavigatorId']) if (ctx.input[key] !== undefined) optional[key] = ctx.input[key];
    await tx.insert('gadgets', { id, name: ctx.input.name, widgetId: ctx.input.widgetId ?? null, ...optional });
    await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
    return { primary: { collection: 'gadgets', id } };
  }

  async function createEvaluationStub(tx, ctx) {
    const id = await tx.allocateId('evaluation');
    if (ctx.input.failAfterAllocate) {
      throw fixtureError('VALIDATION_FAILED', 'The fixture failed after allocating an evaluation number.', {
        status: 422,
        fields: { failAfterAllocate: 'This failure was requested by the test.' },
      });
    }
    await tx.insert('evaluations', { id, status: 'draft', programCode: ctx.input.programCode });
    await tx.appendAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: id, programCode: ctx.input.programCode, details: {} });
    return { primary: { collection: 'evaluations', id } };
  }

  function siblingCheck(document, context) {
    const evaluate = (content) => {
      if (content == null) return [{ message: 'fixture.json is missing.', details: { file: 'fixture.json' } }];
      if (content.ok !== true) return [{ message: 'fixture.json reports a problem.', details: { file: 'fixture.json' } }];
      return [];
    };
    let result;
    try {
      result = context.readSiblingFile('fixture.json');
    } catch {
      return [{ message: 'fixture.json could not be read.', details: { file: 'fixture.json' } }];
    }
    if (result && typeof result.then === 'function') {
      return result.then(evaluate, () => [{ message: 'fixture.json could not be read.', details: { file: 'fixture.json' } }]);
    }
    return evaluate(result);
  }

  async function runPreAction(ctx) {
    const entry = { trigger: ctx.trigger, runId: ctx.runId, tx: null };
    preActionControl.runs.push(entry);
    ctx.log('Applied the due activations.');
    if (preActionControl.mode === 'write') {
      await ctx.transact(async (tx) => {
        entry.tx = { source: tx.source, requestId: tx.requestId, jobName: tx.jobName, actor: { ...tx.actor } };
        const id = await tx.allocateId('GAD');
        await tx.insert('gadgets', { id, name: 'Activation', widgetId: null });
        await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
        entry.gadgetId = id;
      });
    }
    if (preActionControl.mode === 'throw') throw new Error('The fixture activation failed on purpose.');
  }

  async function advance(tx, ctx) {
    const record = await loadWidget(tx, ctx);
    const next = clone(record);
    next.tags = [...record.tags.filter((t) => t !== 'advanced'), 'advanced'];
    await tx.update('widgets', record.id, next, { baseVersion: ctx.input.baseVersion });
    await tx.appendAudit({ action: 'widget.advanced', entityType: 'widget', entityId: record.id, programCode: record.programCode, details: {} });
    return { primary: widgetRef(record.id) };
  }

  function register(platform) {
    for (const [prefix, record] of Object.entries(FIXTURE_PREFIXES)) platform.prefix(prefix, { owner: FIXTURE_OWNER, record });

    platform.collection('widgets', {
      owner: FIXTURE_OWNER,
      schema: widgetSchema,
      idKind: 'WID',
      softDelete: true,
      appendOnly: false,
      appendOnlyArrays: ['notes'],
      immutableElements: { stages: (element) => element.completedAtIso != null },
      naturalKeys: ['code'],
      references: { parentWidgetId: 'widgets' },
      restoreAction: 'restore',
      reads: true,
    });
    platform.collection('gadgets', {
      owner: FIXTURE_OWNER,
      schema: gadgetSchema,
      idKind: 'GAD',
      softDelete: false,
      appendOnly: false,
      appendOnlyArrays: [],
      immutableElements: {},
      naturalKeys: [],
      references: { widgetId: 'widgets' },
      reads: true,
    });

    for (const group of errorCodes) platform.errorCodes(group.owner, group.codes);

    platform.action({ collection: 'widgets', name: 'create', kind: 'create', schema: schemas.create, handler: createWidget });
    platform.action({ collection: 'widgets', name: 'update', kind: 'record', schema: schemas.update, handler: updateWidget });
    platform.action({ collection: 'widgets', name: 'addNote', kind: 'record', schema: schemas.addNote, handler: addNote });
    platform.action({ collection: 'widgets', name: 'softDelete', kind: 'record', schema: schemas.softDelete, handler: softDelete });
    platform.action({ collection: 'widgets', name: 'restore', kind: 'record', schema: schemas.restore, handler: restore });
    platform.action({ collection: 'widgets', name: 'transition', kind: 'record', schema: schemas.transition, handler: transition });
    platform.action({ collection: 'widgets', name: 'bulkTagAll', kind: 'collection', bulkMode: 'all_or_nothing', schema: schemas.bulk, handler: bulkTagAll });
    platform.action({ collection: 'widgets', name: 'bulkTagEach', kind: 'collection', bulkMode: 'per_item', schema: schemas.bulk, handler: bulkTagEach });
    platform.action({ collection: 'widgets', name: 'setSecret', kind: 'collection', schema: schemas.setSecret, handler: setSecret });
    platform.action({ collection: 'gadgets', name: 'create', kind: 'create', schema: schemas.gadgetCreate, handler: createGadget });
    platform.query({ collection: 'widgets', name: 'preview', schema: schemas.preview, handler: preview });

    platform.job({ name: 'fixture.tick', owner: FIXTURE_OWNER, everyMs: jobEveryMs, triggers: ['widgets'], run: (ctx) => runJob(job, ctx) });

    if (preAction) {
      platform.job({ name: 'sla.activations', owner: 'SLA', everyMs: null, triggers: [], run: runPreAction });
      platform.action({
        collection: 'widgets',
        name: 'advance',
        kind: 'record',
        attemptChanging: true,
        schema: z.strictObject({ baseVersion: z.number().int() }),
        handler: advance,
      });
    }

    platform.validation({ code: 'FIXTURE_SIBLING_FILE', owner: FIXTURE_OWNER, check: siblingCheck, startupSeverity: validationSeverity });

    platform.healthSection('fixture', () => ({ ...health.section }));
    platform.healthCondition('fixture.condition', () => ({ ...health.condition }));

    if (evaluationsStub) {
      // The stub registers EVAL's content version prefix, so a stub evaluation can carry versions[].
      platform.prefix('VER', { owner: 'EVAL', record: 'Evaluation content version' });
      platform.collection('evaluations', {
        owner: 'EVAL',
        schema: evaluationStubSchema,
        idKind: 'evaluation',
        softDelete: false,
        appendOnly: false,
        appendOnlyArrays: [],
        immutableElements: {},
        naturalKeys: [],
        references: {},
      });
      platform.action({ collection: 'evaluations', name: 'create', kind: 'create', schema: schemas.evaluationCreate, handler: createEvaluationStub });
    }
  }

  return {
    key: FIXTURE_KEY,
    register,
    owner: FIXTURE_OWNER,
    evaluationsStub,
    errorCodes,
    job,
    preAction: preActionControl,
    participant: fake,
    health: {
      setSection(section) {
        health.section = section;
      },
      setCondition(condition) {
        health.condition = condition;
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Stub IAM

/**
 * The stub capabilities of a user: its own list when given, otherwise
 * `fixture.all`, plus `system.health` for the administrator role, which the
 * capability matrix gives only to Administrators (IAM-ROLE-028) and DATA's
 * Administrator routes test (DATA-ROUTE-003).
 */
function stubCapabilities(user) {
  if (user.capabilities) return user.capabilities;
  return user.role === 'administrator' ? ['fixture.all', 'system.health'] : ['fixture.all'];
}

/** Builds an Actor in IAM's shape from a stub user. */
export function buildStubActor(user, { sessionId = null, provider = null } = {}) {
  return {
    userId: user.id,
    role: user.role,
    programCodes: new Set(user.programCodes ?? []),
    isAdministrator: user.role === 'administrator',
    capabilities: new Set(stubCapabilities(user)),
    sessionId,
    provider,
  };
}

function actorSummary(actor) {
  if (!actor) return null;
  if (actor.system) return { system: true, jobName: actor.jobName ?? null };
  return { userId: actor.userId ?? null, role: actor.role ?? null };
}

function pathnameOf(req) {
  return new URL(req.originalUrl ?? req.url, 'http://stub.invalid').pathname;
}

/**
 * A stub IAM sibling: session from a test header, expected-user check, and
 * recorded calls to every interface function. The platform mounts public
 * routes before the session middleware, so the stub has no public path list.
 * @param {{ users?: object[], canSee?: Function, canPerform?: Function, project?: Function, scopeFilter?: Function, sessionFromHeader?: string }} [options]
 */
export function createStubIam({
  users = TEST_USERS,
  canSee = () => true,
  canPerform = () => null,
  project = (collection, record) => record,
  scopeFilter = () => ({}),
  sessionFromHeader = 'X-Test-User',
} = {}) {
  const directory = new Map(users.map((u) => [u.id, { ...u }]));
  const calls = [];

  function userById(tx, id) {
    calls.push({ fn: 'userById', userId: id });
    const user = directory.get(id);
    return user ? { ...user } : null;
  }

  /** Every stub user, inactive ones included, in the shape of IAM's `directory(tx)` (IAM-IFACE-010). */
  function userDirectory() {
    calls.push({ fn: 'directory' });
    return [...directory.values()].map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...(programCodes ?? [])] }));
  }

  const api = {
    canSee(actor, collection, record) {
      const result = canSee(actor, collection, record);
      calls.push({ fn: 'canSee', actor: actorSummary(actor), collection, recordId: record?.id ?? null, result });
      return result;
    },
    canPerform(actor, action, record) {
      const result = canPerform(actor, action, record);
      calls.push({ fn: 'canPerform', actor: actorSummary(actor), action, recordId: record?.id ?? null, result });
      return result;
    },
    project(collection, record, actor, context) {
      calls.push({ fn: 'project', actor: actorSummary(actor), collection, recordId: record?.id ?? null });
      return project(collection, record, actor, context);
    },
    scopeFilter(actor, collection) {
      const result = scopeFilter(actor, collection);
      calls.push({ fn: 'scopeFilter', actor: actorSummary(actor), collection, result });
      return result;
    },
    userById,
    directory: userDirectory,
    buildActor(user, options) {
      calls.push({ fn: 'buildActor', userId: user?.id ?? null });
      return buildStubActor(user, options);
    },
  };

  function sessionMiddleware(req, res, next) {
    const pathname = pathnameOf(req);
    const userId = req.get(sessionFromHeader);
    calls.push({ fn: 'session', userId: userId ?? null, method: req.method, path: pathname });
    const user = userId ? directory.get(userId) : null;
    if (!user) {
      return next(fixtureError('UNAUTHENTICATED', 'Sign in to continue.', { status: 401, details: { reason: 'missing' } }));
    }
    if (user.status !== 'active') {
      return next(fixtureError('UNAUTHENTICATED', 'Your access was turned off. Ask an Administrator for help.', { status: 401, details: { reason: 'deactivated' } }));
    }
    const isMe = req.method === 'GET' && pathname === '/api/auth/me';
    if (!isMe) {
      const isEvents = req.method === 'GET' && pathname === '/api/events';
      const expected = isEvents ? req.query?.expectedUserId : req.get('X-Groundline-Expected-User');
      if (!expected) {
        const field = isEvents ? 'expectedUserId' : 'header.X-Groundline-Expected-User';
        return next(fixtureError('VALIDATION_FAILED', 'Reload the page to continue.', { status: 422, fields: { [field]: 'Reload the page to continue.' } }));
      }
      if (expected !== user.id) {
        return next(
          fixtureError('SESSION_USER_CHANGED', `This browser is now signed in as ${user.name}. Reload to continue as ${user.name}.`, {
            status: 409,
            details: { sessionUser: { id: user.id, name: user.name, role: user.role } },
          }),
        );
      }
    }
    req.actor = buildStubActor(user, { sessionId: `test-session-${user.id}`, provider: 'test' });
    return next();
  }

  const component = {
    key: 'iam',
    register(platform) {
      platform.errorCodes('IAM', [{ code: 'SESSION_USER_CHANGED', status: 409 }]);
      platform.provide('iam.sessionMiddleware', sessionMiddleware);
      platform.provide('iam.canSee', api.canSee);
      platform.provide('iam.canPerform', api.canPerform);
      platform.provide('iam.project', api.project);
      platform.provide('iam.scopeFilter', api.scopeFilter);
      platform.provide('iam.userById', api.userById);
      platform.provide('iam.directory', api.directory);
      platform.provide('iam.buildActor', api.buildActor);
    },
  };

  return {
    component,
    calls,
    api,
    users: directory,
    /** Adds or replaces a stub user (for example to deactivate one mid-test). */
    setUser(user) {
      directory.set(user.id, { ...user });
    },
    /** Calls of one function, optionally only those whose actor is a job actor. */
    callsOf(fn, { jobActor } = {}) {
      return calls.filter((c) => c.fn === fn && (jobActor === undefined || Boolean(c.actor?.system) === jobActor));
    },
  };
}

// ---------------------------------------------------------------------------
// Stub NOTIF

/**
 * A stub NOTIF sibling providing notif.notify and counting its calls.
 * @returns {{ component: object, notify: Function, calls: object[], failNext: (count?: number) => void, requests: () => object[], reset: () => void }}
 */
export function createStubNotify() {
  const calls = [];
  let failing = 0;

  function notify(tx, requests) {
    if (failing > 0) {
      failing -= 1;
      throw new Error('The stub notify failed on purpose.');
    }
    calls.push({
      requests: [...requests],
      requestId: tx?.requestId ?? null,
      jobName: tx?.jobName ?? null,
      source: tx?.source ?? null,
      actor: actorSummary(tx?.actor),
    });
  }

  return {
    component: {
      key: 'notif',
      register(platform) {
        platform.provide('notif.notify', notify);
      },
    },
    notify,
    calls,
    failNext(count = 1) {
      failing += count;
    },
    requests() {
      return calls.flatMap((c) => c.requests);
    },
    reset() {
      calls.length = 0;
      failing = 0;
    },
  };
}
