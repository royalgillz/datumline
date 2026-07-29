// @vitest-environment node
//
// API tests for MDATA's public branding read, GET /api/public/branding
// (master-data design: Reads and Visibility, Endpoints; Organization
// settings), the one unauthenticated master-data read, used by the sign-in
// and error screens before a session exists.
//
// The server is the in-process Groundline server with the real IAM, MDATA and
// SLA components (tests/helpers/server/mdata-test-server.js); the
// unavailable-mode test starts the same assembly on a corrupt store file
// through startTestServer (tests/helpers/server/test-server.js).
//
// The designs do not say whether the branding body is wrapped in `data`;
// these tests read `body.data` when the body has a `data` key (and then
// allow only `data` and `meta` beside it) and the body itself otherwise, as
// the IAM tests do for GET /api/auth/config.
//
// Test data only: every organization name and contact is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { createApiClient } from '../../helpers/server/api-client.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { mdataComponent, slaComponent, startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { createSessionClient } from '../../helpers/server/session-client.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';

const BRANDING_PATH = '/api/public/branding';
const BRANDING_KEYS = ['endorsementLine', 'organizationName', 'supportContact'];

function brandingPayload(res) {
  const body = res.body;
  expect(body !== null && typeof body === 'object' && !Array.isArray(body)).toBe(true);
  if ('data' in body) {
    for (const key of Object.keys(body)) expect(['data', 'meta']).toContain(key);
    return body.data;
  }
  return body;
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('GET /api/public/branding', () => {
  // @spec MDATA-ORG-007, MDATA-READ-023, MDATA-READ-024, MDATA-READ-032
  it('answers without a session, before any save, with exactly the default organization name, endorsement line and empty support contact', async () => {
    const server = await startMasterDataServer({ signInAs: null });
    const res = await server.anonymous().get(BRANDING_PATH);
    expect(res.status).toBe(200);
    const payload = brandingPayload(res);
    expect(Object.keys(payload).sort()).toEqual(BRANDING_KEYS);
    expect(payload).toEqual({
      organizationName: 'CARE NETWORK',
      endorsementLine: 'CARE NETWORK · CALL QUALITY',
      supportContact: '',
    });
  });

  // @spec MDATA-READ-032, MDATA-ORG-018
  it('takes the unsaved answer from ORGANIZATION_DEFAULTS', async () => {
    const server = await startMasterDataServer({ signInAs: null });
    const payload = brandingPayload(await server.anonymous().get(BRANDING_PATH));
    expect(payload).toEqual({
      organizationName: ORGANIZATION_DEFAULTS.name,
      endorsementLine: ORGANIZATION_DEFAULTS.endorsementLine,
      supportContact: ORGANIZATION_DEFAULTS.supportContact,
    });
  });

  // @spec MDATA-READ-023
  it('answers with a session cookie that names no session, without asking for the expected user', async () => {
    const server = await startMasterDataServer({ signInAs: null });
    const stranger = createSessionClient(server.url, { cookie: 'groundline.sid=not-a-real-session', expectedUserId: null, origin: TEST_ORIGIN });
    const res = await stranger.get(BRANDING_PATH);
    expect(res.status).toBe(200);
    expect(brandingPayload(res)).toEqual({
      organizationName: 'CARE NETWORK',
      endorsementLine: 'CARE NETWORK · CALL QUALITY',
      supportContact: '',
    });
  });

  // @spec MDATA-READ-023, MDATA-READ-024
  it('returns the saved values and no other settings field, the timezone and other sections included', async () => {
    const server = await startMasterDataServer();
    const save = await server.client.action('settings', 'settings', 'updateOrganization', {
      baseVersion: 1,
      organization: {
        name: 'ACME',
        endorsementLine: 'ACME · CALL QUALITY',
        supportContact: 'QA desk: help@acme.test',
        timezone: 'America/Chicago',
      },
    });
    expectActionEnvelope(save, { primary: { id: 'settings', version: 2 } });

    const res = await server.anonymous().get(BRANDING_PATH);
    expect(res.status).toBe(200);
    const payload = brandingPayload(res);
    expect(payload).toEqual({
      organizationName: 'ACME',
      endorsementLine: 'ACME · CALL QUALITY',
      supportContact: 'QA desk: help@acme.test',
    });
    expect(Object.keys(payload).sort()).toEqual(BRANDING_KEYS);
    expect(JSON.stringify(res.body)).not.toContain('America/Chicago');
    expect(JSON.stringify(res.body)).not.toContain('"id":"settings"');
  });

  // @spec MDATA-READ-025
  it('answers 503 STORE_UNAVAILABLE when the server started on a corrupt store', async () => {
    const notify = createStubNotify();
    const components = [
      dataComponent,
      createIamComponent({ env: iamTestEnv() }),
      mdataComponent,
      slaComponent,
      notify.component,
    ];
    const server = await startTestServer({
      components,
      notify,
      store: 'corrupt',
      siblingFiles: { 'credentials.json': credentialsDocument([IAM_TEST_ACCOUNTS.admin]) },
    });
    const anonymous = createApiClient(server.url, {});
    const res = await anonymous.get(BRANDING_PATH);
    const error = expectErrorEnvelope(res, { status: 503, code: 'STORE_UNAVAILABLE', allowPathInMessage: true });
    expect(typeof error.details.reason).toBe('string');
    expect(JSON.stringify(res.body)).not.toContain('organizationName');
  });
});
