// In-process Groundline server with the real MDATA and SLA components
// (sub-slice 2c), for API tests under tests/api/master-data/. It builds on
// startTestServer (temporary store directory, manual clock, seeded ULIDs,
// shortened timings, scheduling off) and on the IAM test server's accounts
// and credentials file:
//   - components: `data`, the real `iam` (createIamComponent with the test
//     environment), the real `mdata` and `sla` components
//     (server/components/mdata.js and sla.js, each exporting
//     `register(platform)`; data-platform design, Component registration),
//     the stub `notif` sibling, and any `extraComponents` a test adds (an
//     explicit stub for a sibling MDATA or SLA uses that is not assembled);
//   - store: a document built on emptyDocument holding an empty array for
//     every collection the assembled components register (found by
//     registering them on a throwaway registry), the test users and any
//     extra collection content the test passes in `collections`;
//   - clock: a manual clock at 2026-10-05T14:00:00.000Z unless one is given;
//   - session: the Administrator test account signed in through
//     POST /api/auth/login (signInAs: null starts without a session).
//
// Only accounts without program codes are stored by default, so no user
// refers to a program that the test has not created.
//
// Test data only: every name and email is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { register as registerMdata } from '../../../server/components/mdata.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';

import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { buildDocument } from './record-builders.js';
import { createSessionClient, signIn } from './session-client.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

/** The manual clock's start for master-data API tests (a Monday, 10:00 in New York). */
export const MDATA_START_ISO = '2026-10-05T14:00:00.000Z';

/** The real MDATA component as an assembly entry. */
export const mdataComponent = Object.freeze({ key: 'mdata', register: registerMdata });

/** The real SLA component as an assembly entry. */
export const slaComponent = Object.freeze({ key: 'sla', register: registerSla });

/** The accounts stored by default: the Administrator only (no program codes). */
export const MDATA_DEFAULT_ACCOUNTS = Object.freeze([IAM_TEST_ACCOUNTS.admin]);

function registeredCollectionNames(components) {
  const registry = createRegistry();
  for (const component of components) component.register(registry);
  return registry.collections().map((entry) => entry.name);
}

/**
 * Starts the in-process server with the real MDATA and SLA components.
 * @param {{
 *   accounts?: object[],
 *   collections?: Record<string, object[]>,
 *   extraComponents?: object[],
 *   signInAs?: string | null,
 *   clock?: object,
 *   env?: object,
 * }} [opts]
 *   collections: stored records per collection name, merged over the empty arrays
 */
export async function startMasterDataServer(opts = {}) {
  const accounts = opts.accounts ?? MDATA_DEFAULT_ACCOUNTS;
  const clock = opts.clock ?? createManualClock(MDATA_START_ISO);
  const extra = opts.extraComponents ?? [];
  const notify = createStubNotify();
  const iamComponent = createIamComponent({ env: iamTestEnv(opts.env) });
  const components = [dataComponent, iamComponent, mdataComponent, slaComponent, notify.component, ...extra];

  // A separate IAM instance for the throwaway registry, so the assembled one
  // is registered exactly once.
  const probeComponents = [
    dataComponent,
    createIamComponent({ env: iamTestEnv(opts.env) }),
    mdataComponent,
    slaComponent,
    createStubNotify().component,
    ...extra,
  ];
  // Collections emptyDocument already holds (settings with its singleton,
  // idempotencyRecords and the like) keep their content.
  const base = buildDocument({}, { fixtureCollections: false });
  const collectionArrays = Object.fromEntries(
    registeredCollectionNames(probeComponents)
      .filter((name) => !Array.isArray(base[name]))
      .map((name) => [name, []]),
  );

  const document = buildDocument(
    {
      ...collectionArrays,
      users: accounts.map(storedUserRecord),
      ...(opts.collections ?? {}),
    },
    { fixtureCollections: false },
  );

  const server = await startTestServer({
    components,
    notify,
    clock,
    store: document,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
  });

  const credentialsPath = join(server.dir, 'credentials.json');
  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));

  async function signInAs(key) {
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    return { ...result, account };
  }

  const handle = {
    ...server,
    close: server.close,
    accounts: byKey,
    credentialsPath,
    signInAs,
    /** The parsed credentials.json as it is on disk now. */
    async readCredentials() {
      return JSON.parse(await readFile(credentialsPath, 'utf8'));
    },
    /** A session client with no cookie. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /**
     * Every record of a collection in the committed store, in stored order,
     * soft-deleted records included (repo.list leaves them out unless
     * `includeDeleted` is true: data-platform design, Repository interface).
     */
    records(collection) {
      return server.repo.list(collection, { includeDeleted: true });
    },
    /** Every audit event in the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
  };

  const signInKey = opts.signInAs === undefined ? 'admin' : opts.signInAs;
  if (signInKey) {
    try {
      const session = await signInAs(signInKey);
      handle.session = session;
      handle.client = session.client;
    } catch (error) {
      await server.close().catch(() => {});
      throw error;
    }
  }
  return handle;
}
