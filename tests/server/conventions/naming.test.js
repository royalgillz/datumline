// @vitest-environment node
// Naming convention conformance walk (Data Platform, sub-slice 2a, area 6).
// The walk assembles the registry from a component list, records every
// collection, action, query and route the components register, and checks
// the Naming rules on:
//   - the registered collection and request schemas (walked through zod 4's
//     public definition objects),
//   - the registered collection, action, query and route paths,
//   - the store document on disk and every API payload a scripted session
//     produces against an in-process server with the same assembly.
// In 2a the assembly is the data component, stub IAM and NOTIF and the
// fixture component (with one extra camelCase collection, `gadgetBins`, so
// the kebab-case path rule has a multi-word collection to check). Later
// sub-slices pass the production list to buildAssembly and the same walk
// covers every component without new citations.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - components register through the platform calls of the Component
//     registration table, so a recording proxy over createRegistry() sees them;
//   - a platform.routes(build) builder declares its paths by calling
//     get/post/... (or route(path).get/...) on an argument, or returns an
//     express Router or an array of { method, path }; discoverRoutes tries a
//     recording router first and a real express Router second;
//   - SHARED_CODES lists the shared error codes as strings, { code } objects
//     or an object keyed by code.
//
// Test data only: no record holds PHI.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';

import { createRegistry } from '../../../server/registry.js';
import { SHARED_CODES } from '../../../server/http/errors.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import {
  FIXTURE_OWNER,
  WIDGET_STATUSES,
  createFixtureComponent,
  createStubIam,
  createStubNotify,
  gadgetSchema,
} from '../../helpers/server/fixture-component.js';
import { TEST_USER, TEST_USERS, buildDocument } from '../../helpers/server/record-builders.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { collectionPath } from '../../helpers/server/api-client.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';

// ---------------------------------------------------------------------------
// Patterns

const CAMEL_RE = /^[a-z][a-zA-Z0-9]*$/;
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SNAKE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const UPPER_SNAKE_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const ACTION_CODE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const DATA_KEY_RE = /^(?:[A-Z][A-Z0-9]*-[0-9A-Z]+|[A-Z0-9]{2,16})$/;
const ISO_Z_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IANA_RE = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;
const ULID_PART = '[0-7][0-9A-HJKMNP-TV-Z]{25}';
const USR_RE = new RegExp(`^USR-${ULID_PART}$`);
const CN_RE = new RegExp(`^CN-${ULID_PART}$`);
const PROGRAM_CODE_RE = /^[A-Z0-9]{2,16}$/;
/** A Care Navigator ID the fixture gadget references (test data). */
const CARE_NAVIGATOR_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';

/** Keys whose string values are enumerated keys (statuses, roles, sources, outcomes and the like). */
const ENUM_KEYS = new Set([
  'status',
  'source',
  'role',
  'actorRole',
  'op',
  'outcome',
  'kind',
  'state',
  'severity',
  'classification',
  'stage',
  'stageType',
  'flagKind',
  'lastOutcome',
  'entityType',
  'invariant',
  'allowedFrom',
]);

/** HTTP methods are protocol tokens (the idempotency record stores the request method as sent). */
const PROTOCOL_TOKENS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** Keys that may hold any record ID (the record's own id, refs, lists of requested ids). */
const ID_CARRIER_KEYS = new Set(['id', 'ids', 'entityId', 'missing']);

/** Object keys under these parents are data (error field paths), not field names. */
const DATA_KEYED_PARENTS = new Set(['fields']);

const DURATION_WORDS = new Set(['duration', 'timeout', 'interval', 'delay', 'elapsed', 'uptime', 'latency', 'allowance', 'age', 'wait', 'ttl', 'every', 'heartbeat', 'debounce', 'lifetime', 'offset']);
const UNIT_WORDS = new Set(['ms', 'sec', 'seconds', 'min', 'minutes', 'hour', 'hours', 'days', 'weeks']);

/**
 * Fixture-only request fields that steer test behavior and are not system
 * payloads (the `defect` knob uses camelCase defect names). Production
 * components get no such allowance.
 */
const TEST_CONTROL_ENUM_PATHS = new Set(['action widgets.update:defect']);

// ---------------------------------------------------------------------------
// Assembly

/** Create handler of the extra `gadgetBins` collection. */
async function createGadgetBin(tx, ctx) {
  const id = await tx.allocateId('GBN');
  await tx.insert('gadgetBins', { id, name: ctx.input.name, widgetId: ctx.input.widgetId ?? null });
  await tx.appendAudit({ action: 'gadget_bin.created', entityType: 'gadget_bin', entityId: id, programCode: null, details: {} });
  return { primary: { collection: 'gadgetBins', id } };
}

/** The fixture component plus `gadgetBins`, a camelCase collection with a create action. */
function fixtureWithGadgetBins() {
  const fixture = createFixtureComponent();
  return {
    ...fixture,
    register(platform) {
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
      platform.prefix('GBN', { owner: FIXTURE_OWNER, record: 'Fixture gadget bin' });
      platform.collection('gadgetBins', {
        owner: FIXTURE_OWNER,
        schema: gadgetSchema,
        idKind: 'GBN',
        softDelete: false,
        appendOnly: false,
        appendOnlyArrays: [],
        immutableElements: {},
        naturalKeys: [],
        references: { widgetId: 'widgets' },
      });
      platform.action({ collection: 'gadgetBins', name: 'create', kind: 'create', schema: schemas['gadgets.create'], handler: createGadgetBin });
    },
  };
}

/** The component list the walk covers. */
function buildAssembly() {
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = fixtureWithGadgetBins();
  return { iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture] };
}

