// @vitest-environment node
// Seed tests (sub-slice 2h, area A3): the order in which the seed generator
// creates the master data, read from the seeded store's audit events in
// stored order, and the actor every master-data handler runs as.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Starting Data: Archive and Seed, Seed generator, mechanism step 2 sub-steps
// 1 to 9, step 3 and step 5; Audit Event Store), the master-data design
// (Starting Data, Write Actions and Errors: audit codes), the SLA design
// (Starting Data and Build Slices; SLA Configuration Governance and Breach
// Category Governance: audit codes; SLA-INIT-005) and the recurrence design
// (insertDefaultPolicy, audit code recurrence_policy.created). The order is:
//   the seeded Administrator (IAM's create handler under the system actor),
//   settings.organization_updated,
//   rubric.created x10 (L1 to L10 in code order),
//   program.created HAVEN (with SLA's initialization in the same transaction),
//   SLA's direct calendar, configuration and breach category changes,
//   flag.created x3, user.created x5, program.activated,
//   care_navigator.created xN, snippet.created (one or more),
//   recurrence_policy.created, and last store.seeded.
//
// The store is the master-only seed (masterSeed) at the default PRNG seed and
// anchor.
//
// Test data only: the seeded store is synthetic.

import { beforeAll, describe, expect, it } from 'vitest';

