// @vitest-environment node
//
// API tests for the seeded missing-owner story (sub-slice 10b, area B13;
// G243): the whole assembly started at the anchor on a copy of the default
// full seed answers as a store in which the story ran to its end before the
// anchor. The Administrator's users read shows the story user deactivated
// and the six test accounts active; the alerted QA Lead, Administrator and
// Ops Lead hold the episode's `sla_missing_owner` items with their work
// closed; the evaluation read shows a valid current owner; and a scan run at
// the anchor finds no missing owner to open, so it writes no episode and no
// alert.
//
// Expected behavior comes from:
//   - docs/intent/sla/sla-design.md, Starting Data and Build Slices (the
//     slice-10 story), SLA scan job step 4 (an episode starts when
//     `missingOwnerReason` is set and the entry has no open episode, and
//     `sla_missing_owner` is emitted while it is set), Missing-owner
//     episodes (server-internal collection), the open attempt shape
//     (`activeAttempt.currentOwner`, `activeAttempt.missingOwnerReason`);
//   - docs/research/slice10/decisions-10.md G243 (no open missing-owner item
//     at the anchor; the six test accounts are never deactivated);
//   - docs/intent/notifications/notifications-design.md, Work Items
//     (`workClosedAtIso` set once the work ended or moved) and Endpoints
//     (GET /api/notifications, newest first, `meta.nextCursor` paging,
//     `limit` at most 200);
//   - docs/intent/identity-access/identity-access-design.md, users read.
//
// Setup: startSeededAppServer on fullSeed() at the anchor, jobs off; the
// test runs `sla.scan` itself with the job runner. The story user and the
// story evaluation are found from the committed store (the one
// `ops_personnel` user that is not a START-HERE.txt account, and the
// evaluation of its missing-owner episode); every assertion reads HTTP
// responses, except the scan's writes, which no endpoint exposes
// (`slaOwnerEpisodes` is server-internal).
//
// Final location: tests/api/seed/missing-owner-seed.test.js (imports are
// relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic. Vitest
// project 'api'.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ANCHOR_ISO, fullSeed, SEED_ACCOUNTS, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const TEST_EMAILS = new Set(SEED_ACCOUNTS.map((account) => account.email));

let server;
let storyUser;
let episode;

beforeAll(async () => {
  server = await startSeededAppServer({ run: await fullSeed(), clockIso: ANCHOR_ISO });
  const candidates = server.records('users').filter((u) => u.role === 'ops_personnel' && !TEST_EMAILS.has(String(u.email).toLowerCase()));
  if (candidates.length !== 1) throw new Error(`Expected one story Operational Personnel user, found ${candidates.length}.`);
  storyUser = candidates[0];
  const owned = server.records('evaluations').flatMap((evaluation) => (evaluation.slaAttempts ?? [])
    .flatMap((attempt) => (attempt.ownershipHistory ?? []).filter((entry) => entry.ownerUserId === storyUser.id)));
  const episodes = server.records('slaOwnerEpisodes').filter((e) => owned.some((entry) => entry.id === e.ownershipEntryId));
  if (episodes.length !== 1) throw new Error(`Expected one missing-owner episode of the story user, found ${episodes.length}.`);
  episode = episodes[0];
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

/** Every notification of the session user, walking GET /api/notifications page by page. */
async function allNotifications(client) {
  const all = [];
  let cursor;
  do {
    const res = await client.get('/api/notifications', { query: cursor ? { limit: 200, cursor } : { limit: 200 } });
    expect(res.status).toBe(200);
    all.push(...res.body.data);
    cursor = res.body.meta.nextCursor;
  } while (cursor);
  return all;
}

describe('the seeded store at the anchor after the missing-owner story', () => {
  // @spec SLA-SEED-003, DATA-SEED-062
  it('lists the story user as an inactive HAVEN Operational Personnel user and every test account as active', async () => {
    const admin = await server.signInAs('administrator');
    const res = await admin.client.get('/api/users');
    expect(res.status).toBe(200);
    const story = res.body.data.find((u) => u.id === storyUser.id);
    expect(story).toMatchObject({ role: 'ops_personnel', status: 'inactive', programCodes: ['HAVEN'] });
    for (const account of SEED_ACCOUNTS) {
      const listed = res.body.data.find((u) => String(u.email).toLowerCase() === account.email);
      expect(listed, account.email).toMatchObject({ status: 'active', role: account.role });
    }
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('gives the QA Lead, the Administrator and the Ops Lead the episode alert with its work already closed', async () => {
    for (const roleKey of ['qa_lead', 'administrator', 'ops_lead']) {
      const session = await server.signInAs(roleKey);
      const alerts = (await allNotifications(session.client))
        .filter((n) => n.type === 'sla_missing_owner' && n.link?.entityId === episode.evaluationId);
      expect(alerts, roleKey).toHaveLength(1);
      expect(alerts[0], roleKey).toMatchObject({ priority: 'action', workKey: `attempt:${episode.attemptId}#${episode.ownershipEntryId}` });
      expect(alerts[0].workClosedAtIso, roleKey).not.toBeNull();
      expect(Date.parse(alerts[0].workClosedAtIso)).toBeLessThanOrEqual(Date.parse(ANCHOR_ISO));
    }
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('shows no open missing-owner alert to any lead or Administrator at the anchor', async () => {
    for (const roleKey of ['qa_lead', 'administrator', 'ops_lead']) {
      const session = await server.signInAs(roleKey);
      const open = (await allNotifications(session.client)).filter((n) => n.type === 'sla_missing_owner' && n.workClosedAtIso === null);
      expect(open.map((n) => n.id), roleKey).toEqual([]);
    }
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('reads the story evaluation with no missing owner on its open attempt', async () => {
    const qaLead = await server.signInAs('qa_lead');
    const res = await qaLead.client.get(`/api/evaluations/${episode.evaluationId}`);
    expect(res.status).toBe(200);
    const active = res.body.data.activeAttempt;
    if (active !== null) {
      expect(active.missingOwnerReason).toBeNull();
      expect(active.currentOwner.ownershipEntryId).not.toBe(episode.ownershipEntryId);
      expect(active.currentOwner.ownerUserId).not.toBe(storyUser.id);
    }
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('runs a scan at the anchor that finds no missing owner: no episode starts and no alert is sent', async () => {
    const episodesBefore = structuredClone(server.records('slaOwnerEpisodes'));
    const alertIdsBefore = server.records('notifications').filter((n) => n.type === 'sla_missing_owner').map((n) => n.id).sort();
    expect(episodesBefore.filter((e) => e.endedAtIso === null)).toEqual([]);

    await server.runner.run('sla.scan', { kind: 'manual' });

    expect(server.records('slaOwnerEpisodes')).toEqual(episodesBefore);
    expect(server.records('notifications').filter((n) => n.type === 'sla_missing_owner').map((n) => n.id).sort()).toEqual(alertIdsBefore);
  });
});