/** Registers the components into a fresh registry and records every platform call. */
function recordAssembly(components) {
  const registry = createRegistry();
  const calls = [];
  const recorder = new Proxy(registry, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      return (...args) => {
        calls.push({ call: String(prop), args });
        return value.apply(target, args);
      };
    },
  });
  for (const component of components) component.register(recorder);
  const of = (name) => calls.filter((c) => c.call === name);
  return {
    registry,
    collections: of('collection').map((c) => ({ name: c.args[0], spec: c.args[1] ?? {} })),
    actions: of('action').map((c) => c.args[0]),
    queries: of('query').map((c) => c.args[0]),
    routeBuilds: of('routes').map((c) => c.args[0]).filter((b) => typeof b === 'function'),
    errorCodes: of('errorCodes').flatMap((c) => (c.args[1] ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.code))),
  };
}

function sharedCodeNames() {
  if (Array.isArray(SHARED_CODES)) return SHARED_CODES.map((entry) => (typeof entry === 'string' ? entry : entry.code));
  if (SHARED_CODES instanceof Map || SHARED_CODES instanceof Set) return [...SHARED_CODES.keys()];
  return Object.entries(SHARED_CODES ?? {}).map(([key, value]) => (typeof value === 'object' && value?.code ? value.code : key));
}

// ---------------------------------------------------------------------------
// Route discovery

const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options'];

function routeRecorder(found) {
  const make = (routePath) =>
    new Proxy(function recorder() {}, {
      get(_target, prop) {
        if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
        if (prop === 'route') return (path) => make(typeof path === 'string' ? path : routePath);
        if (ROUTE_METHODS.includes(prop)) {
          return (...args) => {
            const path = typeof args[0] === 'string' ? args[0] : routePath;
            if (typeof path === 'string') found.push({ method: prop.toUpperCase(), path });
            return make(routePath);
          };
        }
        return make(routePath);
      },
      apply() {
        return make(routePath);
      },
    });
  return make(null);
}

function routesFromValue(value, found) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return;
  let stack = null;
  try {
    stack = Array.isArray(value.stack) ? value.stack : null;
  } catch {
    stack = null;
  }
  for (const layer of stack ?? []) {
    const route = layer?.route;
    if (route && typeof route.path === 'string') {
      for (const method of Object.keys(route.methods ?? {})) found.push({ method: method.toUpperCase(), path: route.path });
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) if (item && typeof item.path === 'string') found.push({ method: String(item.method ?? 'GET').toUpperCase(), path: item.path });
  }
}

async function discoverRoutes(build) {
  const found = [];
  const recorder = routeRecorder(found);
  try {
    routesFromValue(await build(recorder, recorder, recorder), found);
  } catch {
    // Keep what was recorded before the builder needed a real dependency.
  }
  if (found.length === 0) {
    const router = express.Router();
    try {
      routesFromValue(await build(router, recorder, recorder), found);
    } catch {
      // Same as above.
    }
    routesFromValue(router, found);
  }
  return found;
}

// ---------------------------------------------------------------------------
// zod schema walk (zod 4 definition objects)

function zodDef(schema) {
  return schema?._zod?.def ?? schema?.def ?? schema?._def ?? null;
}

function zodType(schema) {
  return zodDef(schema)?.type ?? null;
}

const WRAPPER_TYPES = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'nonoptional', 'catch', 'success']);

function baseType(schema) {
  let current = schema;
  for (let i = 0; i < 20 && current && WRAPPER_TYPES.has(zodType(current)); i += 1) current = zodDef(current).innerType;
  return zodType(current);
}

/**
 * Visits every object key and every enum of a zod schema.
 * visit({ kind: 'key', key, path, schema, parentShape }) and visit({ kind: 'enum', path, values }).
 */
