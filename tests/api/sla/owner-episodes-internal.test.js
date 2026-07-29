// @vitest-environment node
//
// API tests for the server-internal `slaOwnerEpisodes` collection
// (sub-slice 2d, area A7): no endpoint returns its records and its commits
// are not published as change refs.
//
// The in-process server of sla-scan-store.js runs the real IAM, MDATA and
// SLA components, the stub NOTIF and the stub EVAL sibling, on a store where
// HAVEN and OTHER were created (and activated) through the MDATA API. EV-n
// is a submitted OTHER evaluation whose pooled `qa_lead_review` opened at
// 2026-10-05T14:00Z; the stored accounts hold no QA Lead of OTHER, so
// `sla.scan` (run through runScanAt with the manual trigger) starts a
// missing-owner episode (`pool_empty`). The Administrator then signs in
// through POST /api/auth/login (signInAs), so the session is fresh at the
// clock's current instant.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Store Collections: `slaOwnerEpisodes` is server-internal (no endpoint,
//     no client visibility);
//   - Missing-owner episodes, Server-internal: no endpoint reads episodes and
//     DATA does not publish their commits on the live stream;
//   - Code modules, Registration: `slaOwnerEpisodes` is registered without
//     reads;
// and docs/intent/data-platform/data-platform-design.md: Module contracts,
// Standard reads (a collection registered without `reads`, `slaOwnerEpisodes`
// among them, has no read route) and Routes (a request that matches no route
// answers `404 NOT_FOUND` in the error envelope once the session check has
// passed); Platform route bodies (`GET /api/changes?epoch=&sinceRev=`
// answers `{ data: { storeEpoch, storeRev, changes } }`, each ref `{
// collection, id, version, op }`).
//
// The bootstrap is read on the same store (data-platform design, Routes:
// `GET /api/bootstrap` carries no `slaOwnerEpisodes`). Not covered here: IAM
// `canSee` for the collection (IAM's own tests).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { prepareSlaScanStore, SCAN_ACCOUNTS, SCAN_OPEN_ISO, startSlaScanServer } from '../../helpers/server/sla-scan-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACCOUNTS = [SCAN_ACCOUNTS.admin, SCAN_ACCOUNTS.qas, SCAN_ACCOUNTS.qaLead, SCAN_ACCOUNTS.outsider];

/** Ten minutes after the review opened: well inside the session idle window of the sign-in that follows. */
const SCAN_ISO = '2026-10-05T14:10:00.000Z';

afterEach(async () => {
  await closeAllTestServers();
});

/**
 * Starts the server, runs sla.scan once (which starts the episode) and signs
 * the Administrator in. Resolves to the server, the evaluation, the episode,
 * the storeRev before the scan and the scan's run result.
 */
async function startWithEpisode() {
  const { document, built } = await prepareSlaScanStore({
    programs: [
      { code: 'HAVEN', name: 'Haven' },
      { code: 'OTHER', name: 'Other Program' },
    ],
    accounts: ACCOUNTS,
    build: (ctx) => ({
      review: ctx.add(ctx.submittedForReview({ programCode: 'OTHER', qasUserId: SCAN_ACCOUNTS.outsider.id, severity: 'meets_standard' })),
    }),
  });
  const server = await startSlaScanServer({ document, accounts: ACCOUNTS, clockIso: SCAN_OPEN_ISO });
  const revBeforeScan = server.repo.storeRev();
  const scan = await server.runScanAt(SCAN_ISO);
  const episodes = server.episodesOf(built.review);
  if (episodes.length !== 1) throw new Error(`Expected the scan to start one episode, found ${episodes.length}.`);
  const admin = await server.signInAs('admin');
  return { server, admin, evaluation: built.review, episode: episodes[0], revBeforeScan, scan };
}

describe('slaOwnerEpisodes: no endpoint', () => {
  // @spec SLA-EPISODE-006
  it('answers 404 NOT_FOUND to an Administrator for the list, a read by ids and a read by ID, while the episode is stored', async () => {
    const { server, admin, episode } = await startWithEpisode();

    expect(server.records('slaOwnerEpisodes').map((e) => e.id)).toEqual([episode.id]);

    const list = await admin.get('/api/sla-owner-episodes');
    expectErrorEnvelope(list, { status: 404, code: 'NOT_FOUND' });

    const byIds = await admin.get('/api/sla-owner-episodes', { query: { ids: episode.id } });
    expectErrorEnvelope(byIds, { status: 404, code: 'NOT_FOUND' });

    const one = await admin.get(`/api/sla-owner-episodes/${encodeURIComponent(episode.id)}`);
    expectErrorEnvelope(one, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec SLA-EPISODE-006
  it('returns no episode content through the evaluation read either', async () => {
    const { admin, evaluation, episode } = await startWithEpisode();

    const res = await admin.get(`/api/evaluations/${encodeURIComponent(evaluation.id)}`);

    expect(res.status).toBe(200);
    expect(res.text).not.toContain(episode.id);
    expect(res.text).not.toContain('missingOwnerSinceIso');
  });
});

describe('slaOwnerEpisodes: not in the bootstrap', () => {
  // @spec SLA-EPISODE-006
  it('leaves the episode out of GET /api/bootstrap while it is stored', async () => {
    const { server, admin, episode } = await startWithEpisode();
    expect(server.records('slaOwnerEpisodes').map((e) => e.id)).toEqual([episode.id]);

    const res = await admin.get('/api/bootstrap');

    expect(res.status, res.text).toBe(200);
    expect(Object.keys(res.body.data)).not.toContain('slaOwnerEpisodes');
    expect(res.text).not.toContain(episode.id);
    expect(res.text).not.toContain('missingOwnerSinceIso');
  });
});

describe('slaOwnerEpisodes: no change refs', () => {
  // @spec SLA-EPISODE-006
  it('publishes no change ref for the scan commit that inserted the episode, while an evaluation change is published', async () => {
    const { server, admin, evaluation, episode, revBeforeScan, scan } = await startWithEpisode();
    const epoch = server.repo.storeEpoch();

    expect(scan.storeRevAfter).toBeGreaterThan(revBeforeScan);
    expect(scan.commits.some((c) => c.collections.includes('slaOwnerEpisodes'))).toBe(true);

    const afterScan = await admin.get('/api/changes', { query: { epoch, sinceRev: revBeforeScan } });
    expect(afterScan.status).toBe(200);
    expect(afterScan.body.data.storeEpoch).toBe(epoch);
    expect(afterScan.body.data.storeRev).toBe(server.repo.storeRev());
    expect(afterScan.body.data.changes.filter((c) => c.collection === 'slaOwnerEpisodes')).toEqual([]);
    expect(afterScan.body.data.changes.some((c) => c.id === episode.id)).toBe(false);

    // Control: an evaluation commit after the scan is published to the same caller.
    const revBeforeTouch = server.repo.storeRev();
    const stored = server.repo.get('evaluations', evaluation.id);
    const touched = await admin.action('evaluations', evaluation.id, 'touch', { baseVersion: stored.version });
    expect(touched.status).toBe(200);

    const afterTouch = await admin.get('/api/changes', { query: { epoch, sinceRev: revBeforeTouch } });
    expect(afterTouch.status).toBe(200);
    expect(afterTouch.body.data.changes).toContainEqual({ collection: 'evaluations', id: evaluation.id, version: stored.version + 1, op: 'updated' });
    expect(afterTouch.body.data.changes.filter((c) => c.collection === 'slaOwnerEpisodes')).toEqual([]);
  });
});
