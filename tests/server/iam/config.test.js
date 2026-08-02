// @vitest-environment node
// IAM configuration (sub-slice 2b; identity-access design: Sessions >
// Configuration, Code modules `server/iam/config.js` and
// `server/components/iam.js`; data-platform design: Module Map
// `server/config.js`, Two apps side by side).
//
// loadIamConfig(env) reads IAM's settings from the environment object it is
// given and returns them frozen, including the cookie name and flags. It
// throws an Error that says how to generate a secret (`npm run iam:init-env`)
// when GL_SESSION_SECRET is missing or any of its comma-separated values is
// shorter than 32 bytes. The server refuses to start in that case.
//
// Module contracts this file relies on (identity-access design, Code modules), each read in one place:
//   - loadIamConfig returns a frozen object with:
//       sessionSecrets      string[], the comma-separated GL_SESSION_SECRET
//                           values in order: the first signs, all verify
//                           (express-session's `secret` array);
//       cookie              { name, httpOnly, sameSite, path, secure } with
//                           sameSite the string 'lax' and no `domain` key;
//       absoluteHours       number, from GL_SESSION_ABSOLUTE_HOURS;
//       idleTimeoutMinutes  number, or null while GL_IDLE_TIMEOUT_MINUTES is unset;
//   - createIamComponent({ env, fs }) returns { key: 'iam', register }; the
//     secret refusal surfaces either when the entry is built or when
//     createServer assembles it, and createServer then rejects.
// Test data only: no record holds PHI.

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';
import { createManualClock } from '../../../server/clock.js';
import { createServer } from '../../../server/server.js';
import { loadIamConfig } from '../../../server/iam/config.js';
import { createIamComponent } from '../../../server/components/iam.js';

import { expectNoEmDash } from '../../helpers/server/assertions.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildCredentialsFile, buildIamDocument, buildIamTestConfig, createSessionStubMdata } from '../../helpers/server/iam-session-server.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from '../../helpers/server/temp-store.js';
import { dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const SECRET_A = 'A'.repeat(32) + '-signing-secret';
const SECRET_B = 'B'.repeat(32) + '-older-secret';
const INIT_HINT = 'npm run iam:init-env';
const V1103_COOKIE = 'connect.sid';
const GROUNDLINE_ORIGINS = ['http://localhost:5174', 'http://127.0.0.1:5174', 'http://localhost:3101', 'http://127.0.0.1:3101'];

function refusalOf(env) {
  try {
    loadIamConfig(env);
  } catch (error) {
    return error;
  }
  throw new Error(`Expected loadIamConfig to refuse ${JSON.stringify(Object.keys(env))}.`);
}

describe('session secret', () => {
  // @spec IAM-CONFIG-001, IAM-CONFIG-002
  it('refuses an environment without GL_SESSION_SECRET and says how to generate one', () => {
    const error = refusalOf({});
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain(INIT_HINT);
    expectNoEmDash(error.message);
  });

  // @spec IAM-CONFIG-001, IAM-CONFIG-002
  it('refuses an empty GL_SESSION_SECRET', () => {
    expect(refusalOf({ GL_SESSION_SECRET: '' }).message).toContain(INIT_HINT);
  });

  // @spec IAM-CONFIG-001
  it('reads only the environment object it is given, never process.env', () => {
    const before = process.env.GL_SESSION_SECRET;
    process.env.GL_SESSION_SECRET = SECRET_A;
    try {
      expect(refusalOf({}).message).toContain(INIT_HINT);
    } finally {
      if (before === undefined) delete process.env.GL_SESSION_SECRET;
      else process.env.GL_SESSION_SECRET = before;
    }
  });

  // @spec IAM-CONFIG-003
  it('refuses a 31-byte secret without echoing it, and accepts 32 bytes', () => {
    const short = 's'.repeat(31);
    const error = refusalOf({ GL_SESSION_SECRET: short });
    expect(error.message).toContain(INIT_HINT);
    expect(error.message).not.toContain(short);
    expect(loadIamConfig({ GL_SESSION_SECRET: 's'.repeat(32) }).sessionSecrets).toEqual(['s'.repeat(32)]);
  });

  // @spec IAM-CONFIG-003
  it('counts UTF-8 bytes, not characters: 16 two-byte characters (32 bytes) pass, 16 characters of 31 bytes fail', () => {
    const twoByte = String.fromCharCode(0xe9); // e with acute accent, 2 bytes in UTF-8
    expect(loadIamConfig({ GL_SESSION_SECRET: twoByte.repeat(16) }).sessionSecrets).toEqual([twoByte.repeat(16)]);
    expect(refusalOf({ GL_SESSION_SECRET: twoByte.repeat(15) + 'x' }).message).toContain(INIT_HINT);
  });

  // @spec IAM-CONFIG-003
  it('refuses a list in which any one value is shorter than 32 bytes', () => {
    expect(refusalOf({ GL_SESSION_SECRET: `${SECRET_A},${'b'.repeat(31)}` }).message).toContain(INIT_HINT);
    expect(refusalOf({ GL_SESSION_SECRET: `${'a'.repeat(31)},${SECRET_B}` }).message).toContain(INIT_HINT);
  });

  // @spec IAM-CONFIG-004, IAM-CONFIG-005
  it("splits 'A,B' into the verify list [A, B] with A, the first value, as the signing secret", () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: `${SECRET_A},${SECRET_B}` });
    expect(config.sessionSecrets).toEqual([SECRET_A, SECRET_B]);
    expect(config.sessionSecrets[0]).toBe(SECRET_A);
  });

  // @spec IAM-CONFIG-002
  it('createServer rejects, naming the init command, when the IAM environment has no secret', async () => {
    const temp = await makeTempStoreDir({ prefix: 'groundline-iam-config-' });
    try {
      await writeStoreFile(temp.dataPath, buildIamDocument());
      await writeSiblingFile(temp.dataPath, 'credentials.json', await buildCredentialsFile());
      const notify = createStubNotify();
      const start = async () =>
        createServer({
          config: buildIamTestConfig({ dataPath: temp.dataPath, dir: temp.dir }),
          components: [dataComponent, createIamComponent({ env: { NODE_ENV: 'test', GL_HOST: '127.0.0.1' } }), createSessionStubMdata(), notify.component],
          clock: createManualClock(START_ISO),
          timings: TEST_TIMINGS,
        });
      await expect(start()).rejects.toThrow(INIT_HINT);
    } finally {
      await temp.cleanup();
    }
  });
});

