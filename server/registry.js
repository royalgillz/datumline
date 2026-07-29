// Component registration (data-platform design: Module Map, Component
// registration, `server/registry.js`).
//
// createRegistry() returns the platform that every component's
// register(platform) receives. A registration call throws at once, naming the
// component and the entry, for a duplicate collection, prefix, action, query,
// job, validation code, commit check code or section default, an unknown action kind or bulkMode, a bulkMode on an
// action that is not a collection action, an action or query name that is
// not camelCase, a prefix that is not upper-case letters, a restoreAction on
// a collection that is not soft-deletable, and an action schema the request
// rules cannot hold (checkActionSchema). platform.use(name) returns a function
// that calls the provided function once the assembly has resolved its names,
// so a sibling that registers later still satisfies it; notif.notify is
// handed only to the data component (and NOTIF itself).

import { registerCodes } from './http/errors.js';

const CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;
const PROVIDED_NAME = /^[a-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;
const PREFIX_FORMAT = /^[A-Z]+$/;
const ACTION_KINDS = new Set(['create', 'record', 'collection']);
const BULK_MODES = new Set(['all_or_nothing', 'per_item']);
const SEVERITIES = new Set(['blocking', 'warning']);
const NOTIFY_NAME = 'notif.notify';

/** The map key of an action or query. */
function keyOf(collection, name) {
  return `${collection}/${name}`;
}

/**
 * Error codes already handed to errors.js in this process. errors.js keeps
 * its table in module state, so several servers assembled in one process
 * (tests) register the same component codes once; a second registration of
 * the same code with the same owner and status is the same declaration.
 */
const processCodes = new Map();

function componentLabel(componentKey, owner) {
  if (componentKey) return `The ${componentKey} component`;
  if (owner) return `The ${owner} component`;
  return 'A component';
}

function fail(componentKey, owner, text) {
  return new Error(`${componentLabel(componentKey, owner)} ${text}`);
}

/**
 * Record envelope fields a request body never carries as record content
 * (DATA-ENV-002, DATA-STORE-024): the server stamps them, and no API accepts
 * a whole record.
 */
export const ENVELOPE_INPUT_FIELDS = Object.freeze(['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted']);

/** The object shape of a zod schema (through optional, nullable, default and pipe wrappers), or null. */
export function objectShapeOf(schema) {
  let current = schema;
  for (let depth = 0; depth < 10 && current && typeof current === 'object'; depth += 1) {
    if (current.shape && typeof current.shape === 'object') return current.shape;
    const def = current._zod?.def;
    if (!def) return null;
    if (['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional'].includes(def.type)) current = def.innerType;
    else if (def.type === 'pipe') current = def.in;
    else return null;
  }
  return null;
}

/** The element schema of a zod array schema (through the same wrappers), or null. */
function arrayElementOf(schema) {
  let current = schema;
  for (let depth = 0; depth < 10 && current && typeof current === 'object'; depth += 1) {
    const def = current._zod?.def;
    if (!def) return null;
    if (def.type === 'array') return def.element ?? current.element ?? null;
    if (['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional'].includes(def.type)) current = def.innerType;
    else if (def.type === 'pipe') current = def.in;
    else return null;
  }
  return null;
}

/** The item shape of a body `{ items: [{ id, baseVersion, ... }] }`, or null. */
export function bulkItemShapeOf(schema) {
  const shape = objectShapeOf(schema);
  if (!shape || !shape.items) return null;
  const element = arrayElementOf(shape.items);
  const itemShape = element ? objectShapeOf(element) : null;
  return itemShape && 'id' in itemShape && 'baseVersion' in itemShape ? itemShape : null;
}

/**
 * Refuses an action schema the platform's request rules cannot hold:
 *   - a collection action whose body is a list of { id, baseVersion } items
 *     without a bulkMode (DATA-CONC-006), and a bulkMode action whose items
 *     are not { id, baseVersion, ... } (DATA-CONC-001);
 *   - a record action whose body schema declares no baseVersion (DATA-CONC-001);
 *   - a body that takes a record envelope field as content: at the top level,
 *     or in a bulk item beside its id (DATA-ENV-002, DATA-STORE-024).
 * Only schemas whose object shape can be read are checked here; the action
 * entry checks every request body at run time as well.
 */
// @spec DATA-CONC-001, DATA-CONC-006, DATA-ENV-002, DATA-STORE-024
function checkActionSchema(componentKey, label, kind, bulkMode, schema) {
  const shape = objectShapeOf(schema);
  if (!shape) return;
  const itemShape = bulkItemShapeOf(schema);
  if (kind === 'collection' && !bulkMode && itemShape) {
    throw fail(componentKey, null, `cannot register action ${label}: its body is a list of { id, baseVersion } items, so it is a bulk action and must declare bulkMode all_or_nothing or per_item.`);
  }
  if (bulkMode && !itemShape) {
    throw fail(componentKey, null, `cannot register action ${label}: a ${bulkMode} bulk action takes { items: [{ id, baseVersion, ... }] }.`);
  }
  if (kind === 'record' && !('baseVersion' in shape)) {
    throw fail(componentKey, null, `cannot register action ${label}: a record action's body carries baseVersion.`);
  }
  const envelopeAtTop = ENVELOPE_INPUT_FIELDS.filter((field) => field in shape);
  const envelopeInItems = itemShape ? ENVELOPE_INPUT_FIELDS.filter((field) => field !== 'id' && field in itemShape) : [];
  if (envelopeAtTop.length > 0 || envelopeInItems.length > 0) {
    const named = [...envelopeAtTop, ...envelopeInItems.map((f) => `items[].${f}`)].join(', ');
    throw fail(componentKey, null, `cannot register action ${label}: its body takes the record envelope field ${named}, which the server sets; no API accepts a whole record.`);
  }
}

/** A registration option that is a function or absent (null). */
function optionalFunction(componentKey, owner, collection, option, value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'function') throw fail(componentKey, owner, `cannot register collection ${collection}: its ${option} option is not a function.`);
  return value;
}