import { breachCategoriesOf, isMandatoryReason, readJson } from '../../helpers/server/seed-archive-fixtures.js';
import { HAVEN_CONFIG_PATH, masterSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { auditEvents, prefixedUlidRe, recordById, records, seededAdmin } from '../../helpers/server/seed-a3-store.js';

/** The ordering groups of the master-data sequence; any other action is not part of it. */
const GROUP_OF = Object.freeze({
  'settings.organization_updated': 'organization',
  'rubric.created': 'rubrics',
  'program.created': 'program',
  // SLA's direct changes: only governance items produce these (initializeProgramSla writes none of them).
  'sla_configuration_request.activated': 'sla_direct',
  'breach_category_change_set.activated': 'sla_direct',
  'breach_category.updated': 'sla_direct',
  'flag.created': 'flags',
  'user.created': 'users',
  'program.activated': 'activation',
  'care_navigator.created': 'care_navigators',
  'snippet.created': 'snippets',
  'recurrence_policy.created': 'recurrence_policy',
  'store.seeded': 'store_seeded',
});

const EXPECTED_GROUP_ORDER = Object.freeze([
  'organization',
  'rubrics',
  'program',
  'sla_direct',
  'flags',
  'users',
  'activation',
  'care_navigators',
  'snippets',
  'recurrence_policy',
  'store_seeded',
]);

/** Audit actions MDATA writes (master-data design, Write Actions and Errors). */
const MDATA_ACTION_RE = /^(settings|program|rubric|flag|care_navigator|snippet)\./;

/** Actions initializeProgramSla may write inside the create-program transaction (SLA-INIT-004, SLA-INIT-005). */
const SLA_INIT_ACTIONS = new Set(['program_calendar.revised', 'program_sla_config.revised', 'breach_category.created']);

let run;
let store;
let events;
let actions;
let admin;
let config;

beforeAll(async () => {
  run = await masterSeed();
  store = run.document;
  events = auditEvents(store);
  actions = events.map((event) => event.action);
  admin = seededAdmin(store);
  config = await readJson(HAVEN_CONFIG_PATH);
}, SEED_HOOK_TIMEOUT_MS);

/** Collapses consecutive equal values: [a, a, b, a] -> [a, b, a]. */
function runsOf(values) {
  const out = [];
  for (const value of values) if (out[out.length - 1] !== value) out.push(value);
  return out;
}

function indexOfAction(action) {
  return actions.indexOf(action);
}

function lastIndexOfAction(action) {
  return actions.lastIndexOf(action);
}

function indexesOf(action) {
  return actions.flatMap((a, i) => (a === action ? [i] : []));
}

describe('seed master data: the order of the master-data steps', () => {
  // @spec DATA-SEED-010, DATA-SEED-015, DATA-SEED-016, MDATA-SEED-001, MDATA-SEED-003
  it('writes the master-data audit events in the designed group order, each group once, ending with recurrence_policy.created then store.seeded', () => {
    // The seeded Administrator's own insert, before the organization settings, is not part of the sequence.
    const fromOrganization = actions.slice(indexOfAction('settings.organization_updated'));
    const groups = fromOrganization.map((action) => GROUP_OF[action]).filter(Boolean);
    expect(runsOf(groups)).toEqual(EXPECTED_GROUP_ORDER);
    expect(groups.filter((g) => g === 'rubrics')).toHaveLength(10);
    expect(groups.filter((g) => g === 'flags')).toHaveLength(3);
    expect(groups.filter((g) => g === 'users')).toHaveLength(5);

    expect(actions.slice(-2)).toEqual(['recurrence_policy.created', 'store.seeded']);
    expect(indexesOf('store.seeded')).toHaveLength(1);
    expect(indexesOf('recurrence_policy.created')).toHaveLength(1);
  });

  // @spec MDATA-SEED-001, DATA-SEED-010, MDATA-SEED-005
  it('inserts the seeded Administrator first, through the system actor with source seed, and applies the organization settings next', () => {
    expect(events[0]).toMatchObject({
      action: 'user.created',
      entityType: 'user',
      entityId: admin.id,
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
      source: 'seed',
    });
    expect(indexOfAction('settings.organization_updated')).toBe(1);
    expect(events[1]).toMatchObject({ actorUserId: admin.id, actorRole: 'administrator', source: 'seed' });
  });

  // @spec MDATA-SEED-001, DATA-SEED-010
  it("runs initializeProgramSla in HAVEN's create transaction: its calendar and SLA configuration revision 1 share the program.created request ID", () => {
    const created = events[indexOfAction('program.created')];
    const firstCalendar = events.find((event) => event.action === 'program_calendar.revised');
    const firstFlag = indexOfAction('flag.created');
    const slaConfigRevisions = events.slice(0, firstFlag).filter((event) => event.action === 'program_sla_config.revised');
    expect(firstCalendar).toMatchObject({ requestId: created.requestId, details: { revision: 1 } });
    expect(slaConfigRevisions).toHaveLength(1);
    expect(slaConfigRevisions[0]).toMatchObject({ requestId: created.requestId, details: { revision: 1 } });
    expect(created.requestId).toMatch(/^seed-\d+-m\d+$/);
    // No other master-data step shares that request ID.
    expect(new Set(events.filter((event) => event.requestId === created.requestId).map((event) => event.action))).toEqual(
      new Set(['program.created', 'program_calendar.revised', 'program_sla_config.revised']),
    );

    // The default breach categories initializeProgramSla creates exist, created with the program.
    const program = recordById(store, 'programs', 'HAVEN');
    const defaults = records(store, 'breachCategories').filter((c) => ['Workload', 'Awaiting information', 'System issue', 'Other'].includes(c.label));
    expect(defaults.map((c) => c.label).sort()).toEqual(['Awaiting information', 'Other', 'System issue', 'Workload']);
    for (const category of defaults) expect(category.createdAtIso).toBe(program.createdAtIso);
  });

  // @spec MDATA-SEED-005, DATA-SEED-010
  it('applies the organization settings once, as the first event after the Administrator insert, before any other master record or user', () => {
    const orgIndexes = indexesOf('settings.organization_updated');
    expect(orgIndexes).toHaveLength(1);
    const orgIndex = orgIndexes[0];
    expect(orgIndex).toBe(1);
    expect(events[0]).toMatchObject({ action: 'user.created', entityId: admin.id, actorUserId: null, source: 'seed' });
    expect(events[orgIndex]).toMatchObject({ entityType: 'settings', entityId: 'settings', programCode: null });

    // Only the Administrator's own insert may precede it.
    const before = events.slice(0, orgIndex);
    for (const event of before) expect(event.entityId).toBe(admin.id);

    // The Administrator's own user.created is the insert allowed before it, so it is left out here.
    const firstMasterRecord = events.findIndex((event) =>
      ['rubric.created', 'program.created', 'flag.created', 'care_navigator.created', 'snippet.created', 'user.created'].includes(event.action)
      && event.entityId !== admin.id,
    );
    expect(firstMasterRecord).toBeGreaterThan(orgIndex);
    // The first event after the organization settings is the first rubric.
    expect(actions[orgIndex + 1]).toBe('rubric.created');
  });

  // @spec DATA-SEED-010, MDATA-SEED-001, MDATA-SEED-004
  it('creates rubrics L1 to L10 as ten consecutive rubric.created events in code order', () => {
    const rubricIndexes = indexesOf('rubric.created');
    expect(rubricIndexes).toHaveLength(10);
    expect(rubricIndexes[9] - rubricIndexes[0]).toBe(9);

    const codes = rubricIndexes.map((i) => {
      const event = events[i];
      expect(event.entityType).toBe('rubric');
      expect(event.entityId).toMatch(prefixedUlidRe('RUB'));
      return recordById(store, 'rubrics', event.entityId).code;
    });
    expect(codes).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);

    const stored = records(store, 'rubrics').map((rubric) => rubric.code);
    expect(stored).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);
  });

  // @spec DATA-SEED-010, MDATA-SEED-001
  it('creates HAVEN right after L10, with only SLA initialization events between them, and initializes its SLA records in that transaction', () => {
    const programIndexes = indexesOf('program.created');
    expect(programIndexes).toHaveLength(1);
    const programIndex = programIndexes[0];
    expect(events[programIndex]).toMatchObject({ entityType: 'program', entityId: 'HAVEN', programCode: 'HAVEN' });

    const lastRubric = lastIndexOfAction('rubric.created');
    expect(programIndex).toBeGreaterThan(lastRubric);
    for (const action of actions.slice(lastRubric + 1, programIndex)) expect(SLA_INIT_ACTIONS.has(action)).toBe(true);

    // initializeProgramSla wrote revision 1 of each SLA record in the program's create commit.
    const program = recordById(store, 'programs', 'HAVEN');
    const calendar = records(store, 'programCalendars').find((c) => c.programCode === 'HAVEN');
    const slaConfig = records(store, 'programSlaConfigs').find((c) => c.programCode === 'HAVEN');
    expect(calendar.createdAtIso).toBe(program.createdAtIso);
    expect(slaConfig.createdAtIso).toBe(program.createdAtIso);
    expect(calendar.createdByUserId).toBe(admin.id);
    expect(slaConfig.createdByUserId).toBe(admin.id);
  });

  // @spec DATA-SEED-011, SLA-SEED-001, MDATA-SEED-001
  it('applies the calendar, the SLA configuration and the breach categories as Administrator direct changes after HAVEN is created and before the first flag', () => {
    const programIndex = indexOfAction('program.created');
    const firstFlag = indexOfAction('flag.created');
    expect(firstFlag).toBeGreaterThan(programIndex);
    const window = events.slice(programIndex + 1, firstFlag);

    // One configuration request per subject whose archived value differs from
    // what initializeProgramSla created, activated immediately as a direct
    // change (SLA design, Starting Data and Build Slices; slice 2 decision F7):
    // the calendar, for the holiday years. The archived allowances equal the
    // defaults, so the SLA configuration gets no request (a direct change with
    // no difference is refused).
    const requestEvents = window.filter((e) => e.action === 'sla_configuration_request.activated');
    expect(requestEvents).toHaveLength(1);
    const requests = requestEvents.map((e) => recordById(store, 'slaConfigurationRequests', e.entityId));
    expect(requests.map((r) => r.subject).sort()).toEqual(['calendar']);
    for (const request of requests) {
      expect(request).toMatchObject({ programCode: 'HAVEN', direct: true, status: 'activated', requestedByUserId: admin.id });
    }

    // One breach category change set, direct and activated.
    const setEvents = window.filter((e) => e.action === 'breach_category_change_set.activated');
    expect(setEvents).toHaveLength(1);
    expect(recordById(store, 'breachCategoryChangeSets', setEvents[0].entityId)).toMatchObject({
      programCode: 'HAVEN',
      direct: true,
      status: 'activated',
      requestedByUserId: admin.id,
    });

    // The calendar is revised twice before the first flag: once by
    // initializeProgramSla (SLA-INIT-005) and once by the direct change
    // (SLA-GOV-045), the second after HAVEN's create. The SLA configuration
    // keeps the revision initializeProgramSla wrote (F7).
    const before = actions.slice(0, firstFlag);
    expect(before.filter((a) => a === 'program_calendar.revised')).toHaveLength(2);
    expect(before.filter((a) => a === 'program_sla_config.revised')).toHaveLength(1);
    expect(window.some((e) => e.action === 'program_calendar.revised')).toBe(true);
    const programRequestId = events[programIndex].requestId;
    expect(window.filter((e) => e.action === 'program_sla_config.revised' && e.requestId !== programRequestId)).toEqual([]);

    // The Haven categories other than Other are created by the direct set,
    // and the three standard defaults absent from Haven's list are updated (deactivated).
    const havenStandard = breachCategoriesOf(config).filter((c) => !isMandatoryReason(c));
    expect(window.filter((e) => e.action === 'breach_category.created').length).toBeGreaterThanOrEqual(havenStandard.length);
    expect(window.filter((e) => e.action === 'breach_category.updated').length).toBeGreaterThanOrEqual(3);

    for (const event of window) {
      expect(event).toMatchObject({ actorUserId: admin.id, actorRole: 'administrator', source: 'seed' });
    }
  });

  // @spec DATA-SEED-015, MDATA-SEED-001
  it('creates the three flags, then the five other users, then activates HAVEN, then creates the Care Navigators', () => {
    const flagIndexes = indexesOf('flag.created');
    expect(flagIndexes).toHaveLength(3);
    expect(flagIndexes[2] - flagIndexes[0]).toBe(2);
    const flagCodes = flagIndexes.map((i) => recordById(store, 'flags', events[i].entityId).code);
    expect([...flagCodes].sort()).toEqual(['CF-03', 'RF-04', 'RF-07']);

    const firstOrg = indexOfAction('settings.organization_updated');
    const userIndexes = indexesOf('user.created').filter((i) => i > firstOrg);
    expect(userIndexes).toHaveLength(5);
    expect(userIndexes[0]).toBeGreaterThan(flagIndexes[2]);
    const userEmails = userIndexes.map((i) => recordById(store, 'users', events[i].entityId).email).sort();
    expect(userEmails).not.toContain('admin@test.local');
    expect(userEmails).toEqual(
      ['director@test.local', 'operations@test.local', 'opslead@test.local', 'qalead@test.local', 'qas@test.local'],
    );

    const activationIndexes = indexesOf('program.activated');
    expect(activationIndexes).toHaveLength(1);
    expect(events[activationIndexes[0]]).toMatchObject({ entityType: 'program', entityId: 'HAVEN' });
    expect(activationIndexes[0]).toBeGreaterThan(userIndexes[4]);

    const cnIndexes = indexesOf('care_navigator.created');
    expect(cnIndexes.length).toBeGreaterThan(0);
    expect(cnIndexes[0]).toBeGreaterThan(activationIndexes[0]);
    expect(cnIndexes).toHaveLength(records(store, 'careNavigators').length);
  });

  // @spec DATA-SEED-016, MDATA-SEED-006, MDATA-SEED-001
  it('creates the snippets after the last Care Navigator and inserts the organization default recurrence policy after the snippets, as the last change before store.seeded', () => {
    const lastCn = lastIndexOfAction('care_navigator.created');
    const snippetIndexes = indexesOf('snippet.created');
    expect(snippetIndexes.length).toBeGreaterThan(0);
    expect(snippetIndexes[0]).toBeGreaterThan(lastCn);
    expect(snippetIndexes).toHaveLength(records(store, 'snippets').length);

    const policyIndex = indexOfAction('recurrence_policy.created');
    expect(policyIndex).toBeGreaterThan(snippetIndexes[snippetIndexes.length - 1]);
    expect(policyIndex).toBe(actions.length - 2);

    const policies = records(store, 'recurrencePolicies');
    expect(policies).toHaveLength(1);
    expect(events[policyIndex]).toMatchObject({ entityType: 'recurrence_policy', entityId: policies[0].id, programCode: null });
    expect(events[actions.length - 1]).toMatchObject({ action: 'store.seeded', source: 'seed' });
  });
});

