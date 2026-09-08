// IAM's role-to-capability matrix in the shared domain module
// (src/domain/capabilities.js), checked cell by cell against the table in
// docs/intent/identity-access/identity-access-design.md, Roles and
// Capabilities.
//
// The expected table below is written from the design, not from the code: one
// row per capability, one column per role key in the design's role-table order
// (QAS, QA Lead, Ops Personnel, Ops Lead, Program Director, Administrator),
// "Y" for a granted cell and "." for an empty one. A further test parses the
// design's Markdown table and requires it to equal this encoding, so a design
// change that is not carried into this test fails here first.
//
// Grant specs cited: IAM-ROLE-001 and the grant specs whose text the client
// matrix satisfies in full. Not cited, because part of their text lies outside
// the matrix: IAM-ROLE-003 (the server's application of program scope),
// IAM-ROLE-008 (use by the server, which has no Datumline code yet),
// IAM-ROLE-009 and IAM-ROLE-023 (the Operational Personnel narrowing is
// IAM-VIS visibility, not the matrix), and IAM-ROLE-002, 004 to 007, 029, 032
// and 033 (server checks, user records and client screens).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPABILITIES,
  CAPABILITY_MATRIX,
  ROLE_KEYS,
  capabilitiesFor,
  isProgramScoped,
} from '@/domain/capabilities.js';
import { HAS_DOCS } from '../../helpers/local-docs.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DESIGN_PATH = path.join(repoRoot, 'docs', 'intent', 'identity-access', 'identity-access-design.md');

// The design's role table, in its order.
const DESIGN_ROLES = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

// The design's capability matrix: capability -> cells for DESIGN_ROLES.
//                           qas  qaL  opsP opsL PD   admin
const DESIGN_MATRIX = [
  ['evaluation.read', 'Y Y Y Y Y Y'],
  ['evaluation.author', 'Y . . . . .'],
  ['evaluation.review', '. Y . . . .'],
  ['evaluation.coach', '. . Y . . .'],
  ['evaluation.correct', '. Y . . . Y'],
  ['evaluation.administer', '. . . . . Y'],
  ['sla.reassign', '. Y . Y . Y'],
  ['recurrence.read', '. Y . Y Y Y'],
  ['recurrence.act', '. Y . Y . .'],
  ['governance.read', '. Y . Y Y Y'],
  ['governance.propose', '. . . . Y .'],
  ['governance.approve', '. . . . . Y'],
  ['insights.own', 'Y . Y . . .'],
  ['reports.read', '. Y . Y Y Y'],
  ['data.export', '. Y . Y Y Y'],
  // @spec AI-CAP-001
  ['ai.agreement.read', '. Y . . Y Y'],
  ['careNavigator.directory.read', '. Y . Y Y Y'],
  ['careNavigator.profile.read', '. Y Y Y Y Y'],
  ['audit.read.all', '. . . . . Y'],
  ['masterdata.manage', '. . . . . Y'],
  ['users.manage', '. . . . . Y'],
  ['identifiers.exportFull', '. . . . . Y'],
  ['system.health', '. . . . . Y'],
  ['notifications.read', 'Y Y Y Y Y Y'],
];

const EXPECTED_CAPABILITIES = DESIGN_MATRIX.map(([capability]) => capability);

/** The role keys granted a capability in the encoded design table. */
function expectedHolders(capability) {
  const row = DESIGN_MATRIX.find(([name]) => name === capability);
  if (!row) throw new Error(`No design row for ${capability}`);
  const cells = row[1].split(' ');
  return DESIGN_ROLES.filter((_role, i) => cells[i] === 'Y');
}

/** The capabilities granted to a role key in the encoded design table. */
function expectedCapabilitiesOf(role) {
  return EXPECTED_CAPABILITIES.filter((capability) => expectedHolders(capability).includes(role));
}

/** Check one matrix row cell by cell against the design. */
function expectRow(capability) {
  const holders = expectedHolders(capability);
  const actual = CAPABILITY_MATRIX[capability];
  expect(actual, `CAPABILITY_MATRIX has no row ${capability}`).toBeDefined();
  for (const role of DESIGN_ROLES) {
    expect(actual.includes(role), `${capability} for ${role}`).toBe(holders.includes(role));
  }
  expect([...actual].sort()).toEqual([...holders].sort());
}

