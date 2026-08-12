// Shared fixtures for the CSV export tests of build slice 11 (sub-slice 11b,
// areas B2 to B4 and B14): a fake boot whose posts reach the export routes
// through the real client HTTP layer, the export response body, a Blob URL
// and download stub for jsdom, and the capabilities of a role.
//
// //
// Contract these helpers rely on (reporting design, CSV Export: Export
// requests and Writer; decisions G270 and G271 in
// docs/research/slice11/decisions-11.md):
//   - every export is `POST /api/exports/<evaluations | drilldown | report |
//     sla-attempts>` with a JSON body, no Idempotency-Key, answered `200` with
//     `{ data: { fileName, csv, rowCount, excluded }, meta: { storeEpoch,
//     storeRev, auditEventIds } }`;
//   - the client posts it through the boot (`boot.post`), so the request
//     carries the expected-user header the client HTTP layer adds;
//   - the client saves `data.csv` from a Blob through URL.createObjectURL and
//     an anchor with `download`, and "Open in new tab" opens that blob URL.
//
// Test data only: every name and ID is fictional.
import { vi } from 'vitest';

import { createApiClient } from '../../../src/data/api.js';
import { capabilitiesFor as matrixCapabilitiesFor } from '../../../src/domain/capabilities.js';
import { createFakeApi, QA_LEAD_ID, reply, STORE_EPOCH } from '../server/boot-fake-api.js';

/** The four export kinds, each the last segment of its route. */
export const EXPORT_KINDS = Object.freeze(['evaluations', 'drilldown', 'report', 'sla-attempts']);

/** The route of an export kind. */
export function exportPath(kind) {
  return `/api/exports/${kind}`;
}

/** A role's capabilities from IAM's matrix, as a new array (the session's `capabilities`). */
export function capabilitiesFor(roleKey) {
  return [...matrixCapabilitiesFor(roleKey)];
}

/**
 * A `200` export body (reporting design, Export requests): `rowCount` data
 * rows in a UTF-8 CSV with a byte-order mark and CRLF records, the excluded
 * counts by reason (`{ not_available: 2 }`), and the audit commit in meta.
 */
export function exportResponse({ rowCount = 3, excluded = {}, fileName = 'groundline-all-evaluations-20261008-1200.csv', csv } = {}) {
  const lines = ['ID,Status,MRN'];
  for (let n = 1; n <= rowCount; n += 1) lines.push(`EV-${1000 + n},Submitted for QA Lead Review,***-***-${String(1000 + n).slice(-4)}`);
  return {
    data: { fileName, csv: csv ?? `﻿${lines.join('\r\n')}\r\n`, rowCount, excluded: { ...excluded } },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: ['AUD-01JA4M3Z8K0000000000000001'] },
  };
}

/**
 * A Ready boot for component tests, given as the session's `boot`: `post` and
 * `get` go through the real client HTTP layer (src/data/api.js) to a fetch
 * double, with the expected user set to `userId`. Every export route answers
 * from one shared list of `responses` (createFakeApi responders: reply,
 * replyError, deferred, hang or a function of the request); each export takes
 * the next and the last one repeats. `boot.fake` is the fetch double and
 * `boot.exportRequests()` the export requests recorded so far.
 */
export function fakeExportBoot({ responses = [reply(200, exportResponse())], userId = QA_LEAD_ID } = {}) {
  const fake = createFakeApi();
  const queue = [...responses];
  const next = () => (queue.length > 1 ? queue.shift() : queue[0]);
  for (const kind of EXPORT_KINDS) fake.on('POST', exportPath(kind), () => next());

  const api = createApiClient({ fetch: fake.fetch });
  api.setExpectedUser(userId);
  const snapshot = Object.freeze({ state: 'ready', user: { id: userId } });

  return {
    fake,
    cache: null,
    post: vi.fn((path, body, options) => api.post(path, body, options)),
    get: vi.fn((path, options) => api.get(path, options)),
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: () => () => {},
    exportRequests: () => fake.requests.filter((request) => request.path.startsWith('/api/exports/')),
  };
}

/**
 * Stub what jsdom lacks for saving a Blob: URL.createObjectURL (returns
 * `blob:http://localhost:5174/export-{n}`), URL.revokeObjectURL, anchor
 * activation and window.open. Records:
 *   created    [{ url, blob }] in creation order;
 *   revoked    revoked URLs;
 *   downloads  [{ href, download }] for every activated anchor with a
 *              `download` attribute (by .click() or a dispatched click);
 *   opened     URLs opened in a new tab (window.open, or an activated
 *              `target="_blank"` anchor without `download`).
 * `bytesOf(blob)` reads a Blob's bytes (Blob.text() would drop the BOM).
 * `restore()` undoes every stub.
 */
export function stubBlobUrls() {
  const created = [];
  const revoked = [];
  const downloads = [];
  const opened = [];
  const had = {
    create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
    click: Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click'),
    open: Object.getOwnPropertyDescriptor(window, 'open'),
  };

  const createObjectURL = vi.fn((blob) => {
    const url = `blob:http://localhost:5174/export-${created.length + 1}`;
    created.push({ url, blob });
    return url;
  });
  const revokeObjectURL = vi.fn((url) => {
    revoked.push(url);
  });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });

  function record(anchor) {
    const href = anchor.getAttribute('href');
    if (anchor.hasAttribute('download')) downloads.push({ href, download: anchor.getAttribute('download') });
    else if (anchor.getAttribute('target') === '_blank') opened.push(href);
  }
  // .click() on a detached anchor never reaches a listener, so it is recorded here and jsdom never navigates.
  Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
    configurable: true,
    writable: true,
    value: function click() {
      record(this);
    },
  });
  const onClick = (event) => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!anchor) return;
    if (anchor.hasAttribute('download') || anchor.getAttribute('target') === '_blank') {
      record(anchor);
      event.preventDefault();
    }
  };
  window.addEventListener('click', onClick, true);
  const open = vi.fn((url) => {
    opened.push(String(url));
    return null;
  });
  Object.defineProperty(window, 'open', { configurable: true, writable: true, value: open });

  return {
    created,
    revoked,
    downloads,
    opened,
    createObjectURL,
    revokeObjectURL,
    open,
    async bytesOf(blob) {
      // Copied into TextEncoder's realm: jsdom's Blob hands back a buffer of another realm, which toEqual tells apart.
      const Bytes = new TextEncoder().encode('').constructor;
      return Bytes.from(new Uint8Array(await blob.arrayBuffer()));
    },
    restore() {
      window.removeEventListener('click', onClick, true);
      for (const [key, name] of [
        ['create', 'createObjectURL'],
        ['revoke', 'revokeObjectURL'],
      ]) {
        if (had[key]) Object.defineProperty(URL, name, had[key]);
        else delete URL[name];
      }
      if (had.click) Object.defineProperty(HTMLAnchorElement.prototype, 'click', had.click);
      else delete HTMLAnchorElement.prototype.click;
      if (had.open) Object.defineProperty(window, 'open', had.open);
      else delete window.open;
    },
  };
}
