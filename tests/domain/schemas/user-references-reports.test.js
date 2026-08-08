// @vitest-environment node
//
// User references across the whole re-seeded store (sub-slice 11a, area A14):
// every stored user reference is a `USR-<ULID>` user ID naming a stored user,
// never a name or an email, in every collection, the report definitions of
// slice 11 included. This extends tests/domain/schemas/user-references.test.js
// (the schema-level checks of the envelope, deletion marker, audit actor and
// deactivation), which stays.
//
// Expected behavior comes from:
//   - docs/intent/identity-access/identity-access-design.md, User record
//     (records, notification routes and assignment fields reference users by
//     `USR-` ID);
//   - docs/intent/data-platform/data-platform-design.md, Naming (user
//     reference fields end in `UserId`, lists in `UserIds`), record envelope
//     (`createdByUserId`, `updatedByUserId`) and Audit Event Store
//     (`actorUserId`);
//   - docs/intent/reporting/reporting-design.md, Report definition record
//     (`publishedVersions[].publishedByUserId`).
//
// A user reference is any field named `userId`, `userIds` or ending in
// `UserId` or `UserIds`, at any depth. Name snapshots (`...NameSnapshot`) are
// labels kept beside a reference, not references, and are not checked here.
//
// Store: the default full seed (seed-runner.js fullSeed()), which holds every
// collection the seed writes, `reportDefinitions` included.
//
// Final location: tests/domain/schemas/user-references-reports.test.js
// (imports below are relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic. Vitest
// project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { userId } from '../../../src/domain/schemas/envelope.js';

import { walkFields } from '../../helpers/server/seed-history-queries.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';

const USER_REFERENCE_KEY_RE = /^(?:userIds?|.+UserIds?)$/;

let doc;
let references;

/** Every user reference field of the store as `{ path, value }` (arrays expanded to one entry per item). */
function userReferencesOf(store) {
  const found = [];
  for (const [collection, records] of Object.entries(store)) {
    if (!Array.isArray(records)) continue;
    walkFields(records, (key, value, path) => {
      if (!USER_REFERENCE_KEY_RE.test(key)) return;
      const at = `${collection}.${path}`;
      if (Array.isArray(value)) value.forEach((item, i) => found.push({ path: `${at}.${i}`, value: item }));
      else found.push({ path: at, value });
    });
  }
  return found;
}

const shapeOf = (path) => path.replace(/\.\d+(?=\.|$)/g, '');

beforeAll(async () => {
  doc = (await fullSeed()).document;
  references = userReferencesOf(doc);
}, SEED_HOOK_TIMEOUT_MS);

describe('user references in the re-seeded store', () => {
  // @spec IAM-USER-015
  it('holds every user reference, in every collection, as null or the USR- ID of a stored user', () => {
    const userIds = new Set(doc.users.map((u) => u.id));
    const wrong = references
      .filter(({ value }) => value !== null)
      .filter(({ value }) => !userId.safeParse(value).success || !userIds.has(value));
    expect(references.length).toBeGreaterThan(1000);
    expect(wrong).toEqual([]);
  });

  // @spec IAM-USER-015
  it('never holds a user name or email in a user reference field', () => {
    const namesAndEmails = new Set(doc.users.flatMap((u) => [String(u.name).toLowerCase(), String(u.email).toLowerCase()]));
    const named = references.filter(({ value }) => typeof value === 'string' && namesAndEmails.has(value.toLowerCase()));
    expect(named).toEqual([]);
  });

  // @spec IAM-USER-015
  it('references the creating Administrator by USR- ID in report definitions and each published version', () => {
    const admin = doc.users.find((u) => u.email === 'admin@test.local');
    const definitionRefs = references.filter(({ path }) => path.startsWith('reportDefinitions.'));
    const shapes = new Set(definitionRefs.map(({ path }) => shapeOf(path)));
    expect(shapes).toContain('reportDefinitions.createdByUserId');
    expect(shapes).toContain('reportDefinitions.updatedByUserId');
    expect(shapes).toContain('reportDefinitions.publishedVersions.publishedByUserId');
    for (const { path, value } of definitionRefs.filter((r) => /(?:created|updated|published)ByUserId$/.test(r.path))) {
      expect(value, path).toBe(admin.id);
    }
  });

  // @spec IAM-USER-015
  it('covers notification recipients and assignment fields with the same rule', () => {
    const shapes = new Set(references.map(({ path }) => shapeOf(path)));
    for (const shape of [
      'notifications.recipientUserId',
      'notificationLedger.recipientUserId',
      'evaluations.qasUserId',
      'evaluations.assignedOpsUserId',
      'evaluations.slaAttempts.ownershipHistory.ownerUserId',
      'auditEvents.actorUserId',
    ]) {
      expect(shapes, shape).toContain(shape);
    }
  });
});