function walkZod(schema, visit, path = [], seen = new Set()) {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return;
  seen.add(schema);
  const def = zodDef(schema);
  if (!def) return;
  switch (def.type) {
    case 'object': {
      const shape = schema.shape ?? def.shape ?? {};
      for (const [key, child] of Object.entries(shape)) {
        visit({ kind: 'key', key, path, schema: child, parentShape: shape });
        walkZod(child, visit, [...path, key], seen);
      }
      if (def.catchall && zodType(def.catchall) !== 'never' && zodType(def.catchall) !== 'unknown') walkZod(def.catchall, visit, [...path, '*'], seen);
      break;
    }
    case 'array':
    case 'set':
      walkZod(def.element ?? def.valueType, visit, [...path, '[]'], seen);
      break;
    case 'tuple':
      for (const item of def.items ?? []) walkZod(item, visit, [...path, '[]'], seen);
      if (def.rest) walkZod(def.rest, visit, [...path, '[]'], seen);
      break;
    case 'record':
    case 'map':
      walkZod(def.valueType, visit, [...path, '{}'], seen);
      break;
    case 'union':
      for (const option of def.options ?? []) walkZod(option, visit, path, seen);
      break;
    case 'intersection':
      walkZod(def.left, visit, path, seen);
      walkZod(def.right, visit, path, seen);
      break;
    case 'pipe':
      walkZod(def.in, visit, path, seen);
      walkZod(def.out, visit, path, seen);
      break;
    case 'lazy':
      try {
        walkZod(def.getter(), visit, path, seen);
      } catch {
        // An unresolvable lazy schema has nothing to walk.
      }
      break;
    case 'enum':
      visit({ kind: 'enum', path, values: schema.options ?? Object.values(def.entries ?? {}) });
      break;
    case 'literal':
      visit({ kind: 'literal', path, values: def.values ?? [] });
      break;
    default:
      if (WRAPPER_TYPES.has(def.type)) walkZod(def.innerType, visit, path, seen);
  }
}

function schemaTargets(walk) {
  return [
    ...walk.collections.map((c) => ({ label: `collection ${c.name}`, schema: c.spec.schema })),
    ...walk.actions.map((a) => ({ label: `action ${a.collection}.${a.name}`, schema: a.schema })),
    ...walk.queries.map((q) => ({ label: `query ${q.collection}.${q.name}`, schema: q.schema })),
  ].filter((t) => t.schema);
}

// ---------------------------------------------------------------------------
// JSON walk

/**
 * Visits every object property ({ key, value, path, parent, element: false })
 * and every primitive array element ({ key: the array's key, value, path, parent, element: true }).
 */
function walkJson(root, visit) {
  const recur = (value, path, key, parent) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const p = [...path, index];
        if (item !== null && typeof item === 'object') recur(item, p, key, parent);
        else visit({ key, value: item, path: p, parent, element: true });
      });
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      const p = [...path, k];
      visit({ key: k, value: v, path: p, parent: value, element: false });
      if (v !== null && typeof v === 'object') recur(v, p, k, value);
    }
  };
  recur(root, [], null, null);
}

function where(label, path) {
  return `${label}: ${path.join('.')}`;
}

/** from and to of an audit `changes` entry carry the edited field's values, which follow that field's own name. */
function isChangeValue({ key, path }) {
  return (key === 'from' || key === 'to') && path.includes('changes');
}

function isDataKey(key, path) {
  return DATA_KEY_RE.test(key) || DATA_KEYED_PARENTS.has(path[path.length - 2]);
}

function words(key) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(' ');
}

function durationNameProblem(key) {
  const parts = words(key);
  if (!parts.some((w) => DURATION_WORDS.has(w))) return false;
  return !UNIT_WORDS.has(parts[parts.length - 1]);
}

