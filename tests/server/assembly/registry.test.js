// @vitest-environment node
// Component registration (sub-slice 2a; data-platform design: Module Map,
// Component registration and `server/registry.js`).
//
// Each component contributes its collections, ID prefixes, error codes,
// actions, queries, routes, jobs, validation checks and health sections and
// conditions only through its own register(platform). createServer assembles
// only the components it is given, in the order data, iam, mdata, sla, eval,
// recur, notif. A component that uses a sibling function the assembly does not
// provide makes createServer fail at startup with an error naming both
// components, never silently.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - collections(), jobs() and validations() return an array of entries, a
//     Map or a plain object keyed by name (entriesOf below reads all three),
//     and an entry carries its declared options at the top level or under
//     `options` (optionOf);
//   - actionFor(collection, name) returns the declared action, or a falsy
//     value for an action nobody declared;
//   - platform.use(name) may be called inside register(); the name is resolved
//     after every component of the assembly has registered, so a sibling that
//     registers later in the order still satisfies it;
//   - a missing sibling rejects createServer with an Error whose message names
//     the using component's key and the key of the component the function
//     belongs to (the part of the name before the first dot);
//   - the data component reaches IAM and NOTIF functions through
//     platform.use, so assembling it alone fails like any other missing
//     sibling;
//   - an unknown route answers 404 NOT_FOUND in the error envelope.
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { register as registerData } from '../../../server/components/data.js';
import { createRegistry } from '../../../server/registry.js';

import { expectErrorEnvelope, expectNoEmDash, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, createStubNotify, FIXTURE_OWNER, FIXTURE_KEY } from '../../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds } from '../../helpers/server/record-builders.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';

const REGISTRATION_CALLS = [
  'collection',
  'prefix',
  'errorCodes',
  'action',
  'query',
  'routes',
  'job',
  'validation',
  'healthSection',
  'healthCondition',
  'provide',
  'use',
];
const READ_CALLS = ['collections', 'actionFor', 'jobs', 'validations'];
const PRODUCTION_ORDER = ['data', 'iam', 'mdata', 'sla', 'eval', 'recur', 'notif'];

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

function entriesOf(value, keyField) {
  if (value instanceof Map) return [...value.entries()];
  if (Array.isArray(value)) return value.map((entry) => [entry[keyField] ?? entry.name, entry]);
  return Object.entries(value ?? {});
}

function namesOf(value, keyField = 'name') {
  return entriesOf(value, keyField).map(([name]) => name);
}

function entryOf(value, name, keyField = 'name') {
  const found = entriesOf(value, keyField).find(([key]) => key === name);
  return found ? found[1] : undefined;
}

function optionOf(entry, key) {
  if (entry && key in entry) return entry[key];
  return entry?.options?.[key];
}

/** Wraps a component so each register call is recorded with its platform. */
function spied(component, log) {
  return {
    ...component,
    key: component.key,
    register(platform) {
      log.push({ key: component.key, platform });
      return component.register(platform);
    },
  };
}

/** A component under a production key that uses one sibling function. */
function userOf(siblingFunction, key = 'eval') {
  return {
    key,
    register(platform) {
      platform.use(siblingFunction);
    },
  };
}

async function startupFailure(opts) {
  try {
    await startTestServer(opts);
  } catch (error) {
    return error;
  }
  throw new Error('Expected createServer to fail at startup.');
}

/** A store without the fixture's collections, for assemblies without it. */
function storeWithoutFixture() {
  return buildDocument({}, { fixtureCollections: false });
}

// ---------------------------------------------------------------------------

