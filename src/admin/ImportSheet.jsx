// The shared CSV import Sheet (administration design, Import Sheet): one file
// input; choosing a file (or "Preview") sends the kind's preview query with
// `{ fileName, contentBase64 }`; the preview shows the encoding note, the
// counts and every file row; "Commit" sends the kind's commit with the
// preview's token, and a 409 IMPORT_STALE shows the fresh preview from
// `details.preview` for the Administrator to commit again. The Sheet does
// not register with the unsaved-changes registry: a chosen file is not typed
// text and can be chosen again.
import { useState } from 'react';

import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { importColumnLabel, IMPORT_ROW_OUTCOME_LABELS, RECORD_STATUS_LABELS, label } from '../ui/labels.js';
import { Sheet } from '../ui/Sheet.jsx';
import { AdminNotice, adminSendResult, useAdminWrite } from './adminKit.jsx';

const STALE_TEXT = 'The data changed since the preview. Review the new preview and commit again.';
const WINDOWS_1252 = 'Read as Windows-1252';
const NONE = Object.freeze([]);
// MDATA's IMPORT_ROW_OUTCOMES, in count order.
const OUTCOMES = Object.freeze(['create', 'merge', 'unchanged', 'skip']);

/** The file's bytes as base64 (FileReader's data URL without its prefix). */
function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** A preview row's values, each named by its kind's IMPORT_COLUMN_LABELS entry ("Employee ID: E-1044"). */
// @spec UI-ADMIN-IMP-007, UI-DS-LABEL-064
const valuesText = (kind, values) =>
  Object.entries(values ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([key, v]) => `${importColumnLabel(kind, key)}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join('; ');

const KIND_TEXT = Object.freeze({ flags: 'flags', careNavigators: 'Care Navigators', users: 'users' });

/**
 * `renderResult(commitBody)`, when given (the users kind), keeps the Sheet
 * open after a commit and shows what it returns in place of the preview; the
 * commit's whole answer (`data` and `effects`) is handed to it.
 * @spec UI-ADMIN-IMP-001, UI-ADMIN-IMP-002, UI-ADMIN-IMP-003, UI-ADMIN-IMP-004, UI-ADMIN-IMP-005, MDATA-IMPORT-013, UI-NAV-DIRTY-003, UI-ADMIN-USER-005, UI-ADMIN-IMP-006
 */
export function ImportSheet({ kind, previewPath, commitPath, onDone, onClose, renderResult }) {
  const send = useAdminWrite();
  const { boot } = useShellBoot();
  const toast = useOptionalToast();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [committed, setCommitted] = useState(null);

  async function runPreview(chosen = file) {
    if (!chosen) return;
    setBusy(true);
    setProblem(null);
    setStale(false);
    const answer = await send({ path: previewPath, body: chosen, query: true });
    setBusy(false);
    if (answer.kind === 'success') setPreview(answer.record);
    else {
      setPreview(null);
      setProblem(answer.kind === 'fields' ? { ...answer, kind: 'error', message: Object.values(answer.fields).join(' ') || answer.message } : answer);
    }
  }

  async function choose(event) {
    const picked = event.target.files?.[0];
    if (!picked) return;
    // Busy from the choice on: Preview waits for this file's own preview.
    setBusy(true);
    const chosen = { fileName: picked.name, contentBase64: await readBase64(picked) };
    setFile(chosen);
    setPreview(null);
    await runPreview(chosen);
  }

  async function commit() {
    if (!preview || busy) return;
    setBusy(true);
    setProblem(null);
    const body = { ...file, previewToken: preview.previewToken };
    let answer;
    let whole = null;
    if (renderResult) {
      // The result reads the commit's effects, which adminSendResult does not keep.
      try {
        whole = await boot.post(commitPath, body, { idempotencyKey: crypto.randomUUID() });
        answer = adminSendResult({ data: whole?.data ?? null });
      } catch (error) {
        answer = adminSendResult({ error });
      }
    } else answer = await send({ path: commitPath, body });
    setBusy(false);
    if (answer.kind === 'success') {
      const { create = 0, merge = 0 } = preview.counts ?? {};
      toast?.({ variant: 'success', title: `Import applied: ${create} created, ${merge} merged` });
      onDone?.();
      if (renderResult) setCommitted(whole ?? {});
      else onClose?.();
      return;
    }
    if (answer.code === 'IMPORT_STALE' && answer.details?.preview) {
      setPreview(answer.details.preview);
      setStale(true);
      return;
    }
    setProblem(answer);
  }

  const counts = preview?.counts ?? {};
  const canCommit = Boolean(preview) && (counts.create ?? 0) + (counts.merge ?? 0) > 0;
  const encodingNote = preview?.encodingNote ?? (preview?.encoding === 'windows-1252' ? WINDOWS_1252 : null);

  return (
    <Sheet
      open
      title="Import"
      description={`A CSV file of ${KIND_TEXT[kind] ?? 'Care Navigators'}. Nothing is saved until you press Commit.`}
      onOpenChange={(open) => (open ? undefined : onClose?.())}
      footer={
        committed ? null : (
          <>
            <Button variant="secondary" onClick={() => runPreview()} disabled={!file || busy} loading={busy && !preview}>
              Preview
            </Button>
            <Button onClick={commit} disabled={!canCommit || busy} loading={busy && Boolean(preview)}>
              Commit
            </Button>
          </>
        )
      }
    >
      {committed ? (
        <div className="flex flex-col gap-4 text-sm">
          <p>{`Import applied: ${counts.create ?? 0} created, ${counts.merge ?? 0} merged.`}</p>
          {renderResult(committed)}
        </div>
      ) : (
        <>
          <Field label="CSV file">
            <Input type="file" accept=".csv,text/csv" onChange={choose} className="h-auto py-1 file:mr-3 file:rounded-sm file:border-0 file:bg-bg file:px-2 file:py-1 file:text-sm file:font-medium" />
          </Field>
          {stale ? <Banner variant="warning">{STALE_TEXT}</Banner> : null}
          <AdminNotice result={problem} />
          {preview ? <PreviewTable kind={kind} preview={preview} encodingNote={encodingNote} /> : null}
        </>
      )}
    </Sheet>
  );
}

/** The counts and one row per file row: line, outcome, values, reason, notes, unresolved program tokens. */
function PreviewTable({ kind, preview, encodingNote }) {
  const counts = preview.counts ?? {};
  return (
    <div className="flex flex-col gap-3 text-sm">
      {encodingNote ? <p className="text-muted">{encodingNote}</p> : null}
      {(preview.ignoredColumns ?? NONE).length > 0 ? <p className="text-muted">Ignored columns: {preview.ignoredColumns.join(', ')}</p> : null}
      <p className="tabular-nums">
        {OUTCOMES.map((outcome) => `${label(IMPORT_ROW_OUTCOME_LABELS, outcome)}: ${counts[outcome] ?? 0}`)
          .join(' · ')}
      </p>
      <table aria-label="Preview" className="w-full border-collapse">
        <thead>
          <tr className="text-left text-overline text-muted uppercase">
            <th scope="col" className="py-2 pr-3">
              Line
            </th>
            <th scope="col" className="py-2 pr-3">
              Outcome
            </th>
            <th scope="col" className="py-2">
              Details
            </th>
          </tr>
        </thead>
        <tbody>
          {(preview.rows ?? NONE).map((row) => (
            <tr key={row.line} className="border-t border-border align-top">
              <td className="py-2 pr-3 tabular-nums">{row.line}</td>
              <td className="py-2 pr-3">{label(IMPORT_ROW_OUTCOME_LABELS, row.outcome)}</td>
              <td className="py-2">
                <div className="flex flex-col gap-1">
                  {valuesText(kind, row.values) ? <span className="break-words">{valuesText(kind, row.values)}</span> : null}
                  {/* Only a skipped row is a problem; MDATA sends a reason on every row (UI-ADMIN-IMP-006). */}
                  {row.reason ? <span className={row.outcome === 'skip' ? 'text-status-danger-fg' : undefined}>{row.reason}</span> : null}
                  {(row.notes ?? NONE).map((note) => (
                    <span key={note} className="text-muted">
                      {note}
                    </span>
                  ))}
                  {(row.unresolvedProgramTokens ?? NONE).map((t) => (
                    <span key={t.token} className="text-muted">
                      Program <span className="font-mono">{t.token}</span>: {t.reason === 'inactive' ? label(RECORD_STATUS_LABELS, 'inactive') : 'not found'}
                    </span>
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
