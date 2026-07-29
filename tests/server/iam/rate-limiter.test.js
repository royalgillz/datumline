// IAM sign-in rate limiter (server/iam/rate-limiter.js): in-memory rolling
// 15-minute counters of failed sign-ins per normalized email (limit 10) and
// per client IP (limit 30), cleared per email by a successful sign-in, with no
// permanent lockout.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in, Local accounts, "Rate limiting".
//
// Module contract (identity-access design, Code modules,
// `server/iam/rate-limiter.js`: "the in-memory rolling-window counters for
// sign-in, own-password change and token use"; the design does not name the
// exports, so these tests fix the sign-in limiter as):
//   - `createSignInLimiter({ clock })`, reading the time only from
//     `clock.nowMs()`, returning:
//   - `check({ ip, email })` -> `{ limited: false }`, or, when the email has
//     10 or the IP 30 failures inside the window ending now,
//     `{ limited: true, retryAfterSec }` with `retryAfterSec` the whole seconds
//     until enough of the oldest failures leave the window for the request to
//     be allowed again;
//   - `recordFailure({ ip, email })`: counts one failure against both keys;
//   - `clear(email)`: forgets the failures of that email only.
// Callers pass the email already trimmed and lower-cased (IAM-LOGIN-001 is the
// route's rule, exercised in tests/api/iam/login-rate-limit.test.js).
//
// Final location: tests/server/iam/rate-limiter.test.js (Vitest project "server").
// Test data only: every email and address below is fictional.
import { describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createPasswordChangeLimiter, createSignInLimiter, createTokenLimiter } from '../../../server/iam/rate-limiter.js';
import { START_ISO } from '../../helpers/server/timings.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const IP = '10.20.30.40';
const OTHER_IP = '10.20.30.41';
const EMAIL = 'admin@test.local';
const OTHER_EMAIL = 'qas@test.local';

function setup() {
  const clock = createManualClock(START_ISO);
  const limiter = createSignInLimiter({ clock });
  return { clock, limiter };
}