describe('createRegistry()', () => {
  // @spec DATA-SEAM-007
  it('offers every registration call and the read calls', () => {
    const registry = createRegistry();
    for (const call of [...REGISTRATION_CALLS, ...READ_CALLS]) expect(typeof registry[call], call).toBe('function');
  });

  // @spec DATA-SEAM-007
  it('holds nothing until a component registers', () => {
    const registry = createRegistry();
    expect(namesOf(registry.collections())).toEqual([]);
    expect(namesOf(registry.jobs())).toEqual([]);
    expect(namesOf(registry.validations(), 'code')).toEqual([]);
    expect(registry.actionFor('widgets', 'update')).toBeFalsy();
  });

  // @spec DATA-SEAM-007
  it('receives DATA\'s own collections and jobs through the data component\'s register(platform)', () => {
    const registry = createRegistry();
    registerData(registry);
    const collections = namesOf(registry.collections());
    expect(collections).toEqual(expect.arrayContaining(['auditEvents', 'idempotencyRecords']));
    expect(collections).not.toContain('widgets');
    expect(namesOf(registry.jobs())).toEqual(expect.arrayContaining(['store.backup', 'idempotency.prune']));
  });

  // @spec DATA-SEAM-007
  it('receives the fixture\'s collections with their declared options', () => {
    const registry = createRegistry();
    createFixtureComponent().register(registry);
    const widgets = entryOf(registry.collections(), 'widgets');
    expect(widgets).toBeDefined();
    expect(optionOf(widgets, 'owner')).toBe(FIXTURE_OWNER);
    expect(optionOf(widgets, 'softDelete')).toBe(true);
    expect(optionOf(widgets, 'appendOnlyArrays')).toEqual(['notes']);
    expect(optionOf(widgets, 'naturalKeys')).toEqual(['code']);
    expect(optionOf(widgets, 'references')).toEqual({ parentWidgetId: 'widgets' });
    const gadgets = entryOf(registry.collections(), 'gadgets');
    expect(optionOf(gadgets, 'softDelete')).toBe(false);
    expect(optionOf(gadgets, 'references')).toEqual({ widgetId: 'widgets' });
  });

  // @spec DATA-SEAM-007
  it('receives the fixture\'s actions, job and validation check', () => {
    const registry = createRegistry();
    createFixtureComponent({ validationSeverity: 'blocking', jobEveryMs: 30000 }).register(registry);

    const update = registry.actionFor('widgets', 'update');
    expect(update).toBeTruthy();
    expect(optionOf(update, 'kind')).toBe('record');
    expect(typeof optionOf(update, 'handler')).toBe('function');
    expect(optionOf(registry.actionFor('widgets', 'bulkTagAll'), 'bulkMode')).toBe('all_or_nothing');
    expect(optionOf(registry.actionFor('widgets', 'bulkTagEach'), 'bulkMode')).toBe('per_item');
    expect(optionOf(registry.actionFor('gadgets', 'create'), 'kind')).toBe('create');
    expect(registry.actionFor('widgets', 'launch')).toBeFalsy();
    expect(registry.actionFor('gadgets', 'update')).toBeFalsy();

    const tick = entryOf(registry.jobs(), 'fixture.tick');
    expect(tick).toBeDefined();
    expect(optionOf(tick, 'owner')).toBe(FIXTURE_OWNER);
    expect(optionOf(tick, 'everyMs')).toBe(30000);
    expect(optionOf(tick, 'triggers')).toEqual(['widgets']);

    const check = entryOf(registry.validations(), 'FIXTURE_SIBLING_FILE', 'code');
    expect(check).toBeDefined();
    expect(optionOf(check, 'owner')).toBe(FIXTURE_OWNER);
    expect(optionOf(check, 'startupSeverity')).toBe('blocking');
    expect(typeof optionOf(check, 'check')).toBe('function');
  });
});

describe('assembly by createServer', () => {
  // @spec DATA-SEAM-007
  it('calls each given component\'s register exactly once with the platform', async () => {
    const log = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    await startTestServer({
      iam,
      notify,
      fixture,
      components: [spied(dataComponent, log), spied(iam.component, log), spied(notify.component, log), spied(fixture, log)],
    });
    expect(log.map((entry) => entry.key).sort()).toEqual(['data', FIXTURE_KEY, 'iam', 'notif'].sort());
    for (const { key, platform } of log) {
      for (const call of REGISTRATION_CALLS) expect(typeof platform[call], `${key}: platform.${call}`).toBe('function');
    }
  });

  // @spec DATA-SEAM-007, DATA-SEAM-011
  it('registers production components in the order data, iam, mdata, sla, eval, recur, notif whatever the list order', async () => {
    const log = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    const quiet = (key) => ({ key, register() {} });
    await startTestServer({
      iam,
      notify,
      store: storeWithoutFixture(),
      components: [
        spied(notify.component, log),
        spied(quiet('recur'), log),
        spied(quiet('eval'), log),
        spied(quiet('sla'), log),
        spied(quiet('mdata'), log),
        spied(iam.component, log),
        spied(dataComponent, log),
      ],
    });
    expect(log.map((entry) => entry.key)).toEqual(PRODUCTION_ORDER);
  });

  // @spec DATA-SEAM-007
  it('serves a component\'s routes only when that component is assembled', async () => {
    const without = await startTestServer({
      store: storeWithoutFixture(),
      components: [dataComponent, createStubIam().component, createStubNotify().component],
    });
    const absent = await without.api.get('/api/widgets');
    expectErrorEnvelope(absent, { status: 404, code: 'NOT_FOUND' });
    const absentCreate = await without.api.create('widgets', { code: 'NOPE', name: 'Nobody registered widgets' });
    expectErrorEnvelope(absentCreate, { status: 404, code: 'NOT_FOUND' });

    const withFixture = await startTestServer();
    expectReadEnvelope(await withFixture.api.get('/api/widgets'), { list: true });
    const created = await withFixture.api.create('widgets', { code: 'YES1', name: 'Registered by the fixture' });
    expect(created.status).toBe(201);
  });

  // @spec DATA-SEAM-007, DATA-SEAM-011
  it('starts when a used sibling function is provided by a component that registers later in the order', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    // eval registers before recur in the production order, and uses a function recur provides.
    // (notif.notify is reachable only by the data platform, DATA-REPO-013.)
    const recur = { key: 'recur', register: (platform) => platform.provide('recur.onEvaluationChanged', () => undefined) };
    const server = await startTestServer({
      iam,
      notify,
      store: storeWithoutFixture(),
      components: [userOf('recur.onEvaluationChanged'), recur, dataComponent, iam.component, notify.component],
    });
    const health = await server.api.get('/api/health');
    expect(health.status).toBe(200);
  });
});