const RULES = {
  camelKeys(root, label) {
    const out = [];
    walkJson(root, ({ key, path, element }) => {
      if (element) return;
      if (!CAMEL_RE.test(key) && !isDataKey(key, path)) out.push(where(label, path));
    });
    return out;
  },
  instants(root, label) {
    const out = [];
    walkJson(root, (entry) => {
      const { key, value, path } = entry;
      if (typeof key === 'string' && /Iso$/.test(key)) {
        if (value !== null && (typeof value !== 'string' || !ISO_Z_RE.test(value))) out.push(`${where(label, path)} = ${JSON.stringify(value)}`);
        return;
      }
      if (typeof value === 'string' && INSTANT_RE.test(value) && !isChangeValue(entry)) out.push(`${where(label, path)} holds an instant outside an ...AtIso field`);
    });
    return out;
  },
  wallTimes(root, label, counter = {}) {
    const out = [];
    walkJson(root, (entry) => {
      const { key, value, path, parent } = entry;
      if (typeof key === 'string' && /Local$/.test(key)) {
        counter.local = (counter.local ?? 0) + 1;
        if (value !== null && (typeof value !== 'string' || !WALL_TIME_RE.test(value))) out.push(`${where(label, path)} = ${JSON.stringify(value)}`);
        if (!parent || typeof parent.timezone !== 'string' || !IANA_RE.test(parent.timezone)) out.push(`${where(label, path)} has no IANA timezone beside it`);
        return;
      }
      if (typeof value === 'string' && WALL_TIME_RE.test(value) && !isChangeValue(entry)) out.push(`${where(label, path)} holds a wall-clock value outside a ...Local field`);
    });
    return out;
  },
  dates(root, label, counter = {}) {
    const out = [];
    walkJson(root, (entry) => {
      const { key, value, path } = entry;
      if (typeof key === 'string' && /(?:^d|D)ates?$/.test(key)) {
        counter.dates = (counter.dates ?? 0) + 1;
        if (value !== null && (typeof value !== 'string' || !DATE_RE.test(value))) out.push(`${where(label, path)} = ${JSON.stringify(value)}`);
        return;
      }
      if (typeof value === 'string' && DATE_RE.test(value) && !isChangeValue(entry)) out.push(`${where(label, path)} holds a calendar date outside a ...Date field`);
    });
    return out;
  },
  durations(root, label) {
    const out = [];
    walkJson(root, ({ key, value, path, element }) => {
      if (element || typeof value !== 'number') return;
      if (durationNameProblem(key)) out.push(`${where(label, path)} names a duration without its unit`);
    });
    return out;
  },
  userRefs(root, label, counter) {
    const out = [];
    walkJson(root, (entry) => {
      const { key, value, path, element } = entry;
      if (typeof value === 'string' && USR_RE.test(value)) {
        counter.users += 1;
        const ok = ID_CARRIER_KEYS.has(key) || /(?:^u|U)serIds?$/.test(key) || isChangeValue(entry);
        if (!ok) out.push(`${where(label, path)} holds a user ID outside a ...UserId field`);
      }
      if (!element && typeof key === 'string' && /(?:^u|U)serId$/.test(key) && value !== null && !(typeof value === 'string' && USR_RE.test(value))) {
        out.push(`${where(label, path)} = ${JSON.stringify(value)} is not a user ID`);
      }
      if (element && typeof key === 'string' && /(?:^u|U)serIds$/.test(key) && !(typeof value === 'string' && USR_RE.test(value))) {
        out.push(`${where(label, path)} = ${JSON.stringify(value)} is not a user ID`);
      }
    });
    return out;
  },
  programRefs(root, label, counter) {
    const out = [];
    walkJson(root, ({ key, value, path, element }) => {
      if (typeof key !== 'string') return;
      if (!element && (/^programIds?$/i.test(key) || /ProgramIds?$/.test(key))) out.push(`${where(label, path)} references a program by an ID field`);
      if (!element && key === 'programCode') {
        counter.programs += 1;
        if (value !== null && !(typeof value === 'string' && PROGRAM_CODE_RE.test(value))) out.push(`${where(label, path)} = ${JSON.stringify(value)}`);
      }
      if (key === 'programCodes' && element && !(typeof value === 'string' && PROGRAM_CODE_RE.test(value))) out.push(`${where(label, path)} = ${JSON.stringify(value)}`);
    });
    return out;
  },
  careNavigatorRefs(root, label, counter = {}) {
    const out = [];
    walkJson(root, (entry) => {
      const { key, value, path, element } = entry;
      if (typeof value === 'string' && CN_RE.test(value)) {
        counter.careNavigators = (counter.careNavigators ?? 0) + 1;
        const ok = ID_CARRIER_KEYS.has(key) || /(?:^c|C)areNavigatorIds?$/.test(key) || isChangeValue(entry);
        if (!ok) out.push(`${where(label, path)} holds a Care Navigator ID outside careNavigatorId`);
      }
      if (!element && typeof key === 'string' && /navigator/i.test(key) && /Ids?$/.test(key) && !/(?:^c|C)areNavigatorIds?$/.test(key)) {
        out.push(`${where(label, path)} names a Care Navigator reference other than careNavigatorId`);
      }
      if (!element && typeof key === 'string' && /(?:^c|C)areNavigatorId$/.test(key) && value !== null && !(typeof value === 'string' && CN_RE.test(value))) {
        out.push(`${where(label, path)} = ${JSON.stringify(value)} is not a Care Navigator ID`);
      }
    });
    return out;
  },
  enumKeys(root, label) {
    const out = [];
    walkJson(root, ({ key, value, path }) => {
      if (!ENUM_KEYS.has(key) || typeof value !== 'string') return;
      if (!SNAKE_RE.test(value)) out.push(`${where(label, path)} = ${JSON.stringify(value)} is not a lower_snake_case key`);
    });
    return out;
  },
  labels(root, label) {
    const out = [];
    walkJson(root, ({ key, value, path }) => {
      if (!ENUM_KEYS.has(key) || typeof value !== 'string') return;
      if (/\s/.test(value) || /[A-Z]/.test(value)) out.push(`${where(label, path)} = ${JSON.stringify(value)} looks like a display label`);
    });
    return out;
  },
};

// ---------------------------------------------------------------------------
// Scripted session against an in-process server

let walk;
let server;
let storeDocument;
let errorCodeSet;
const payloads = [];
const created = {};

function keep(label, res) {
  if (res && res.body !== null && typeof res.body === 'object') payloads.push({ label, body: res.body });
  return res;
}

