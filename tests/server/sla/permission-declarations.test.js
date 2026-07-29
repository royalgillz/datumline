// @vitest-environment node
//
// Server tests for SLA's permission declarations and governance registration
// (sub-slice 2d): the entries the `sla` component declares to IAM through
// `iam.declarePermissions`, IAM's `canPerform` answers from those
// declarations (failing closed for an undeclared action), and the
// registration of the governance collections and the `sla.activations` job.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Code modules,
// Registration:
//   - Permission declarations: every SLA create and action, none with a
//     responsibility predicate: `slaConfigurationRequests.create`,
//     `breachCategoryChangeSets.create` and `breachCategoryChangeSets.discard`
//     require `governance.propose` or `governance.approve`;
//     `slaConfigurationRequests.withdraw` and `breachCategoryChangeSets.update`,
//     `.submit` and `.withdraw` require `governance.propose`; `approve`,
//     `reject` and `cancel` of both collections require `governance.approve`;
//     queries are not declared (the preview handler checks its own rule);
//     `evaluations.reassignSlaOwner` arrives with sub-slice 2e;
//   - Collections: `slaConfigurationRequests`, `breachCategoryChangeSets` and
//     `slaConfigurationHistory` with standard reads, the history
//     `appendOnly`; Jobs: `sla.activations` (`everyMs` 60 000);
// docs/intent/identity-access/identity-access-design.md, Permission
// declarations: `iam.declarePermissions([{ action, capability,
// responsibility }])`, `capability` a capability or an array of alternatives;
// `canPerform(actor, action, record)` returns "FORBIDDEN" for an action with
// no declaration or an actor holding none of the capabilities, otherwise
// "NOT_CURRENT_OWNER" when a declared responsibility predicate returns false,
// otherwise null; and the capability matrix (`governance.propose` Program
// Director only, `governance.approve` Administrator only);
// docs/intent/data-platform/data-platform-design.md: Component registration
// (`platform.provide`, `platform.use`, `registry.collections()`,
// `registry.jobs()`).
//
// Assumptions where no design fixes the detail: a declaration's absent,
// undefined or null `responsibility` all mean "no predicate"; a capability
// given as a string and as a one-element array are the same requirement; the
// registry's `use(name)` may be called after registration to reach a provided
// function.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';