describe('missing sibling at startup', () => {
  // @spec DATA-SEAM-007
  it('fails when a used sibling component is not assembled, naming both components', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const error = await startupFailure({
      iam,
      notify,
      store: storeWithoutFixture(),
      components: [dataComponent, iam.component, notify.component, userOf('recur.onEvaluationChanged')],
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/\beval\b/);
    expect(error.message).toMatch(/\brecur\b/);
    expectNoEmDash(error.message);
  });

  // @spec DATA-SEAM-007
  it('fails when an assembled sibling does not provide the used function, naming both components', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    const error = await startupFailure({
      iam,
      notify,
      store: storeWithoutFixture(),
      components: [dataComponent, iam.component, notify.component, userOf('iam.canApproveEverything')],
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/\beval\b/);
    expect(error.message).toMatch(/\biam\b/);
    expectNoEmDash(error.message);
  });

  // @spec DATA-SEAM-007, DATA-SEAM-012
  it('fails when the data component\'s own siblings are left out, naming data and the missing component', async () => {
    const error = await startupFailure({
      store: storeWithoutFixture(),
      components: [dataComponent],
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/\bdata\b/);
    expect(error.message).toMatch(/\b(?:iam|notif)\b/);
    expectNoEmDash(error.message);
  });
});

describe('registration call errors', () => {
  const noop = async () => ({ primary: null });
  const anySchema = z.strictObject({});

  /**
   * A test component, registered after the fixture, that makes one invalid
   * registration call per case and records what each call throws, so the
   * assembly still starts and every case is checked on the call itself.
   */
  function probeComponent(outcomes) {
    const cases = [
      ['duplicate collection', 'widgets', (p) => p.collection('widgets', { owner: 'PROBE', schema: anySchema, idKind: 'WID', softDelete: false, appendOnly: false, appendOnlyArrays: [], immutableElements: {}, naturalKeys: [], references: {} })],
      ['duplicate prefix', 'WID', (p) => p.prefix('WID', { owner: 'PROBE', record: 'Probe widget' })],
      ['duplicate action', 'update', (p) => p.action({ collection: 'widgets', name: 'update', kind: 'record', schema: anySchema, handler: noop })],
      ['duplicate query', 'preview', (p) => p.query({ collection: 'widgets', name: 'preview', schema: anySchema, handler: noop })],
      ['duplicate job', 'fixture.tick', (p) => p.job({ name: 'fixture.tick', owner: 'PROBE', everyMs: 60000, triggers: [], run: noop })],
      ['duplicate validation code', 'FIXTURE_SIBLING_FILE', (p) => p.validation({ code: 'FIXTURE_SIBLING_FILE', owner: 'PROBE', check: () => [], startupSeverity: 'warning' })],
      ['unknown kind', 'polishSideways', (p) => p.action({ collection: 'widgets', name: 'polishSideways', kind: 'sideways', schema: anySchema, handler: noop })],
      ['unknown bulkMode', 'polishSometimes', (p) => p.action({ collection: 'widgets', name: 'polishSometimes', kind: 'collection', bulkMode: 'sometimes', schema: anySchema, handler: noop })],
      ['bulkMode on a record action', 'polishOne', (p) => p.action({ collection: 'widgets', name: 'polishOne', kind: 'record', bulkMode: 'per_item', schema: anySchema, handler: noop })],
      ['action name not camelCase', 'polish_now', (p) => p.action({ collection: 'widgets', name: 'polish_now', kind: 'record', schema: anySchema, handler: noop })],
      ['query name not camelCase', 'Preview-All', (p) => p.query({ collection: 'widgets', name: 'Preview-All', schema: anySchema, handler: noop })],
    ];
    return {
      key: 'probe',
      register(platform) {
        for (const [label, entry, call] of cases) {
          try {
            call(platform);
            outcomes.push({ label, entry, error: null });
          } catch (error) {
            outcomes.push({ label, entry, error });
          }
        }
      },
    };
  }

  // @spec DATA-SEAM-010
  it('throws from the registration call, naming the component and the entry, for each invalid registration', async () => {
    const outcomes = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    await startTestServer({ iam, notify, fixture, components: [dataComponent, iam.component, notify.component, fixture, probeComponent(outcomes)] });

    expect(outcomes).toHaveLength(11);
    for (const { label, entry, error } of outcomes) {
      expect(error, label).toBeInstanceOf(Error);
      expect(error.message, label).toMatch(/probe/i);
      expect(error.message, label).toContain(entry);
      expectNoEmDash(error.message);
    }
  });
});

describe('assembly order and use resolution', () => {
  // @spec DATA-SEAM-011
  it('registers data, iam, mdata, sla, eval, recur, notif, rpt, work, then other keys in the order given', async () => {
    const log = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    const quiet = (key) => ({ key, register() {} });
    await startTestServer({
      iam,
      notify,
      store: storeWithoutFixture(),
      components: [
        spied(quiet('zeta'), log),
        spied(quiet('work'), log),
        spied(notify.component, log),
        spied(quiet('alpha'), log),
        spied(quiet('rpt'), log),
        spied(quiet('recur'), log),
        spied(quiet('eval'), log),
        spied(quiet('sla'), log),
        spied(quiet('mdata'), log),
        spied(iam.component, log),
        spied(dataComponent, log),
      ],
    });
    expect(log.map((entry) => entry.key)).toEqual([...PRODUCTION_ORDER, 'rpt', 'work', 'zeta', 'alpha']);
  });

  // @spec DATA-SEAM-011
  it('resolves platform.use names only after every component has registered, so a later test component can provide them', async () => {
    const iam = createStubIam();
    const notify = createStubNotify();
    let useBeforeProvide = null;
    const user = {
      key: 'early',
      register(platform) {
        useBeforeProvide = platform.use('late.answer');
      },
    };
    const provider = {
      key: 'late',
      register(platform) {
        platform.provide('late.answer', (n) => n * 2);
      },
    };
    await startTestServer({ iam, notify, store: storeWithoutFixture(), components: [dataComponent, iam.component, notify.component, user, provider] });
    expect(typeof useBeforeProvide).toBe('function');
    expect(useBeforeProvide(21)).toBe(42);
  });
});

describe('the data component and its siblings', () => {
  const DATA_USES = [
    'iam.sessionMiddleware',
    'iam.canSee',
    'iam.canPerform',
    'iam.project',
    'iam.scopeFilter',
    'iam.userById',
    'iam.buildActor',
    'notif.notify',
  ];

  /** Wraps the data component so every platform.use name it asks for is recorded. */
  function recordingData(used) {
    return {
      key: 'data',
      register(platform) {
        const wrapped = Object.create(platform);
        wrapped.use = (name) => {
          used.push(name);
          return platform.use(name);
        };
        return dataComponent.register(wrapped);
      },
    };
  }

  /** The stub IAM component without one of its provided functions. */
  function iamWithout(iam, missing) {
    return {
      key: 'iam',
      register(platform) {
        const wrapped = Object.create(platform);
        wrapped.provide = (name, fn) => (name === missing ? undefined : platform.provide(name, fn));
        return iam.component.register(wrapped);
      },
    };
  }

  // @spec DATA-SEAM-012
  it('reaches every IAM and NOTIF function it needs through platform.use', async () => {
    const used = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    await startTestServer({ iam, notify, store: storeWithoutFixture(), components: [recordingData(used), iam.component, notify.component] });
    expect([...new Set(used)].sort()).toEqual(expect.arrayContaining([...DATA_USES].sort()));
    expect(used.filter((name) => !/^(iam|notif)\./.test(name))).toEqual([]);
  });

  // @spec DATA-SEAM-012
  it('fails at startup naming data and iam when IAM is not assembled, and data and notif when NOTIF is not', async () => {
    const noIam = await startupFailure({ store: storeWithoutFixture(), components: [dataComponent, createStubNotify().component] });
    expect(noIam.message).toMatch(/\bdata\b/);
    expect(noIam.message).toMatch(/\biam\b/);
    expectNoEmDash(noIam.message);

    const noNotif = await startupFailure({ store: storeWithoutFixture(), components: [dataComponent, createStubIam().component] });
    expect(noNotif.message).toMatch(/\bdata\b/);
    expect(noNotif.message).toMatch(/\bnotif\b/);
    expectNoEmDash(noNotif.message);
  });

  // @spec DATA-SEAM-012
  it('fails at startup when the assembled IAM lacks iam.buildActor', async () => {
    const iam = createStubIam();
    const error = await startupFailure({
      store: storeWithoutFixture(),
      components: [dataComponent, iamWithout(iam, 'iam.buildActor'), createStubNotify().component],
    });
    expect(error.message).toMatch(/\bdata\b/);
    expect(error.message).toMatch(/\biam\b/);
    expectNoEmDash(error.message);
  });
});
