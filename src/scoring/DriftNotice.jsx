// Configuration drift on the scoring form (scoring-form design, Configuration
// Drift; master-data design, Draft configuration and configRevision; EVAL
// design, Configuration drift).
//
//   useDraftConfig({ boot, programCode, record, content? })
//     -> { status: 'idle' | 'loading' | 'ready' | 'failed', config, pinnedRevision, drift, acknowledge, reload }
//     config   the latest fetched draft configuration (the preview uses it at once)
//     drift    null | { programName, added: [{ kind, code, name }],
//              removed: [{ kind, code, name, hasInput }], changedWeights: [{ code, from, to }],
//              changedBands: [{ key, from, to }], changedFlagSeverity: [{ code, from, to }] }
//     acknowledge() -> { applySave }  pins the fetched revision; applySave for a created draft
//     reload()  fetches the draft configuration again (after 409 CONFIG_CHANGED)
//     content  the form's content, for each removed item's hasInput (default record.content)
//
//   DriftNotice({ drift, acknowledged, onAcknowledge, disabled })
//   DRIFT_HINT  the hint the host passes to ScorePanel as disabled.hint while a drift is unacknowledged

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Banner } from '../ui/Banner.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { Field } from '../ui/Field.jsx';

/** The hint beside Save draft and Review and submit while a drift is unacknowledged (UI-SCORE-DRIFT-019). */
export const DRIFT_HINT = 'Review the configuration changes above to continue.';

const DRAFT_CONFIG_PATH = '/api/programs/queries/draftConfig';
const CONFIG_COLLECTIONS = new Set(['rubrics', 'flags']);

function filled(value) {
  return typeof value === 'string' ? value.trim() !== '' : value !== null && value !== undefined;
}

/** True when the content holds user input for the removed rubric or flag. */
function hasInput(kind, code, content) {
  if (kind === 'flag') return Boolean(content?.flags?.[code]);
  const result = content?.results?.[code];
  return Boolean(result) && ['rating', 'comment', 'evidenceTimestamp', 'naJustification'].some((field) => filled(result[field]));
}

/** What changed from `pinned` to `fetched` (a form not yet created). */
function compareConfigs(pinned, fetched) {
  const byCode = (list) => new Map((list ?? []).map((item) => [item.code, item]));
  const [oldRubrics, newRubrics, oldFlags, newFlags] = [pinned.rubrics, fetched.rubrics, pinned.offeredFlags, fetched.offeredFlags].map(byCode);
  const oldBands = new Map((pinned.classificationBands ?? []).map((b) => [b.key, b.minScore]));
  const only = (a, b) => [...a.keys()].filter((code) => !b.has(code));
  return {
    addedRubricCodes: only(newRubrics, oldRubrics),
    addedFlagCodes: only(newFlags, oldFlags),
    removedRubricCodes: only(oldRubrics, newRubrics),
    removedFlagCodes: only(oldFlags, newFlags),
    changedWeights: [...newRubrics.values()]
      .filter((r) => oldRubrics.has(r.code) && oldRubrics.get(r.code).weight !== r.weight)
      .map((r) => ({ code: r.code, from: oldRubrics.get(r.code).weight, to: r.weight })),
    changedBands: (fetched.classificationBands ?? [])
      .filter((b) => oldBands.has(b.key) && oldBands.get(b.key) !== b.minScore)
      .map((b) => ({ key: b.key, from: oldBands.get(b.key), to: b.minScore })),
    changedFlagSeverity: [...newFlags.values()]
      .filter((f) => oldFlags.has(f.code) && (oldFlags.get(f.code).severity !== f.severity || oldFlags.get(f.code).kind !== f.kind))
      .map((f) => ({ code: f.code, from: oldFlags.get(f.code).severity, to: f.severity })),
  };
}

/**
 * The form's draft configuration: fetched for the program, its revision
 * pinned, fetched again on a change ref for the program, its rubrics or its
 * flags and on a record read whose configDrift names another revision.
 */
