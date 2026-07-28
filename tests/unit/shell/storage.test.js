// Browser storage access (UI-NAV Browser storage; UI-DS storage.js): every
// read and write inside try/catch, and only keys prefixed "groundline:".
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_PREFIX, readStored, removeStored, writeStored } from '@/ui/storage.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

let restoreStorage = null;

/** Replace window.localStorage with one whose access, reads and writes all throw. */
function installThrowingLocalStorage({ accessThrows }) {
  const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const fail = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  const stub = {
    getItem: vi.fn(fail),
    setItem: vi.fn(fail),
    removeItem: vi.fn(fail),
    clear: vi.fn(fail),
    key: vi.fn(fail),
    get length() {
      return fail();
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get: accessThrows ? fail : () => stub,
  });
  restoreStorage = () => {
    if (own) Object.defineProperty(window, 'localStorage', own);
    else delete window.localStorage;
  };
  return stub;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  if (restoreStorage) {
    restoreStorage();
    restoreStorage = null;
  }
  vi.restoreAllMocks();
});

describe('prefix', () => {
  // @spec UI-NAV-STORE-002
  it('uses the prefix "groundline:"', () => {
    expect(STORAGE_PREFIX).toBe('groundline:');
  });

  // @spec UI-NAV-STORE-002
  it('reads, writes and removes keys prefixed "groundline:"', () => {
    writeStored('groundline:sidebar', 'collapsed');
    expect(window.localStorage.getItem('groundline:sidebar')).toBe('collapsed');
    expect(readStored('groundline:sidebar')).toBe('collapsed');
    removeStored('groundline:sidebar');
    expect(window.localStorage.getItem('groundline:sidebar')).toBeNull();
    expect(readStored('groundline:sidebar')).toBeNull();
  });

  // @spec UI-NAV-STORE-002
  it('refuses to write a key without the prefix', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    for (const key of ['theme', 'carenetwork-qa-v4-app-data', 'groundline', 'Groundline:theme', 'x:groundline:theme']) {
      try {
        writeStored(key, 'dark');
      } catch {
        // refusing by throwing is acceptable; writing is not
      }
      expect(window.localStorage.getItem(key), key).toBeNull();
    }
    for (const call of setItem.mock.calls) {
      expect(String(call[0]).startsWith('groundline:')).toBe(true);
    }
  });

  // @spec UI-NAV-STORE-002
  it('refuses to read a key without the prefix, such as the V1.103 app cache', () => {
    window.localStorage.setItem('carenetwork-qa-v4-app-data', '{"users":[]}');
    window.localStorage.setItem('theme', 'dark');
    for (const key of ['carenetwork-qa-v4-app-data', 'theme']) {
      let value = null;
      try {
        value = readStored(key);
      } catch {
        value = null;
      }
      expect(value, key).toBeNull();
    }
  });

  // @spec UI-NAV-STORE-002
  it('refuses to remove a key without the prefix', () => {
    window.localStorage.setItem('carenetwork-qa-v4-app-data', '{"users":[]}');
    try {
      removeStored('carenetwork-qa-v4-app-data');
    } catch {
      // refusing by throwing is acceptable; removing is not
    }
    expect(window.localStorage.getItem('carenetwork-qa-v4-app-data')).toBe('{"users":[]}');
  });
});

describe('unavailable storage', () => {
  // @spec UI-NAV-STORE-001
  it('returns null and never throws when every storage call throws', () => {
    const stub = installThrowingLocalStorage({ accessThrows: false });
    expect(() => readStored('groundline:sidebar')).not.toThrow();
    expect(readStored('groundline:sidebar')).toBeNull();
    expect(() => writeStored('groundline:sidebar', 'collapsed')).not.toThrow();
    expect(() => removeStored('groundline:sidebar')).not.toThrow();
    expect(stub.getItem.mock.calls.length + stub.setItem.mock.calls.length).toBeGreaterThan(0);
  });

  // @spec UI-NAV-STORE-001
  it('returns null and never throws when reaching localStorage itself throws', () => {
    installThrowingLocalStorage({ accessThrows: true });
    expect(() => window.localStorage).toThrow();
    expect(() => readStored('groundline:theme')).not.toThrow();
    expect(readStored('groundline:theme')).toBeNull();
    expect(() => writeStored('groundline:theme', 'dark')).not.toThrow();
    expect(() => removeStored('groundline:theme')).not.toThrow();
  });

  // @spec UI-NAV-STORE-001
  it('reports a failed write without throwing', () => {
    installThrowingLocalStorage({ accessThrows: false });
    let result;
    expect(() => {
      result = writeStored('groundline:shortcuts', 'off');
    }).not.toThrow();
    expect(result === undefined || result === false).toBe(true);
  });
});

describe('source rule', () => {
  function listFiles(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) out.push(...listFiles(full));
      else if (/\.(js|jsx)$/.test(name)) out.push(full);
    }
    return out;
  }

  // @spec UI-NAV-STORE-001, UI-NAV-STORE-002
  it('touches browser storage only through src/ui/storage.js (and the theme module)', () => {
    const allowed = new Set([
      path.join(repoRoot, 'src/ui/storage.js'),
      path.join(repoRoot, 'src/ui/theme.js'),
    ]);
    const files = ['src/app', 'src/shell', 'src/ui'].flatMap((dir) => listFiles(path.join(repoRoot, dir)));
    expect(files).toContain(path.join(repoRoot, 'src/ui/storage.js'));
    for (const file of files) {
      if (allowed.has(file)) continue;
      const source = readFileSync(file, 'utf8');
      expect(source, path.relative(repoRoot, file)).not.toMatch(/\b(localStorage|sessionStorage|indexedDB)\b/);
    }
  });
});
