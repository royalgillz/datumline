// API tests for notification live updates: DATA `change` refs for the
// `notifications` collection on GET /api/events (sub-slice 2g, area A9).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Live Updates and Bell States: no event names of NOTIF's own, refs reach
// only the recipient and carry no content, the stream is bound to its
// session; Work Items: a closure bumps the version and sends the recipient a
// change ref) and its EARS specs NOTIF-LIVE-001, 002, 003, 004 and 010; and
// from docs/intent/data-platform/data-platform-design.md (Shared conventions,
// Live update events: the `change` payload `{ storeEpoch, storeRev, changes:
// [{ collection, id, version, op }] }` and the closed set of event names
// change, heartbeat, session, system and resync; Live Updates, Session events
// and stream closing).
//
// The server assembles the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF
// components (notif-eval-server.js). Streams are opened with the session
// cookie of a signed-in account and `?expectedUserId=` (sse-client.js). A
// High HAVEN submission sends `evaluation_submitted` to both HAVEN QA Leads
// (qaLead, qaLead2) in the submitting commit; a Not Escalated close ends the
// review attempt and closes both items (version 2).
//
// `linkAvailable` is not asserted here (slice 3).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  MINUTE_MS,
  NOTIF_EVAL_ACCOUNTS as ACC,
  prepareNotifEvalStore,
  startNotifServer,
  submitHigh,
  TEXTS,
} from '../../helpers/server/notif-eval-server.js';
import { IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { openEventStream } from '../../helpers/server/sse-client.js';

/** DATA's closed set of live event names. */
const LIVE_EVENT_NAMES = Object.freeze(['change', 'heartbeat', 'session', 'system', 'resync']);

const WAIT_MS = 5000;

let prepared;
let h = null;
let streams = [];

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
}, 60_000);

afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  if (h) await h.close();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

