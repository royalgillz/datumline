// @vitest-environment node
//
// Server tests for the SLA server side that build slice 2 ships (sub-slice
// 7a, area A2: the SLA server specs open since slice 2, decisions-7 G171).
//
// SLA-SEED-005 has no other citing test: the first describe block assembles
// the production components through DATA's registry (no HTTP server) and
// checks that every SLA handler and job the seed replays is registered, that
// the shared domain functions are exported, and that the SLA component serves
// no client route of its own (its routes are /api/ read endpoints only).
//
// The other blocks are the test-strength read of the ten specs whose citing
// tests already pass (tests/domain/calendars.test.js, business-hours*.test.js,
// effective-severity.test.js, sla-allowances.test.js,
// tests/api/sla/config-requests-*.test.js, change-sets-lifecycle.test.js and
// tests/domain/sla-category-operations.test.js): each test here checks a
// clause those tests leave unchecked.
//   - SLA-ALLOW-021, 022: the action opening a qa_lead_review attempt with no
//     classified severity fails with 500 INTEGRITY_VIOLATION and opens
//     nothing (the existing tests stop at the domain throw);
//   - SLA-GOV-022: QAS and Operational Personnel hold no proposal or decision
//     right on any SLA governance create, action or the preview query (the
//     existing tests cover the configuration request create and approve
//     only, not the change sets, the other decisions or the preview);
//   - SLA-CATEGORY-001: the stored record schema of `breachCategories` is
//     exactly `{ id, programCode, label, active, order, kind }` on the
//     envelope, with ID `BRC-<ULID>` and `kind` `standard` or `other` (the
//     existing tests check stored records with arrayContaining only);
//   - SLA-HOURS-018: `nextOpening` skips a listed holiday, whose hours are
//     not a business window (the existing tests use calendars without
//     holidays).
// SLA-CAL-018, SLA-HOURS-014, 016, 017 and SLA-ALLOW-023 are not cited here:
// their own citing tests check every clause of the spec text (see the 7a
// coherence note).
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Build slices
// paragraph; Registration; Interfaces, Code modules; SLA Configuration
// Governance; Allowances; Business-hour arithmetic) and
// docs/intent/sla/sla-specs.md.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it, vi } from 'vitest';

import { SLA_OWNER, SLA_PERMISSIONS, SLA_PROVIDED } from '../../../server/components/sla.js';
import { AppError } from '../../../server/http/errors.js';
import { buildActor } from '../../../server/iam/actor.js';
import { createPermissionRegistry, FORBIDDEN } from '../../../server/iam/permissions.js';
import { createRegistry } from '../../../server/registry.js';
import { openStage, toAppError } from '../../../server/services/evaluations/kit.js';
import * as businessHours from '../../../src/domain/businessHours.js';
import { nextOpening } from '../../../src/domain/businessHours.js';
import { breachCategoryRecordSchema } from '../../../src/domain/schemas/sla.js';
import * as slaDomain from '../../../src/domain/sla.js';
import { computeEffectiveSeverity, defaultSlaConfig, SlaError } from '../../../src/domain/sla.js';

import { productionAssembly } from '../../helpers/server/notif-test-server.js';
import { breachCategoryIdOf } from '../../helpers/server/sla-close-fixtures.js';

/** The production assembly through the notification component, registered as createServer registers it. */
function productionRegistry() {
  const registry = createRegistry();
  const components = productionAssembly();
  for (const component of components) component.register(registry.forComponent(component.key));
  registry.resolveUses(components.map((c) => c.key));
  return registry;
}

const actionKey = (entry) => `${entry.collection}.${entry.name}`;

/** Runs a route builder against a router that records each registration's method and path. */
function recordRoutes(build) {
  const calls = [];
  const router = new Proxy(
    {},
    {
      get: (_target, method) =>
        (...args) => {
          calls.push({ method: String(method), path: typeof args[0] === 'string' ? args[0] : null });
          return router;
        },
    },
  );
  build(router, { repo: {}, clock: { nowIso: () => '2026-10-06T19:00:00.000Z' }, use: () => null, config: {} });
  return calls;
}

