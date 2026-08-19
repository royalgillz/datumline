// `npm run seed`: the seed generator (data-platform design: Starting Data:
// Archive and Seed > Seed generator; Module Map > Scripts
// `scripts/seed/generate.mjs`; Backups; Single-writer guarantee; slice 2
// decisions F2, F6, F7 and F8; 2h build contract, B1).
//
// generate({ seed, anchorIso, out, force, masterOnly, fs, components,
// buildPlan, log }) builds a fresh pilot store and IAM's credential file:
//
//   1. Refuse when the store file exists without `force`; with `force`, copy
//      it to `backups/data-<stamp>-preseed.json` first. Take the store lock.
//   2. Assemble the components (server/server.js `assemble`) over a memory
//      store, with the repository, the action entry, IAM started offline and
//      a runner on a simulated clock set to the anchor minus 13 weeks, every
//      ULID's random bits drawn from the seed PRNG.
//   3. Master data, each transaction with request ID `seed-<planVersion>-m<k>`
//      (k from 1 in order): the Administrator insert through IAM's create
//      handler under the system actor; then, as the seeded Administrator
//      through the action entry, the organization settings, rubrics L1 to
//      L10, HAVEN, SLA direct changes only for the subjects that differ from
//      what initializeProgramSla created (F7: the calendar's holiday years
//      and the breach category set), the flags and the five other users; the
//      credential transaction (`setPasswordHashes` for all six users);
//      HAVEN's activation; the Care Navigators; the snippet library; and the
//      organization default recurrence policy (RECUR's insertDefaultPolicy).
//      Every master record is created at the window start.
//   4. Unless `masterOnly`: the plan replay. Each step `n` advances the
//      clock and calls the action entry as the step role's seeded user with
//      `source: "seed"`, no session and request ID `seed-<planVersion>-<n>`,
//      then checks the step's declared outcomes; the four boundary jobs run
//      at every simulated 15-minute boundary up to the anchor.
//   5. Strict validation (every finding blocking; IAM's checks read the
//      credential document about to be written), `store.seeded`,
//      `meta.origin`, a fresh real-clock `storeEpoch`, then one atomic write
//      of the store file and the credential file through IAM's writer
//      (which removes sessions.json). A refusal or failure writes neither.
//
// The plan's own PRNG draws come first (buildPlan runs on a fresh PRNG of
// the seed, even for `masterOnly`), so the master data and IDs draw from
// the same continued sequence in both modes.
//
// CLI: node scripts/seed/generate.mjs [--seed <int>] [--anchor <iso>|now]
// [--out <path>] [--force] [--master-only]; exits 0 on success and 1 with
// the message on refusal or failure.
// Test data only: the seeded store is synthetic.
// @spec DATA-SEED-001, DATA-SEED-002, DATA-SEED-003, DATA-SEED-004, DATA-SEED-005, DATA-SEED-006, DATA-SEED-007, DATA-SEED-008, DATA-SEED-009, DATA-SEED-010, DATA-SEED-011, DATA-SEED-012, DATA-SEED-013, DATA-SEED-014, DATA-SEED-015, DATA-SEED-016, DATA-SEED-017, DATA-SEED-018, DATA-SEED-019, DATA-SEED-020, DATA-SEED-021, DATA-SEED-022, DATA-SEED-023, DATA-SEED-024, DATA-SEED-025, DATA-SEED-026, DATA-SEED-027, DATA-SEED-028, DATA-SEED-051, DATA-SEED-053, DATA-SEED-054, DATA-SEED-056, DATA-SEED-057
// @spec DATA-BACKUP-004, DATA-LOCK-003, DATA-START-019, DATA-STORE-004, IAM-SEED-001, IAM-SEED-002, IAM-STORE-018, MDATA-SEED-001, MDATA-SEED-002, MDATA-SEED-003, MDATA-SEED-005, MDATA-SEED-006, MDATA-SEED-008, SLA-SEED-001, SLA-SEED-002, RECUR-SEED-002, RECUR-SEED-003, EVAL-SEED-003

