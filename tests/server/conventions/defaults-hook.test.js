// @vitest-environment node
// Server tests for the owner `defaults` hook of the standard reads (build
// slice 3): data-platform design, Component registration (Registration
// options: `defaults`) and Module contracts (Standard reads: every record
// returned passes through the collection's registered `defaults` and then
// `iam.project(collection, record, actor, {})`), with decision G42 of
// docs/research/slice3/decisions-3.md (section-level defaults composed by
// DATA through `platform.sectionDefaults(collection, section, fn)`, so two
// owners of one singleton each default only their own section).
//
// Assembly: the data component, the stub IAM and NOTIF siblings, the fixture
// component (whose `widgets` collection has no defaults) and a probe
// component that registers:
//   - `gizmos` (prefix GZM, standard reads on) with a `defaults` function
//     that fills `colour` while it is unsaved and adds `hiddenDefault`, and a
//     `paint` record action that records what its transaction sees;
//   - `boards` (a singleton with ID `board`, standard reads on) with two
//     section defaults, `alpha` and `beta`, registered by two components.
// The stub IAM's `project` records the record it is given and drops
// `hiddenDefault`, so a response without that key while `project` saw it
// shows that the defaults ran first.
//
// G42 names `platform.sectionDefaults(collection, section, fn)` without
// fixing the argument `fn` receives, so the section functions below accept
// either the saved section (undefined while unsaved) or the whole record.
//
// Test data only: no record holds PHI.

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { FIXTURE_OWNER, createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { readStoreText } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const GIZMO_MS = Date.parse('2026-09-01T00:00:00.000Z');
const UNSAVED_ID = `GZM-${testUlid(1, GIZMO_MS)}`;
const SAVED_ID = `GZM-${testUlid(2, GIZMO_MS)}`;
const DEFAULT_COLOUR = 'teal-default-colour';

const COLLECTION_BASE = Object.freeze({
  owner: FIXTURE_OWNER,
  appendOnly: false,
  appendOnlyArrays: [],
  immutableElements: {},
  embeddedArrays: [],
  naturalKeys: [],
  references: {},
  softDelete: false,
  reads: true,
});

afterEach(async () => {
  await closeAllTestServers();
});

function storedGizmo(id, fields) {
  return { id, version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, ...fields };
}

/** The probe owning `gizmos`, with its defaults and the `paint` action. */
function gizmoProbe() {
  const seenInTransaction = [];
  const defaultsCalls = [];
  const component = {
    key: 'gizmoprobe',
    register(platform) {
      platform.prefix('GZM', { owner: FIXTURE_OWNER, record: 'Defaults probe gizmo' });
      platform.collection('gizmos', {
        ...COLLECTION_BASE,
        schema: z.looseObject({ id: z.string(), label: z.string() }),
        idKind: 'GZM',
        defaults(record) {
          defaultsCalls.push(record.id);
          return { ...record, colour: record.colour ?? DEFAULT_COLOUR, hiddenDefault: 'added-by-defaults' };
        },
      });
      platform.action({
        collection: 'gizmos',
        name: 'paint',
        kind: 'record',
        schema: z.strictObject({ baseVersion: z.number().int(), label: z.string() }),
        handler: async (tx, ctx) => {
          const viaGet = await tx.get('gizmos', ctx.record.id);
          seenInTransaction.push({ record: structuredClone(ctx.record), viaGet: structuredClone(viaGet) });
          await tx.update('gizmos', ctx.record.id, { ...ctx.record, label: ctx.input.label }, { baseVersion: ctx.input.baseVersion });
          await tx.appendAudit({ action: 'gizmo.painted', entityType: 'gizmo', entityId: ctx.record.id, programCode: null, details: {} });
          return { primary: { collection: 'gizmos', id: ctx.record.id } };
        },
      });
    },
  };
  return { component, seenInTransaction, defaultsCalls };
}

/** A stub IAM whose project records its input and drops `hiddenDefault`. */
function recordingIam() {
  const projected = [];
  const iam = createStubIam({
    project(collection, record) {
      if (collection !== 'gizmos' && collection !== 'boards') return record;
      projected.push(structuredClone(record));
      const { hiddenDefault, ...rest } = record;
      return rest;
    },
  });
  return { iam, projected };
}

async function startGizmoServer() {
  const { iam, projected } = recordingIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const probe = gizmoProbe();
  const widget = buildWidget();
  const server = await startTestServer({
    iam,
    notify,
    fixture,
    components: [dataComponent, iam.component, notify.component, fixture, probe.component],
    store: buildDocument({
      widgets: [widget],
      gizmos: [storedGizmo(UNSAVED_ID, { label: 'Unsaved colour' }), storedGizmo(SAVED_ID, { label: 'Saved colour', colour: 'red' })],
    }),
  });
  return { server, probe, projected, widget };
}

describe('A collection registered with defaults', () => {
  // @spec DATA-API-039
  it('returns each record as the defaults function returns it, on the read by ID, the list and the ids read', async () => {
    const { server } = await startGizmoServer();

    const one = await server.api.get(`/api/gizmos/${UNSAVED_ID}`);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({ id: UNSAVED_ID, label: 'Unsaved colour', colour: DEFAULT_COLOUR });

    const saved = await server.api.get(`/api/gizmos/${SAVED_ID}`);
    expect(saved.body.data).toMatchObject({ id: SAVED_ID, colour: 'red' });

    const list = await server.api.get('/api/gizmos');
    expect(list.status).toBe(200);
    const byId = Object.fromEntries(list.body.data.map((g) => [g.id, g]));
    expect(byId[UNSAVED_ID].colour).toBe(DEFAULT_COLOUR);
    expect(byId[SAVED_ID].colour).toBe('red');

    const ids = await server.api.get('/api/gizmos', { query: { ids: `${UNSAVED_ID},${SAVED_ID}` } });
    expect(ids.status).toBe(200);
    expect(ids.body.data.map((g) => [g.id, g.colour])).toEqual([
      [UNSAVED_ID, DEFAULT_COLOUR],
      [SAVED_ID, 'red'],
    ]);
  });

  // @spec DATA-API-039
  it('applies the defaults before iam.project', async () => {
    const { server, projected } = await startGizmoServer();

    const one = await server.api.get(`/api/gizmos/${UNSAVED_ID}`);
    const list = await server.api.get('/api/gizmos');

    // project received the defaulted record (colour filled, hiddenDefault present) ...
    expect(projected.length).toBeGreaterThanOrEqual(3);
    for (const record of projected) {
      expect(record.hiddenDefault).toBe('added-by-defaults');
      expect(record.colour).toBeDefined();
    }
    // ... and its output is what the caller gets: the key project removed never reappears.
    expect(one.body.data).not.toHaveProperty('hiddenDefault');
    for (const gizmo of list.body.data) expect(gizmo).not.toHaveProperty('hiddenDefault');
  });

  // @spec DATA-API-039
  it('never stores the defaulted record', async () => {
    const { server, probe } = await startGizmoServer();

    await server.api.get(`/api/gizmos/${UNSAVED_ID}`);
    await server.api.get('/api/gizmos');
    expect(probe.defaultsCalls.length).toBeGreaterThan(0);

    expect(server.repo.get('gizmos', UNSAVED_ID)).not.toHaveProperty('colour');
    expect(server.repo.get('gizmos', UNSAVED_ID)).not.toHaveProperty('hiddenDefault');
    const text = await readStoreText(server.dataPath);
    expect(text).not.toContain(DEFAULT_COLOUR);
    expect(text).not.toContain('added-by-defaults');
  });

  // @spec DATA-API-039
  it('never exposes the defaulted record to a transaction', async () => {
    const { server, probe } = await startGizmoServer();
    const before = server.repo.get('gizmos', UNSAVED_ID);

    const res = await server.api.action('gizmos', UNSAVED_ID, 'paint', { baseVersion: before.version, label: 'Painted' });
    expect(res.status).toBe(200);

    expect(probe.seenInTransaction).toHaveLength(1);
    const [seen] = probe.seenInTransaction;
    for (const record of [seen.record, seen.viaGet]) {
      expect(record).not.toHaveProperty('colour');
      expect(record).not.toHaveProperty('hiddenDefault');
    }

    const after = server.repo.get('gizmos', UNSAVED_ID);
    expect(after).toMatchObject({ label: 'Painted', version: before.version + 1 });
    expect(after).not.toHaveProperty('colour');

    const read = await server.api.get(`/api/gizmos/${UNSAVED_ID}`);
    expect(read.body.data).toMatchObject({ label: 'Painted', colour: DEFAULT_COLOUR });
  });

  // @spec DATA-API-039
  it('leaves a collection registered without defaults read as stored', async () => {
    const { server, widget } = await startGizmoServer();
    const res = await server.api.get(`/api/widgets/${widget.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(server.repo.get('widgets', widget.id));
  });
});

// ---------------------------------------------------------------------------
// Section defaults (decision G42)

const ALPHA_DEFAULTS = Object.freeze({ size: 1, tone: 'alpha-default' });
const BETA_DEFAULTS = Object.freeze({ size: 2, tone: 'beta-default' });

/** A section function that accepts the saved section or the whole record (see the file header). */
function sectionFn(section, defaults) {
  return (arg) => {
    const saved = arg && typeof arg === 'object' && 'id' in arg && 'version' in arg ? arg[section] : arg;
    return saved ?? { ...defaults };
  };
}

function boardOwner(key, section, defaults, { registersCollection }) {
  return {
    key,
    register(platform) {
      if (registersCollection) {
        platform.collection('boards', { ...COLLECTION_BASE, schema: z.looseObject({ id: z.string() }), idKind: null });
      }
      platform.sectionDefaults('boards', section, sectionFn(section, defaults));
    },
  };
}

async function startBoardServer(storedBoard) {
  const { iam, projected } = recordingIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const server = await startTestServer({
    iam,
    notify,
    fixture,
    components: [
      dataComponent,
      iam.component,
      notify.component,
      fixture,
      boardOwner('boardalpha', 'alpha', ALPHA_DEFAULTS, { registersCollection: true }),
      boardOwner('boardbeta', 'beta', BETA_DEFAULTS, { registersCollection: false }),
    ],
    store: buildDocument({ boards: [storedGizmo('board', storedBoard)] }),
  });
  return { server, projected };
}

describe('Section defaults composed by DATA', () => {
  // @spec DATA-API-039, DATA-API-042
  it('reads every never-saved section as its owner defaults and keeps saved and unregistered sections as stored', async () => {
    const { server, projected } = await startBoardServer({ beta: { size: 9, tone: 'beta-saved' }, gamma: { keep: true } });

    const res = await server.api.get('/api/boards/board');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: 'board',
      alpha: ALPHA_DEFAULTS,
      beta: { size: 9, tone: 'beta-saved' },
      gamma: { keep: true },
    });
    expect(projected.at(-1)).toMatchObject({ alpha: ALPHA_DEFAULTS });

    const stored = server.repo.get('boards', 'board');
    expect(stored).not.toHaveProperty('alpha');
    expect(await readStoreText(server.dataPath)).not.toContain('alpha-default');
  });

  // @spec DATA-API-039, DATA-API-042
  it('defaults both sections of a singleton with no section saved', async () => {
    const { server } = await startBoardServer({});
    const list = await server.api.get('/api/boards');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ alpha: ALPHA_DEFAULTS, beta: BETA_DEFAULTS });
  });
});

// ---------------------------------------------------------------------------
// The array filter (decision G41) and the response decorator (decision N5):
// data-platform design, Registration options (`filters`, `decorate`) and
// Module contracts (Standard reads). A `doodads` probe (prefix DOD, standard
// reads on) has a `defaults` function filling `colour`, the array filter
// `tag=` on `tags`, a `decorate` that echoes its context, a `touch` record
// action and a per-item bulk `touchMany`. The stub IAM's `project` drops the
// `secret` tag, standing in for IAM trimming an array to the caller's scope.

const DOODAD_A = `DOD-${testUlid(11, GIZMO_MS)}`;
const DOODAD_B = `DOD-${testUlid(12, GIZMO_MS)}`;

function doodadProbe() {
  return {
    key: 'doodadprobe',
    register(platform) {
      platform.prefix('DOD', { owner: FIXTURE_OWNER, record: 'Decorate probe doodad' });
      platform.collection('doodads', {
        ...COLLECTION_BASE,
        schema: z.looseObject({ id: z.string(), label: z.string(), tags: z.array(z.string()) }),
        idKind: 'DOD',
        defaults: (record) => ({ ...record, colour: record.colour ?? DEFAULT_COLOUR }),
        filters: { tag: { arrayField: 'tags' } },
        decorate: (projected, ctx) => ({
          ...projected,
          decorated: {
            storedColour: ctx.stored.colour,
            storedTags: ctx.stored.tags,
            actorUserId: ctx.actor.userId,
            viewReadsStore: ctx.view.get('doodads', projected.id)?.id ?? null,
            now: ctx.now,
          },
        }),
      });
      const touch = async (tx, ctx) => {
        const record = ctx.record;
        await tx.update('doodads', record.id, { ...record, label: `${record.label}!` });
        await tx.appendAudit({ action: 'doodad.touched', entityType: 'doodad', entityId: record.id, programCode: null, details: {} });
        return { primary: { collection: 'doodads', id: record.id } };
      };
      platform.action({ collection: 'doodads', name: 'touch', kind: 'record', schema: z.strictObject({ baseVersion: z.number().int() }), handler: touch });
      platform.action({
        collection: 'doodads',
        name: 'create',
        kind: 'create',
        schema: z.strictObject({ label: z.string() }),
        handler: async (tx, ctx) => {
          const id = await tx.allocateId('DOD');
          await tx.insert('doodads', { id, label: ctx.input.label, tags: ['red'] });
          await tx.appendAudit({ action: 'doodad.created', entityType: 'doodad', entityId: id, programCode: null, details: {} });
          return { primary: { collection: 'doodads', id } };
        },
      });
      platform.action({
        collection: 'doodads',
        name: 'touchMany',
        kind: 'collection',
        bulkMode: 'per_item',
        schema: z.strictObject({ items: z.array(z.strictObject({ id: z.string(), baseVersion: z.number().int() })) }),
        handler: touch,
      });
    },
  };
}

async function startDoodadServer() {
  const iam = createStubIam({
    project(collection, record) {
      if (collection !== 'doodads') return record;
      return { ...record, tags: record.tags.filter((tag) => tag !== 'secret') };
    },
  });
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  return startTestServer({
    iam,
    notify,
    fixture,
    components: [dataComponent, iam.component, notify.component, fixture, doodadProbe()],
    store: buildDocument({
      doodads: [storedGizmo(DOODAD_A, { label: 'A', tags: ['red', 'secret'] }), storedGizmo(DOODAD_B, { label: 'B', tags: ['blue'], colour: 'green' })],
    }),
  });
}

function expectDecorated(data, { colour, actorUserId, now }) {
  expect(data.decorated).toEqual({ storedColour: colour, storedTags: expect.any(Array), actorUserId, viewReadsStore: data.id, now });
  expect(data.tags).not.toContain('secret');
}

describe('The array filter option', () => {
  // @spec DATA-API-040
  it('matches membership of the array the caller receives, after iam.project trims it', async () => {
    const server = await startDoodadServer();
    const ids = async (query) => (await server.api.get('/api/doodads', { query })).body.data.map((d) => d.id);

    expect(await ids({ tag: 'red' })).toEqual([DOODAD_A]);
    expect(await ids({ tag: 'blue,red' })).toEqual([DOODAD_A, DOODAD_B]);
    // Stored on DOODAD_A, but the caller's projection never carries it.
    expect(await ids({ tag: 'secret' })).toEqual([]);
  });

  // @spec DATA-API-040
  it('answers 422 VALIDATION_FAILED at query.<param> for an empty value', async () => {
    const server = await startDoodadServer();
    for (const tag of ['', ',', ' , ']) {
      const res = await server.api.get('/api/doodads', { query: { tag } });
      expect(res.status, JSON.stringify(tag)).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.fields).toHaveProperty(['query.tag']);
    }
  });
});

describe('The response decorator', () => {
  // @spec DATA-API-041
  it('applies after defaults and iam.project on the read by ID, the list and the ids read, with the stored record, actor, view and server instant', async () => {
    const server = await startDoodadServer();
    const now = server.clock.nowIso();
    const actorUserId = server.api.userId;

    const one = await server.api.get(`/api/doodads/${DOODAD_A}`);
    expect(one.status).toBe(200);
    expectDecorated(one.body.data, { colour: DEFAULT_COLOUR, actorUserId, now });
    expect(one.body.data.decorated.storedTags).toEqual(['red', 'secret']);

    const list = await server.api.get('/api/doodads');
    for (const data of list.body.data) expectDecorated(data, { colour: data.id === DOODAD_B ? 'green' : DEFAULT_COLOUR, actorUserId, now });

    const byIds = await server.api.get('/api/doodads', { query: { ids: DOODAD_B } });
    expectDecorated(byIds.body.data[0], { colour: 'green', actorUserId, now });

    expect(server.repo.get('doodads', DOODAD_A)).not.toHaveProperty('decorated');
    expect(await readStoreText(server.dataPath)).not.toContain('storedColour');
  });

  // @spec DATA-API-041
  it('applies to an action response, its idempotent replay and each per-item bulk record, never to details.latest', async () => {
    const server = await startDoodadServer();
    const now = server.clock.nowIso();
    const actorUserId = server.api.userId;

    const res = await server.api.action('doodads', DOODAD_A, 'touch', { baseVersion: 1 });
    expect(res.status).toBe(200);
    expectDecorated(res.body.data, { colour: DEFAULT_COLOUR, actorUserId, now });
    const read = await server.api.get(`/api/doodads/${DOODAD_A}`);
    expect(res.body.data).toEqual(read.body.data);

    const replay = await server.api.action('doodads', DOODAD_A, 'touch', { baseVersion: 1 }, { idempotencyKey: res.idempotencyKey });
    expect(replay.body.meta.idempotentReplay).toBe(true);
    expect(replay.body.data).toEqual(read.body.data);

    const stale = await server.api.action('doodads', DOODAD_A, 'touch', { baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.latest).not.toHaveProperty('decorated');

    const bulk = await server.api.bulk('doodads', 'touchMany', { items: [{ id: DOODAD_B, baseVersion: 1 }] });
    expect(bulk.status).toBe(200);
    const [applied] = bulk.body.data.results;
    expect(applied.outcome).toBe('applied');
    expectDecorated(applied.record, { colour: 'green', actorUserId, now });
  });

  // @spec DATA-API-041
  it('applies to the primary data of a create response, and never to effects, change refs or the stored record', async () => {
    const server = await startDoodadServer();
    const now = server.clock.nowIso();
    const actorUserId = server.api.userId;

    const created = await server.api.create('doodads', { label: 'C' });
    expect(created.status).toBe(201);
    expectDecorated(created.body.data, { colour: DEFAULT_COLOUR, actorUserId, now });
    expect(server.repo.get('doodads', created.body.data.id)).not.toHaveProperty('decorated');

    const touched = await server.api.action('doodads', DOODAD_A, 'touch', { baseVersion: 1 });
    expect(touched.status).toBe(200);
    expect(JSON.stringify(created.body.effects ?? null)).not.toContain('decorated');
    expect(JSON.stringify(touched.body.effects ?? null)).not.toContain('decorated');
    expect(server.repo.get('doodads', DOODAD_A)).not.toHaveProperty('decorated');

    const epoch = touched.body.meta.storeEpoch;
    const changes = await server.api.get('/api/changes', { query: { epoch, sinceRev: '0' } });
    expect(changes.status).toBe(200);
    const refs = changes.body.data.changes;
    expect(refs.some((ref) => ref.collection === 'doodads')).toBe(true);
    for (const ref of refs) expect(ref).not.toHaveProperty('decorated');
    expect(await readStoreText(server.dataPath)).not.toContain('storedColour');
  });
});

describe('Section defaults registration', () => {
  // @spec DATA-API-042
  it('refuses a second registration of the same collection section at assembly, naming both components', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    await expect(
      startTestServer({
        iam,
        notify,
        fixture,
        components: [
          dataComponent,
          iam.component,
          notify.component,
          fixture,
          boardOwner('boardalpha', 'alpha', ALPHA_DEFAULTS, { registersCollection: true }),
          boardOwner('boardrival', 'alpha', BETA_DEFAULTS, { registersCollection: false }),
        ],
        store: buildDocument({ boards: [storedGizmo('board', {})] }),
      }),
    ).rejects.toThrow(/boardrival.*boards\.alpha.*boardalpha/);
  });
});