async function exerciseServer() {
  const admin = server.api;
  const qas = server.as(TEST_USER.qas.id);
  let stream = null;
  try {
    stream = await server.events(TEST_USER.admin.id);
  } catch {
    stream = null;
  }

  const a = keep('create widget A', await admin.create('widgets', { code: 'NM01', name: 'Naming A', tags: ['blue'] }));
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const aId = a.body.data.id;
  created.widgetA = a;
  const b = keep('create widget B', await qas.create('widgets', { code: 'NM02', name: 'Naming B', parentWidgetId: aId }));
  expect(b.status, JSON.stringify(b.body)).toBe(201);
  const bId = b.body.data.id;
  const versions = { [aId]: 1, [bId]: 1 };
  const act = async (label, client, id, name, body) => {
    const res = keep(label, await client.action('widgets', id, name, { baseVersion: versions[id], ...body }));
    if (res.status === 200 && res.body?.data?.version) versions[id] = res.body.data.version;
    return res;
  };

  await act('update A', admin, aId, 'update', { name: 'Naming A2', tags: ['blue', 'red'] });
  await act('addNote A', admin, aId, 'addNote', { text: 'Checked the stage history.' });
  created.transition = await act('transition A', admin, aId, 'transition', { to: 'active' });
  await act('softDelete B', qas, bId, 'softDelete', { reason: 'Created by mistake.' });
  await act('restore B', admin, bId, 'restore', {});
  const refreshVersions = async () => {
    for (const id of [aId, bId]) versions[id] = (await server.repo.get('widgets', id)).version;
  };
  keep('bulkTagAll', await admin.bulk('widgets', 'bulkTagAll', { items: [{ id: aId, baseVersion: versions[aId] }, { id: bId, baseVersion: versions[bId] }], tag: 'yellow' }));
  await refreshVersions();
  keep('bulkTagEach', await admin.bulk('widgets', 'bulkTagEach', { items: [{ id: aId, baseVersion: versions[aId] }, { id: bId, baseVersion: versions[bId] }], tag: 'green' }));
  await refreshVersions();
  keep('setSecret', await admin.bulk('widgets', 'setSecret', { secret: 'fixture-secret-3' }));
  keep('preview', await admin.query('widgets', 'preview', { code: 'NM99', name: 'Preview only' }));
  // A wall-clock time with its timezone, a calendar date and a Care Navigator reference (DATA-NAME-003, 004, 008).
  const gadget = keep(
    'create gadget',
    await admin.create('gadgets', {
      name: 'Gadget A',
      widgetId: aId,
      scheduledLocal: '2026-10-05T13:10',
      timezone: 'America/New_York',
      dueDate: '2026-10-09',
      careNavigatorId: CARE_NAVIGATOR_ID,
    }),
  );
  expect(gadget.status, JSON.stringify(gadget.body)).toBe(201);
  created.gadgetBin = keep('create gadget bin', await admin.create('gadgetBins', { name: 'Bin A', widgetId: aId }));

  keep('unknown field', await admin.create('widgets', { code: 'NM03', name: 'Naming C', colour: 'red' }));
  keep('stale update', await admin.action('widgets', aId, 'update', { baseVersion: 1, name: 'Stale' }));
  keep('stale bulk', await admin.bulk('widgets', 'bulkTagAll', { items: [{ id: aId, baseVersion: 1 }, { id: bId, baseVersion: 1 }], tag: 'stale' }));
  keep('invalid transition', await admin.action('widgets', aId, 'transition', { baseVersion: versions[aId], to: 'active' }));
  keep('duplicate code', await admin.create('widgets', { code: 'NM01', name: 'Naming duplicate' }));
  keep('missing widget', await admin.action('widgets', 'WID-01JA4M2Q7X9K3T5V8B0C6D1E2F', 'update', { baseVersion: 1, name: 'Nobody' }));
  keep('inactive user', await server.as(TEST_USER.inactive.id).get('/api/admin/health'));

  server.fixture.job.once('change', 'warn');
  await server.runner.run('fixture.tick', { kind: 'manual' });
  await server.runner.run('fixture.tick', { kind: 'manual' });

  const epoch = a.body.meta.storeEpoch;
  keep('health', await admin.get('/api/health'));
  keep('admin health', await admin.get('/api/admin/health'));
  keep('jobs', await admin.get('/api/jobs'));
  keep('changes', await admin.get(`/api/changes?epoch=${encodeURIComponent(epoch)}&sinceRev=0`));

  if (stream) {
    await stream.waitFor((e) => e.event === 'change', 1000).catch(() => null);
    stream.close();
    for (const event of stream.events) if (event.data !== null && typeof event.data === 'object') payloads.push({ label: `sse ${event.event}`, body: event.data });
  }
}

beforeAll(async () => {
  walk = recordAssembly(buildAssembly().components);
  walk.routes = [];
  for (const build of walk.routeBuilds) walk.routes.push(...(await discoverRoutes(build)));
  errorCodeSet = new Set([...sharedCodeNames(), ...walk.errorCodes]);

  const assembly = buildAssembly();
  server = await startTestServer({
    fixture: assembly.fixture,
    iam: assembly.iam,
    notify: assembly.notify,
    store: buildDocument({ gadgetBins: [] }),
  });
  await exerciseServer();
  storeDocument = await readStoreFile(server.dataPath);
});

afterAll(async () => {
  await closeAllTestServers();
});

function corpus() {
  return [{ label: 'store', body: storeDocument }, ...payloads];
}

