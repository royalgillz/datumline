// Recent: the references { type, id } of the last records a user opened in
// this browser, under groundline:recent:<userId>, with no label, name or MRN.
// Every access goes through src/ui/storage.js, so unavailable storage leaves
// Recent empty for the session and never throws.
// @spec UI-NAV-RECENT-001, UI-NAV-RECENT-002, UI-NAV-RECENT-004, UI-NAV-RECENT-005, UI-NAV-RECENT-006, UI-NAV-RECENT-007, UI-NAV-URL-008
import { readStored, removeStored, writeStored } from '../ui/storage.js';

export const RECENT_LIMIT = 10;

export function recentKey(userId) {
  return `groundline:recent:${userId}`;
}

const sameRef = (a, b) => a.type === b.type && a.id === b.id;
const isRef = (ref) => ref && typeof ref.type === 'string' && typeof ref.id === 'string';

/** The user's references, newest first; [] when none or storage is unavailable. */
export function readRecent(userId) {
  if (!userId) return [];
  try {
    const list = JSON.parse(readStored(recentKey(userId)) ?? '[]');
    return Array.isArray(list) ? list.filter(isRef).map(({ type, id }) => ({ type, id })) : [];
  } catch {
    return [];
  }
}

function writeRecent(userId, list) {
  writeStored(recentKey(userId), JSON.stringify(list.slice(0, RECENT_LIMIT)));
}

/** Puts `{ type, id }` of `ref` first, keeping at most RECENT_LIMIT references. */
export function addRecent(userId, ref) {
  if (!userId || !isRef(ref)) return;
  const entry = { type: ref.type, id: ref.id };
  writeRecent(userId, [entry, ...readRecent(userId).filter((item) => !sameRef(item, entry))]);
}

/** Removes the given references. */
export function dropRecent(userId, refs) {
  if (!userId || !Array.isArray(refs) || refs.length === 0) return;
  const list = readRecent(userId);
  const kept = list.filter((item) => !refs.some((ref) => isRef(ref) && sameRef(ref, item)));
  if (kept.length !== list.length) writeRecent(userId, kept);
}

/** Removes the user's key. */
export function clearRecent(userId) {
  if (userId) removeStored(recentKey(userId));
}
