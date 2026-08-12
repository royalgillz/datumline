// The client export module (work-queues design, Bulk Actions and Export;
// reporting design, CSV Export: Export requests and Writer, Delivery;
// identity-access design, client export path).
//
//   requestExport(boot, kind, body) -> Promise<{ fileName, csv, rowCount, excluded, meta }>
//   saveCsv({ fileName, csv }) -> { blobUrl, revoke }
//
// An export is a read with an audit row, not an intent: it posts through
// boot.post (which adds the expected-user header) with no Idempotency-Key, so
// it never feeds the save status. The file is saved from a Blob; nothing
// navigates to an /api URL.

/**
 * @param {{ post: Function }} boot
 * @param {'evaluations' | 'drilldown' | 'report' | 'sla-attempts'} kind
 * @param {object} body the export request body, sent unchanged
 * @spec UI-WORK-EXPORT-005, IAM-CLIENT-009, IAM-CLIENT-010, DATA-LOAD-038
 */
export async function requestExport(boot, kind, body) {
  const { data, meta } = await boot.post(`/api/exports/${kind}`, body);
  return { ...data, meta };
}

/**
 * Starts a download of `csv` (byte-order mark and CRLF records unchanged) as
 * `fileName`; the blob URL stays valid for "Open in new tab" until revoke().
 * @spec RPT-CSV-022, UI-WORK-EXPORT-005, IAM-CLIENT-010, DATA-LOAD-038
 */
export function saveCsv({ fileName, csv }) {
  const blobUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.click();
  return { blobUrl, revoke: () => URL.revokeObjectURL(blobUrl) };
}
