// The client export module, src/data/exports.js (build slice 11, sub-slice
// 11b, area B2): requestExport posts an export through the boot and returns
// the file; saveCsv saves `data.csv` from a Blob and gives the blob URL the
// export dialog's fallbacks use.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md (CSV
// Export: Export requests, the endpoint table, "A successful export returns
// 200 with { data: { fileName, csv, rowCount, excluded }, meta }", "Exports
// take no Idempotency-Key"; Writer: Encoding, Delivery "the browser starts a
// download from data.csv"), the identity-access design (the client fetches
// exports with the expected-user header and saves them from a Blob; no API
// resource by plain browser navigation), the data-platform design (Client
// Data Layer: only intents carry an Idempotency-Key and feed the save
// status), and decisions G265 and G271 in
// docs/research/slice11/decisions-11.md.
//
// Module contract (G271 and the 11b B2 plan notes):
//   requestExport(boot, kind, body) -> Promise<{ fileName, csv, rowCount,
//   excluded, meta }>: `POST /api/exports/<kind>` with `body` unchanged
//   through `boot.post`, with no Idempotency-Key; a refusal rejects with the
//   client's ApiError (code, status, message, details).
//   saveCsv({ fileName, csv }) -> { blobUrl, revoke }: one Blob of `csv`
//   typed "text/csv;charset=utf-8", one blob URL from URL.createObjectURL,
//   one activated anchor whose `download` is `fileName` and whose href is
//   that URL; revoke() revokes it.
//
// Partial: IAM-CLIENT-009 (the print view half is slice 10's) and
// IAM-CLIENT-010 (the export half here) are cited per G256 and close at the
// 11b marker pass when the owning slice left only this half open.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { requestExport, saveCsv } from '../../../src/data/exports.js';
import { AUTH_ME_QA_LEAD, bootOptions, createFakeApi, expectedUserOf, flush, QA_LEAD_ID, reply, replyError, track, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { EXPORT_KINDS, exportPath, exportResponse, stubBlobUrls } from '../../helpers/ui/export-fixtures.js';

const FILTER_BODY = Object.freeze({
  kind: 'filter',
  filter: { status: ['submitted'], programCode: ['HAVEN'], q: 'SYN-700101' },
  sort: '-updatedAtIso',
  includeMetadata: true,
  identifiers: 'masked',
});

let fake;
let boot;
let blobs;

/** A boot that reached Ready as the test QA Lead. */
async function readyBoot() {
  scriptSignedInFlow(fake, { authMe: AUTH_ME_QA_LEAD, bootstrap: reply(200, bootstrapFor(AUTH_ME_QA_LEAD)) });
  boot = createBoot(bootOptions({ fake }));
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
  return boot;
}

describe('requestExport', () => {
  beforeEach(() => {
    useBootClock();
    fake = createFakeApi();
  });

  afterEach(() => {
    boot?.dispose();
    boot = undefined;
    vi.useRealTimers();
  });

  // @spec UI-WORK-EXPORT-005, IAM-CLIENT-009
  it('posts the body unchanged through the boot with the expected-user header and no Idempotency-Key, and returns the file', async () => {
    await readyBoot();
    const body = exportResponse({ rowCount: 48, excluded: { not_available: 2 } });
    fake.on('POST', exportPath('evaluations'), reply(200, body));
    const post = vi.spyOn(boot, 'post');

    const outcome = track(requestExport(boot, 'evaluations', FILTER_BODY));
    await flush();

    expect(outcome.status).toBe('fulfilled');
    expect(outcome.value).toEqual({ ...body.data, meta: body.meta });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe(exportPath('evaluations'));

    const requests = fake.requestsTo('POST', exportPath('evaluations'));
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(FILTER_BODY);
    expect(expectedUserOf(requests[0]), 'X-Groundline-Expected-User').toBe(QA_LEAD_ID);
    expect(requests[0].headers['idempotency-key'], 'an export is not an intent').toBeUndefined();
    expect(requests[0].headers['x-groundline-background'], 'an export is the user\'s own request').toBeUndefined();
    // Only an intent's confirmed save moves the save status (DATA, Client Data Layer).
    expect(boot.getSnapshot().clientHealth.lastSuccessfulSaveAtIso).toBeNull();
  });

  // @spec UI-WORK-EXPORT-005, IAM-CLIENT-009, IAM-CLIENT-010, DATA-LOAD-038
  it.each(EXPORT_KINDS)('sends the %s export as a POST to its own route, never as a navigation', async (kind) => {
    await readyBoot();
    fake.on('POST', exportPath(kind), reply(200, exportResponse({ rowCount: 1 })));
    const before = window.location.href;

    const outcome = track(requestExport(boot, kind, { includeMetadata: false, identifiers: 'masked' }));
    await flush();

    expect(outcome.status).toBe('fulfilled');
    const exports = fake.requests.filter((r) => r.path.startsWith('/api/exports/'));
    expect(exports.map((r) => `${r.method} ${r.path}`)).toEqual([`POST ${exportPath(kind)}`]);
    expect(expectedUserOf(exports[0])).toBe(QA_LEAD_ID);
    expect(window.location.href).toBe(before);
  });

  // @spec UI-WORK-EXPORT-008
  it('rejects with the server error of a 403 refusal and returns no file', async () => {
    await readyBoot();
    fake.on('POST', exportPath('evaluations'), replyError(403, 'FORBIDDEN', 'Your role cannot export data.', { action: 'data.export', requestId: 'req-export-403' }));

    const outcome = track(requestExport(boot, 'evaluations', FILTER_BODY));
    await flush();

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toMatchObject({ code: 'FORBIDDEN', status: 403, message: 'Your role cannot export data.' });
    expect(outcome.reason.details.action).toBe('data.export');
    expect(outcome.reason.requestId).toBe('req-export-403');
  });
});

describe('saveCsv', () => {
  beforeEach(() => {
    blobs = stubBlobUrls();
  });

  afterEach(() => {
    blobs.restore();
  });

  // @spec RPT-CSV-022, UI-WORK-EXPORT-005, IAM-CLIENT-009
  it('starts a download of data.csv from a Blob typed text/csv with the file name, byte for byte', async () => {
    const { data } = exportResponse({ rowCount: 2, fileName: 'groundline-all-evaluations-20261008-1200.csv' });

    const saved = saveCsv({ fileName: data.fileName, csv: data.csv });

    expect(blobs.created).toHaveLength(1);
    const [{ url, blob }] = blobs.created;
    expect(saved.blobUrl).toBe(url);
    expect(blob.type).toBe('text/csv;charset=utf-8');
    // The writer's byte-order mark and CRLF records reach the file unchanged.
    expect(await blobs.bytesOf(blob)).toEqual(new TextEncoder().encode(data.csv));
    expect(blobs.downloads).toEqual([{ href: url, download: data.fileName }]);
    expect(blobs.opened).toEqual([]);
  });

  // @spec IAM-CLIENT-010, DATA-LOAD-038
  it('saves through a blob URL, never an API URL, and leaves the page where it was', () => {
    const before = window.location.href;
    const { data } = exportResponse();

    saveCsv({ fileName: data.fileName, csv: data.csv });

    expect(blobs.downloads).toHaveLength(1);
    expect(blobs.downloads[0].href).toMatch(/^blob:/);
    expect(blobs.downloads[0].href).not.toMatch(/\/api\//);
    expect(window.location.href).toBe(before);
    const apiLinks = [...document.querySelectorAll('a[href], form[action], iframe[src]')].filter((el) =>
      /(^|\/)api\//.test(el.getAttribute('href') ?? el.getAttribute('action') ?? el.getAttribute('src') ?? ''),
    );
    expect(apiLinks.map((el) => el.outerHTML)).toEqual([]);
  });

  // @spec UI-WORK-EXPORT-005
  it('revokes the blob URL on revoke()', () => {
    const { data } = exportResponse();
    const saved = saveCsv({ fileName: data.fileName, csv: data.csv });
    expect(blobs.revoked).toEqual([]);
    saved.revoke();
    expect(blobs.revoked).toEqual([saved.blobUrl]);
  });
});
