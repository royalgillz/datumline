// @vitest-environment node
//
// Visibility of `reportDefinitions` records (sub-slice 11a, area A5;
// identity-access design: Visibility by collection, the `reportDefinitions`
// row; reporting design: Visibility and running; decision G261 of
// docs/research/slice11/decisions-11.md).
//
// canSee (server/iam/visibility.js):
//   - the Administrator sees every definition, drafts and deleted drafts
//     included (IAM-VIS-024);
//   - QAS, QA Lead, Operational Lead and Program Director follow RPT's rule
//     for `reports.read`: a definition that is not deleted and has a published
//     version, any version, whose `audience` is the viewer's role (G261: any
//     version, so an earlier export stays reconcilable). QAS holds no
//     `reports.read` and is never an audience, so it sees none (IAM-VIS-025);
//   - Operational Personnel see none, and their list query matches nothing
//     (IAM-VIS-026).
//
// projectDefinitionFor(actor, record) (server/services/reports/definitions.js,
// G261) is the projection RPT's GET routes apply. Contract this file fixes
// where the designs leave the shape open:
//   - the Administrator receives the record unchanged, workingDraft included;
//   - another `reports.read` role receives a copy holding the envelope and
//     `status`, with `publishedVersions` narrowed to the versions whose
//     `content.audience` is the role, in stored order, and no `workingDraft`
//     key; the input record is not changed;
//   - it returns null when no published version names the role (the route
//     answers 404 NOT_FOUND then).
//
// Final location: tests/server/iam/visibility-report-definitions.test.js
// (imports below are relative to that location).
// Test data only: every user and record is fictional and no record holds PHI.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee, scopeFilter } from '../../../server/iam/visibility.js';
import { projectDefinitionFor } from '../../../server/services/reports/definitions.js';

import { buildVisibilityRepo, deletedMarker, entriesOf, USERS } from '../../helpers/server/iam-fixtures.js';
import { nextTestId } from '../../helpers/server/record-builders.js';
import { START_ISO } from '../../helpers/server/timings.js';

function actorOf(user) {
  return buildActor(user, { sessionId: 'S1', provider: 'local' });
}

// ---------------------------------------------------------------------------
// Fixture definitions (reporting design: Report definition record)

function draftContent(audience, name) {
  return {
    name,
    description: '',
    audience,
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'relative', preset: 'last_30_days' } },
    groupBy: 'none',
    metrics: [{ key: 'quality.avg_score', params: {} }],
    chartType: 'table',
  };
}

function publishedVersion(publishedVersionNumber, audience, name) {
  return {
    id: nextTestId('RPV'),
    publishedVersion: publishedVersionNumber,
    content: draftContent(audience, name),
    catalogVersion: 1,
    metricDefinitionVersions: { 'quality.avg_score': 1 },
    publishedAtIso: START_ISO,
    publishedByUserId: USERS.admin.id,
  };
}

/**
 * A report definition. `audiences` lists the audience of each published
 * version in order (empty: never published); the working draft names
 * `draftAudience`.
 */
function definition({ name, status, audiences = [], draftAudience = audiences.at(-1) ?? 'qa_lead', deleted = null }) {
  return {
    id: nextTestId('RPD'),
    version: audiences.length + 1,
    createdAtIso: START_ISO,
    createdByUserId: USERS.admin.id,
    updatedAtIso: START_ISO,
    updatedByUserId: USERS.admin.id,
    deleted,
    status,
    workingDraft: draftContent(draftAudience, name),
    publishedVersions: audiences.map((audience, i) => publishedVersion(i + 1, audience, name)),
  };
}