// @spec UI-SCORE-DRIFT-001, UI-SCORE-DRIFT-003, UI-SCORE-DRIFT-004, UI-SCORE-DRIFT-008, UI-SCORE-DRIFT-013, UI-SCORE-DRIFT-014, UI-SCORE-DRIFT-018
// @spec EVAL-FORM-001, EVAL-DRIFT-002, EVAL-DRIFT-005, MDATA-CFG-013, MDATA-CFG-014, MDATA-CFG-016, MDATA-CFG-017, UI-SCORE-DRIFT-020, UI-SCORE-DRIFT-021
export function useDraftConfig({ boot, programCode, record = null, content }) {
  const [state, setState] = useState({ programCode: null, status: 'idle', config: null, pinnedRevision: null, pinnedConfig: null });
  // Every rubric and flag name this form has seen, so a removed item keeps its name.
  const [names, setNames] = useState(() => new Map());
  const seq = useRef(0);
  const created = Boolean(record);
  const recordRevision = record?.draftConfigRevision ?? null;
  const latest = useRef({ programCode, recordRevision });
  latest.current = { programCode, recordRevision };

  const fetchConfig = useCallback(() => {
    const code = latest.current.programCode;
    if (!code || !boot) return;
    const mine = ++seq.current;
    setState((s) => (s.programCode === code ? { ...s, status: s.config ? s.status : 'loading' } : s));
    boot.post(DRAFT_CONFIG_PATH, { programCode: code }).then(
      (body) => {
        const config = body?.data;
        if (mine !== seq.current || !config || latest.current.programCode !== code) return;
        setNames((old) => {
          const next = new Map(old);
          for (const r of config.rubrics ?? []) next.set(`rubric:${r.code}`, r.name);
          for (const f of config.offeredFlags ?? []) next.set(`flag:${f.code}`, f.name);
          return next;
        });
        setState((s) => {
          if (s.programCode !== code) return s;
          if (s.pinnedRevision === null) {
            // A created draft is pinned to the revision it was saved with; a new form to its first read.
            const pinnedRevision = latest.current.recordRevision ?? config.configRevision;
            return { ...s, status: 'ready', config, pinnedRevision, pinnedConfig: pinnedRevision === config.configRevision ? config : null };
          }
          return { ...s, status: 'ready', config };
        });
      },
      (error) => {
        if (mine === seq.current) setState((s) => (s.programCode === code ? { ...s, status: 'failed', error } : s));
      },
    );
  }, [boot]);

  // A new program (a new form's Program change, or the first one): nothing pinned yet.
  useEffect(() => {
    seq.current += 1;
    setState({ programCode: programCode ?? null, status: programCode ? 'loading' : 'idle', config: null, pinnedRevision: null, pinnedConfig: null });
    if (programCode) fetchConfig();
  }, [programCode, fetchConfig]);

  // Another tab or save stored a new basis on the record: that revision is the pinned one.
  const seenRecordRevision = useRef(recordRevision);
  useEffect(() => {
    const before = seenRecordRevision.current;
    seenRecordRevision.current = recordRevision;
    if (before && recordRevision && before !== recordRevision) {
      setState((s) => ({ ...s, pinnedRevision: recordRevision, pinnedConfig: s.config?.configRevision === recordRevision ? s.config : null }));
    }
  }, [recordRevision]);

  // Change refs for the program, its rubrics or its flags (a rubric or flag added to the program has an ID not yet known).
  useEffect(() => {
    if (!boot?.onLiveEvent || !programCode) return undefined;
    return boot.onLiveEvent((type, payload) => {
      if (type !== 'change') return;
      const refs = payload?.changes ?? [];
      const program = refs.some((ref) => ref.collection === 'programs' && ref.id === programCode);
      if (!program && !refs.some((ref) => CONFIG_COLLECTIONS.has(ref.collection))) return;
      if (program) boot.cache?.fetchQuery(`/api/programs/${encodeURIComponent(programCode)}`, { fresh: true }).catch(() => {});
      fetchConfig();
    });
  }, [boot, programCode, fetchConfig]);

  // A record read reporting drift to a revision this form has not fetched.
  const driftRevision = record?.configDrift?.configRevision ?? null;
  const fetchedForDrift = useRef(null); // one fetch per reported revision, so a lagging answer never loops
  useEffect(() => {
    if (!driftRevision || driftRevision === state.pinnedRevision || driftRevision === state.config?.configRevision) return;
    if (state.status === 'loading' || fetchedForDrift.current === driftRevision) return; // the read in flight answers with the current revision
    fetchedForDrift.current = driftRevision;
    fetchConfig();
  }, [driftRevision, state.pinnedRevision, state.config, state.status, fetchConfig]);

  const formContent = content ?? record?.content ?? null;
  const configDrift = record?.configDrift ?? null;
  const drift = useMemo(() => {
    const { config, pinnedRevision, pinnedConfig } = state;
    if (!config || !pinnedRevision || config.configRevision === pinnedRevision) return null;
    // A created draft takes the changes from EVAL's basis; only a form not yet created compares configurations.
    const changes = created ? (configDrift ?? (pinnedConfig ? compareConfigs(pinnedConfig, config) : null)) : pinnedConfig ? compareConfigs(pinnedConfig, config) : null;
    const nameOf = (kind, code) =>
      (kind === 'rubric' ? config.rubrics : config.offeredFlags)?.find((item) => item.code === code)?.name ?? names.get(`${kind}:${code}`) ?? null;
    const items = (kind, codes) => (codes ?? []).map((code) => ({ kind, code, name: nameOf(kind, code) }));
    return {
      programName: config.programName ?? config.programCode ?? programCode,
      added: [...items('rubric', changes?.addedRubricCodes), ...items('flag', changes?.addedFlagCodes)],
      removed: [...items('rubric', changes?.removedRubricCodes), ...items('flag', changes?.removedFlagCodes)].map((item) => ({
        ...item,
        hasInput: hasInput(item.kind, item.code, formContent),
      })),
      changedWeights: changes?.changedWeights ?? [],
      changedBands: changes?.changedBands ?? [],
      changedFlagSeverity: changes?.changedFlagSeverity ?? [],
    };
  }, [state, created, configDrift, names, formContent, programCode]);

  const acknowledge = useCallback(() => {
    setState((s) => (s.config ? { ...s, pinnedRevision: s.config.configRevision, pinnedConfig: s.config } : s));
    return { applySave: created };
  }, [created]);

  return { status: state.status, error: state.error ?? null, config: state.config, pinnedRevision: state.pinnedRevision, drift, acknowledge, reload: fetchConfig };
}

