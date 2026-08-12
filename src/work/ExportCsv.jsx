// The one CSV export control (work-queues design, Bulk Actions and Export:
// Export, Export dialog, Result; decisions "One Export CSV control", "Export
// dialog and its result", "Selection for export-only readers").
//
//   ExportCsvButton({ kind, body, rowSetLabel })  "Export CSV" for holders of `data.export`, nothing otherwise
//   ExportDialog({ kind, body, rowSetLabel, onClose })  the dialog it opens
//
// `kind` is the export route (`evaluations`, `drilldown`, `report`,
// `sla-attempts`); `body` the request without the export fields, which the
// dialog adds (`includeMetadata`, `identifiers`, `reason`). The file is
// requested through src/data/exports.js and saved from a Blob; the dialog's
// own result state confirms the export, so it raises no toast.
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { requestExport, saveCsv } from '../data/exports.js';
import { holdsCapability } from '../domain/capabilities.js';
import { useUnsavedChanges, useUnsavedChangesGuard } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { RequestId } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { formatCount } from '../ui/format.js';
import { copyToClipboard } from '../ui/PreservedText.jsx';
import { Textarea } from '../ui/Textarea.jsx';

const FORM_ID = 'export-csv';
const REASON_MIN = 10;
/** RPT's limit on an IDs export. */
export const MAX_EXPORT_IDS = 5000;
const TOO_MANY = 'Choose 5,000 evaluations or fewer to export.';

const plural = (n, one, many) => `${formatCount(n)} ${n === 1 ? one : many}`;

/**
 * @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-006, UI-WORK-EXPORT-012, RPT-EXPORT-017, IAM-ROLE-032, UI-WORK-EXPORT-015
 */
export function ExportCsvButton({ kind, body, rowSetLabel }) {
  const { capabilities } = useSession();
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  if (!holdsCapability(capabilities, 'data.export')) return null;
  // The dialog unmounts on close (and swaps its form for a result), so its own focus return has no opener left.
  const close = () => {
    setOpen(false);
    setTimeout(() => button.current?.focus(), 0);
  };
  return (
    <>
      <Button ref={button} variant="secondary" size={32} onClick={() => setOpen(true)}>
        Export CSV
      </Button>
      {open ? <ExportDialog kind={kind} body={body} rowSetLabel={rowSetLabel} onClose={close} /> : null}
    </>
  );
}

/**
 * @spec UI-WORK-EXPORT-004, UI-WORK-EXPORT-005, UI-WORK-EXPORT-008, UI-WORK-EXPORT-009, UI-WORK-EXPORT-010, UI-WORK-EXPORT-011, UI-WORK-EXPORT-013
 * @spec RPT-EXPORT-009, RPT-CSV-022, RPT-CSV-023, IAM-CLIENT-009, IAM-CLIENT-010, UI-NAV-DIRTY-003, UI-DS-A11Y-022, UI-DS-FEED-003
 */
export function ExportDialog({ kind, body, rowSetLabel, onClose }) {
  const { boot, capabilities } = useSession();
  const mayExportFull = holdsCapability(capabilities, 'identifiers.exportFull');
  const [dataOnly, setDataOnly] = useState(false);
  const [full, setFull] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(null);
  const [failure, setFailure] = useState(null); // { message, requestId? }
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null); // { rowCount, excluded, csv, blobUrl, revoke }
  const [copyState, setCopyState] = useState('idle');
  const inFlight = useRef(false);
  const guard = useUnsavedChangesGuard();
  // A text break after the title, so the dialog's text reads "Export CSV 3 selected evaluations" as words.
  const rowSet = <>{' '}{rowSetLabel}</>;

  useUnsavedChanges({ id: FORM_ID, label: 'Export CSV', isDirty: !result && reason !== '', text: () => reason });

  const revoke = result?.revoke;
  useEffect(() => revoke, [revoke]);

  const beforeClose = useCallback(() => guard([FORM_ID]), [guard]);

  async function send() {
    if (inFlight.current) return;
    setFailure(null);
    if (body?.kind === 'ids' && (body.ids?.length ?? 0) > MAX_EXPORT_IDS) {
      setFailure({ message: TOO_MANY });
      return;
    }
    if (full && reason.trim().length < REASON_MIN) {
      setReasonError(`Give a reason of at least ${REASON_MIN} characters.`);
      return;
    }
    setReasonError(null);
    inFlight.current = true;
    setSending(true);
    try {
      const file = await requestExport(boot, kind, {
        ...body,
        includeMetadata: !dataOnly,
        identifiers: full ? 'full' : 'masked',
        ...(full ? { reason: reason.trim() } : {}),
      });
      setResult({ ...file, ...saveCsv({ fileName: file.fileName, csv: file.csv }) });
    } catch (error) {
      if (error?.fields?.reason) setReasonError(error.fields.reason);
      else setFailure({ message: error?.message ?? 'The export could not be made.', requestId: error?.requestId ?? null });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  if (result) {
    const unavailable = Number(result.excluded?.not_available ?? 0);
    return (
      // One Close in the footer; Escape still closes.
      <Dialog
        open
        dismissible={false}
        onEscapeKeyDown={onClose}
        title="Export CSV"
        description={rowSet}
        footer={
          <>
            <Button variant="secondary" onClick={() => window.open(result.blobUrl, '_blank', 'noopener')}>
              Open in new tab
            </Button>
            <Button variant="secondary" onClick={async () => setCopyState((await copyToClipboard(result.csv)) ? 'copied' : 'failed')}>
              Copy to clipboard
            </Button>
            <Button onClick={onClose}>Close</Button>
          </>
        }
      >
        <p role="status">
          {`Exported ${plural(Number(result.rowCount ?? 0), 'row', 'rows')}.`}
          {unavailable > 0 ? ` ${plural(unavailable, 'selected evaluation was', 'selected evaluations were')} not available.` : ''}
        </p>
        <p className="text-sm text-muted">If the download did not start, open the file in a new tab or copy its text.</p>
        <span role="status" className="text-sm text-muted">
          {copyState === 'copied' ? 'Copied' : null}
          {copyState === 'failed' ? 'Could not copy. Open the file in a new tab instead.' : null}
        </span>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      onBeforeClose={beforeClose}
      title="Export CSV"
      description={rowSet}
      footer={
        <>
          <Button variant="secondary" disabled={sending} onClick={() => beforeClose().then((leave) => leave && onClose())}>
            Cancel
          </Button>
          <Button loading={sending} disabled={sending} onClick={send}>
            Export
          </Button>
        </>
      }
    >
      {failure ? (
        <Banner variant="danger" title="The export was not made">
          <p>{failure.message}</p>
          {failure.requestId ? <RequestId requestId={failure.requestId} className="justify-start" /> : null}
        </Banner>
      ) : null}
      <Field label="Data only" hint="Leaves out the export details at the top of the file.">
        <Checkbox checked={dataOnly} disabled={sending} onCheckedChange={(on) => setDataOnly(on === true)} />
      </Field>
      {mayExportFull ? (
        <Field label="Include full MRNs" hint="MRNs are masked unless you include them, with a reason.">
          <Checkbox
            checked={full}
            disabled={sending}
            onCheckedChange={(on) => {
              setFull(on === true);
              if (on !== true) {
                setReason('');
                setReasonError(null);
              }
            }}
          />
        </Field>
      ) : null}
      {full ? (
        <Field label="Reason for full MRNs" required error={reasonError}>
          <Textarea minLength={REASON_MIN} value={reason} disabled={sending} onChange={(event) => setReason(event.target.value)} />
        </Field>
      ) : null}
    </Dialog>
  );
}