const DEFS = {
  draftForQaLead: definition({ name: 'Draft for QA Lead', status: 'draft', draftAudience: 'qa_lead' }),
  deletedDraft: definition({ name: 'Deleted draft', status: 'draft', draftAudience: 'qa_lead', deleted: deletedMarker() }),
  qaLead: definition({ name: 'QA Lead report', status: 'published', audiences: ['qa_lead'] }),
  opsLead: definition({ name: 'Operational Lead report', status: 'published', audiences: ['ops_lead'] }),
  director: definition({ name: 'Program Director report', status: 'published', audiences: ['program_director'] }),
  // Version 1 named the QA Lead; version 2 moved the audience to the Operational Lead.
  movedToOpsLead: definition({ name: 'Moved report', status: 'published', audiences: ['qa_lead', 'ops_lead'] }),
  archivedQaLead: definition({ name: 'Archived QA Lead report', status: 'archived', audiences: ['qa_lead'] }),
  // A published definition whose working draft names another audience than its only version.
  draftChangedAudience: definition({ name: 'Draft changed audience', status: 'published', audiences: ['program_director'], draftAudience: 'qa_lead' }),
};
const ALL_DEFS = Object.values(DEFS);

/** The definitions each reports.read audience role must see: any published version names the role, not deleted. */
const EXPECTED_VISIBLE = {
  qa_lead: [DEFS.qaLead, DEFS.movedToOpsLead, DEFS.archivedQaLead],
  ops_lead: [DEFS.opsLead, DEFS.movedToOpsLead],
  program_director: [DEFS.director, DEFS.draftChangedAudience],
};

const AUDIENCE_USERS = { qa_lead: USERS.qaLead, ops_lead: USERS.opsLead, program_director: USERS.director };

function visibleIds(user) {
  const actor = actorOf(user);
  return ALL_DEFS.filter((record) => canSee(actor, 'reportDefinitions', record)).map((r) => r.id).sort();
}

function idsOf(records) {
  return records.map((r) => r.id).sort();
}

// ---------------------------------------------------------------------------

describe('canSee for reportDefinitions', () => {
  // @spec IAM-VIS-024
  it('admits every definition for the Administrator, never-published, archived and deleted drafts included', () => {
    const admin = actorOf(USERS.admin);
    for (const record of ALL_DEFS) expect(canSee(admin, 'reportDefinitions', record), record.workingDraft.name).toBe(true);
  });

  // @spec IAM-VIS-025, RPT-RUN-005, RPT-RUN-006
  it.each(Object.keys(EXPECTED_VISIBLE))('admits for the %s exactly the definitions with a published version, any version, naming that role', (role) => {
    expect(visibleIds(AUDIENCE_USERS[role])).toEqual(idsOf(EXPECTED_VISIBLE[role]));
  });

  // @spec IAM-VIS-025
  it('keeps a definition visible through an earlier version after a later version moved the audience', () => {
    expect(canSee(actorOf(USERS.qaLead), 'reportDefinitions', DEFS.movedToOpsLead)).toBe(true);
    expect(canSee(actorOf(USERS.opsLead), 'reportDefinitions', DEFS.movedToOpsLead)).toBe(true);
    expect(canSee(actorOf(USERS.director), 'reportDefinitions', DEFS.movedToOpsLead)).toBe(false);
  });

  // @spec IAM-VIS-025, RPT-RUN-006
  it('ignores the working draft: a draft naming the role, or a working draft moved to the role, admits nothing', () => {
    const qaLead = actorOf(USERS.qaLead);
    expect(canSee(qaLead, 'reportDefinitions', DEFS.draftForQaLead)).toBe(false);
    expect(canSee(qaLead, 'reportDefinitions', DEFS.draftChangedAudience)).toBe(false);
  });

  // @spec IAM-VIS-025
  it('hides a soft-deleted definition from every audience role even when a published version names it', () => {
    const deletedPublished = { ...structuredClone(DEFS.qaLead), id: nextTestId('RPD'), deleted: deletedMarker() };
    expect(canSee(actorOf(USERS.qaLead), 'reportDefinitions', deletedPublished)).toBe(false);
    expect(canSee(actorOf(USERS.admin), 'reportDefinitions', deletedPublished)).toBe(true);
  });

  // @spec IAM-VIS-025
  it('admits nothing for a QAS, which holds no reports.read and is never an audience', () => {
    expect(visibleIds(USERS.qasAssigned)).toEqual([]);
    expect(visibleIds(USERS.qasAuthor)).toEqual([]);
  });

  // @spec IAM-VIS-026
  it('admits nothing for Operational Personnel', () => {
    expect(visibleIds(USERS.opsAssigned)).toEqual([]);
    expect(visibleIds(USERS.opsOther)).toEqual([]);
    expect(visibleIds(USERS.opsOutside)).toEqual([]);
  });
});