import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { createStubMdata, IAM_TEST_ACCOUNTS, iamTestEnv, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { dataComponent } from '../../helpers/server/test-server.js';

const slaComponent = Object.freeze({ key: 'sla', register: registerSla });

const SLA_GOVERNANCE_COLLECTIONS = Object.freeze([
  'slaConfigurationRequests',
  'breachCategoryChangeSets',
  'slaConfigurationHistory',
  'programCalendars',
  'programSlaConfigs',
  'breachCategories',
  'slaOwnerEpisodes',
]);

const PROPOSE_OR_APPROVE = Object.freeze(['governance.approve', 'governance.propose']);
const PROPOSE = Object.freeze(['governance.propose']);
const APPROVE = Object.freeze(['governance.approve']);

/** The declarations SLA-GOV-054 lists, sorted by action. */
const EXPECTED_DECLARATIONS = Object.freeze(
  [
    ['slaConfigurationRequests.create', PROPOSE_OR_APPROVE],
    ['breachCategoryChangeSets.create', PROPOSE_OR_APPROVE],
    ['breachCategoryChangeSets.discard', PROPOSE_OR_APPROVE],
    ['slaConfigurationRequests.withdraw', PROPOSE],
    ['breachCategoryChangeSets.update', PROPOSE],
    ['breachCategoryChangeSets.submit', PROPOSE],
    ['breachCategoryChangeSets.withdraw', PROPOSE],
    ['slaConfigurationRequests.approve', APPROVE],
    ['slaConfigurationRequests.reject', APPROVE],
    ['slaConfigurationRequests.cancel', APPROVE],
    ['breachCategoryChangeSets.approve', APPROVE],
    ['breachCategoryChangeSets.reject', APPROVE],
    ['breachCategoryChangeSets.cancel', APPROVE],
  ]
    .map(([action, capabilities]) => ({ action, capabilities: [...capabilities], responsibility: null }))
    .sort((a, b) => a.action.localeCompare(b.action)),
);

/** A stub IAM sibling that records every permission declaration. */
function createSpyingIam() {
  const declared = [];
  return {
    declared,
    component: {
      key: 'iam',
      register(platform) {
        platform.provide('iam.declarePermissions', (declarations) => {
          declared.push(...declarations);
        });
      },
    },
  };
}

function normalized(declaration) {
  const capabilities = Array.isArray(declaration.capability) ? [...declaration.capability] : [declaration.capability];
  return { action: declaration.action, capabilities: capabilities.sort(), responsibility: declaration.responsibility ?? null };
}

function isSlaGovernanceAction(action) {
  return SLA_GOVERNANCE_COLLECTIONS.includes(String(action).split('.')[0]);
}

/** A registry with data, the given IAM, a stub MDATA, the real SLA and a stub NOTIF. */
function registryWith(iamComponent) {
  const registry = createRegistry();
  for (const component of [dataComponent, iamComponent, createStubMdata(), slaComponent, createStubNotify().component]) {
    component.register(registry);
  }
  return registry;
}

describe('SLA permission declarations', () => {
  // @spec SLA-GOV-054
  it('declares exactly the governance creates and actions with their capabilities and no responsibility predicate', () => {
    const iam = createSpyingIam();
    registryWith(iam.component);

    const declared = iam.declared
      .filter((d) => isSlaGovernanceAction(d.action))
      .map(normalized)
      .sort((a, b) => a.action.localeCompare(b.action));

    expect(declared).toEqual(EXPECTED_DECLARATIONS);
    expect(iam.declared.some((d) => typeof d.responsibility === 'function' && isSlaGovernanceAction(d.action))).toBe(false);
  });

  // @spec SLA-GOV-054
  it('declares no query: the preview is not among the declarations', () => {
    const iam = createSpyingIam();
    registryWith(iam.component);

    expect(iam.declared.map((d) => d.action)).not.toContain('slaConfigurationRequests.preview');
  });
});

describe('canPerform over the SLA declarations', () => {
  function realIamRegistry() {
    const registry = registryWith(createIamComponent({ env: iamTestEnv() }));
    const buildActor = registry.use('iam.buildActor');
    const canPerform = registry.use('iam.canPerform');
    const actorOf = (account) => buildActor(storedUserRecord(account), { sessionId: `test-session-${account.key}`, provider: 'password' });
    return { canPerform, actorOf };
  }

  const REQUEST = Object.freeze({
    id: `SCR-${testUlid(1, Date.parse('2026-10-05T15:00:00.000Z'))}`,
    version: 1,
    programCode: 'HAVEN',
    subject: 'calendar',
    status: 'pending_approval',
    direct: false,
    requestedByUserId: `USR-${testUlid(61, Date.parse('2026-03-01T00:00:00.000Z'))}`,
  });

  // @spec SLA-GOV-054, SLA-GOV-019, SLA-GOV-020, SLA-GOV-023
  it('allows creates to proposers and approvers, decisions to approvers and withdrawal to proposers', async () => {
    const { canPerform, actorOf } = realIamRegistry();
    const admin = await actorOf(IAM_TEST_ACCOUNTS.admin);
    const director = await actorOf(IAM_TEST_ACCOUNTS.director);
    const qaLead = await actorOf(IAM_TEST_ACCOUNTS.qaLead);
    const qas = await actorOf(IAM_TEST_ACCOUNTS.qas);

    const answers = {
      'director create': canPerform(director, 'slaConfigurationRequests.create', null),
      'admin create': canPerform(admin, 'slaConfigurationRequests.create', null),
      'qaLead create': canPerform(qaLead, 'slaConfigurationRequests.create', null),
      'qas create': canPerform(qas, 'slaConfigurationRequests.create', null),
      'admin approve': canPerform(admin, 'slaConfigurationRequests.approve', REQUEST),
      'director approve': canPerform(director, 'slaConfigurationRequests.approve', REQUEST),
      'admin reject': canPerform(admin, 'slaConfigurationRequests.reject', REQUEST),
      'admin cancel': canPerform(admin, 'slaConfigurationRequests.cancel', REQUEST),
      'director cancel': canPerform(director, 'slaConfigurationRequests.cancel', REQUEST),
      // No responsibility predicate: the requester-only rule is the handler's, never NOT_CURRENT_OWNER.
      'director withdraw of another director\'s request': canPerform(director, 'slaConfigurationRequests.withdraw', REQUEST),
      'admin withdraw': canPerform(admin, 'slaConfigurationRequests.withdraw', REQUEST),
      'director change set discard': canPerform(director, 'breachCategoryChangeSets.discard', null),
      'admin change set discard': canPerform(admin, 'breachCategoryChangeSets.discard', null),
      'admin change set submit': canPerform(admin, 'breachCategoryChangeSets.submit', null),
    };

    expect(answers).toEqual({
      'director create': null,
      'admin create': null,
      'qaLead create': 'FORBIDDEN',
      'qas create': 'FORBIDDEN',
      'admin approve': null,
      'director approve': 'FORBIDDEN',
      'admin reject': null,
      'admin cancel': null,
      'director cancel': 'FORBIDDEN',
      'director withdraw of another director\'s request': null,
      'admin withdraw': 'FORBIDDEN',
      'director change set discard': null,
      'admin change set discard': null,
      'admin change set submit': 'FORBIDDEN',
    });
  });

  // @spec SLA-GOV-054
  it('fails closed with FORBIDDEN for actions no component declares, the preview query included', async () => {
    const { canPerform, actorOf } = realIamRegistry();
    const admin = await actorOf(IAM_TEST_ACCOUNTS.admin);
    const director = await actorOf(IAM_TEST_ACCOUNTS.director);

    expect(canPerform(admin, 'slaConfigurationRequests.update', REQUEST)).toBe('FORBIDDEN');
    expect(canPerform(admin, 'slaConfigurationRequests.preview', null)).toBe('FORBIDDEN');
    expect(canPerform(director, 'slaConfigurationRequests.preview', null)).toBe('FORBIDDEN');
    expect(canPerform(admin, 'programCalendars.update', null)).toBe('FORBIDDEN');
    expect(canPerform(admin, 'programSlaConfigs.update', null)).toBe('FORBIDDEN');
    expect(canPerform(admin, 'slaConfigurationHistory.create', null)).toBe('FORBIDDEN');
  });
});

describe('governance registration', () => {
  // @spec SLA-GOV-051, SLA-GOV-021
  it('registers the governance collections with standard reads and the history as append-only', () => {
    const registry = registryWith(createSpyingIam().component);
    const byName = Object.fromEntries(registry.collections().map((entry) => [entry.name, entry]));

    expect(byName.slaConfigurationHistory).toMatchObject({ owner: 'SLA', idKind: 'SCH', appendOnly: true, reads: true });
    expect(byName.slaConfigurationRequests).toMatchObject({ owner: 'SLA', idKind: 'SCR', reads: true });
    expect(byName.breachCategoryChangeSets).toMatchObject({ owner: 'SLA', idKind: 'BCS', reads: true });
  });

  // @spec SLA-GOV-039, DATA-JOB-018
  it('registers sla.activations for the runner every 60 000 ms', () => {
    const registry = registryWith(createSpyingIam().component);

    expect(registry.jobs().find((job) => job.name === 'sla.activations')).toMatchObject({ name: 'sla.activations', owner: 'SLA', everyMs: 60_000 });
  });
});