import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createManualClock } from '../../server/clock.js';
import { loadConfig } from '../../server/config.js';
import { PRODUCTION_COMPONENTS } from '../../server/components/index.js';
import { createIdempotency } from '../../server/http/idempotency.js';
import { createCredentialStore } from '../../server/iam/credential-store.js';
import { createCredentialWriter } from '../../server/iam/credential-writer.js';
import { createRunner } from '../../server/jobs/runner.js';
import { backupStamp } from '../../server/repo/backups.js';
import { writeFileAtomic } from '../../server/repo/json-store.js';
import { acquireLock, releaseLockAfter } from '../../server/repo/lockfile.js';
import { emptyDocument } from '../../server/repo/memory-store.js';
import { createRepository } from '../../server/repo/repository.js';
import { createUlid } from '../../server/repo/ulid.js';
import { runValidation } from '../../server/repo/validate-store.js';
import { createWriterQueue } from '../../server/repo/writer-queue.js';
import { assemble } from '../../server/server.js';
import { createActionEntry } from '../../server/services/action-entry.js';
import { insertDefaultPolicy } from '../../server/services/recurrence/policies.js';
import { usFederalHolidays } from '../../src/domain/calendars.js';
import { localDateOf } from '../../src/domain/dates.js';

import { GIVEN_NAMES, SURNAMES } from './names.js';
import { PHRASES, SNIPPETS } from './phrases.js';
import { buildPlan as planBuildPlan, CARE_NAVIGATOR_COUNT, PLAN_VERSION } from './plan.js';
import { createPrng } from './prng.js';

/** The reviewed master data, the generator's only input from the repository. */
// @spec DATA-EXTRACT-016
export const HAVEN_CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), 'haven-config.json');

/** The default PRNG seed and anchor (DATA-SEED-003, DATA-SEED-004). */
export const DEFAULT_SEED = 20261008;
export const DEFAULT_ANCHOR_ISO = '2026-10-08T16:00:00Z';

/** The simulated history: 13 weeks before the anchor (DATA-SEED-009). */
export const WINDOW_MS = 13 * 7 * 24 * 60 * 60 * 1000;

/** The jobs run at every simulated 15-minute boundary (DATA-SEED-019; no outbound channel is enabled). */
export const BOUNDARY_JOBS = Object.freeze(['sla.activations', 'sla.scan', 'recurrence.reconcile', 'notifications.reconcile-work']);
const BOUNDARY_MS = 15 * 60 * 1000;

const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });
const QUIET_LOGGER = Object.freeze({ info() {}, warn() {}, error() {}, debug() {} });

// ---------------------------------------------------------------------------
// Small helpers

