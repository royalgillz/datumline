// @vitest-environment node
//
// Registration of the report definition create and actions (sub-slice 11a,
// area A4) and the rule that every component declares the permission of
// each create and action it registers (DATA-SEAM-014).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (API Summary: `POST /api/report-definitions` creates a draft and
// `POST /api/report-definitions/:id/actions/<update | publish | archive |
// unarchive | delete | restore>` applies the lifecycle, both requiring
// `masterdata.manage`), docs/intent/data-platform/data-platform-design.md
// (Component registration: a component registers its creates and actions
// through `platform.action` and declares each one inside its `register`
// through `platform.use("iam.declarePermissions")` with its
// `<collection>.<actionName>` string; Module Map: `assemble` registers every
// component in the production order and resolves every `platform.use`),
// docs/intent/identity-access/identity-access-design.md (Permission
// declarations: `canPerform` answers FORBIDDEN for an undeclared action and
// for an actor without the declared capability) and decision G258 of
// docs/research/slice11/decisions-11.md (server/components/rpt.js registers
// the `reportDefinitions` collection, its create and actions with their
// permission declarations).
//
// The assembly here is the one the seeded API tests start
// (seeded-server.js seededAppComponents plus WORK and RPT, the real IAM on
// its test environment), registered in the production order on a fresh
// registry whose `use("iam.declarePermissions")` is recorded per component,
// so a declaration counts only when the component makes it inside its own
// `register`. An action whose handler is a function another component
// provides (EVAL registers SLA's `sla.reassignSlaOwner` on `evaluations`)
// is declared by that providing component instead, which owns its rule, and
// never by the registering one. IAM
// provides `iam.declarePermissions` itself and declares its own actions
// (`users.create`) by calling that function directly inside its `register`;
// those are read from IAM's default permission registry (`declarationFor`),
// which only this file's assemblies fill, because Vitest loads modules
// afresh for each test file.
//
// Final location: tests/server/reports/definition-registration.test.js
// (imports below are relative to that location).
//
// Test data only: the actors are the fictional fixture users of
// iam-fixtures.js.

import { describe, expect, it } from 'vitest';

import { PRODUCTION_COMPONENTS } from '../../../server/components/index.js';
import { buildActor } from '../../../server/iam/actor.js';
import { createPermissionRegistry, declarationFor, FORBIDDEN } from '../../../server/iam/permissions.js';
import { createRegistry } from '../../../server/registry.js';
import { orderComponents } from '../../../server/server.js';

import { ROLE_USERS } from '../../helpers/server/iam-fixtures.js';
import { DEFINITION_ACTIONS, REPORT_DEFINITIONS } from '../../helpers/server/report-definition-fixtures.js';
import { rptComponent, workComponent } from '../../helpers/server/rpt-test-server.js';
import { seededAppComponents } from '../../helpers/server/seeded-server.js';

const DECLARE = 'iam.declarePermissions';

/**
 * Registers the full assembly in the production order, recording every
 * declaration each component makes while its `register` runs.
 * @returns {{ registry: object, keys: string[], provider: string | null, declared: Array<{ component: string, action: string, capability: string[], responsibility: Function | null }> }}
 */
function assembleRecording() {
  const registry = createRegistry();
  const declared = [];
  let provider = null;
  const components = orderComponents(seededAppComponents({ extra: [workComponent, rptComponent] }));
  for (const component of components) {
    const platform = registry.forComponent(component.key);
    let registering = true;
    const recording = {
      ...platform,
      provide(name, fn) {
        if (name === DECLARE) provider = component.key;
        return platform.provide(name, fn);
      },
      use(name) {
        const fn = platform.use(name);
        if (name !== DECLARE) return fn;
        return (entries) => {
          if (registering) {
            for (const entry of entries) {
              declared.push({ component: component.key, action: entry.action, capability: [].concat(entry.capability), responsibility: entry.responsibility ?? null });
            }
          }
          return fn(entries);
        };
      },
    };
    component.register(recording);
    registering = false;
  }
  registry.resolveUses(components.map((component) => component.key));
  return { registry, keys: components.map((component) => component.key), provider, declared };
}

/** The `<collection>.<name>` string DATA passes to canPerform. */
function actionString(entry) {
  return `${entry.collection}.${entry.name}`;
}

/** The component key of a provided handler named `<componentKey>.<functionName>`, or null. */
function providerOf(handler) {
  const match = /^([a-z][A-Za-z0-9]*)\.[a-z][A-Za-z0-9]*$/.exec(handler?.name ?? '');
  return match ? match[1] : null;
}

function actorOf(roleKey) {
  return buildActor(ROLE_USERS[roleKey], { sessionId: null, provider: 'seed' });
}

// ---------------------------------------------------------------------------