describe('seed master data: handlers and actor', () => {
  // @spec MDATA-SEED-008
  it('runs every MDATA handler as the seeded Administrator with source seed', () => {
    const mdataEvents = events.filter((event) => MDATA_ACTION_RE.test(event.action));
    // organization + 10 rubrics + program create + 3 flags + activation, at least, plus Care Navigators and snippets
    expect(mdataEvents.length).toBeGreaterThanOrEqual(16);
    for (const event of mdataEvents) {
      expect({ action: event.action, actorUserId: event.actorUserId, actorRole: event.actorRole, source: event.source }).toEqual({
        action: event.action,
        actorUserId: admin.id,
        actorRole: 'administrator',
        source: 'seed',
      });
    }
    expect(admin).toMatchObject({ role: 'administrator', status: 'active' });
  });

  // @spec MDATA-SEED-003, MDATA-SEED-008
  it('gives every master record exactly one matching created event and stamps it as created by the Administrator', () => {
    const cases = [
      ['rubrics', 'rubric.created'],
      ['flags', 'flag.created'],
      ['careNavigators', 'care_navigator.created'],
      ['snippets', 'snippet.created'],
      ['programs', 'program.created'],
    ];
    for (const [collection, action] of cases) {
      const stored = records(store, collection);
      expect(stored.length).toBeGreaterThan(0);
      for (const record of stored) {
        const created = events.filter((event) => event.action === action && event.entityId === record.id);
        expect({ collection, id: record.id, created: created.length }).toEqual({ collection, id: record.id, created: 1 });
        expect(record.createdByUserId).toBe(admin.id);
      }
    }
  });
});