function runRule(rule, counter) {
  return corpus().flatMap(({ label, body }) => RULES[rule](body, label, counter));
}

// ---------------------------------------------------------------------------

describe('registry walk', () => {
  // @spec DATA-NAME-001
  it('finds the collections, actions and queries of the assembled components', () => {
    const names = walk.collections.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['auditEvents', 'idempotencyRecords', 'widgets', 'gadgets', 'gadgetBins']));
    expect(walk.actions.map((a) => `${a.collection}.${a.name}`)).toEqual(
      expect.arrayContaining(['widgets.create', 'widgets.update', 'widgets.bulkTagEach', 'gadgetBins.create']),
    );
    expect(walk.queries.map((q) => `${q.collection}.${q.name}`)).toEqual(expect.arrayContaining(['widgets.preview']));
  });

  // @spec DATA-NAME-001
  it('names every registered collection in camelCase', () => {
    const bad = walk.collections.map((c) => c.name).filter((name) => !CAMEL_RE.test(name));
    expect(bad).toEqual([]);
  });

  // @spec DATA-NAME-001
  it('names every key of every registered record and request schema in camelCase', () => {
    const seen = new Set();
    const bad = [];
    for (const { label, schema } of schemaTargets(walk)) {
      walkZod(schema, (v) => {
        if (v.kind !== 'key') return;
        seen.add(v.key);
        if (!CAMEL_RE.test(v.key)) bad.push(`${label}: ${[...v.path, v.key].join('.')}`);
      });
    }
    expect([...seen]).toEqual(expect.arrayContaining(['createdAtIso', 'updatedByUserId', 'parentWidgetId', 'baseVersion', 'action', 'entityType']));
    expect(bad).toEqual([]);
  });

  // @spec DATA-NAME-003, DATA-NAME-005, DATA-NAME-007, DATA-NAME-008
  it('applies the suffix rules to every key of every registered schema', () => {
    const bad = [];
    for (const { label, schema } of schemaTargets(walk)) {
      walkZod(schema, (v) => {
        if (v.kind !== 'key') return;
        const at = `${label}: ${[...v.path, v.key].join('.')}`;
        if (/Local$/.test(v.key) && !('timezone' in (v.parentShape ?? {}))) bad.push(`${at} has no timezone beside it`);
        if (baseType(v.schema) === 'number' && durationNameProblem(v.key)) bad.push(`${at} names a duration without its unit`);
        if (/^programIds?$/i.test(v.key) || /ProgramIds?$/.test(v.key)) bad.push(`${at} references a program by an ID field`);
        if (/navigator/i.test(v.key) && /Ids?$/.test(v.key) && !/(?:^c|C)areNavigatorIds?$/.test(v.key)) bad.push(`${at} is not careNavigatorId`);
      });
    }
    expect(bad).toEqual([]);
  });

  // @spec DATA-NAME-009, DATA-NAME-010
  it('uses lower_snake_case keys for every enumerated value in registered schemas, error codes excepted', () => {
    const enums = [];
    const bad = [];
    for (const { label, schema } of schemaTargets(walk)) {
      walkZod(schema, (v) => {
        if (v.kind === 'key') {
          if (ENUM_KEYS.has(v.key)) {
            walkZod(v.schema, (inner) => {
              if (inner.kind === 'literal') {
                for (const value of inner.values) if (typeof value === 'string' && !SNAKE_RE.test(value)) bad.push(`${label}: ${v.key} literal ${JSON.stringify(value)}`);
              }
            });
          }
          return;
        }
        if (v.kind !== 'enum') return;
        enums.push(v.values);
        const at = `${label}:${v.path.join('.')}`;
        if (TEST_CONTROL_ENUM_PATHS.has(at)) return;
        for (const value of v.values) {
          if (typeof value !== 'string') continue;
          if (errorCodeSet.has(value) && UPPER_SNAKE_RE.test(value)) continue;
          if (PROTOCOL_TOKENS.has(value)) continue;
          if (!SNAKE_RE.test(value)) bad.push(`${at} = ${JSON.stringify(value)}`);
        }
      });
    }
    expect(enums.some((values) => values.includes('draft') && values.includes('archived'))).toBe(true);
    expect(bad).toEqual([]);
  });
});