describe('every registered create and action has a permission declaration', () => {
  // @spec DATA-SEAM-014
  it('assembles every production component', () => {
    const { keys } = assembleRecording();

    expect([...keys].sort()).toEqual(PRODUCTION_COMPONENTS.map((component) => component.key).sort());
  });

  // @spec DATA-SEAM-014
  it('declares each action, inside the register of the component that registers it or provides its handler, with its <collection>.<actionName> string and a capability', () => {
    const { registry, provider, declared } = assembleRecording();
    const actions = registry.actions();
    expect(actions.length).toBeGreaterThan(0);
    expect(provider).toBe('iam');

    const undeclared = actions
      .filter((entry) => {
        if (entry.component === provider) return declarationFor(actionString(entry)) === null;
        const owners = new Set([entry.component, providerOf(entry.handler)].filter(Boolean));
        return !declared.some((d) => d.action === actionString(entry) && owners.has(d.component) && d.capability.length > 0);
      })
      .map((entry) => `${entry.component}: ${actionString(entry)}`);

    expect(undeclared).toEqual([]);
  });

  // @spec DATA-SEAM-014
  it('lets canPerform decide each registered action for an Administrator from those declarations alone', () => {
    const { registry, provider, declared } = assembleRecording();
    const permissions = createPermissionRegistry();
    permissions.declarePermissions(declared.map(({ action, capability, responsibility }) => ({ action, capability, responsibility })));

    for (const entry of registry.actions().filter((candidate) => candidate.component !== provider)) {
      expect(permissions.declarationFor(actionString(entry)), actionString(entry)).not.toBeNull();
    }
    // An action nobody declared stays closed.
    expect(permissions.canPerform(actorOf('administrator'), `${REPORT_DEFINITIONS}.duplicate`, null)).toBe(FORBIDDEN);
  });

  // @spec DATA-SEAM-014
  it('declares an action whose handler another component provides in that providing component instead, never in the registering one', () => {
    const { registry, declared } = assembleRecording();
    const provided = registry.actions().filter((entry) => {
      const owner = providerOf(entry.handler);
      return owner !== null && owner !== entry.component;
    });
    // EVAL registers SLA's handler on evaluations (EVAL-CHECK-028).
    expect(provided.map((entry) => `${entry.component}: ${actionString(entry)}`)).toContain('eval: evaluations.reassignSlaOwner');

    for (const entry of provided) {
      const byComponent = declared.filter((d) => d.action === actionString(entry)).map((d) => d.component);
      expect(byComponent, actionString(entry)).toEqual([providerOf(entry.handler)]);
    }
  });

  // @spec DATA-SEAM-014
  it('has IAM declare its own creates and actions directly, not through platform.use("iam.declarePermissions")', () => {
    const { registry, provider, declared } = assembleRecording();
    const own = registry.actions().filter((entry) => entry.component === provider);
    expect(own.map(actionString)).toContain('users.create');

    for (const entry of own) {
      // No component, IAM included, reached these through the provided function, yet each is declared.
      expect(declared.filter((d) => d.action === actionString(entry)), actionString(entry)).toEqual([]);
      expect(declarationFor(actionString(entry)), actionString(entry)).not.toBeNull();
    }
  });
});

describe('the report definition create and lifecycle actions', () => {
  // @spec RPT-API-008, RPT-API-009
  it('registers the reportDefinitions collection, its create and exactly the six record actions, all from rpt', () => {
    const { registry } = assembleRecording();

    expect(registry.collectionFor(REPORT_DEFINITIONS)).not.toBeNull();
    const entries = registry.actions().filter((entry) => entry.collection === REPORT_DEFINITIONS);
    expect(entries.map((entry) => entry.name).sort()).toEqual(['create', ...DEFINITION_ACTIONS].sort());
    for (const entry of entries) {
      expect(entry.component).toBe('rpt');
      expect(entry.kind).toBe(entry.name === 'create' ? 'create' : 'record');
      expect(entry.bulkMode).toBeNull();
    }
  });

  // @spec RPT-API-008, RPT-API-009, RPT-LIFE-014, DATA-SEAM-014
  it('declares the create and each action inside rpt with masterdata.manage and no responsibility predicate', () => {
    const { declared } = assembleRecording();

    const rpt = declared.filter((d) => d.action.startsWith(`${REPORT_DEFINITIONS}.`));
    expect(rpt.map((d) => d.action).sort()).toEqual(['create', ...DEFINITION_ACTIONS].map((name) => `${REPORT_DEFINITIONS}.${name}`).sort());
    for (const d of rpt) {
      expect(d).toEqual({ component: 'rpt', action: d.action, capability: ['masterdata.manage'], responsibility: null });
    }
  });

  // @spec RPT-LIFE-014
  it('permits the Administrator and forbids every other role, through canPerform on those declarations', () => {
    const { declared } = assembleRecording();
    const permissions = createPermissionRegistry();
    permissions.declarePermissions(
      declared.filter((d) => d.component === 'rpt').map(({ action, capability, responsibility }) => ({ action, capability, responsibility })),
    );
    const record = { id: 'RPD-01JA4M2Q7X0000000000000001', status: 'published', deleted: null };

    for (const name of ['create', ...DEFINITION_ACTIONS]) {
      const action = `${REPORT_DEFINITIONS}.${name}`;
      const target = name === 'create' ? null : record;
      expect(permissions.canPerform(actorOf('administrator'), action, target), action).toBeNull();
      for (const roleKey of ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director']) {
        expect(permissions.canPerform(actorOf(roleKey), action, target), `${roleKey} ${action}`).toBe(FORBIDDEN);
      }
    }
  });
});