describe.skipIf(!HAS_DOCS)('the encoded table matches the IAM design', () => {
  it('equals the capability matrix table of identity-access-design.md, row by row and cell by cell', () => {
    const text = readFileSync(DESIGN_PATH, 'utf8');
    const section = text.slice(text.indexOf('## Roles and Capabilities'), text.indexOf('## Visibility and Program Scope'));
    const lines = section.split(/\r?\n/);
    const header = lines.find((line) => line.startsWith('| Capability |'));
    expect(header, 'design matrix header row').toBeDefined();
    const columns = header.split('|').slice(2, -1).map((cell) => cell.trim());
    expect(columns).toEqual(['QAS', 'QA Lead', 'Ops Personnel', 'Ops Lead', 'Program Director', 'Administrator']);

    const parsed = lines
      .slice(lines.indexOf(header) + 2)
      .filter((line) => /^\| `[^`]+`/.test(line))
      .map((line) => {
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
        const capability = cells[0].match(/^`([^`]+)`/)[1];
        const grants = cells.slice(1).map((cell) => (cell.startsWith('Y') ? 'Y' : cell === '' ? '.' : '?'));
        return [capability, grants.join(' ')];
      });
    expect(parsed).toEqual(DESIGN_MATRIX);
  });

  it('lists the six role keys in the order of the design role table', () => {
    const text = readFileSync(DESIGN_PATH, 'utf8');
    const section = text.slice(text.indexOf('## Roles and Capabilities'), text.indexOf('## Visibility and Program Scope'));
    const keys = section
      .split(/\r?\n/)
      .map((line) => line.match(/^\| `([a-z_]+)` \| [A-Z]/))
      .filter(Boolean)
      .map((m) => m[1]);
    expect(keys).toEqual(DESIGN_ROLES);
  });
});

describe('role keys', () => {
  // @spec IAM-ROLE-001
  it('defines exactly the six fixed role keys', () => {
    expect([...ROLE_KEYS]).toEqual(DESIGN_ROLES);
    expect(new Set(ROLE_KEYS).size).toBe(6);
    expect(Object.isFrozen(ROLE_KEYS)).toBe(true);
  });

  it('treats the Administrator as unscoped and the other five roles as program-scoped', () => {
    expect(isProgramScoped('administrator')).toBe(false);
    for (const role of ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director']) {
      expect(isProgramScoped(role), role).toBe(true);
    }
    expect(isProgramScoped('care_navigator')).toBe(false);
    expect(isProgramScoped(undefined)).toBe(false);
  });
});

describe('capability list', () => {
  it('names exactly the capabilities of the design table, one matrix row each', () => {
    expect([...CAPABILITIES]).toEqual(EXPECTED_CAPABILITIES);
    expect(Object.keys(CAPABILITY_MATRIX).sort()).toEqual([...EXPECTED_CAPABILITIES].sort());
  });

  it('grants capabilities to role keys only', () => {
    for (const capability of CAPABILITIES) {
      for (const role of CAPABILITY_MATRIX[capability]) expect(DESIGN_ROLES, `${capability}: ${role}`).toContain(role);
    }
  });
});