async function exists(fs, path) {
  try {
    await fs.access(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function anchorMsOf(anchorIso) {
  if (anchorIso === 'now') return Date.now();
  const ms = Date.parse(String(anchorIso));
  if (!Number.isFinite(ms)) throw new Error(`The anchor must be an ISO 8601 instant or "now", but it is "${anchorIso}".`);
  return ms;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A failed action, as the operator reads it: code, message and failing paths. */
function describeFailure(error) {
  const code = error?.code ? `${error.code}: ` : '';
  const fields = error?.fields && Object.keys(error.fields).length > 0 ? ` Fields: ${JSON.stringify(error.fields)}` : '';
  const details = error?.details && Object.keys(error.details).length > 0 ? ` Details: ${JSON.stringify(error.details)}` : '';
  return `${code}${error?.message ?? String(error)}${fields}${details}`;
}

// ---------------------------------------------------------------------------
// The offline assembly

/**
 * The assembly the generator replays through: registry, memory-store
 * repository, offline IAM, runner and action entry, all on `clock`.
 */
async function openAssembly({ components, config, fs, clock, prng, windowStartIso }) {
  const registry = assemble(components, config, fs);
  const data = registry.provided('data.platform')?.();
  if (!data) throw new Error('The data component is missing from the components passed to the seed generator.');
  const startOffline = registry.provided('iam.startOffline');
  if (!startOffline) throw new Error('The iam component does not provide iam.startOffline, which the seed generator needs.');

  const collections = registry.collections().map((entry) => entry.name ?? entry.collection).filter((name) => typeof name === 'string');
  // The storeEpoch is replaced by a fresh real-clock ULID at the end (DATA-SEED-028).
  let current = emptyDocument({ storeEpoch: '00000000000000000000000000', nowIso: windowStartIso, collections });
  const store = {
    load: async () => current,
    write: async (document) => {
      current = document;
    },
  };
  const ulid = createUlid({ random: (array) => array.set(prng.bytes(array.length)) });
  const repo = await createRepository({ store, registry, clock, ulid, writer: createWriterQueue({ waitLimitMs: 600_000 }), notifyHook: data.notify, logger: QUIET_LOGGER });
  const iamOffline = await startOffline({ repo, clock, logger: QUIET_LOGGER });

  const newRunId = () => {
    const b = prng.bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const runner = createRunner({ repo, clock, notifyHook: data.notify, logger: QUIET_LOGGER, enabled: false, source: 'seed', newRunId });
  for (const job of registry.jobs()) runner.register({ name: job.name, owner: job.owner, everyMs: job.everyMs, triggers: [...job.triggers], run: job.run });
  const actionEntry = createActionEntry({ registry, repo, runner, iam: data.iam, idempotency: createIdempotency({ repo }), clock, logger: QUIET_LOGGER });

  return { registry, data, repo, runner, actionEntry, iamOffline, document: () => current };
}

// ---------------------------------------------------------------------------
// Master data (steps 2 and 3)

/** The calendar value of the Haven direct change: archived window, federal holidays of the anchor year and the years around it. */
function havenCalendarValue(sla, anchorIso) {
  const year = Number(localDateOf(anchorIso, sla.timezone).slice(0, 4));
  const holidays = [year - 1, year, year + 1].flatMap((y) => usFederalHolidays(y)).map(({ holidayDate, label }) => ({ holidayDate, label }));
  return {
    timezone: sla.timezone,
    businessStartLocal: sla.businessStartLocal,
    businessEndLocal: sla.businessEndLocal,
    workingDays: [...sla.workingDays],
    holidays,
    holidaysCoveredThroughDate: `${year + 1}-12-31`,
  };
}

function valueFields(record, fields) {
  return Object.fromEntries(fields.map((field) => [field, record?.[field]]));
}

/** Care Navigator names: distinct given name and surname pairs drawn from the PRNG. */
function careNavigatorNames(prng, count) {
  const names = [];
  while (names.length < count) {
    const name = `${prng.pick(GIVEN_NAMES)} ${prng.pick(SURNAMES)}`;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

// @spec DATA-ARCHIVE-005, DATA-EXTRACT-007, DATA-EXTRACT-014, MDATA-SEED-004, MDATA-SEED-007, SLA-SEED-004, RECUR-SEED-001
async function seedMasterData({ assembly, config, prng, anchorIso, planVersion }) {
  const { registry, repo, actionEntry, iamOffline, data } = assembly;
  let k = 0;
  const nextRequestId = () => `seed-${planVersion}-m${(k += 1)}`;
  const users = new Map(config.users.map((user) => [user.role, user]));
  const adminConfig = users.get('administrator');
  if (!adminConfig) throw new Error('haven-config.json holds no Administrator account.');

  // m1: the seeded Administrator, inserted through IAM's create handler under the system actor (F6).
  const createUser = registry.actionFor('users', 'create');
  const adminRequestId = nextRequestId();
  const { value: adminCreated } = await repo.transact(
    (tx) => createUser.handler(tx, { input: { name: adminConfig.name, email: adminConfig.email, role: 'administrator', programCodes: [] }, record: null, actor: SYSTEM_ACTOR }),
    { actor: { ...SYSTEM_ACTOR }, source: 'seed', requestId: adminRequestId, requireAudit: true },
  );
  const adminId = adminCreated.primary.id;

  /** Runs one master-data action as the seeded Administrator; resolves to the response data. */
  async function asAdmin(collection, name, input, targetId) {
    const requestId = nextRequestId();
    try {
      const result = await actionEntry.run({ collection, name, targetId, input, actorUserId: adminId, sessionId: null, provider: 'seed', source: 'seed', requestId });
      return result.body.data;
    } catch (error) {
      throw new Error(`Seed master-data step ${requestId} (${collection}.${name}) failed: ${describeFailure(error)}`);
    }
  }
  const versionOf = (collection, id) => repo.get(collection, id)?.version;

  await asAdmin('settings', 'updateOrganization', { baseVersion: versionOf('settings', 'settings'), organization: { ...config.organization } }, 'settings');

  for (const rubric of config.rubrics) {
    const created = await asAdmin('rubrics', 'create', { name: rubric.name, description: rubric.description ?? '' });
    if (created.code !== rubric.code) throw new Error(`Seed master data: rubric ${rubric.name} received code ${created.code}, expected ${rubric.code}.`);
  }

  const program = config.program;
  await asAdmin('programs', 'create', {
    programCode: program.code,
    name: program.name,
    description: program.description ?? '',
    timezone: program.timezone,
    rubrics: program.rubrics.map(({ code, weight }) => ({ rubricCode: code, weight })),
    classificationBands: program.classificationBands.map(({ key, minScore }) => ({ key, minScore })),
    encounterTypes: program.encounterTypes.map(({ label }) => ({ label })),
  });

  // SLA direct changes, one per subject whose archived value differs (F7).
  const reason = PHRASES.governanceReason[4];
  const calendar = repo.list('programCalendars', {}).find((c) => c.programCode === program.code);
  const calendarFields = ['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays', 'holidaysCoveredThroughDate'];
  const calendarValue = havenCalendarValue(config.sla, anchorIso);
  if (!deepEqual(valueFields(calendar, calendarFields), calendarValue)) {
    await asAdmin('slaConfigurationRequests', 'create', { programCode: program.code, subject: 'calendar', baseRevision: calendar.revision, proposedValue: calendarValue, requestReason: reason, activationLocal: null });
  }
  const slaConfig = repo.list('programSlaConfigs', {}).find((c) => c.programCode === program.code);
  if (!deepEqual(slaConfig.allowancesBusinessHours, config.sla.allowancesBusinessHours)) {
    await asAdmin('slaConfigurationRequests', 'create', {
      programCode: program.code,
      subject: 'sla_config',
      baseRevision: slaConfig.revision,
      proposedValue: { allowancesBusinessHours: config.sla.allowancesBusinessHours, alertPolicy: slaConfig.alertPolicy },
      requestReason: reason,
      activationLocal: null,
    });
  }
  const live = repo.list('breachCategories', {}).filter((c) => c.programCode === program.code);
  const reviewed = config.breachCategories;
  const operations = [];
  for (const category of reviewed) {
    if (category.kind === 'other') continue;
    if (!live.some((c) => c.label === category.label)) operations.push({ op: 'create', label: category.label });
  }
  for (const category of live) {
    if (category.kind === 'other' || !category.active) continue;
    if (!reviewed.some((c) => c.label === category.label)) operations.push({ op: 'deactivate', breachCategoryId: category.id });
  }
  if (operations.length > 0) {
    await asAdmin('breachCategoryChangeSets', 'create', { programCode: program.code, baseCategoriesRevision: repo.list('programSlaConfigs', {}).find((c) => c.programCode === program.code).breachCategoriesRevision, operations, requestReason: reason, activationLocal: null });
  }

  for (const flag of config.flags) {
    await asAdmin('flags', 'create', { code: flag.code, kind: flag.kind, name: flag.name, description: flag.description ?? flag.name, severity: flag.severity, relatedRubricCode: null, programCodes: [program.code] });
  }
  for (const user of config.users) {
    if (user.role === 'administrator') continue;
    await asAdmin('users', 'create', { name: user.name, email: user.email, role: user.role, programCodes: [...user.programCodes] });
  }

  // The credential transaction: every seeded user's archived hash, in one commit (DATA-SEED-057, IAM-SEED-005).
  const byEmail = new Map(repo.list('users', {}).map((u) => [u.email, u]));
  const items = config.users.map((user) => ({ userId: byEmail.get(user.email.toLowerCase()).id, passwordHash: user.passwordHash }));
  const adminActor = data.iam.buildActor(repo.get('users', adminId), { sessionId: null, provider: 'seed' });
  await repo.transact((tx) => iamOffline.credentialWriter.setPasswordHashes(tx, items), { actor: adminActor, source: 'seed', requestId: nextRequestId() });

  await asAdmin('programs', 'activate', { baseVersion: versionOf('programs', program.code), reason: PHRASES.activateReason[0] }, program.code);

  for (const name of careNavigatorNames(prng, CARE_NAVIGATOR_COUNT)) {
    await asAdmin('careNavigators', 'create', { name, employeeId: null, programCodes: [program.code] });
  }
  for (const snippet of SNIPPETS) {
    await asAdmin('snippets', 'create', { programCode: program.code, fieldKind: snippet.fieldKind, title: snippet.title, body: snippet.body, rubricCode: null, ratingBand: snippet.ratingBand ?? null, flagCode: null });
  }

  await repo.transact((tx) => insertDefaultPolicy(tx, { createdByUserId: adminId, reason: PHRASES.policyReason[0] }), {
    actor: adminActor,
    source: 'seed',
    requestId: nextRequestId(),
    requireAudit: true,
  });
}

// ---------------------------------------------------------------------------
// Plan replay (step 4)

function boundaryAfter(ms) {
  return (Math.floor(ms / BOUNDARY_MS) + 1) * BOUNDARY_MS;
}

/** The replay context: plan keys to record IDs, and the resolvers of step references. */
function createReplay({ assembly, planVersion }) {
  const { repo } = assembly;
  const keys = new Map();

  function program() {
    return repo.get('programs', 'HAVEN');
  }

  /** The seeded test account of a role; users the plan itself creates (G243's story user) never act or stand in for a role. */
  function userWithRole(role) {
    const planned = new Set([...keys].filter(([key]) => key.startsWith('user:')).map(([, id]) => id));
    const found = repo.list('users', {}).filter((u) => u.role === role && !planned.has(u.id));
    if (found.length !== 1) throw new Error(`The seeded store holds ${found.length} users with role ${role}.`);
    return found[0];
  }

  function keyed(kind, key) {
    const id = keys.get(`${kind}:${key}`);
    if (!id) throw new Error(`No ${kind} was created for plan key ${key}.`);
    return id;
  }

  const refs = {
    user: ({ role, key }) => (key === undefined ? userWithRole(role).id : keyed('user', key)),
    careNavigator: ({ index }) => {
      const list = repo.list('careNavigators', {});
      if (!list[index]) throw new Error(`No Care Navigator at index ${index}.`);
      return list[index].id;
    },
    encounterType: ({ index }) => program().encounterTypes[index].id,
    breachCategory: ({ label }) => {
      const found = repo.list('breachCategories', {}).find((c) => c.programCode === 'HAVEN' && c.label === label && c.active);
      if (!found) throw new Error(`No active HAVEN breach category is labelled ${label}.`);
      return found.id;
    },
    snippet: ({ index }) => repo.list('snippets', {})[index].id,
    evaluation: ({ key }) => keyed('evaluation', key),
    openAttempt: ({ key }) => {
      const open = (repo.get('evaluations', keyed('evaluation', key))?.slaAttempts ?? []).find((a) => a.closedAtIso === null);
      if (!open) throw new Error(`Plan evaluation ${key} has no open SLA attempt.`);
      return open.id;
    },
    configRevision: ({ key }) => repo.get('evaluations', keyed('evaluation', key))?.draftConfigRevision ?? null,
    breachCategoriesRevision: () => repo.list('programSlaConfigs', {}).find((c) => c.programCode === 'HAVEN').breachCategoriesRevision,
    calendarRevision: () => repo.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN').revision,
    slaConfigRevision: () => repo.list('programSlaConfigs', {}).find((c) => c.programCode === 'HAVEN').revision,
    // The newest notification of the role's user created at or before `beforeIso`: a markAllRead watermark (NOTIF-SEED-004).
    newestNotification: ({ role, beforeIso }) => {
      const recipient = userWithRole(role);
      const newest = repo
        .list('notifications', {})
        .filter((n) => n.recipientUserId === recipient.id && n.createdAtIso <= beforeIso)
        .sort((a, b) => (a.createdAtIso < b.createdAtIso ? -1 : a.createdAtIso > b.createdAtIso ? 1 : a.id < b.id ? -1 : 1))
        .at(-1);
      if (!newest) throw new Error(`No notification of ${role} was created by ${beforeIso}.`);
      return newest.id;
    },
    calendarValue: ({ addHolidays = [] }) => {
      const calendar = repo.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN');
      const value = valueFields(calendar, ['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays', 'holidaysCoveredThroughDate']);
      value.holidays = [...value.holidays.map((h) => ({ ...h })), ...addHolidays].sort((a, b) => (a.holidayDate < b.holidayDate ? -1 : 1));
      return value;
    },
    slaConfigValue: ({ patch = {} }) => {
      const config = repo.list('programSlaConfigs', {}).find((c) => c.programCode === 'HAVEN');
      return { allowancesBusinessHours: { ...structuredClone(config.allowancesBusinessHours), ...(patch.allowancesBusinessHours ?? {}) }, alertPolicy: { ...structuredClone(config.alertPolicy), ...(patch.alertPolicy ?? {}) } };
    },
  };

  /** A copy of `value` with every `{ $ref }` object replaced by what it names. */
  function resolveInput(value) {
    if (Array.isArray(value)) return value.map(resolveInput);
    if (!isPlainObject(value)) return value;
    if (typeof value.$ref === 'string') {
      const resolver = refs[value.$ref];
      if (!resolver) throw new Error(`Unknown plan reference ${value.$ref}.`);
      return resolver(value);
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveInput(child)]));
  }

  /** The collection and ID a step's targetRef names (null for a create or a collection action). */
  function resolveTarget(step) {
    const ref = step.targetRef;
    if (ref === null || ref === undefined) return null;
    if (typeof ref === 'string') return ref;
    if (ref.create) return null;
    if (ref.evaluation) return keyed('evaluation', ref.evaluation);
    if (ref.user) return keyed('user', ref.user);
    if (ref.slaConfigurationRequest) return keyed('slaConfigurationRequest', ref.slaConfigurationRequest);
    if (ref.breachCategoryChangeSet) return keyed('breachCategoryChangeSet', ref.breachCategoryChangeSet);
    if (ref.reportDefinition) return keyed('reportDefinition', ref.reportDefinition);
    if (ref.careNavigator !== undefined && step.collection === 'careNavigators') return refs.careNavigator({ index: ref.careNavigator });
    if (ref.recurrenceCase) {
      const { careNavigator, flagCode } = ref.recurrenceCase;
      const identityKey = `HAVEN|${refs.careNavigator({ index: careNavigator })}|${flagCode}`;
      const found = repo.list('recurrenceCases', {}).find((c) => c.identityKey === identityKey);
      if (!found) throw new Error(`No recurrence case exists for ${identityKey}.`);
      return found.id;
    }
    if (ref.notification) {
      const recipient = userWithRole(ref.notification.recipientRole);
      const unread = repo.list('notifications', {}).filter((n) => n.recipientUserId === recipient.id && n.readAtIso === null);
      const pickAt = ref.notification.index ?? 0;
      if (!unread[pickAt]) throw new Error(`No unread notification at index ${pickAt} for ${ref.notification.recipientRole}.`);
      return unread[pickAt].id;
    }
    throw new Error(`Unknown plan target ${JSON.stringify(ref)}.`);
  }

  /** Names the record a create step made, under the plan key its targetRef gives. */
  function rememberCreated(step, data) {
    const key = step.targetRef?.create;
    if (key === undefined || !data?.id) return;
    const kind = { users: 'user', evaluations: 'evaluation', slaConfigurationRequests: 'slaConfigurationRequest', breachCategoryChangeSets: 'breachCategoryChangeSet', reportDefinitions: 'reportDefinition' }[step.collection];
    if (kind) keys.set(`${kind}:${key}`, data.id);
  }

  return { userWithRole, resolveInput, resolveTarget, rememberCreated, refs };
}

/** The facts a step's `expect` names, read from the store after the step committed. */
function stepFacts({ repo, step, targetId, data }) {
  const id = targetId ?? data?.id ?? null;
  const record = id ? repo.get(step.collection, id) : null;
  const facts = { ...(record ?? {}) };
  if (step.collection === 'evaluations' && record) {
    const versions = record.versions ?? [];
    const latest = versions.at(-1) ?? null;
    const attempts = record.slaAttempts ?? [];
    const open = attempts.find((a) => a.closedAtIso === null) ?? null;
    const closedNow = attempts.filter((a) => a.closedAtIso === repo.get(step.collection, id)?.updatedAtIso);
    facts.classification = latest?.scoreClassification ?? null;
    facts.deleted = Boolean(record.deleted);
    facts.versionCount = versions.length;
    facts.openStage = open?.stageType ?? null;
    facts.counted = record.validation?.counted === true;
    facts.attemptOutcome = closedNow.at(-1)?.outcome ?? null;
    facts.breachDocumented = closedNow.some((a) => a.breachDocumentationStatus === 'documented');
  }
  if (step.collection === 'notifications' && record) facts.read = record.readAtIso !== null;
  if (step.collection === 'notifications' && step.name === 'markAllRead') facts.markedAll = Number.isInteger(data?.markedCount);
  if (step.collection === 'recurrenceCases' && record) Object.assign(facts, caseFacts(record));
  return facts;
}

/** A recurrence case's facts: its fields, completion evidence in the current episode, and the last tier change direction. */
function caseFacts(record) {
  return {
    ...record,
    evidence: (record.actionLog ?? []).some((entry) => entry.type === 'completion_evidence' && entry.episode === record.episode),
    lastTierDirection: (record.tierChanges ?? []).at(-1)?.direction ?? null,
  };
}

/** Checks the case outcomes a step declares in `expectCases`, read after the step committed. */
function checkCaseExpects({ repo, replay, step, requestId }) {
  for (const entry of step.expectCases ?? []) {
    const caseId = replay.resolveTarget({ collection: 'recurrenceCases', targetRef: { recurrenceCase: entry.recurrenceCase } });
    const { careNavigator, flagCode } = entry.recurrenceCase;
    checkExpect({ collection: step.collection, name: `${step.name} (case of Care Navigator ${careNavigator}, ${flagCode})`, expect: entry.expect }, requestId, caseFacts(repo.get('recurrenceCases', caseId)));
  }
}

function checkExpect(step, requestId, facts) {
  const expected = step.expect;
  if (!isPlainObject(expected) || Object.keys(expected).length === 0) throw new Error(`Seed step ${requestId} declares no expected outcome.`);
  for (const [name, wanted] of Object.entries(expected)) {
    const actual = facts[name];
    const holds = typeof wanted === 'function' ? wanted(actual, facts) === true : deepEqual(actual, wanted);
    if (!holds) {
      const shown = typeof wanted === 'function' ? 'a value its check accepts' : JSON.stringify(wanted);
      throw new Error(`Seed step ${requestId} (${step.collection}.${step.name}) declared ${name} ${shown}, but the rules produced ${JSON.stringify(actual ?? null)}.`);
    }
  }
}

// @spec DATA-SEED-018, DATA-SEED-019, DATA-SEED-020, DATA-SEED-054, DATA-SEED-056, DATA-AUDIT-023, IAM-SEED-003, EVAL-SEED-002, EVAL-SEED-003, NOTIF-SEED-001, NOTIF-SEED-003, NOTIF-ACTOR-009, RECUR-SEED-004, SLA-SEED-003
async function replayPlan({ assembly, steps, planVersion, clock, windowStartMs, anchorMs }) {
  const { repo, runner, actionEntry } = assembly;
  const replay = createReplay({ assembly, planVersion });
  let nextBoundary = boundaryAfter(windowStartMs);

  async function runBoundariesThrough(ms) {
    while (nextBoundary <= ms) {
      clock.set(new Date(nextBoundary).toISOString());
      for (const name of BOUNDARY_JOBS) {
        const record = await runner.run(name, { kind: 'schedule' }, { source: 'seed' });
        if (record?.lastOutcome === 'failed') {
          throw new Error(`Seed job ${name} failed at ${new Date(nextBoundary).toISOString()}: ${record.lastError?.message ?? 'unknown error'}`);
        }
      }
      nextBoundary += BOUNDARY_MS;
    }
  }

  for (const [index, step] of steps.entries()) {
    const n = index + 1;
    const requestId = `seed-${planVersion}-${n}`;
    const atMs = Date.parse(step.atIso);
    if (!Number.isFinite(atMs) || atMs < windowStartMs || atMs > anchorMs) throw new Error(`Seed step ${requestId} is at ${step.atIso}, outside the seeded window.`);
    await runBoundariesThrough(atMs);
    clock.set(new Date(atMs).toISOString());

    let targetId;
    let input;
    let data;
    try {
      const actor = replay.userWithRole(step.actorRole);
      targetId = replay.resolveTarget(step);
      input = replay.resolveInput(step.input ?? {});
      const action = assembly.registry.actionFor(step.collection, step.name);
      if (action?.kind === 'record' && targetId && input.baseVersion === undefined) {
        input = { baseVersion: repo.get(step.collection, targetId)?.version, ...input };
      }
      const result = await actionEntry.run({ collection: step.collection, name: step.name, targetId: targetId ?? undefined, input, actorUserId: actor.id, sessionId: null, provider: 'seed', source: 'seed', requestId });
      data = result.body?.data ?? null;
    } catch (error) {
      if (String(error?.message ?? '').startsWith('Seed step ')) throw error;
      throw new Error(`Seed step ${requestId} (${step.collection}.${step.name}) failed: ${describeFailure(error)}`);
    }
    replay.rememberCreated(step, data);
    checkExpect(step, requestId, stepFacts({ repo, step, targetId, data }));
    checkCaseExpects({ repo, replay, step, requestId });
  }
  await runBoundariesThrough(anchorMs);
}

// ---------------------------------------------------------------------------
// generate

/**
 * Seeds a fresh pilot store.
 * @param {{ seed?: number, anchorIso?: string, out?: string, force?: boolean, masterOnly?: boolean, fs?: object, components?: object[], buildPlan?: Function, log?: Function }} [options]
 * @returns {Promise<{ dataPath: string, credentialsPath: string, storeEpoch: string, planVersion: number, stepCount: number }>}
 */
// @spec DATA-SEED-001, DATA-SEED-007, DATA-SEED-008, DATA-SEED-021, DATA-SEED-022, DATA-SEED-023, DATA-SEED-024, DATA-SEED-025, DATA-SEED-029, DATA-SEED-030, DATA-SEED-053, DATA-LOCK-008
export async function generate({
  seed = DEFAULT_SEED,
  anchorIso = DEFAULT_ANCHOR_ISO,
  out = process.env.GL_DATA_PATH,
  force = false,
  masterOnly = false,
  fs = nodeFs,
  components = PRODUCTION_COMPONENTS,
  buildPlan = planBuildPlan,
  log = console.log,
} = {}) {
  if (!Number.isInteger(seed)) throw new Error(`The seed must be a whole number, but it is "${seed}".`);
  const anchorMs = anchorMsOf(anchorIso);
  const anchorStored = new Date(anchorMs).toISOString();
  const windowStartMs = anchorMs - WINDOW_MS;
  const windowStartIso = new Date(windowStartMs).toISOString();

  const config = loadConfig({ NODE_ENV: process.env.NODE_ENV, GL_DATA_PATH: out });
  const dataPath = config.dataPath;
  const storeDir = dirname(dataPath);
  const credentialsPath = join(storeDir, 'credentials.json');
  const lockPath = join(storeDir, `${basename(dataPath)}.lock`);

  // Step 1: refuse an existing store without --force; take the lock (DATA-SEED-007, 008).
  const replacing = await exists(fs, dataPath);
  if (replacing && !force) {
    throw new Error(`A store already exists at ${dataPath}. Run the command again with --force to replace it (a preseed backup is taken first).`);
  }
  await fs.mkdir(storeDir, { recursive: true });
  await acquireLock({ lockPath, pid: process.pid, host: hostname(), nowIso: new Date().toISOString(), fs });
  let failed = false;
  try {
    if (replacing) {
      // DATA-BACKUP-004: a byte copy of the store being replaced.
      const backupsDir = join(storeDir, 'backups');
      await fs.mkdir(backupsDir, { recursive: true });
      await fs.copyFile(dataPath, join(backupsDir, `data-${backupStamp(new Date().toISOString())}-preseed.json`));
    }

    const havenConfig = JSON.parse(await fs.readFile(HAVEN_CONFIG_PATH, 'utf8'));
    const prng = createPrng(seed);
    const steps = buildPlan(prng, havenConfig, { anchorIso: anchorStored });
    if (!Array.isArray(steps)) throw new Error('buildPlan did not return a list of steps.');
    const planVersion = PLAN_VERSION;

    const clock = createManualClock(windowStartIso);
    const assembly = await openAssembly({ components, config, fs, clock, prng, windowStartIso });
    await seedMasterData({ assembly, config: havenConfig, prng, anchorIso: anchorStored, planVersion });
    if (!masterOnly) await replayPlan({ assembly, steps, planVersion, clock, windowStartMs, anchorMs });

    // Step 5: strict validation, with IAM's checks reading the credential document about to be written.
    const credentials = assembly.iamOffline.credentials();
    const result = await runValidation(assembly.document(), assembly.registry, {
      mode: 'strict',
      readSiblingFile: async (name) => (name === 'credentials.json' ? structuredClone(credentials) : null),
    });
    const findings = [...result.blocking, ...result.warnings];
    if (findings.length > 0) {
      const listed = findings.map((f) => `${f.code}: ${f.message ?? ''}${f.collection ? ` (${f.collection}${f.id ? ` ${f.id}` : ''})` : ''}`);
      throw new Error(`The seeded store failed validation with ${findings.length} finding${findings.length === 1 ? '' : 's'}: ${listed.join(' | ')}`);
    }

    clock.set(anchorStored);
    await assembly.repo.transact(
      (tx) => tx.appendAudit({ action: 'store.seeded', entityType: 'store', entityId: null, programCode: null, details: { seed, anchorIso: anchorStored, planVersion, masterOnly: Boolean(masterOnly) } }),
      { actor: { ...SYSTEM_ACTOR }, source: 'seed', requestId: null },
    );
    const storeEpoch = createUlid().next(Date.now());
    const document = assembly.document();
    const finalDocument = { ...document, meta: { ...document.meta, storeEpoch, origin: { kind: 'seed', seed, anchorIso: anchorStored, planVersion } } };

    await writeFileAtomic(dataPath, `${JSON.stringify(finalDocument, null, 2)}\n`, { fs });
    const credentialStore = createCredentialStore({ storeDir, fs, clock });
    await createCredentialWriter({ store: credentialStore }).writeReconciled(credentials);

    const stepCount = masterOnly ? 0 : steps.length;
    log(`Seeded ${dataPath} (seed ${seed}, anchor ${anchorStored}, plan version ${planVersion}, ${stepCount} plan steps).`);
    return { dataPath, credentialsPath, storeEpoch, planVersion, stepCount };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await releaseLockAfter(lockPath, { failed, log, fs });
  }
}

// --- CLI -------------------------------------------------------------------------------------

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[(i += 1)];
      if (next === undefined) throw new Error(`${arg} needs a value.`);
      return next;
    };
    if (arg === '--seed') {
      const text = value();
      if (!/^-?\d+$/.test(text)) throw new Error(`--seed must be a whole number, but it is "${text}".`);
      options.seed = Number(text);
    } else if (arg === '--anchor') options.anchorIso = value();
    else if (arg === '--out') options.out = value();
    else if (arg === '--force') options.force = true;
    else if (arg === '--master-only') options.masterOnly = true;
    else throw new Error(`Unknown option ${arg}. Use --seed <int>, --anchor <iso>|now, --out <path>, --force and --master-only.`);
  }
  return options;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  Promise.resolve()
    .then(() => generate(parseArgs(process.argv.slice(2))))
    .then(
      () => {
        process.exitCode = 0;
      },
      (error) => {
        console.error(String(error?.message ?? error));
        process.exitCode = 1;
      },
    );
}