function itemText({ code, name }) {
  return name ? `${code} ${name}` : code;
}

/** The notice's message, one sentence per line, as the design words it. */
export function driftMessage(drift) {
  const sentences = [`The ${drift.programName} scoring configuration changed.`];
  if (drift.added.length > 0) sentences.push(`Added: ${drift.added.map(itemText).join(', ')}.`);
  if (drift.removed.length > 0) {
    sentences.push(`Removed: ${drift.removed.map(itemText).join(', ')}.`);
    for (const item of drift.removed.filter((r) => r.hasInput)) {
      sentences.push(
        item.kind === 'flag'
          ? `Your selection, comment and evidence for ${item.code} will be removed when you save.`
          : `Your rating, comment, evidence and justification for ${item.code} will be removed when you save.`,
      );
    }
  }
  if (drift.changedWeights.length > 0) sentences.push(`Weights changed: ${drift.changedWeights.map((w) => w.code).join(', ')}.`);
  if (drift.changedBands.length > 0) sentences.push('Thresholds changed.');
  if (drift.changedFlagSeverity.length > 0) sentences.push(`Flag severity changed: ${drift.changedFlagSeverity.map((f) => f.code).join(', ')}.`);
  sentences.push('The score preview now uses the new configuration.');
  return sentences.join(' ');
}

/** The blocking notice above the rubric list, with its acknowledgement. */
// @spec UI-SCORE-DRIFT-005, UI-SCORE-DRIFT-006, UI-SCORE-DRIFT-007, UI-SCORE-DRIFT-008, UI-SCORE-DRIFT-009, UI-SCORE-DRIFT-013, UI-SCORE-DRIFT-018
// @spec MDATA-CFG-014, EVAL-DRIFT-002
export function DriftNotice({ drift, acknowledged = false, onAcknowledge, disabled = false }) {
  if (!drift) return null;
  return (
    <Banner variant="warning" data-slot="drift-notice">
      <div className="flex flex-col gap-3">
        <p>{driftMessage(drift)}</p>
        <Field label="I have reviewed these changes">
          <Checkbox
            checked={acknowledged}
            disabled={disabled || acknowledged}
            onCheckedChange={(checked) => {
              if (checked === true && !acknowledged) onAcknowledge?.();
            }}
          />
        </Field>
      </div>
    </Banner>
  );
}