describe('session cookie', () => {
  // @spec IAM-CONFIG-007, IAM-CONFIG-009, IAM-CONFIG-010, DATA-BUILD-004
  it('names the cookie groundline.sid, httpOnly, sameSite lax, path /, no domain and not secure when no HTTPS setting is present', () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A });
    expect(config.cookie.name).toBe('groundline.sid');
    expect(config.cookie.name).not.toBe(V1103_COOKIE);
    expect(config.cookie.httpOnly).toBe(true);
    expect(config.cookie.sameSite).toBe('lax');
    expect(config.cookie.path).toBe('/');
    expect(config.cookie.secure).toBe(false);
    expect(Object.hasOwn(config.cookie, 'domain') ? config.cookie.domain : undefined).toBeUndefined();
  });

  // @spec IAM-CONFIG-007
  it('keeps groundline.sid under NODE_ENV=test and NODE_ENV=development', () => {
    for (const NODE_ENV of ['test', 'development']) {
      const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A, NODE_ENV });
      expect(config.cookie.name).toBe('groundline.sid');
      expect(config.cookie.secure).toBe(false);
    }
  });

  // @spec IAM-CONFIG-008, IAM-CONFIG-010, DATA-BUILD-004
  it('uses __Host-groundline.sid with secure true under NODE_ENV=production', () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A, NODE_ENV: 'production' });
    expect(config.cookie.name).toBe('__Host-groundline.sid');
    expect(config.cookie.secure).toBe(true);
    expect(config.cookie.path).toBe('/');
    expect(config.cookie.httpOnly).toBe(true);
    expect(config.cookie.sameSite).toBe('lax');
    expect(Object.hasOwn(config.cookie, 'domain') ? config.cookie.domain : undefined).toBeUndefined();
  });

  // @spec IAM-CONFIG-008, IAM-CONFIG-010
  it('uses __Host-groundline.sid with secure true when GL_HTTPS=1', () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A, GL_HTTPS: '1' });
    expect(config.cookie.name).toBe('__Host-groundline.sid');
    expect(config.cookie.secure).toBe(true);
  });

  // @spec IAM-CONFIG-007, IAM-CONFIG-010
  it('treats GL_HTTPS=0 as no HTTPS setting', () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A, GL_HTTPS: '0' });
    expect(config.cookie.name).toBe('groundline.sid');
    expect(config.cookie.secure).toBe(false);
  });
});

