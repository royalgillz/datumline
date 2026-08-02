// @vitest-environment node
//
// API tests for the derived Care Navigator live refs that evaluation commits
// cause (sub-slice 2e, area A8): when a commit changes an evaluation's Care
// Navigator or its `opsAssigneeUserIds`, the server re-evaluates `canSee` on
// the affected `careNavigators` records for each live-update subscriber and
// sends `change` or `revoked` refs.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// the Care Navigator profile rule for Operational Personnel; EVAL-VIS-024),
// docs/intent/identity-access/identity-access-design.md (Care Navigators for
// Operational Personnel; Care Navigators for the other scoped roles;
// IAM-VIS-009, IAM-VIS-035, IAM-VIS-043), docs/intent/master-data/master-data-design.md
// (Care Navigator visibility: after a correction every Operational Personnel
// user in `opsAssigneeUserIds` sees the new Care Navigator and keeps the old
// one, which the correction history still names; a reassignment never
// revokes a removed coach's Care Navigator visibility),
// docs/intent/data-platform/data-platform-design.md (Live update events:
// `change` payload `{ storeEpoch, storeRev, changes: [{ collection, id,
// version, op }] }`, `revoked` without a version) and
// docs/research/slice2-decisions-2b-2c.md B1 (these derived refs ship in 2e).
//
// Reading used for the refs: for each affected Care Navigator a subscriber
// who can see it after the commit receives a `change` ref with op `updated`
// and the record's current version (the Care Navigator record itself did not
// change), and a subscriber who could see it only before receives `revoked`;
// a subscriber who can see it in neither state receives nothing, which is
// checked with a later marker commit every subscriber sees (events reach a
// subscriber in storeRev order).
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { A8_ACCOUNTS, prepareA8Store, startA8Server } from '../../helpers/server/eval-a8-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EVENT_WAIT_MS = 3000;
const OPS_OTHER = A8_ACCOUNTS.opsOther;

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareA8Store();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

/** The careNavigators ref for one Care Navigator in a change event, or undefined. */
function cnRef(event, cnId) {
  if (event.event !== 'change') return undefined;
  return event.data.changes.find((c) => c.collection === 'careNavigators' && c.id === cnId);
}

function careNavigatorRefs(stream) {
  return stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes.filter((c) => c.collection === 'careNavigators'));
}

function waitForCnRef(stream, cnId, op) {
  return stream.waitFor((e) => cnRef(e, cnId)?.op === op, EVENT_WAIT_MS).then((e) => cnRef(e, cnId));
}

/** Commits the marker and waits until each stream has received it. */
async function settle(streams) {
  const markerRev = await h.commitMarker();
  await Promise.all(streams.map((s) => s.waitFor((e) => e.event === 'change' && e.data.storeRev === markerRev, EVENT_WAIT_MS)));
}

function cnVersion(cnId) {
  return h.server.repo.get('careNavigators', cnId).version;
}