/** Opens GET /api/events for a signed-in account (signs it in on first use). */
async function openStream(key) {
  const session = await h.session(key);
  const url = `${h.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
  if (stream.response.status !== 200) throw new Error(`The event stream for ${key} answered ${stream.response.status}.`);
  streams.push(stream);
  return stream;
}

/** The `notifications` refs of a `change` event. */
function notificationRefs(event) {
  return (event.data?.changes ?? []).filter((ref) => ref.collection === 'notifications');
}

/** Waits for the `change` event carrying a ref that matches `pred`. */
function changeWithRef(stream, pred) {
  return stream.waitFor((e) => e.event === 'change' && (e.data?.changes ?? []).some(pred), WAIT_MS);
}

/** Waits for the `change` event of one commit. */
function changeAt(stream, storeRev) {
  return stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === storeRev, WAIT_MS);
}

/** Resolves true when the stream ends (closed by the server) before the wait times out. */
async function endsWithin(stream, ms) {
  try {
    await stream.waitFor(() => false, ms);
    return false;
  } catch (error) {
    return !/^Timed out/.test(String(error?.message ?? error));
  }
}

/** The two `evaluation_submitted` items of a submission: qaLead's and qaLead2's. */
function submittedItems(id) {
  const items = h.notifications({ entityId: id, type: 'evaluation_submitted' });
  return {
    mine: items.find((n) => n.recipientUserId === ACC.qaLead.id),
    theirs: items.find((n) => n.recipientUserId === ACC.qaLead2.id),
  };
}

describe('created notifications', () => {
  // @spec NOTIF-LIVE-001, NOTIF-LIVE-002, NOTIF-LIVE-003
  it("sends the recipient a 'created' change ref with version 1 and no notification content", async () => {
    await start();
    const stream = await openStream('qaLead');

    const id = await submitHigh(h, prepared.fixture);
    const { mine } = submittedItems(id);
    expect(mine).toBeDefined();

    const event = await changeWithRef(stream, (ref) => ref.collection === 'notifications' && ref.id === mine.id);

    expect(Object.keys(event.data).sort()).toEqual(['changes', 'storeEpoch', 'storeRev']);
    expect(notificationRefs(event)).toEqual([{ collection: 'notifications', id: mine.id, version: 1, op: 'created' }]);
    for (const ref of event.data.changes) expect(Object.keys(ref).sort()).toEqual(['collection', 'id', 'op', 'version']);
    const text = JSON.stringify(event.data);
    for (const content of ['evaluation_submitted', 'recipientUserId', 'decision', 'attempt:', ACC.qaLead.id, ACC.qas.id]) {
      expect(text).not.toContain(content);
    }
  });

  // @spec NOTIF-LIVE-002
  it("sends no ref for a notification to another user's stream", async () => {
    await start();
    const recipient = await openStream('qaLead');
    const otherLead = await openStream('qaLead2');
    const author = await openStream('qas');

    const id = await submitHigh(h, prepared.fixture);
    const { mine, theirs } = submittedItems(id);
    const created = await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id);
    const storeRev = created.data.storeRev;

    // qaLead2 receives the same commit with its own item only.
    const forOtherLead = await changeAt(otherLead, storeRev);
    expect(notificationRefs(forOtherLead)).toEqual([{ collection: 'notifications', id: theirs.id, version: 1, op: 'created' }]);

    // The authoring QAS sees the evaluation in that commit and no notification at all.
    const forAuthor = await changeAt(author, storeRev);
    expect(forAuthor.data.changes.some((ref) => ref.collection === 'evaluations' && ref.id === id)).toBe(true);
    expect(notificationRefs(forAuthor)).toEqual([]);

    // The recipient's stream carries only the recipient's own notifications.
    expect(notificationRefs(created)).toEqual([{ collection: 'notifications', id: mine.id, version: 1, op: 'created' }]);
    for (const event of recipient.events.filter((e) => e.event === 'change')) {
      for (const ref of notificationRefs(event)) expect(h.repo.get('notifications', ref.id).recipientUserId).toBe(ACC.qaLead.id);
    }
  });
});

describe('updated notifications', () => {
  // @spec NOTIF-LIVE-004, NOTIF-LIVE-002, NOTIF-LIVE-003
  it("sends the recipient an 'updated' ref with version 2 when another QA Lead's action closes the work item, and the other QA Lead only their own", async () => {
    await start();
    const recipient = await openStream('qaLead');
    const otherLead = await openStream('qaLead2');
    const id = await submitHigh(h, prepared.fixture);
    const { mine, theirs } = submittedItems(id);

    await h.step('qaLead2', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expect(h.repo.get('notifications', mine.id)).toMatchObject({ version: 2, readAtIso: null, workClosedReason: 'completed' });
    const event = await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id && ref.op === 'updated');
    expect(notificationRefs(event).filter((ref) => ref.id === mine.id)).toEqual([{ collection: 'notifications', id: mine.id, version: 2, op: 'updated' }]);
    expect(notificationRefs(event).every((ref) => h.repo.get('notifications', ref.id).recipientUserId === ACC.qaLead.id)).toBe(true);
    expect(JSON.stringify(event.data)).not.toContain('completed');

    // The same commit reaches qaLead2 with their own item's update only, never qaLead's.
    const forOtherLead = await changeAt(otherLead, event.data.storeRev);
    expect(notificationRefs(forOtherLead)).toEqual([{ collection: 'notifications', id: theirs.id, version: 2, op: 'updated' }]);
    for (const e of otherLead.events.filter((x) => x.event === 'change')) {
      expect(notificationRefs(e).some((ref) => ref.id === mine.id)).toBe(false);
    }
  });

  // @spec NOTIF-LIVE-001, NOTIF-LIVE-002
  it('uses no event name other than change, heartbeat, session, system and resync while notifications are created, read and closed', async () => {
    await start();
    const recipient = await openStream('qaLead');
    const otherLead = await openStream('qaLead2');
    const author = await openStream('qas');

    const id = await submitHigh(h, prepared.fixture);
    const { mine, theirs } = submittedItems(id);
    await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id);

    h.advance(MINUTE_MS);
    const read = await (await h.as('qaLead')).action('notifications', mine.id, 'markRead', { baseVersion: 1 });
    expect(read.status).toBe(200);
    const readRef = await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id && ref.version === 2);
    expect(notificationRefs(readRef)).toEqual([{ collection: 'notifications', id: mine.id, version: 2, op: 'updated' }]);
    // The read reaches no other stream as a notification ref.
    for (const stream of [otherLead, author]) {
      const sameCommit = stream.events.filter((e) => e.event === 'change' && e.data?.storeRev === readRef.data.storeRev);
      for (const e of sameCommit) expect(notificationRefs(e)).toEqual([]);
    }

    await h.step('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    await changeWithRef(otherLead, (ref) => ref.collection === 'notifications' && ref.id === theirs.id && ref.version === 2);
    await changeWithRef(author, (ref) => ref.collection === 'notifications' && ref.op === 'created');

    for (const stream of [recipient, otherLead, author]) {
      expect(stream.events.length).toBeGreaterThan(0);
      for (const event of stream.events) expect(LIVE_EVENT_NAMES).toContain(event.event);
    }
  });
});

describe('streams and sessions', () => {
  // @spec NOTIF-LIVE-010
  it("closes the recipient's stream when the recipient signs out, and keeps another user's stream delivering", async () => {
    await start();
    const recipient = await openStream('qaLead');
    const otherLead = await openStream('qaLead2');
    const id = await submitHigh(h, prepared.fixture);
    const { mine, theirs } = submittedItems(id);
    await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id);

    const signedIn = await h.session('qaLead');
    const out = await signedIn.client.raw('POST', '/api/auth/logout', { body: {} });

    expect(out.status).toBe(204);
    expect(await endsWithin(recipient, WAIT_MS)).toBe(true);

    h.advance(MINUTE_MS);
    const read = await (await h.as('qaLead2')).action('notifications', theirs.id, 'markRead', { baseVersion: 1 });
    expect(read.status).toBe(200);
    const event = await changeWithRef(otherLead, (ref) => ref.collection === 'notifications' && ref.id === theirs.id && ref.version === 2);
    expect(notificationRefs(event)).toEqual([{ collection: 'notifications', id: theirs.id, version: 2, op: 'updated' }]);
  });

  // @spec NOTIF-LIVE-010
  it("closes the recipient's stream when a new sign-in on the same browser replaces the session, and keeps another user's stream delivering", async () => {
    await start();
    const recipient = await openStream('qaLead');
    const otherLead = await openStream('qaLead2');
    const id = await submitHigh(h, prepared.fixture);
    const { mine, theirs } = submittedItems(id);
    await changeWithRef(recipient, (ref) => ref.collection === 'notifications' && ref.id === mine.id);

    // The qaLead browser signs in as the director with qaLead's session cookie.
    const signedIn = await h.session('qaLead');
    const login = await signedIn.client.raw('POST', '/api/auth/login', { body: { email: ACC.director.email, password: IAM_TEST_PASSWORD } });

    expect(login.status).toBe(200);
    expect(await endsWithin(recipient, WAIT_MS)).toBe(true);
    expect(recipient.events.some((e) => e.event === 'session')).toBe(false);

    h.advance(MINUTE_MS);
    const read = await (await h.as('qaLead2')).action('notifications', theirs.id, 'markRead', { baseVersion: 1 });
    expect(read.status).toBe(200);
    const event = await changeWithRef(otherLead, (ref) => ref.collection === 'notifications' && ref.id === theirs.id && ref.version === 2);
    expect(notificationRefs(event)).toEqual([{ collection: 'notifications', id: theirs.id, version: 2, op: 'updated' }]);
  });
});
