// The Program Director's breach category draft (SLA design, Governance
// Screens: Breach categories and Unsaved changes; Breach Category Governance:
// Drafts): the pure rebase of a draft's operations onto the live list, and the
// hook that creates the draft on the first committed edit, saves each
// committed edit as one `update` with the full operation list, reloads on
// STALE_VERSION and rebases on BASE_REVISION_CHANGED.
import { useCallback, useEffect, useReducer, useRef } from 'react';

import { useSession } from '../app/session.jsx';
import { applyCategoryOperations } from '../domain/sla.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { governanceSendResult } from './sendResults.js';

export const CHANGE_SET_PATH = '/api/breach-category-change-sets';

/**
 * Re-applies `operations` to the live list `current` with applyCategoryOperations
 * and lists every operation that no longer applies, in order, by its index,
 * its first failing `operations.<n>` path and the message there. `proposed` is
 * the list with the remaining operations applied (null when they do not apply
 * either). Never changes its inputs.
 * @spec SLA-CHANGESET-013
 * @returns {{ proposed: object[] | null, failing: Array<{ index: number, path: string, message: string }> }}
 */
export function rebaseOperations(current, operations) {
  const applied = applyCategoryOperations(current, operations);
  if (applied.ok) return { proposed: applied.value, failing: [] };
  const byIndex = new Map();
  for (const [path, message] of Object.entries(applied.fields)) {
    const index = Number(path.split('.')[1]);
    if (Number.isInteger(index) && !byIndex.has(index)) byIndex.set(index, { index, path, message });
  }
  const failing = [...byIndex.values()].sort((a, b) => a.index - b.index);
  const rest = applyCategoryOperations(current, operations.filter((_, i) => !byIndex.has(i)));
  return { proposed: rest.ok ? rest.value : null, failing };
}

/**
 * The stored categories `operation` moves when applied to `list`, each with its label and its position before and
 * after; empty when the operation does not apply. Never changes its inputs.
 */
export function movedBy(list, operation) {
  const after = applyCategoryOperations(list, [operation]);
  if (!after.ok) return [];
  const prior = new Map(list.map((category) => [category.id, category]));
  return after.value
    .filter((category) => prior.has(category.id) && prior.get(category.id).order !== category.order)
    .map((category) => ({ id: category.id, label: category.label, before: prior.get(category.id).order, after: category.order }));
}

/** One send as `{ data }` or `{ error }`, with a fresh Idempotency-Key. */
function send(boot, path, body) {
  return boot.post(path, body, { idempotencyKey: crypto.randomUUID() }).then(
    (answer) => ({ data: answer?.data ?? null }),
    (error) => ({ error }),
  );
}

const EMPTY = Object.freeze({
  loaded: false,
  draft: null,
  pending: [],
  rebase: null,
  failing: [],
  saveStatus: 'idle',
  message: null,
  submitted: null,
});

/**
 * The signed-in Program Director's draft change set of `programCode`
 * (`enabled` false for every other role: nothing is read or sent).
 *   draft        the stored draft, or null
 *   operations   the draft's operations with the unsaved ones after them
 *   base         the list the operations apply to (the draft's prior list, or
 *                the live list after a rebase), or null with no draft
 *   saveStatus   'idle' | 'saving' | 'saved' | 'failed'
 *   failing      the operations a rebase could not apply, for removal
 *   edit(op)     add one committed edit and save it
 *   removeFailing(index), submit({ requestReason, activationLocal }), discard(), flush()
 * @spec SLA-CHANGESET-005, SLA-CHANGESET-013, SLA-SCREEN-019, SLA-SCREEN-033, SLA-SCREEN-034
 */
