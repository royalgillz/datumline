// Browser storage access for the Groundline client. Every read and write is
// wrapped in try/catch, so unavailable storage (private mode, blocked site
// data, a throwing accessor) never stops a page from rendering, and only
// keys prefixed "groundline:" are read, written or removed, so no other
// application's data (such as the V1.103 cache) is ever touched.
// @spec UI-NAV-STORE-001, UI-NAV-STORE-002

export const STORAGE_PREFIX = 'groundline:';

function isGroundlineKey(key) {
  return typeof key === 'string' && key.startsWith(STORAGE_PREFIX) && key.length > STORAGE_PREFIX.length;
}

// The localStorage object, or null when reaching it throws or it is absent.
function localStore() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage ?? null;
  } catch {
    return null;
  }
}

// The stored string, or null when nothing is stored, the key lacks the
// prefix, or storage is unavailable.
export function readStored(key) {
  if (!isGroundlineKey(key)) return null;
  try {
    const store = localStore();
    if (!store) return null;
    const value = store.getItem(key);
    return value == null ? null : value;
  } catch {
    return null;
  }
}

// True when the value was stored; false when the key lacks the prefix or
// storage is unavailable. Never throws.
export function writeStored(key, value) {
  if (!isGroundlineKey(key)) return false;
  try {
    const store = localStore();
    if (!store) return false;
    store.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

// True when the key was removed; false when the key lacks the prefix or
// storage is unavailable. Never throws.
export function removeStored(key) {
  if (!isGroundlineKey(key)) return false;
  try {
    const store = localStore();
    if (!store) return false;
    store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