/** The `filters` option: `{ <param>: { arrayField } }`, frozen (Registration options: `filters`). */
function arrayFilters(componentKey, owner, collection, value) {
  if (value === undefined || value === null) return Object.freeze({});
  const entries = typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
  if (!entries || entries.some(([param, f]) => !CAMEL_CASE.test(param) || typeof f?.arrayField !== 'string' || f.arrayField === '')) {
    throw fail(componentKey, owner, `cannot register collection ${collection}: its filters option maps a camelCase query parameter to { arrayField }.`);
  }
  return Object.freeze(Object.fromEntries(entries.map(([param, f]) => [param, Object.freeze({ arrayField: f.arrayField })])));
}

function freezeList(value) {
  return Object.freeze(Array.isArray(value) ? [...value] : []);
}

function freezeMap(value) {
  return Object.freeze(value && typeof value === 'object' ? { ...value } : {});
}

/**
 * Creates an empty registry.
 * @param {{ config?: object, fs?: object }} [options] the server config and the fs/promises-compatible
 *   adapter of the assembly, offered to components as platform.config and platform.fs
 */
// @spec DATA-SEAM-007, DATA-SEAM-010, DATA-SEAM-011
export function createRegistry({ config = null, fs = null } = {}) {
  const collections = new Map();
  const prefixes = new Map();
  const errorCodeEntries = [];
  const actions = new Map();
  const queries = new Map();
  const routeEntries = [];
  const jobs = new Map();
  const validations = new Map();
  const healthSections = [];
  const healthConditions = [];
  const backupHooks = [];
  const commitChecks = new Map();
  const sectionDefaultEntries = new Map();
  const provided = new Map();
  const uses = [];
  let resolved = false;

  // --- registration calls, each taking the calling component's key -------

  function collection(componentKey, name, options = {}) {
    const owner = options.owner ?? null;
    if (typeof name !== 'string' || !CAMEL_CASE.test(name)) {
      throw fail(componentKey, owner, `cannot register collection ${JSON.stringify(name)}: a collection name is camelCase.`);
    }
    if (collections.has(name)) {
      const first = collections.get(name);
      throw fail(componentKey, owner, `cannot register collection ${name}: ${componentLabel(first.component, first.owner).replace(/^The /, 'the ')} already registered it.`);
    }
    const appendOnly = options.appendOnly;
    if (appendOnly && typeof appendOnly === 'object' && !Array.isArray(appendOnly)) {
      const mutable = appendOnly.mutableFields;
      if (!Array.isArray(mutable) || mutable.some((f) => typeof f !== 'string' || f.length === 0 || f === 'id')) {
        throw fail(componentKey, owner, `cannot register collection ${name}: appendOnly.mutableFields lists the top-level field names that may change, never id.`);
      }
    }
    if (options.restoreAction !== undefined && options.restoreAction !== null) {
      if (!options.softDelete || typeof options.restoreAction !== 'string' || !CAMEL_CASE.test(options.restoreAction)) {
        throw fail(componentKey, owner, `cannot register collection ${name}: restoreAction names the camelCase restore action of a soft-deletable collection.`);
      }
    }
    const entry = Object.freeze({
      name,
      owner,
      schema: options.schema ?? null,
      idKind: options.idKind ?? null,
      softDelete: Boolean(options.softDelete),
      appendOnly:
        appendOnly && typeof appendOnly === 'object' ? Object.freeze({ mutableFields: Object.freeze([...appendOnly.mutableFields]) }) : Boolean(appendOnly),
      envelope: options.envelope !== false,
      appendOnlyArrays: freezeList(options.appendOnlyArrays),
      immutableElements: freezeMap(options.immutableElements),
      embeddedArrays: freezeList(options.embeddedArrays),
      naturalKeys: freezeList(options.naturalKeys),
      references: freezeMap(options.references),
      restoreAction: options.restoreAction ?? null,
      reads: Boolean(options.reads),
      timeField: options.timeField ?? 'createdAtIso',
      defaults: optionalFunction(componentKey, owner, name, 'defaults', options.defaults),
      filters: arrayFilters(componentKey, owner, name, options.filters),
      decorate: optionalFunction(componentKey, owner, name, 'decorate', options.decorate),
      component: componentKey ?? null,
    });
    collections.set(name, entry);
    return entry;
  }

  function prefix(componentKey, value, options = {}) {
    const owner = options.owner ?? null;
    if (typeof value !== 'string' || !PREFIX_FORMAT.test(value)) {
      throw fail(componentKey, owner, `cannot register ID prefix ${JSON.stringify(value)}: a prefix is upper-case letters (DATA-ID-012).`);
    }
    if (prefixes.has(value)) {
      throw fail(componentKey, owner, `cannot register ID prefix ${value}: it is already registered by ${prefixes.get(value).owner ?? 'another component'}.`);
    }
    const entry = Object.freeze({ prefix: value, owner, record: options.record ?? null, component: componentKey ?? null });
    prefixes.set(value, entry);
    return entry;
  }

  function errorCodes(componentKey, owner, codes = []) {
    const fresh = [];
    for (const entry of codes) {
      const code = entry?.code;
      const status = entry?.status;
      if (errorCodeEntries.some((e) => e.code === code)) {
        throw fail(componentKey, owner, `cannot register error code ${code}: it is already registered in this assembly.`);
      }
      const known = processCodes.get(code);
      if (known) {
        if (known.owner !== owner || known.status !== status) {
          throw fail(componentKey, owner, `cannot register error code ${code}: ${known.owner} already registered it with status ${known.status}.`);
        }
      } else {
        fresh.push({ code, status });
      }
    }
    if (fresh.length > 0) {
      try {
        registerCodes(owner, fresh);
      } catch (error) {
        throw fail(componentKey, owner, `cannot register its error codes (${fresh.map((c) => c.code).join(', ')}): ${error.message}`);
      }
      for (const { code, status } of fresh) processCodes.set(code, { owner, status });
    }
    for (const entry of codes) errorCodeEntries.push(Object.freeze({ owner, code: entry.code, status: entry.status, component: componentKey ?? null }));
  }

  function action(componentKey, spec = {}) {
    const { collection: coll, name, kind, bulkMode } = spec;
    const label = `${coll}.${name}`;
    if (typeof name !== 'string' || !CAMEL_CASE.test(name)) {
      throw fail(componentKey, null, `cannot register action ${JSON.stringify(name)} on ${coll}: an action name is a camelCase verb.`);
    }
    if (!ACTION_KINDS.has(kind)) {
      throw fail(componentKey, null, `cannot register action ${label}: its kind ${JSON.stringify(kind)} is not create, record or collection.`);
    }
    if (bulkMode !== undefined && bulkMode !== null) {
      if (!BULK_MODES.has(bulkMode)) {
        throw fail(componentKey, null, `cannot register action ${label}: its bulkMode ${JSON.stringify(bulkMode)} is not all_or_nothing or per_item.`);
      }
      if (kind !== 'collection') {
        throw fail(componentKey, null, `cannot register action ${label}: a bulkMode belongs only on a collection action, and this action is a ${kind} action.`);
      }
    }
    if (typeof spec.handler !== 'function') {
      throw fail(componentKey, null, `cannot register action ${label}: it has no handler function.`);
    }
    checkActionSchema(componentKey, label, kind, bulkMode ?? null, spec.schema ?? null);
    const key = keyOf(coll, name);
    if (actions.has(key)) throw fail(componentKey, null, `cannot register action ${label}: it is already registered.`);
    const entry = Object.freeze({
      collection: coll,
      name,
      kind,
      schema: spec.schema ?? null,
      bulkMode: bulkMode ?? null,
      attemptChanging: Boolean(spec.attemptChanging),
      handler: spec.handler,
      component: componentKey ?? null,
    });
    actions.set(key, entry);
    return entry;
  }

  function query(componentKey, spec = {}) {
    const { collection: coll, name } = spec;
    const label = `${coll}.${name}`;
    if (typeof name !== 'string' || !CAMEL_CASE.test(name)) {
      throw fail(componentKey, null, `cannot register query ${JSON.stringify(name)} on ${coll}: a query name is a camelCase verb.`);
    }
    if (typeof spec.handler !== 'function') throw fail(componentKey, null, `cannot register query ${label}: it has no handler function.`);
    const key = keyOf(coll, name);
    if (queries.has(key)) throw fail(componentKey, null, `cannot register query ${label}: it is already registered.`);
    const entry = Object.freeze({ collection: coll, name, schema: spec.schema ?? null, handler: spec.handler, component: componentKey ?? null });
    queries.set(key, entry);
    return entry;
  }

  function routes(componentKey, build, options = {}) {
    if (typeof build !== 'function') throw fail(componentKey, null, 'cannot register routes: the route builder is not a function.');
    const entry = Object.freeze({ build, public: Boolean(options?.public), component: componentKey ?? null });
    routeEntries.push(entry);
    return entry;
  }

  function job(componentKey, spec = {}) {
    const { name, owner = null } = spec;
    if (typeof name !== 'string' || name.length === 0) throw fail(componentKey, owner, 'cannot register a job without a name.');
    if (jobs.has(name)) throw fail(componentKey, owner, `cannot register job ${name}: it is already registered.`);
    if (typeof spec.run !== 'function') throw fail(componentKey, owner, `cannot register job ${name}: it has no run function.`);
    const entry = Object.freeze({
      name,
      owner,
      everyMs: spec.everyMs ?? null,
      triggers: freezeList(spec.triggers),
      run: spec.run,
      component: componentKey ?? null,
    });
    jobs.set(name, entry);
    return entry;
  }

  function validation(componentKey, spec = {}) {
    const { code, owner = null, check, startupSeverity } = spec;
    if (typeof code !== 'string' || code.length === 0) throw fail(componentKey, owner, 'cannot register a validation check without a code.');
    if (validations.has(code)) throw fail(componentKey, owner, `cannot register validation code ${code}: it is already registered.`);
    if (typeof check !== 'function') throw fail(componentKey, owner, `cannot register validation code ${code}: it has no check function.`);
    if (!SEVERITIES.has(startupSeverity)) {
      throw fail(componentKey, owner, `cannot register validation code ${code}: its startup severity ${JSON.stringify(startupSeverity)} is not blocking or warning.`);
    }
    const entry = Object.freeze({ code, owner, check, startupSeverity, component: componentKey ?? null });
    validations.set(code, entry);
    return entry;
  }

  function healthSection(componentKey, name, read) {
    if (typeof read !== 'function') throw fail(componentKey, null, `cannot register health section ${name}: it has no read function.`);
    const entry = Object.freeze({ name, read, owner: componentKey ? componentKey.toUpperCase() : null, component: componentKey ?? null });
    healthSections.push(entry);
    return entry;
  }

  function healthCondition(componentKey, name, read) {
    if (typeof read !== 'function') throw fail(componentKey, null, `cannot register health condition ${name}: it has no read function.`);
    const entry = Object.freeze({ name, read, owner: componentKey ? componentKey.toUpperCase() : null, component: componentKey ?? null });
    healthConditions.push(entry);
    return entry;
  }

  // Resolved by collection name at commit, so `collection` may be registered later or never (Commit checks).
  // @spec DATA-SEAM-013
  function commitCheck(componentKey, spec = {}) {
    const { code, owner = null, collection: coll, check } = spec;
    if (typeof code !== 'string' || code.length === 0) throw fail(componentKey, owner, 'cannot register a commit check without a code.');
    if (commitChecks.has(code)) throw fail(componentKey, owner, `cannot register commit check ${code}: it is already registered.`);
    if (typeof coll !== 'string' || coll.length === 0) throw fail(componentKey, owner, `cannot register commit check ${code}: it names no collection.`);
    if (typeof check !== 'function') throw fail(componentKey, owner, `cannot register commit check ${code}: it has no check function.`);
    const entry = Object.freeze({ code, owner, collection: coll, check, component: componentKey ?? null });
    commitChecks.set(code, entry);
    return entry;
  }

  // Resolved by collection name at read time, so the collection may be registered before or after (Registration options).
  // @spec DATA-API-042
  function sectionDefaults(componentKey, coll, section, fn) {
    if (typeof coll !== 'string' || coll === '' || typeof section !== 'string' || section === '') {
      throw fail(componentKey, null, 'cannot register section defaults: name the collection and the section.');
    }
    if (typeof fn !== 'function') throw fail(componentKey, null, `cannot register section defaults for ${coll}.${section}: it has no function.`);
    const key = keyOf(coll, section);
    const first = sectionDefaultEntries.get(key);
    if (first) {
      throw fail(componentKey, null, `cannot register section defaults for ${coll}.${section}: ${componentLabel(first.component, null).replace(/^The /, 'the ')} already registered them.`);
    }
    const entry = Object.freeze({ collection: coll, section, fn, component: componentKey ?? null });
    sectionDefaultEntries.set(key, entry);
    return entry;
  }

  /**
   * A record as the standard reads return it before projection: the
   * collection's `defaults`, then each registered section default while that
   * section is undefined. The committed record is never changed (it is
   * deep-frozen); the result is a copy that is never stored.
   */
  // @spec DATA-API-039
  function withReadDefaults(coll, record) {
    if (record == null) return record;
    const defaults = collections.get(coll)?.defaults ?? null;
    let result = defaults ? defaults(record) : record;
    for (const entry of sectionDefaultEntries.values()) {
      if (entry.collection !== coll || result[entry.section] !== undefined) continue;
      if (result === record) result = { ...record };
      result[entry.section] = entry.fn(result);
    }
    return result;
  }

  // @spec DATA-SEAM-013
  function backupHook(componentKey, run) {
    if (typeof run !== 'function') throw fail(componentKey, null, 'cannot register a backup hook: it is not a function.');
    const entry = Object.freeze({ run, owner: componentKey ?? null });
    backupHooks.push(entry);
    return entry;
  }

  function provide(componentKey, name, fn) {
    if (typeof name !== 'string' || !PROVIDED_NAME.test(name)) {
      throw fail(componentKey, null, `cannot provide ${JSON.stringify(name)}: a provided name is <componentKey>.<functionName>.`);
    }
    if (typeof fn !== 'function') throw fail(componentKey, null, `cannot provide ${name}: it is not a function.`);
    if (provided.has(name)) throw fail(componentKey, null, `cannot provide ${name}: it is already provided.`);
    provided.set(name, { fn, component: componentKey ?? null });
  }

  // @spec DATA-REPO-013
  function use(componentKey, name) {
    if (typeof name !== 'string' || !PROVIDED_NAME.test(name)) {
      throw fail(componentKey, null, `cannot use ${JSON.stringify(name)}: a provided name is <componentKey>.<functionName>.`);
    }
    // DATA-REPO-013: only the data platform calls NOTIF's notify (once per
    // transaction, from the unit of work); every other component queues
    // requests through tx.requestNotifications.
    if (name === NOTIFY_NAME && componentKey && componentKey !== 'data' && componentKey !== 'notif') {
      throw fail(componentKey, null, `cannot use ${NOTIFY_NAME}: handlers queue notification requests with tx.requestNotifications.`);
    }
    uses.push(Object.freeze({ name, component: componentKey ?? null }));
    const call = function usedSibling(...args) {
      const entry = provided.get(name);
      if (!entry) {
        const providerKey = name.split('.')[0];
        throw new Error(`${componentLabel(componentKey, null)} called ${name}, but the ${providerKey} component does not provide it.`);
      }
      return entry.fn.apply(this, args);
    };
    Object.defineProperty(call, 'name', { value: name });
    return call;
  }

  // --- the platform object a component receives ---------------------------

  function platformFor(componentKey) {
    return {
      config,
      fs,
      componentKey: componentKey ?? null,
      collection: (name, options) => collection(componentKey, name, options),
      prefix: (value, options) => prefix(componentKey, value, options),
      errorCodes: (owner, codes) => errorCodes(componentKey, owner, codes),
      action: (spec) => action(componentKey, spec),
      query: (spec) => query(componentKey, spec),
      routes: (build, options) => routes(componentKey, build, options),
      job: (spec) => job(componentKey, spec),
      validation: (spec) => validation(componentKey, spec),
      healthSection: (name, read) => healthSection(componentKey, name, read),
      healthCondition: (name, read) => healthCondition(componentKey, name, read),
      commitCheck: (spec) => commitCheck(componentKey, spec),
      backupHook: (run) => backupHook(componentKey, run),
      sectionDefaults: (coll, section, fn) => sectionDefaults(componentKey, coll, section, fn),
      provide: (name, fn) => provide(componentKey, name, fn),
      use: (name) => use(componentKey, name),
    };
  }

  /**
   * Checks every platform.use name against the provided functions. Throws an
   * Error naming the using component's key and the providing component's key
   * (the part of the name before the first dot) for the first name nobody
   * provided.
   * @param {string[]} assembledKeys the keys of the components in the assembly
   */
  function resolveUses(assembledKeys = []) {
    const assembled = new Set(assembledKeys);
    for (const { name, component } of uses) {
      if (provided.has(name)) continue;
      const providerKey = name.split('.')[0];
      const user = component ?? 'unknown';
      if (!assembled.has(providerKey)) {
        throw new Error(
          `The ${user} component uses ${name}, but the ${providerKey} component is not assembled. Add the ${providerKey} component, or a stub for it, to the components passed to createServer.`,
        );
      }
      throw new Error(`The ${user} component uses ${name}, but the ${providerKey} component does not provide it.`);
    }
    resolved = true;
  }

  const reads = {
    collections: () => [...collections.values()],
    collectionFor: (name) => collections.get(name) ?? null,
    prefixes: () => [...prefixes.values()],
    prefixFor: (value) => prefixes.get(value) ?? null,
    errorCodeList: () => [...errorCodeEntries],
    actions: () => [...actions.values()],
    actionFor: (coll, name) => actions.get(keyOf(coll, name)) ?? null,
    queries: () => [...queries.values()],
    queryFor: (coll, name) => queries.get(keyOf(coll, name)) ?? null,
    routeBuilders: () => [...routeEntries],
    jobs: () => [...jobs.values()],
    validations: () => [...validations.values()],
    healthSections: () => [...healthSections],
    healthConditions: () => [...healthConditions],
    commitChecks: () => [...commitChecks.values()],
    backupHooks: () => [...backupHooks],
    sectionDefaultList: () => [...sectionDefaultEntries.values()],
    withReadDefaults,
    uses: () => [...uses],
    /** The provided function under a name, or null. */
    provided: (name) => provided.get(name)?.fn ?? null,
  };

  const unscoped = platformFor(null);

  return {
    ...unscoped,
    ...reads,
    /** The platform a component receives during assembly. */
    forComponent: (componentKey) => ({
      ...platformFor(componentKey),
      ...reads,
      // DATA-REPO-013: NOTIF's notify is not handed to other components.
      provided: (name) => (name === NOTIFY_NAME && componentKey !== 'data' && componentKey !== 'notif' ? null : reads.provided(name)),
    }),
    resolveUses,
    isResolved: () => resolved,
  };
}