describe('server/iam/rate-limiter.js, sign-in limiter', () => {
  // @spec IAM-RATE-001, IAM-RATE-003
  it('limits an email after 10 failures inside 15 minutes, with retryAfterSec until the oldest failure expires', () => {
    const { clock, limiter } = setup();
    // Ten failures, 30 s apart: the first at START, the last at START + 4.5 min.
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });
      limiter.recordFailure({ ip: IP, email: EMAIL });
      if (i < 9) clock.advance(30 * SECOND);
    }
    clock.set('2026-10-05T14:05:00.000Z'); // START + 5 min

    // The oldest failure (START) leaves the window at START + 15 min: 600 s from now.
    expect(limiter.check({ ip: IP, email: EMAIL })).toMatchObject({ limited: true, retryAfterSec: 600 });
  });

  // @spec IAM-RATE-001
  it('allows the request after 9 failures', () => {
    const { limiter } = setup();
    for (let i = 0; i < 9; i += 1) limiter.recordFailure({ ip: IP, email: EMAIL });

    expect(limiter.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });
  });

  // @spec IAM-RATE-001, IAM-RATE-003
  it('counts the email across client IPs', () => {
    const { limiter } = setup();
    for (let i = 0; i < 10; i += 1) limiter.recordFailure({ ip: `10.0.0.${i + 1}`, email: EMAIL });

    expect(limiter.check({ ip: '10.0.0.200', email: EMAIL })).toMatchObject({ limited: true, retryAfterSec: 900 });
    expect(limiter.check({ ip: '10.0.0.200', email: OTHER_EMAIL })).toEqual({ limited: false });
  });

  // @spec IAM-RATE-001, IAM-RATE-008
  it('rolls the window: past the oldest failure the email is allowed again, and a new failure limits it until the next oldest expires', () => {
    const { clock, limiter } = setup();
    for (let i = 0; i < 10; i += 1) {
      limiter.recordFailure({ ip: IP, email: EMAIL });
      if (i < 9) clock.advance(30 * SECOND);
    }

    clock.set('2026-10-05T14:15:01.000Z'); // START + 15 min + 1 s: the START failure has left the window
    expect(limiter.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });

    limiter.recordFailure({ ip: IP, email: EMAIL }); // back to 10 inside the window
    // The oldest now is START + 30 s, leaving at START + 15 min 30 s: 29 s from now.
    expect(limiter.check({ ip: IP, email: EMAIL })).toMatchObject({ limited: true, retryAfterSec: 29 });
  });

  // @spec IAM-RATE-008
  it('never locks an email permanently: once every failure has left the window the email is allowed', () => {
    const { clock, limiter } = setup();
    for (let i = 0; i < 25; i += 1) limiter.recordFailure({ ip: IP, email: EMAIL });
    expect(limiter.check({ ip: IP, email: EMAIL })).toMatchObject({ limited: true, retryAfterSec: 900 });

    clock.advance(15 * MINUTE + SECOND);
    expect(limiter.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });

    clock.advance(24 * 60 * MINUTE);
    expect(limiter.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });
  });

  // @spec IAM-RATE-002, IAM-RATE-004
  it('limits a client IP after 30 failures inside 15 minutes, across different emails', () => {
    const { limiter } = setup();
    for (let i = 0; i < 29; i += 1) limiter.recordFailure({ ip: IP, email: `user${String(i).padStart(2, '0')}@test.local` });
    expect(limiter.check({ ip: IP, email: 'fresh@test.local' })).toEqual({ limited: false });

    limiter.recordFailure({ ip: IP, email: 'user29@test.local' });

    expect(limiter.check({ ip: IP, email: 'fresh@test.local' })).toMatchObject({ limited: true, retryAfterSec: 900 });
    expect(limiter.check({ ip: OTHER_IP, email: 'fresh@test.local' })).toEqual({ limited: false });
  });

  // @spec IAM-RATE-005
  it('clear(email) resets that email counter only, and leaves the IP counter and other emails alone', () => {
    const { limiter } = setup();
    for (let i = 0; i < 10; i += 1) limiter.recordFailure({ ip: IP, email: EMAIL });
    for (let i = 0; i < 10; i += 1) limiter.recordFailure({ ip: OTHER_IP, email: OTHER_EMAIL });
    for (let i = 0; i < 10; i += 1) limiter.recordFailure({ ip: IP, email: `user${i}@test.local` });
    // IP now holds 20 failures; both emails hold 10.

    limiter.clear(EMAIL);

    expect(limiter.check({ ip: OTHER_IP, email: EMAIL })).toEqual({ limited: false });
    expect(limiter.check({ ip: '10.0.0.99', email: OTHER_EMAIL })).toMatchObject({ limited: true, retryAfterSec: 900 });

    // The IP counter kept its 20 failures: 10 more limit the IP.
    for (let i = 10; i < 20; i += 1) limiter.recordFailure({ ip: IP, email: `user${i}@test.local` });
    expect(limiter.check({ ip: IP, email: EMAIL })).toMatchObject({ limited: true, retryAfterSec: 900 });
  });

  // @spec IAM-RATE-007
  it('keeps counters in memory only: a new limiter instance starts with no state', () => {
    const { clock, limiter } = setup();
    for (let i = 0; i < 30; i += 1) limiter.recordFailure({ ip: IP, email: EMAIL });
    expect(limiter.check({ ip: IP, email: EMAIL })).toMatchObject({ limited: true });

    const fresh = createSignInLimiter({ clock });

    expect(fresh.check({ ip: IP, email: EMAIL })).toEqual({ limited: false });
  });
});

describe('password-change and token limiters keep their counters in memory only', () => {
  const USER_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E2F';

  // @spec IAM-RATE-007
  it('limits a user after 5 wrong current passwords, and a new password-change limiter on the same clock starts with no state', () => {
    const clock = createManualClock(START_ISO);
    const limiter = createPasswordChangeLimiter({ clock });
    for (let i = 0; i < 5; i += 1) limiter.recordFailure({ userId: USER_ID });
    expect(limiter.check({ userId: USER_ID })).toMatchObject({ limited: true, retryAfterSec: 900 });

    const fresh = createPasswordChangeLimiter({ clock });

    expect(fresh.check({ userId: USER_ID })).toEqual({ limited: false });
    // The first instance still holds its own counter.
    expect(limiter.check({ userId: USER_ID })).toMatchObject({ limited: true });
  });

  // @spec IAM-RATE-007
  it('limits a client IP after 30 invalid token uses, and a new token limiter on the same clock starts with no state', () => {
    const clock = createManualClock(START_ISO);
    const limiter = createTokenLimiter({ clock });
    for (let i = 0; i < 30; i += 1) limiter.recordFailure({ ip: IP });
    expect(limiter.check({ ip: IP })).toMatchObject({ limited: true, retryAfterSec: 900 });

    const fresh = createTokenLimiter({ clock });

    expect(fresh.check({ ip: IP })).toEqual({ limited: false });
    expect(limiter.check({ ip: IP })).toMatchObject({ limited: true });
  });
});