describe('Operational Personnel subscribers', () => {
  // @spec EVAL-VIS-024, IAM-VIS-035
  it('send the newly assigned Operations user a change ref for the evaluation Care Navigator when assignToOperations adds them to opsAssigneeUserIds', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createSubmitted();
    const assignee = await h.openStream('opsPersonnel');
    const bystander = await h.openStream('opsOther');

    await h.assignToOperations(id, 'opsPersonnel');

    expect(h.stored(id).opsAssigneeUserIds).toEqual([A8_ACCOUNTS.opsPersonnel.id]);
    const ref = await waitForCnRef(assignee, prepared.cnA.id, 'updated');
    expect(ref).toEqual({ collection: 'careNavigators', id: prepared.cnA.id, version: cnVersion(prepared.cnA.id), op: 'updated' });

    await settle([assignee, bystander]);
    expect(careNavigatorRefs(bystander)).toEqual([]);
  });

  // @spec EVAL-VIS-024, IAM-VIS-035
  it('send a change ref for the new owner when SLA reassignment of ops_coaching appends to opsAssigneeUserIds, and never revoke the Care Navigator from the removed coach', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const record = h.stored(id);
    const coaching = record.slaAttempts.find((a) => a.closedAtIso === null);
    const removedCoach = await h.openStream('opsPersonnel');
    const newCoach = await h.openStream('opsOther');

    const res = await h.act('admin', id, 'reassignSlaOwner', {
      baseVersion: record.version,
      attemptId: coaching.id,
      newOwner: { ownerKind: 'user', ownerUserId: OPS_OTHER.id },
      reason: 'The first coach moved to the evening shift.',
    });

    expect(res.status).toBe(200);
    expect(h.stored(id).opsAssigneeUserIds).toEqual([A8_ACCOUNTS.opsPersonnel.id, OPS_OTHER.id]);
    const ref = await waitForCnRef(newCoach, prepared.cnA.id, 'updated');
    expect(ref).toEqual({ collection: 'careNavigators', id: prepared.cnA.id, version: cnVersion(prepared.cnA.id), op: 'updated' });

    await settle([removedCoach, newCoach]);
    // The removed coach loses the evaluation, not the Care Navigator.
    expect(removedCoach.events.some((e) => e.event === 'change' && e.data.changes.some((c) => c.collection === 'evaluations' && c.id === id && c.op === 'revoked'))).toBe(true);
    expect(careNavigatorRefs(removedCoach).filter((c) => c.op === 'revoked')).toEqual([]);
  });

  // @spec EVAL-VIS-024, IAM-VIS-035
  it('send the Operations assignee a change ref for the corrected Care Navigator, keep the old one visible, and send nothing to Operations users never assigned', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const record = h.stored(id);
    const assignee = await h.openStream('opsPersonnel');
    const bystander = await h.openStream('opsOther');

    const res = await h.act('admin', id, 'correctCareNavigator', {
      baseVersion: record.version,
      careNavigatorId: prepared.cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });

    expect(res.status).toBe(200);
    const ref = await waitForCnRef(assignee, prepared.cnB.id, 'updated');
    expect(ref).toEqual({ collection: 'careNavigators', id: prepared.cnB.id, version: cnVersion(prepared.cnB.id), op: 'updated' });

    await settle([assignee, bystander]);
    expect(careNavigatorRefs(assignee).filter((c) => c.op === 'revoked')).toEqual([]);
    expect(careNavigatorRefs(bystander)).toEqual([]);
  });
});

describe('QAS, QA Lead, Operational Lead and Program Director subscribers', () => {
  // @spec IAM-VIS-043
  // Both Care Navigators belong to HAVEN, so canSee is true before and after
  // the correction for these roles: the result does not change and no
  // careNavigators ref is sent (identity-access design, Care Navigators for
  // the other scoped roles, "as for Operational Personnel": refs follow a
  // change of the canSee result). The flip case, an OTHER-only Care Navigator
  // newly named, is covered by tests/api/master-data/care-navigator-derived-refs.test.js.
  it('send none of them a careNavigators ref when the corrected Care Navigator was already visible to them, and revoke neither Care Navigator', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const record = h.stored(id);
    const keys = ['qas', 'qaLead', 'opsLead', 'director'];
    const streams = Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await h.openStream(key)])));

    const res = await h.act('admin', id, 'correctCareNavigator', {
      baseVersion: record.version,
      careNavigatorId: prepared.cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });

    expect(res.status).toBe(200);
    await settle(Object.values(streams));
    for (const key of keys) {
      // Each subscriber still hears about the evaluation itself.
      expect({ key, evaluation: streams[key].events.some((e) => e.event === 'change' && e.data.changes.some((c) => c.collection === 'evaluations' && c.id === id && c.op === 'updated')) }).toEqual({ key, evaluation: true });
      expect({ key, refs: careNavigatorRefs(streams[key]) }).toEqual({ key, refs: [] });
    }
  });

  // @spec IAM-VIS-043
  it('send a reader outside the evaluation program no ref for the corrected Care Navigator', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const record = h.stored(id);
    const outsider = await h.openStream('otherQaLead');

    const res = await h.act('admin', id, 'correctCareNavigator', {
      baseVersion: record.version,
      careNavigatorId: prepared.cnB.id,
      reason: 'The call was handled by Blake, not Avery.',
    });

    expect(res.status).toBe(200);
    await settle([outsider]);
    expect(careNavigatorRefs(outsider)).toEqual([]);
  });
});
