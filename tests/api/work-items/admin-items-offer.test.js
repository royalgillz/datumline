// @vitest-environment node
//
// API tests for the Administrator's My Work items "Finish setup" and "Check
// system health" (sub-slice 10b, area B9; decision G237 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Sources per
// role, the Inclusion bullet: every item that is not `waiting` offers an
// action the server allows the caller now), G237 (Finish setup is listed
// while iam.canPerform allows `users.issueSetupLink` for a user with no
// credential or `users.update` for a program-scoped user with no programs;
// `check_system_health` is an attention-only exception beside the Program
// Director items) and the identity-access design (Program scope: "the
// Administrator's My Work lists the user, while active, under Finish setup";
// Setup, reset and link tokens; User Records and Lifecycle > Actions).
//
// The proof of "offered only while allowed": for each Finish setup item the
// Administrator sees, the action the item stands for is sent through the API
// as that Administrator and is accepted (200), and the item leaves the list
// exactly when the user no longer needs that action (a password set through
// the link, programs assigned). An actor whom the server refuses those
// actions (no `users.manage`) is never offered the items.
//
// Server: startWorkServer (tests/helpers/server/work-test-server.js), the
// production assembly plus `work` and the switchable health condition, over
// prepareWorkStore (NOTIF_ACCOUNTS: `unset` is active with no credential,
// `qas2` a second HAVEN QAS, `admin2` a second Administrator). The setup
// link's token is read with tokenFromLink (B2's
// tests/helpers/server/user-admin-server.js).
//
// Final location: tests/api/work-items/admin-items-offer.test.js (Vitest
// project "api"). Test data only: every name, email and password is
// fictional.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { tokenFromLink } from '../../helpers/server/user-admin-server.js';
import { idsWithVerb, itemsWith, NOTIF_ACCOUNTS, prepareWorkStore, startWorkServer } from '../../helpers/server/work-test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const NEW_PASSWORD = 'Harbor-Lantern-Quietly-47';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareWorkStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

afterAll(async () => {
  await closeAllTestServers();
});

async function start() {
  h = await startWorkServer({ document: prepared.document, fixture: prepared.fixture });
  return h;
}

const setupIds = async (key = 'admin') => idsWithVerb(await h.itemsFor(key), 'finish_setup');

function storedUser(key) {
  return h.records('users').find((u) => u.id === NOTIF_ACCOUNTS[key].id);
}

async function userAction(key, name, body) {
  const user = storedUser(key);
  return (await h.as('admin')).action('users', user.id, name, { baseVersion: user.version, ...body });
}

describe('Finish setup is offered only while its action is allowed', () => {
  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('lists the user with no credential, the setup link action is accepted for that item, and the item leaves once the password is set', async () => {
    await start();
    const unset = NOTIF_ACCOUNTS.unset;
    expect(await setupIds()).toContain(unset.id);
    const [item] = itemsWith(await h.itemsFor('admin'), { verb: 'finish_setup', entityId: unset.id });
    expect(item).toMatchObject({ waiting: false, entity: { type: 'user', id: unset.id } });

    // The action the item stands for is allowed to the Administrator now.
    const issued = await userAction('unset', 'issueSetupLink', { purpose: 'setup' });
    expect(issued.status, issued.text).toBe(200);
    const token = tokenFromLink(issued.body.data.link);
    expect(token).toBeTruthy();

    // A pending link is not a credential: setup is still unfinished and the action still allowed.
    expect(await setupIds()).toContain(unset.id);
    const again = await userAction('unset', 'issueSetupLink', { purpose: 'setup' });
    expect(again.status, again.text).toBe(200);

    // Once the user sets a password, the setup action is refused and the item is gone.
    const setup = await h.anonymous().raw('POST', '/api/auth/password/setup', { body: { token: tokenFromLink(again.body.data.link), password: NEW_PASSWORD } });
    expect(setup.status, setup.text).toBe(200);
    expect(await setupIds()).not.toContain(unset.id);
    const refused = await userAction('unset', 'issueSetupLink', { purpose: 'setup' });
    expect(refused.status).toBe(422);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('lists the program-scoped user with no programs, the update that assigns programs is accepted for that item, and the item then leaves', async () => {
    await start();
    await h.updateUser('qas2', { programCodes: [] });
    const qas2 = NOTIF_ACCOUNTS.qas2;
    expect(await setupIds()).toContain(qas2.id);

    const updated = await userAction('qas2', 'update', { programCodes: ['HAVEN'], confirmedOpenWorkIds: [] });
    expect(updated.status, updated.text).toBe(200);
    expect(await setupIds()).not.toContain(qas2.id);
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('offers the same items to every Administrator and none to roles the server refuses users.manage', async () => {
    await start();
    await h.updateUser('qas2', { programCodes: [] });
    const expected = [NOTIF_ACCOUNTS.unset.id, NOTIF_ACCOUNTS.qas2.id].sort();
    expect((await setupIds('admin')).sort()).toEqual(expected);
    expect((await setupIds('admin2')).sort()).toEqual(expected);

    for (const key of ['qaLead', 'opsLead', 'director', 'qas']) {
      expect(itemsWith(await h.itemsFor(key), { verb: 'finish_setup' }), key).toEqual([]);
      const refused = await (await h.as(key)).action('users', NOTIF_ACCOUNTS.unset.id, 'issueSetupLink', { baseVersion: storedUser('unset').version, purpose: 'setup' });
      // 403 FORBIDDEN, or 404 where the user record is not visible to that role (IAM-ADMIN-001 order).
      expect([403, 404], key).toContain(refused.status);
    }
  }, TEST_MS);

  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('never lists an inactive user, for whom the setup link action is refused', async () => {
    await start();
    const inactive = NOTIF_ACCOUNTS.inactive;
    expect(inactive.status).toBe('inactive');
    await h.updateUser('inactive', { programCodes: [], credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null } });
    expect(await setupIds()).not.toContain(inactive.id);
    const refused = await userAction('inactive', 'issueSetupLink', { purpose: 'setup' });
    expect(refused.status).toBe(409);
  }, TEST_MS);
});

describe('Check system health is attention-only', () => {
  // @spec UI-WORK-SOURCE-021
  it('lists one not-waiting item for each Administrator exactly while health is degraded, with no action the item stands for', async () => {
    await start();
    expect(itemsWith(await h.itemsFor('admin'), { verb: 'check_system_health' })).toEqual([]);

    h.setDegraded(true);
    for (const key of ['admin', 'admin2']) {
      const list = itemsWith(await h.itemsFor(key), { verb: 'check_system_health' });
      expect(list, key).toHaveLength(1);
      expect(list[0]).toMatchObject({ waiting: false, sla: null, owner: null });
      expect(list[0].entity.type).toBe('system');
    }
    expect(itemsWith(await h.itemsFor('qaLead'), { verb: 'check_system_health' })).toEqual([]);

    h.setDegraded(false);
    expect(itemsWith(await h.itemsFor('admin'), { verb: 'check_system_health' })).toEqual([]);
  }, TEST_MS);
});