describe('collection paths', () => {
  // @spec DATA-NAME-013
  it('serves every registered create, action and query under the kebab-case plural of its collection', async () => {
    const missing = [];
    const anyId = 'WID-01JA4M2Q7X9K3T5V8B0C6D1E2F';
    for (const spec of walk.actions) {
      const base = `/api/${collectionPath(spec.collection)}`;
      let res;
      if (spec.kind === 'create') res = await server.api.post(base, {});
      else if (spec.kind === 'record') res = await server.api.post(`${base}/${anyId}/actions/${spec.name}`, {});
      else res = await server.api.post(`${base}/actions/${spec.name}`, {});
      if (spec.kind === 'record') {
        if (res.status !== 422) missing.push(`${spec.collection}.${spec.name}: ${res.status} ${res.body?.error?.code}`);
      } else if (res.status === 404 || res.status === 405) {
        missing.push(`${spec.collection}.${spec.name}: ${res.status}`);
      }
    }
    for (const spec of walk.queries) {
      const res = await server.api.query(spec.collection, spec.name, {});
      if (res.status === 404 || res.status === 405) missing.push(`query ${spec.collection}.${spec.name}: ${res.status}`);
    }
    expect(missing).toEqual([]);
  });

  // @spec DATA-NAME-013
  it('answers a create on a camelCase collection at its kebab-case path, with a kebab-case Location', () => {
    const res = created.gadgetBin;
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.id).toMatch(/^GBN-/);
    expect(new URL(res.headers.location, server.url).pathname).toBe(`/api/gadget-bins/${res.body.data.id}`);
    expect(new URL(created.widgetA.headers.location, server.url).pathname).toBe(`/api/widgets/${created.widgetA.body.data.id}`);
  });

  // @spec DATA-NAME-013
  it('does not serve a collection under its camelCase or snake_case store name', async () => {
    for (const path of ['/api/gadgetBins', '/api/gadget_bins', '/api/gadgetbins']) {
      const res = await server.api.post(path, { name: 'Bin B' });
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    const camelCollections = walk.collections.map((c) => c.name).filter((name) => /[A-Z]/.test(name));
    for (const name of camelCollections) {
      const res = await server.api.get(`/api/${name}`);
      expect(res.status, `GET /api/${name}`).toBe(404);
    }
  });

  // @spec DATA-NAME-013
  it('names every registered route path in kebab-case, with camelCase action names and parameters', () => {
    expect(walk.routeBuilds.length).toBeGreaterThan(0);
    expect(walk.routes.length).toBeGreaterThan(0);
    const collectionNames = walk.collections.map((c) => c.name);
    const bad = [];
    for (const { method, path } of walk.routes) {
      const segments = path.split('/').filter(Boolean);
      segments.forEach((segment, index) => {
        if (/^[*{(]/.test(segment)) return;
        if (segment.startsWith(':')) {
          if (!CAMEL_RE.test(segment.slice(1).replace(/\?$/, ''))) bad.push(`${method} ${path}: parameter ${segment}`);
          return;
        }
        const previous = segments[index - 1];
        if (previous === 'actions' || previous === 'queries') {
          if (!CAMEL_RE.test(segment)) bad.push(`${method} ${path}: ${segment} is not a camelCase verb`);
          return;
        }
        if (!KEBAB_RE.test(segment)) bad.push(`${method} ${path}: ${segment} is not kebab-case`);
      });
      for (const name of collectionNames) if (/[A-Z]/.test(name) && segments.includes(name)) bad.push(`${method} ${path}: names ${name} in camelCase`);
    }
    expect(bad).toEqual([]);
  });
});

describe('stored records and API payloads', () => {
  // @spec DATA-NAME-001
  it('names every field of the stored document in camelCase', () => {
    expect(RULES.camelKeys(storeDocument, 'store')).toEqual([]);
    expect(Object.keys(storeDocument)).toEqual(expect.arrayContaining(['schemaVersion', 'storeRev', 'meta', 'auditEvents', 'widgets', 'gadgetBins']));
  });

  // @spec DATA-NAME-001
  it('names every field of every API payload in camelCase', () => {
    expect(payloads.length).toBeGreaterThan(10);
    expect(payloads.flatMap(({ label, body }) => RULES.camelKeys(body, label))).toEqual([]);
  });

  // @spec DATA-NAME-002
  it('holds instants as ISO 8601 UTC strings ending in Z, only in ...AtIso fields', () => {
    expect(runRule('instants')).toEqual([]);
    const widget = storeDocument.widgets.find((w) => w.code === 'NM02');
    expect(widget.createdAtIso).toMatch(ISO_Z_RE);
    expect(widget.stages[0].startedAtIso).toMatch(ISO_Z_RE);
    expect(storeDocument.auditEvents.every((e) => ISO_Z_RE.test(e.atIso))).toBe(true);
  });

  // @spec DATA-NAME-002
  it('holds the soft-delete instant in deleted.atIso', () => {
    const softDeleted = payloads.find((p) => p.label === 'softDelete B');
    expect(softDeleted.body.data.deleted.atIso).toMatch(ISO_Z_RE);
    expect(Object.keys(softDeleted.body.data.deleted).sort()).toEqual(['atIso', 'byUserId', 'reason']);
  });

  // @spec DATA-NAME-003
  it('holds wall-clock values only in ...Local fields that travel with an IANA timezone', () => {
    const counter = { local: 0 };
    expect(runRule('wallTimes', counter)).toEqual([]);
    expect(counter.local).toBeGreaterThan(0);
    const gadget = storeDocument.gadgets.find((g) => g.name === 'Gadget A');
    expect(gadget).toMatchObject({ scheduledLocal: '2026-10-05T13:10', timezone: 'America/New_York' });
    // The rule refuses a Local field without its timezone, with a bad timezone, or holding an instant.
    expect(RULES.wallTimes({ scheduledLocal: '2026-10-05T13:10' }, 'probe')).not.toEqual([]);
    expect(RULES.wallTimes({ scheduledLocal: '2026-10-05T13:10', timezone: 'EST' }, 'probe')).not.toEqual([]);
    expect(RULES.wallTimes({ scheduledLocal: '2026-10-05T13:10:00Z', timezone: 'America/New_York' }, 'probe')).not.toEqual([]);
    expect(RULES.wallTimes({ startsAt: '2026-10-05T13:10' }, 'probe')).not.toEqual([]);
  });

  // @spec DATA-NAME-004
  it('holds calendar dates as YYYY-MM-DD only in ...Date fields', () => {
    const counter = { dates: 0 };
    expect(runRule('dates', counter)).toEqual([]);
    expect(counter.dates).toBeGreaterThan(0);
    expect(storeDocument.gadgets.find((g) => g.name === 'Gadget A').dueDate).toBe('2026-10-09');
    // The rule refuses a Date field in another format and a calendar date outside a Date field.
    expect(RULES.dates({ dueDate: '10/09/2026' }, 'probe')).not.toEqual([]);
    expect(RULES.dates({ dueDate: '2026-10-09T00:00:00.000Z' }, 'probe')).not.toEqual([]);
    expect(RULES.dates({ due: '2026-10-09' }, 'probe')).not.toEqual([]);
  });

  // @spec DATA-NAME-005
  it('names every duration field with its unit as a suffix', () => {
    expect(runRule('durations')).toEqual([]);
  });

  // @spec DATA-NAME-006
  it('holds user references only in fields ending UserId', () => {
    const counter = { users: 0 };
    expect(runRule('userRefs', counter)).toEqual([]);
    expect(counter.users).toBeGreaterThan(0);
    const widgetB = storeDocument.widgets.find((w) => w.code === 'NM02');
    expect(widgetB.createdByUserId).toBe(TEST_USER.qas.id);
    expect(widgetB.deleted).toBeNull();
  });

  // @spec DATA-NAME-007
  it('references programs only by programCode or programCodes and never by programId', () => {
    const counter = { programs: 0 };
    expect(runRule('programRefs', counter)).toEqual([]);
    expect(counter.programs).toBeGreaterThan(0);
    expect(storeDocument.widgets.every((w) => w.programCode === 'HAVEN')).toBe(true);
  });

  // @spec DATA-NAME-008
  it('references Care Navigators only through careNavigatorId or careNavigatorIds', () => {
    const counter = { careNavigators: 0 };
    expect(runRule('careNavigatorRefs', counter)).toEqual([]);
    expect(counter.careNavigators).toBeGreaterThan(0);
    expect(storeDocument.gadgets.find((g) => g.name === 'Gadget A').careNavigatorId).toBe(CARE_NAVIGATOR_ID);
    // The rule refuses a Care Navigator ID under another name and a careNavigatorId that is not one.
    expect(RULES.careNavigatorRefs({ navigatorId: CARE_NAVIGATOR_ID }, 'probe')).not.toEqual([]);
    expect(RULES.careNavigatorRefs({ assignedTo: CARE_NAVIGATOR_ID }, 'probe')).not.toEqual([]);
    expect(RULES.careNavigatorRefs({ careNavigatorId: 'USR-01JA4M2Q7X9K3T5V8B0C6D1E2F' }, 'probe')).not.toEqual([]);
  });

  // @spec DATA-NAME-009
  it('holds enumerated values as lower_snake_case keys, with error codes and audit action codes in their own formats', () => {
    expect(runRule('enumKeys')).toEqual([]);
    const errors = payloads.filter((p) => p.body?.error);
    expect(errors.length).toBeGreaterThanOrEqual(5);
    for (const { label, body } of errors) expect(body.error.code, label).toMatch(UPPER_SNAKE_RE);
    expect(storeDocument.auditEvents.length).toBeGreaterThan(0);
    for (const event of storeDocument.auditEvents) expect(event.action).toMatch(ACTION_CODE_RE);
  });

  // @spec DATA-NAME-010
  it('stores and transmits enumerated keys, never display labels', () => {
    expect(runRule('labels')).toEqual([]);
    for (const widget of storeDocument.widgets) expect(WIDGET_STATUSES).toContain(widget.status);
    expect(created.transition.body.data.status).toBe('active');
    for (const { body } of payloads) {
      const data = body?.data;
      if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.id === 'string' && data.id.startsWith('WID-')) {
        expect(WIDGET_STATUSES).toContain(data.status);
      }
    }
    const roles = new Set(TEST_USERS.map((u) => u.role));
    for (const event of storeDocument.auditEvents) {
      if (event.actorRole !== null) expect(roles.has(event.actorRole)).toBe(true);
      expect(['user', 'job', 'seed', 'system']).toContain(event.source);
    }
    const activated = storeDocument.auditEvents.find((e) => e.action === 'widget.activated');
    expect(activated.details).toEqual({ from: 'draft', to: 'active' });
  });
});