// The SLA governance creates and actions of the seed and of the whole state
// machines (SLA design, SLA Configuration Governance and Breach category
// governance; the Build slices paragraph).
const CONFIG_REQUEST_ACTIONS = ['create', 'approve', 'reject', 'withdraw', 'cancel'].map((name) => `slaConfigurationRequests.${name}`);
const CHANGE_SET_ACTIONS = ['create', 'update', 'submit', 'approve', 'reject', 'withdraw', 'cancel', 'discard'].map((name) => `breachCategoryChangeSets.${name}`);

describe('SLA-SEED-005: the slice 2 server side is complete without screens', () => {
  // @spec SLA-SEED-005
  it('exports the shared SLA domain functions the server side uses, actionRequirements with its directory argument and allowanceUsage among them', () => {
    for (const name of ['addBusinessHours', 'businessHoursBetween', 'nextOpening', 'isWorkday']) {
      expect(typeof businessHours[name], name).toBe('function');
    }
    for (const name of [
      'allowanceFor',
      'computeEffectiveSeverity',
      'validateSlaConfig',
      'defaultOwnerFor',
      'eligibleOwnersFor',
      'openAttempt',
      'continueWithdrawnAttempt',
      'closeOpenAttempt',
      'withdrawOpenAttempt',
      'breachRequirement',
      'validateBreachDocumentation',
      'attemptLiveState',
      'allowanceUsage',
      'actionRequirements',
      'canReassign',
      'reassignOwner',
      'checkSlaInvariants',
      'diffValues',
      'applyCategoryOperations',
    ]) {
      expect(typeof slaDomain[name], name).toBe('function');
    }
    // actionRequirements(evaluation, action, actor, now, directory, { destination }): the directory is the fifth argument.
    expect(slaDomain.actionRequirements.length).toBeGreaterThanOrEqual(5);
  });

  // @spec SLA-SEED-005
  it('registers every governance create and action the seed replays and the remaining transitions, all owned by the SLA component', () => {
    const registry = productionRegistry();
    const slaActions = registry.actions().filter((entry) => entry.component === 'sla');
    const keys = slaActions.map(actionKey);

    // Administrator direct and Program Director changes go through the same creates (the capability decides direct or pending_approval).
    for (const key of [...CONFIG_REQUEST_ACTIONS, ...CHANGE_SET_ACTIONS]) expect(keys, key).toContain(key);
    expect(registry.actionFor('slaConfigurationRequests', 'create').kind).toBe('create');
    expect(registry.actionFor('breachCategoryChangeSets', 'create').kind).toBe('create');
    for (const entry of slaActions) expect(typeof entry.handler, actionKey(entry)).toBe('function');

    // The preview query.
    const preview = registry.queryFor('slaConfigurationRequests', 'preview');
    expect(preview).toMatchObject({ collection: 'slaConfigurationRequests', name: 'preview', component: 'sla' });
    expect(typeof preview.handler).toBe('function');
  });

  // @spec SLA-SEED-005
  it('registers sla.activations and sla.scan as SLA jobs and the slaOwnerEpisodes collection with the SLA store collections', () => {
    const registry = productionRegistry();
    const jobs = registry.jobs().filter((job) => job.component === 'sla');
    expect(jobs.map((job) => job.name).sort()).toEqual(['sla.activations', 'sla.scan']);
    for (const job of jobs) {
      expect(job.owner).toBe(SLA_OWNER);
      expect(typeof job.run).toBe('function');
    }

    const owned = registry
      .collections()
      .filter((entry) => entry.owner === SLA_OWNER)
      .map((entry) => entry.name);
    expect(owned.sort()).toEqual(
      ['breachCategories', 'breachCategoryChangeSets', 'programCalendars', 'programSlaConfigs', 'slaConfigurationHistory', 'slaConfigurationRequests', 'slaOwnerEpisodes'].sort(),
    );
  });

  // @spec SLA-SEED-005
  it('provides initializeProgramSla, the episode functions, recordBreach and reassignSlaOwner, and its siblings use them', () => {
    const registry = productionRegistry();
    for (const [name, fn] of Object.entries(SLA_PROVIDED)) expect(registry.provided(`sla.${name}`), name).toBe(fn);

    const uses = registry
      .uses()
      .filter((entry) => entry.name.startsWith('sla.'))
      .map((entry) => `${entry.component}:${entry.name}`);
    // MDATA's program create runs initializeProgramSla; EVAL's actions run the attempt lifecycle, breach records and reassignment.
    expect(uses).toEqual(
      expect.arrayContaining(['mdata:sla.initializeProgramSla', 'eval:sla.onAttemptOpened', 'eval:sla.recordBreach', 'eval:sla.reassignSlaOwner', 'notif:sla.ownerEpisodeFor']),
    );
  });

  // @spec SLA-SEED-005
  it('runs the attempt lifecycle inside EVAL actions marked attemptChanging (pre-action activations) and registers reassignment on evaluations', () => {
    const registry = productionRegistry();
    for (const name of ['create', 'update', 'submit', 'closeNotEscalated', 'assignToOperations']) {
      expect(registry.actionFor('evaluations', name)?.attemptChanging, name).toBe(true);
    }

    const reassign = registry.actionFor('evaluations', 'reassignSlaOwner');
    expect(reassign).toMatchObject({ collection: 'evaluations', name: 'reassignSlaOwner', kind: 'record', component: 'eval' });
    // The handler is SLA's provided reassignSlaOwner, reached through platform.use.
    expect(reassign.handler.name).toBe('sla.reassignSlaOwner');
    expect(SLA_PERMISSIONS.find((entry) => entry.action === 'evaluations.reassignSlaOwner')?.capability).toBe('sla.reassign');
  });

  // @spec SLA-SEED-005
  it('serves the SLA read endpoints and standard reads, and no client route of its own', () => {
    const registry = productionRegistry();
    const builders = registry.routeBuilders().filter((entry) => entry.component === 'sla');
    expect(builders.length).toBeGreaterThan(0);

    const calls = builders.flatMap((entry) => recordRoutes(entry.build));
    // Every registration names an /api/ path: no page, static file or catch-all handler.
    for (const call of calls) {
      expect(call.path, `${call.method} ${call.path}`).not.toBeNull();
      expect(call.path.startsWith('/api/'), `${call.method} ${call.path}`).toBe(true);
    }
    for (const entry of builders) expect(entry.public, 'SLA routes are signed-in only').toBe(false);
    const paths = calls.map((call) => call.path);
    expect(paths).toEqual(expect.arrayContaining(['/api/program-sla-configs', '/api/program-sla-configs/:id', '/api/breach-categories', '/api/sla-attempts']));

    // The calendar and the governance records are read through DATA's standard reads.
    for (const name of ['programCalendars', 'slaConfigurationRequests', 'breachCategoryChangeSets', 'slaConfigurationHistory']) {
      expect(registry.collectionFor(name)?.reads, name).toBeTruthy();
    }
  });
});