export function useCategoryDraft({ programCode, enabled = true }) {
  const { boot } = useShellBoot();
  const { user } = useSession();
  const store = useRef({ ...EMPTY });
  const chain = useRef(Promise.resolve());
  const loading = useRef(Promise.resolve());
  const [, rerender] = useReducer((n) => n + 1, 0);
  const update = useCallback((patch) => {
    store.current = { ...store.current, ...patch };
    rerender();
  }, []);

  const itemPath = (draft) => `${CHANGE_SET_PATH}/${draft.id}`;

  const loadDraft = useCallback(async () => {
    const body = await boot.get(`${CHANGE_SET_PATH}?programCode=${encodeURIComponent(programCode)}&status=draft`);
    return (body?.data ?? []).find((record) => record.requestedByUserId === user?.id) ?? null;
  }, [boot, programCode, user?.id]);

  useEffect(() => {
    store.current = { ...EMPTY };
    rerender();
    if (!enabled || !boot || !programCode) return undefined;
    let current = true;
    loading.current = loadDraft().then(
      (draft) => current && update({ loaded: true, draft }),
      (error) => current && update({ loaded: true, message: error.message }),
    );
    return () => {
      current = false;
    };
  }, [enabled, boot, programCode, loadDraft, update]);

  const operationsOf = (s) => (s.rebase ? s.rebase.operations : [...(s.draft?.operations ?? []), ...s.pending]);

  /** Re-apply `operations` to the live list; save on the live revision at once when every one still applies. */
  async function startRebase(current, revision, operations, depth) {
    const { failing } = rebaseOperations(current ?? [], operations);
    update({ rebase: { list: current ?? [], revision, operations }, pending: [], failing });
    if (failing.length > 0) {
      update({ saveStatus: 'failed', message: null });
      return false;
    }
    return sendUpdate(store.current.draft, { retried: false, depth: depth + 1 });
  }

  async function sendUpdate(draft, { retried, depth }) {
    const s = store.current;
    const operations = operationsOf(s);
    const body = { baseVersion: draft.version, baseCategoriesRevision: s.rebase ? s.rebase.revision : draft.baseCategoriesRevision, operations };
    const outcome = await send(boot, `${itemPath(draft)}/actions/update`, body);
    const result = governanceSendResult(outcome);
    if (result.kind === 'success') {
      // Edits committed while this update was out stay unsaved; the next flush sends them.
      const pending = operationsOf(store.current).slice(operations.length);
      update({ draft: result.record, pending, rebase: null, failing: [], saveStatus: pending.length > 0 ? 'saving' : 'saved', message: null });
      return true;
    }
    if (result.kind === 'stale_version' && !retried) {
      // Another tab saved the draft: reload it and re-apply the unsaved operations on it.
      try {
        const latest = (await boot.get(itemPath(draft)))?.data;
        if (latest) {
          update({ draft: latest, rebase: null });
          return sendUpdate(latest, { retried: true, depth });
        }
      } catch {
        // Reported as not saved below.
      }
    }
    if (result.kind === 'base_revision_changed' && depth < 2) {
      return startRebase(result.current, outcome.error.details?.currentRevision, operations, depth);
    }
    update({ saveStatus: 'failed', message: result.message });
    return false;
  }

  async function flushNow() {
    await loading.current;
    const s = store.current;
    if (s.failing.length > 0) return false;
    if (s.pending.length === 0 && !s.rebase) return true;
    update({ saveStatus: 'saving', message: null });
    let draft = s.draft;
    if (!draft) {
      const result = governanceSendResult(await send(boot, CHANGE_SET_PATH, { programCode }));
      if (result.kind === 'success') draft = result.record;
      // A draft started elsewhere (another tab) is continued, not re-created.
      else if (result.kind === 'duplicate_draft') draft = await loadDraft().catch(() => null);
      if (!draft) {
        update({ saveStatus: 'failed', message: result.message });
        return false;
      }
      update({ draft });
    }
    return sendUpdate(draft, { retried: false, depth: 0 });
  }

  /** Save what is unsaved, after any save already running; resolves true once saved. */
  const flush = () => {
    const run = chain.current.then(flushNow, flushNow);
    chain.current = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  function edit(operation) {
    const s = store.current;
    if (s.rebase) {
      const operations = [...s.rebase.operations, operation];
      update({ rebase: { ...s.rebase, operations }, failing: rebaseOperations(s.rebase.list, operations).failing, submitted: null });
    } else {
      update({ pending: [...s.pending, operation], submitted: null });
    }
    return flush();
  }

  function removeFailing(index) {
    const s = store.current;
    if (!s.rebase) return Promise.resolve(false);
    const operations = s.rebase.operations.filter((_, i) => i !== index);
    const { failing } = rebaseOperations(s.rebase.list, operations);
    update({ rebase: { ...s.rebase, operations }, failing });
    return failing.length === 0 ? flush() : Promise.resolve(false);
  }

  async function submit({ requestReason, activationLocal }) {
    await chain.current;
    const s = store.current;
    if (!s.draft || s.pending.length > 0 || s.rebase) {
      return { kind: 'error', message: 'Save the draft before you submit it.', fields: {}, openItem: null };
    }
    const outcome = await send(boot, `${itemPath(s.draft)}/actions/submit`, { baseVersion: s.draft.version, requestReason, activationLocal });
    const result = governanceSendResult(outcome);
    if (result.kind === 'success') {
      update({ ...EMPTY, loaded: true, submitted: result.record });
    } else if (result.kind === 'base_revision_changed') {
      await startRebase(result.current, outcome.error.details?.currentRevision, s.draft.operations, 0);
    } else if (result.kind === 'stale_version') {
      const latest = await boot.get(itemPath(s.draft)).then((body) => body?.data ?? null, () => null);
      if (latest) update({ draft: latest });
    }
    return result;
  }

  async function discard() {
    await chain.current;
    const s = store.current;
    if (!s.draft) {
      update({ pending: [], rebase: null, failing: [], saveStatus: 'idle' });
      return { kind: 'success' };
    }
    const result = governanceSendResult(await send(boot, `${itemPath(s.draft)}/actions/discard`, { baseVersion: s.draft.version }));
    if (result.kind === 'success') update({ ...EMPTY, loaded: true });
    return result;
  }

  const s = store.current;
  return {
    loaded: s.loaded,
    draft: s.draft,
    operations: operationsOf(s),
    base: s.rebase ? s.rebase.list : (s.draft?.priorCategories ?? null),
    saveStatus: s.saveStatus,
    failing: s.failing,
    message: s.message,
    submitted: s.submitted,
    edit,
    removeFailing,
    submit,
    discard,
    flush,
  };
}