describe('matrix rows, cell by cell', () => {
  // Granted to all six roles; the Operational Personnel narrowing named by
  // IAM-ROLE-009 is visibility (IAM-VIS), outside the matrix.
  it('evaluation.read: every role', () => expectRow('evaluation.read'));

  // @spec IAM-ROLE-010
  it('evaluation.author: QAS only', () => expectRow('evaluation.author'));

  // @spec IAM-ROLE-011
  it('evaluation.review: QA Lead only', () => expectRow('evaluation.review'));

  // @spec IAM-ROLE-012
  it('evaluation.coach: Operational Personnel only', () => expectRow('evaluation.coach'));

  // @spec IAM-ROLE-013
  it('evaluation.correct: QA Lead and Administrator only', () => expectRow('evaluation.correct'));

  // @spec IAM-ROLE-014
  it('evaluation.administer: Administrator only', () => expectRow('evaluation.administer'));

  // @spec IAM-ROLE-015
  it('sla.reassign: QA Lead, Operational Lead and Administrator only', () => expectRow('sla.reassign'));

  // @spec IAM-ROLE-016
  it('recurrence.read: QA Lead, Operational Lead, Program Director and Administrator only', () =>
    expectRow('recurrence.read'));

  // @spec IAM-ROLE-017
  it('recurrence.act: QA Lead and Operational Lead only', () => expectRow('recurrence.act'));

  // @spec IAM-ROLE-018
  it('governance.read: QA Lead, Operational Lead, Program Director and Administrator only', () =>
    expectRow('governance.read'));

  // @spec IAM-ROLE-019
  it('governance.propose: Program Director only', () => expectRow('governance.propose'));

  // @spec IAM-ROLE-020
  it('governance.approve: Administrator only', () => expectRow('governance.approve'));

  // @spec IAM-ROLE-021
  it('insights.own: QAS and Operational Personnel only', () => expectRow('insights.own'));

  // @spec IAM-ROLE-022
  it('reports.read: QA Lead, Operational Lead, Program Director and Administrator only', () =>
    expectRow('reports.read'));

  // @spec IAM-ROLE-031
  it('data.export: QA Lead, Operational Lead, Program Director and Administrator only', () =>
    expectRow('data.export'));

  // @spec IAM-ROLE-030
  it('careNavigator.directory.read: QA Lead, Operational Lead, Program Director and Administrator only', () =>
    expectRow('careNavigator.directory.read'));

  // Granted to every role but QAS; the Operational Personnel narrowing named by
  // IAM-ROLE-023 is visibility (IAM-VIS-009), outside the matrix.
  it('careNavigator.profile.read: every role but QAS, so Operational Personnel hold it without the directory', () => {
    expectRow('careNavigator.profile.read');
    expect(CAPABILITY_MATRIX['careNavigator.profile.read']).toContain('ops_personnel');
    expect(CAPABILITY_MATRIX['careNavigator.directory.read']).not.toContain('ops_personnel');
  });

  // @spec IAM-ROLE-024
  it('audit.read.all: Administrator only', () => expectRow('audit.read.all'));

  // @spec IAM-ROLE-025
  it('masterdata.manage: Administrator only', () => expectRow('masterdata.manage'));

  // @spec IAM-ROLE-026
  it('users.manage: Administrator only', () => expectRow('users.manage'));

  // @spec IAM-ROLE-027
  it('identifiers.exportFull: Administrator only', () => expectRow('identifiers.exportFull'));

  // @spec IAM-ROLE-028
  it('system.health: Administrator only', () => expectRow('system.health'));

  // @spec IAM-ROLE-034
  it('notifications.read: all six roles', () => expectRow('notifications.read'));
});

describe('capabilitiesFor, column by column', () => {
  // @spec IAM-ROLE-010, IAM-ROLE-011, IAM-ROLE-012, IAM-ROLE-013, IAM-ROLE-014, IAM-ROLE-015, IAM-ROLE-016, IAM-ROLE-017, IAM-ROLE-018, IAM-ROLE-019, IAM-ROLE-020, IAM-ROLE-021, IAM-ROLE-022, IAM-ROLE-024, IAM-ROLE-025, IAM-ROLE-026, IAM-ROLE-027, IAM-ROLE-028, IAM-ROLE-030, IAM-ROLE-031, IAM-ROLE-034
  it.each(DESIGN_ROLES)('gives %s exactly the capabilities of its design column', (role) => {
    const actual = capabilitiesFor(role);
    for (const capability of EXPECTED_CAPABILITIES) {
      expect(actual.includes(capability), `${role}: ${capability}`).toBe(expectedHolders(capability).includes(role));
    }
    expect([...actual].sort()).toEqual(expectedCapabilitiesOf(role).sort());
  });

  it('gives an unknown role key no capability', () => {
    expect(capabilitiesFor('care_navigator')).toEqual([]);
    expect(capabilitiesFor('Administrator')).toEqual([]);
    expect(capabilitiesFor(undefined)).toEqual([]);
  });

  it('returns a new array, so a caller cannot change the matrix', () => {
    const first = capabilitiesFor('qas');
    first.push('users.manage');
    expect(capabilitiesFor('qas')).not.toContain('users.manage');
    expect(CAPABILITY_MATRIX['users.manage']).toEqual(['administrator']);
  });
});