describe('session lifetime and idle timeout', () => {
  // @spec IAM-CONFIG-012
  it('defaults the absolute lifetime to 8 hours', () => {
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A }).absoluteHours).toBe(8);
  });

  // @spec IAM-CONFIG-012
  it('reads GL_SESSION_ABSOLUTE_HOURS as a number', () => {
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, GL_SESSION_ABSOLUTE_HOURS: '12' }).absoluteHours).toBe(12);
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, GL_SESSION_ABSOLUTE_HOURS: '2' }).absoluteHours).toBe(2);
  });

  // @spec IAM-CONFIG-015
  it('sets idleTimeoutMinutes to null while GL_IDLE_TIMEOUT_MINUTES is unset', () => {
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A }).idleTimeoutMinutes).toBeNull();
  });

  // @spec IAM-CONFIG-015
  it('reads GL_IDLE_TIMEOUT_MINUTES as a number when it is set', () => {
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, GL_IDLE_TIMEOUT_MINUTES: '20' }).idleTimeoutMinutes).toBe(20);
  });

  // @spec IAM-CONFIG-001, IAM-CONFIG-012
  it('returns a frozen configuration', () => {
    const config = loadIamConfig({ GL_SESSION_SECRET: SECRET_A });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.cookie)).toBe(true);
    expect(Object.isFrozen(config.sessionSecrets)).toBe(true);
  });
});

describe('test password cost', () => {
  // @spec IAM-CONFIG-018
  it('uses bcrypt cost 12 when GL_TEST_PASSWORD_COST is unset', () => {
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, NODE_ENV: 'test' }).passwordCost).toBe(12);
    expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A }).passwordCost).toBe(12);
  });

  // @spec IAM-CONFIG-018
  it('reads a whole number from 4 to 12 under NODE_ENV=test', () => {
    for (const cost of [4, 10, 12]) {
      expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, NODE_ENV: 'test', GL_TEST_PASSWORD_COST: String(cost) }).passwordCost).toBe(cost);
    }
  });

  // @spec IAM-CONFIG-018
  it('refuses any other value under NODE_ENV=test, naming the variable', () => {
    for (const value of ['3', '13', '4.5', 'four', '-4']) {
      const error = refusalOf({ GL_SESSION_SECRET: SECRET_A, NODE_ENV: 'test', GL_TEST_PASSWORD_COST: value });
      expect(error.message).toContain('GL_TEST_PASSWORD_COST');
      expectNoEmDash(error.message);
    }
  });

  // @spec IAM-CONFIG-018
  it('reads an empty or blank value under NODE_ENV=test as unset: cost 12', () => {
    for (const value of ['', '   ']) {
      expect(loadIamConfig({ GL_SESSION_SECRET: SECRET_A, NODE_ENV: 'test', GL_TEST_PASSWORD_COST: value }).passwordCost).toBe(12);
    }
  });

  // @spec IAM-CONFIG-018
  it('createServer rejects, naming the variable, when GL_TEST_PASSWORD_COST is out of range under NODE_ENV=test', async () => {
    const temp = await makeTempStoreDir({ prefix: 'groundline-iam-cost-' });
    try {
      await writeStoreFile(temp.dataPath, buildIamDocument());
      await writeSiblingFile(temp.dataPath, 'credentials.json', await buildCredentialsFile());
      const notify = createStubNotify();
      const start = async () =>
        createServer({
          config: buildIamTestConfig({ dataPath: temp.dataPath, dir: temp.dir }),
          components: [
            dataComponent,
            createIamComponent({ env: { NODE_ENV: 'test', GL_HOST: '127.0.0.1', GL_SESSION_SECRET: SECRET_A, GL_TEST_PASSWORD_COST: '3' } }),
            createSessionStubMdata(),
            notify.component,
          ],
          clock: createManualClock(START_ISO),
          timings: TEST_TIMINGS,
        });
      await expect(start()).rejects.toThrow('GL_TEST_PASSWORD_COST');
    } finally {
      await temp.cleanup();
    }
  });

  // @spec IAM-CONFIG-018
  it('ignores the variable in every other environment, keeping cost 12', () => {
    for (const nodeEnv of [undefined, 'development', 'production']) {
      for (const value of ['4', 'four']) {
        const env = { GL_SESSION_SECRET: SECRET_A, GL_TEST_PASSWORD_COST: value, ...(nodeEnv ? { NODE_ENV: nodeEnv } : {}) };
        expect(loadIamConfig(env).passwordCost).toBe(12);
      }
    }
  });
});

describe('allowed origins default', () => {
  // @spec IAM-CONFIG-016
  it('allows only the four Groundline origins while GL_ALLOWED_ORIGINS is unset', () => {
    const { allowedOrigins } = loadConfig({});
    expect(allowedOrigins).toHaveLength(4);
    expect([...allowedOrigins].sort()).toEqual([...GROUNDLINE_ORIGINS].sort());
  });

  // @spec IAM-CONFIG-016, DATA-BUILD-004
  it('excludes the V1.103 Vite (5173) and API (3001) origins on both host names', () => {
    const { allowedOrigins } = loadConfig({});
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://127.0.0.1:3001']) {
      expect(allowedOrigins).not.toContain(origin);
    }
    expect(allowedOrigins.some((origin) => /:(5173|3001)$/.test(origin))).toBe(false);
  });
});