describe('seed master data: the credential transaction', () => {
  // @spec DATA-SEED-057
  it('sets every user hasPassword in one Administrator commit after the last users.create and before HAVEN is activated', () => {
    const users = records(store, 'users');
    expect(users).toHaveLength(6);
    for (const user of users) {
      expect({ email: user.email, version: user.version, updatedByUserId: user.updatedByUserId, hasPassword: user.credentialState?.hasPassword }).toEqual({
        email: user.email,
        version: 2,
        updatedByUserId: admin.id,
        hasPassword: true,
      });
    }
    const masterNumber = (requestId) => Number(/^seed-\d+-m(\d+)$/.exec(requestId ?? '')?.[1] ?? NaN);
    const lastUser = events[lastIndexOfAction('user.created')];
    const activation = events[indexOfAction('program.activated')];
    // The commit between the last user create and the activation is the credential transaction (IAM-SEED-006).
    const between = events.filter((event) => masterNumber(event.requestId) === masterNumber(lastUser.requestId) + 1);
    expect(between.map((event) => event.action)).toEqual(Array(6).fill('user.updated'));
    expect(masterNumber(activation.requestId)).toBe(masterNumber(lastUser.requestId) + 2);
    // Every user's last update is at the same instant: one commit.
    expect(new Set(users.map((user) => user.updatedAtIso)).size).toBe(1);
  });

  // @spec IAM-SEED-006, DATA-SEED-057
  it('writes one user.updated per seeded user in one seed transaction, after the last user.created and before program.activated, as the Administrator', () => {
    const updates = events.filter((event) => event.action === 'user.updated');
    expect(updates.map((event) => event.entityId).sort()).toEqual(records(store, 'users').map((user) => user.id).sort());
    expect(updates).toHaveLength(6);
    expect(new Set(updates.map((event) => event.requestId)).size).toBe(1);
    expect(updates[0].requestId).toMatch(/^seed-\d+-m\d+$/);
    const first = events.indexOf(updates[0]);
    expect(first).toBeGreaterThan(lastIndexOfAction('user.created'));
    expect(events.indexOf(updates[5])).toBeLessThan(indexOfAction('program.activated'));
    for (const event of updates) {
      expect(event).toMatchObject({ entityType: 'user', actorUserId: admin.id, actorRole: 'administrator', source: 'seed' });
      expect(event.changes).toEqual([{ field: 'credentialState.hasPassword', from: false, to: true }]);
      expect(JSON.stringify(event)).not.toMatch(/\$2[ab]\$|passwordHash/);
    }
  });
});
