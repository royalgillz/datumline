// Order of IAM's session event and the stream close on a revocation, at the
// session middleware (server/iam/session-middleware.js): revokeUserSessions
// and handleCommit hand the live hub the `session` event first and close the
// user's streams after it (notifications design, Live updates: a stream whose
// session ends is closed after IAM's `session` event where IAM sends one;
// identity-access design, Session events). No route revokes every session of
// a user in slice 3, so the revocation half is tested on the middleware's own
// interface; the deactivation half also runs end to end in
// tests/api/iam/session-events.test.js.
//
// Vitest project 'server'. Test data only: every ID is fictional.

import { describe, expect, it } from 'vitest';

import { createSessionMiddleware } from '../../../server/iam/session-middleware.js';

const USER_ID = 'USR-01JA4M3Z8K0000000000000001';

/** A live hub double that records each call in order. */
function recordingHub() {
  const calls = [];
  return {
    calls,
    sendToUser: (userId, message) => calls.push(['send', userId, message]),
    closeStreams: async (target) => {
      calls.push(['close', target]);
      return 1;
    },
  };
}

function middlewareWith(live) {
  const store = {
    peek: () => null,
    sessionsOfUser: () => [],
    destroyUserSessions: async () => 0,
  };
  return createSessionMiddleware({
    config: { sessionSecrets: ['a'.repeat(64)] },
    store,
    credentialFor: () => null,
    live,
  });
}

describe('session event before the stream closes', () => {
  // @spec NOTIF-LIVE-010
  it.each(['signed_out', 'deactivated'])('a revocation with reason %s sends the session event, then closes the user streams', async (reason) => {
    const live = recordingHub();
    const sessions = middlewareWith(live);

    await sessions.revokeUserSessions(USER_ID, { reason });

    expect(live.calls).toEqual([
      ['send', USER_ID, { event: 'session', data: { reason } }],
      ['close', { userId: USER_ID }],
    ]);
  });

  // @spec NOTIF-LIVE-010
  it('a commit that deactivates a user sends session { reason: "deactivated" }, then closes the streams', async () => {
    const live = recordingHub();
    const sessions = middlewareWith(live);
    const before = { id: USER_ID, status: 'active', role: 'qas', programCodes: ['HAVEN'] };

    sessions.handleCommit({ changes: [{ collection: 'users', id: USER_ID, before, after: { ...before, status: 'inactive' } }] });
    await Promise.resolve();
    await Promise.resolve();

    expect(live.calls).toEqual([
      ['send', USER_ID, { event: 'session', data: { reason: 'deactivated' } }],
      ['close', { userId: USER_ID }],
    ]);
  });
});