describe('SLA-ALLOW-021, SLA-ALLOW-022: an attempt with no classified severity is a defect, never a guess', () => {
  const CALENDAR = Object.freeze({
    id: 'CAL-TEST',
    programCode: 'HAVEN',
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [],
    holidaysCoveredThroughDate: '2027-12-31',
  });

  /** A transaction and EVAL dependencies just wide enough for openStage. */
  function stageHarness() {
    const slaConfig = { ...defaultSlaConfig(), id: 'SLC-TEST', programCode: 'HAVEN', revision: 1 };
    const tx = {
      now: '2026-10-06T13:00:00.000Z',
      allocateId: vi.fn((kind) => `${kind}-TEST`),
      list: vi.fn(async (collection) => ({ programCalendars: [CALENDAR], programSlaConfigs: [slaConfig], breachCategories: [] })[collection] ?? []),
    };
    const deps = {
      iam: { directory: vi.fn(async () => []) },
      mdata: { programByCode: vi.fn(async () => ({ code: 'HAVEN', name: 'Haven' })) },
      sla: { onAttemptOpened: vi.fn(async () => {}) },
    };
    return { tx, deps };
  }

  // @spec SLA-ALLOW-021
  it('maps the SlaError of a content version with no score classification to 500 INTEGRITY_VIOLATION', () => {
    let thrown = null;
    try {
      computeEffectiveSeverity({ scoreClassification: null, content: { flags: {} } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SlaError);
    const answer = toAppError(thrown);
    expect(answer).toBeInstanceOf(AppError);
    expect(answer).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
  });

  // @spec SLA-ALLOW-021, SLA-ALLOW-022
  it('fails the action opening a qa_lead_review attempt with 500 INTEGRITY_VIOLATION and opens nothing when no severity was classified', async () => {
    for (const effectiveSeverity of [null, 'unclassified']) {
      const { tx, deps } = stageHarness();
      const evaluation = { id: 'EV-1', programCode: 'HAVEN', slaAttempts: [] };
      let rejected = null;
      try {
        await openStage(tx, deps, evaluation, { stageType: 'qa_lead_review', owner: { kind: 'pool' }, startBasis: 'submit', effectiveSeverity, directory: [] });
      } catch (error) {
        rejected = error;
      }
      expect(rejected, String(effectiveSeverity)).toBeInstanceOf(AppError);
      expect(rejected, String(effectiveSeverity)).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
      // No attempt was opened and no episode started.
      expect(deps.sla.onAttemptOpened).not.toHaveBeenCalled();
      expect(evaluation.slaAttempts).toEqual([]);
    }
  });
});

describe('SLA-GOV-022: QAS and Operational Personnel have no proposal or decision rights', () => {
  const user = (role) => ({ id: `USR-${role}`, role, programCodes: ['HAVEN'] });

  function slaPermissions() {
    const permissions = createPermissionRegistry();
    permissions.declarePermissions(SLA_PERMISSIONS.map((entry) => ({ ...entry })));
    return permissions;
  }

  // @spec SLA-GOV-022
  it('refuses every SLA governance create and action to QAS and Operational Personnel of the program', () => {
    const registry = productionRegistry();
    const governance = registry
      .actions()
      .filter((entry) => entry.component === 'sla')
      .map(actionKey);
    expect(governance).toEqual(expect.arrayContaining([...CONFIG_REQUEST_ACTIONS, ...CHANGE_SET_ACTIONS]));

    const { canPerform } = slaPermissions();
    for (const role of ['qas', 'ops_personnel']) {
      const actor = buildActor(user(role));
      for (const action of governance) {
        const record = action.endsWith('.create') ? null : { id: 'SCR-TEST', programCode: 'HAVEN' };
        expect(canPerform(actor, action, record), `${role} ${action}`).toBe(FORBIDDEN);
      }
    }
    // The same table lets the Program Director propose and the Administrator decide, so the refusal above is the roles', not the table's.
    expect(canPerform(buildActor(user('program_director')), 'slaConfigurationRequests.create', null)).toBeNull();
    expect(canPerform(buildActor({ id: 'USR-admin', role: 'administrator', programCodes: [] }), 'breachCategoryChangeSets.approve', { id: 'BCS-TEST', programCode: 'HAVEN' })).toBeNull();
  });

  // @spec SLA-GOV-022
  it('refuses the configuration preview query to QAS and Operational Personnel with 403 FORBIDDEN', () => {
    const preview = productionRegistry().queryFor('slaConfigurationRequests', 'preview');
    for (const role of ['qas', 'ops_personnel']) {
      let thrown = null;
      try {
        preview.handler({ now: '2026-10-06T19:00:00.000Z' }, { input: { programCode: 'HAVEN', subject: 'calendar', proposedValue: {}, activationLocal: null }, actor: buildActor(user(role)) });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, role).toBeInstanceOf(AppError);
      expect(thrown, role).toMatchObject({ code: 'FORBIDDEN', status: 403 });
    }
  });
});

describe('SLA-CATEGORY-001: the stored breach category shape', () => {
  const ENVELOPE = Object.freeze({
    version: 1,
    createdAtIso: '2026-10-05T14:00:00.000Z',
    createdByUserId: null,
    updatedAtIso: '2026-10-05T14:00:00.000Z',
    updatedByUserId: null,
  });
  const category = (change = {}) => ({ id: breachCategoryIdOf(1), ...ENVELOPE, programCode: 'HAVEN', label: 'Workload', active: true, order: 1, kind: 'standard', ...change });

  // @spec SLA-CATEGORY-001
  it('stores breachCategories under the strict record schema { id, programCode, label, active, order, kind } on the envelope', () => {
    const registry = productionRegistry();
    expect(registry.collectionFor('breachCategories')).toMatchObject({ owner: SLA_OWNER, idKind: 'BRC' });
    expect(registry.collectionFor('breachCategories').schema).toBe(breachCategoryRecordSchema);

    expect(breachCategoryRecordSchema.safeParse(category()).success).toBe(true);
    expect(breachCategoryRecordSchema.safeParse(category({ kind: 'other', label: 'Other', order: 4 })).success).toBe(true);
    // No field beyond the listed ones (the V1.103 `mandatory` flag included).
    expect(breachCategoryRecordSchema.safeParse(category({ mandatory: true })).success).toBe(false);
    for (const field of ['programCode', 'label', 'active', 'order', 'kind']) {
      const missing = category();
      delete missing[field];
      expect(breachCategoryRecordSchema.safeParse(missing).success, field).toBe(false);
    }
  });

  // @spec SLA-CATEGORY-001
  it('accepts only a BRC-<ULID> ID and a kind of standard or other', () => {
    for (const id of ['BREACH-HAVEN-1', 'BRC-1', `SLC-${breachCategoryIdOf(1).slice(4)}`, 'BRC-not-a-ulid-at-all-000000']) {
      expect(breachCategoryRecordSchema.safeParse(category({ id })).success, id).toBe(false);
    }
    for (const kind of ['mandatory', 'Standard', '', null]) {
      expect(breachCategoryRecordSchema.safeParse(category({ kind })).success, String(kind)).toBe(false);
    }
  });
});

describe('SLA-HOURS-018: nextOpening and listed holidays', () => {
  // Thursday 2026-11-26 is listed; New York is UTC-5 in late November.
  const CALENDAR = Object.freeze({
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']),
    holidays: Object.freeze([{ holidayDate: '2026-11-26', label: 'Test holiday' }]),
    holidaysCoveredThroughDate: '2027-12-31',
  });
  const iso = (value) => new Date(value instanceof Date ? value.getTime() : value).toISOString();

  // @spec SLA-HOURS-018
  it('returns the next working day opening for an instant inside the hours of a listed holiday, and from the evening before it', () => {
    // Thursday 10:00 local, a holiday: not a business window, so Friday 09:00 local.
    expect(iso(nextOpening('2026-11-26T15:00:00.000Z', CALENDAR))).toBe('2026-11-27T14:00:00.000Z');
    // Wednesday 18:30 local, after close: the holiday is skipped.
    expect(iso(nextOpening('2026-11-25T23:30:00.000Z', CALENDAR))).toBe('2026-11-27T14:00:00.000Z');
    // Friday 10:00 local is inside a window and comes back unchanged.
    expect(iso(nextOpening('2026-11-27T15:00:00.000Z', CALENDAR))).toBe('2026-11-27T15:00:00.000Z');
  });
});