describe('scopeFilter for reportDefinitions over a real repository', () => {
  let repo;
  beforeAll(async () => {
    repo = await buildVisibilityRepo(entriesOf('reportDefinitions', ALL_DEFS));
  });

  function scopedList(user) {
    const filter = scopeFilter(actorOf(user), 'reportDefinitions') ?? {};
    return repo.list('reportDefinitions', { ...filter, includeDeleted: true });
  }

  // @spec IAM-VIS-026
  it('returns no record to Operational Personnel', () => {
    expect(scopedList(USERS.opsAssigned)).toEqual([]);
  });

  // @spec IAM-VIS-024, IAM-VIS-025
  it('does not narrow the query for the Administrator or an audience role, so canSee decides every record', () => {
    expect(idsOf(scopedList(USERS.admin))).toEqual(idsOf(ALL_DEFS));
    for (const role of Object.keys(EXPECTED_VISIBLE)) {
      const listed = scopedList(AUDIENCE_USERS[role]);
      expect(idsOf(listed)).toEqual(idsOf(ALL_DEFS));
      const actor = actorOf(AUDIENCE_USERS[role]);
      expect(idsOf(listed.filter((r) => canSee(actor, 'reportDefinitions', r)))).toEqual(idsOf(EXPECTED_VISIBLE[role]));
    }
  });
});

describe('projectDefinitionFor (the projection RPT reads apply)', () => {
  // @spec RPT-RUN-001
  it('returns the whole record to the Administrator, working draft included', () => {
    const admin = actorOf(USERS.admin);
    for (const record of ALL_DEFS) expect(projectDefinitionFor(admin, record)).toEqual(record);
  });

  // @spec IAM-VIS-025, RPT-RUN-005
  it('narrows a non-Administrator read to the published versions naming the role, without workingDraft', () => {
    const record = DEFS.movedToOpsLead;
    const before = structuredClone(record);

    const forQaLead = projectDefinitionFor(actorOf(USERS.qaLead), record);
    expect(forQaLead).not.toHaveProperty('workingDraft');
    expect(forQaLead.id).toBe(record.id);
    expect(forQaLead.version).toBe(record.version);
    expect(forQaLead.status).toBe('published');
    expect(forQaLead.publishedVersions).toEqual([record.publishedVersions[0]]);

    const forOpsLead = projectDefinitionFor(actorOf(USERS.opsLead), record);
    expect(forOpsLead).not.toHaveProperty('workingDraft');
    expect(forOpsLead.publishedVersions).toEqual([record.publishedVersions[1]]);

    expect(record, 'the stored record is not changed').toEqual(before);
  });

  // @spec IAM-VIS-025, RPT-RUN-005
  it('keeps every version naming the role, in stored order, and the archived status', () => {
    const record = definition({ name: 'Three versions', status: 'archived', audiences: ['qa_lead', 'ops_lead', 'qa_lead'] });
    const projected = projectDefinitionFor(actorOf(USERS.qaLead), record);
    expect(projected.status).toBe('archived');
    expect(projected.publishedVersions.map((v) => v.publishedVersion)).toEqual([1, 3]);
    expect(projected.publishedVersions.every((v) => v.content.audience === 'qa_lead')).toBe(true);
  });

  // @spec RPT-RUN-006
  it('returns null when no published version names the role', () => {
    expect(projectDefinitionFor(actorOf(USERS.director), DEFS.movedToOpsLead)).toBeNull();
    expect(projectDefinitionFor(actorOf(USERS.qaLead), DEFS.draftForQaLead)).toBeNull();
    expect(projectDefinitionFor(actorOf(USERS.qaLead), DEFS.draftChangedAudience)).toBeNull();
  });
});
