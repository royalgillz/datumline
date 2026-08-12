// Report definitions on the client (reporting design, Custom Report Builder:
// Lifecycle, Report screens): the read paths, which lifecycle actions a
// definition's status allows, and one send per lifecycle action as a DATA
// intent (its own Idempotency-Key, the record's baseVersion, entityRef
// collection `reportDefinitions`), so a failed or conflicted save appears in
// the shell's save status (UI-NAV-SAVE-019).

export const DEFINITIONS_PATH = '/api/report-definitions';

/** The read path of one definition. */
export const definitionPath = (id) => `${DEFINITIONS_PATH}/${encodeURIComponent(id)}`;

/** The past-tense word of each action, for its success toast. */
export const ACTION_DONE = Object.freeze({
  create: 'saved',
  update: 'saved',
  publish: 'published',
  archive: 'archived',
  unarchive: 'unarchived',
  delete: 'deleted',
  restore: 'restored',
});

/**
 * The lifecycle actions the Lifecycle table allows from a definition's
 * status (`create` alone for a new draft): Edit and Save draft are `update`.
 * @spec RPT-SCREEN-004, RPT-SCREEN-016
 */
export function allowedActions(definition) {
  if (!definition) return ['create'];
  if (definition.deleted) return ['restore'];
  if (definition.status === 'draft') return (definition.publishedVersions ?? []).length > 0 ? ['update', 'publish'] : ['update', 'publish', 'delete'];
  if (definition.status === 'published') return ['update', 'publish', 'archive'];
  if (definition.status === 'archived') return ['update', 'unarchive'];
  return [];
}

/**
 * Send one lifecycle action as its own intent: `create` posts `{ workingDraft }`,
 * `update` `{ baseVersion, workingDraft }`, every other action `{ baseVersion }`.
 * Resolves with the answered record; rejects with the client HTTP error.
 * @spec RPT-SCREEN-006, RPT-SCREEN-017
 */
export async function sendDefinitionAction(boot, { action, id, baseVersion, workingDraft }) {
  const path = action === 'create' ? DEFINITIONS_PATH : `${definitionPath(id)}/actions/${action}`;
  const body = action === 'create' ? { workingDraft } : action === 'update' ? { baseVersion, workingDraft } : { baseVersion };
  const entityRef = { collection: 'reportDefinitions', id: action === 'create' ? null : id };
  const { key, promise } = boot.intents.submit({ action, path, body, entityRef });
  let answer;
  try {
    answer = await promise;
  } catch (error) {
    // Nothing new to publish leaves nothing unsaved, so it never stays in the save status.
    // @spec RPT-SCREEN-024
    if (error?.code === 'NOTHING_TO_PUBLISH') boot.intents.discard(key);
    throw error;
  }
  boot.intents.markShown(key);
  return answer?.data ?? null;
}

/** The name a reader sees: the Administrator's working draft, else the latest version visible to the reader. */
export function definitionName(definition) {
  return definition?.workingDraft?.name ?? definition?.publishedVersions?.at(-1)?.content?.name ?? definition?.id ?? '';
}
