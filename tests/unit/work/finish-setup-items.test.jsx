// App-level tests for the Administrator's "Finish setup" items in My Work,
// src/work/MyWork.jsx with the user page src/admin/UserPage.jsx behind each
// row (sub-slice 10b, area B9; decisions G222, G223 and G237 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the identity-access design (Program scope:
// "the Administrator's My Work lists the user, while active, under Finish
// setup"), the work-queues design (Sources per role: `finish_setup` items for
// the Administrator open the user; every item that is not `waiting` offers an
// action the server allows the caller now) and G237 (Finish setup stands for
// `users.issueSetupLink` when the user has no credential and `users.update`
// when a program-scoped user has no programs). The server half (the item is
// listed only while that action is allowed) is
// tests/api/work-items/admin-items-offer.test.js; this file proves the client
// half: the row lists the user under "Finish setup" and opens the user page,
// where the action the item stands for is offered.
//
// DOM contract: My Work's rows (tests/helpers/ui/work-item-fixtures.js
// workRows, rowFor) are list items holding one link; the verb label is
// WORK_VERB_LABELS.finish_setup ("Finish setup"); the row's link opens
// `#/users/{id}` (routeFor). The user page (G222 owner design) shows
// "Create setup link" for a user with no password and "Edit" for every user,
// as buttons or items of its More actions menu.
//
// The App is the black box (work-item-fixtures.js openMyWork: fake timers at
// START_ISO, the Administrator signed in, the myWork route answering the
// items below); the user page reads GET /api/users/:id from the same fake.
//
// Final location: tests/unit/work/finish-setup-items.test.jsx (Vitest project
// "ui"). Test data only: every name, email and ID is fictional.

import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { WORK_VERB_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { closeMyWork, mainRegion, openMyWork, rowFor, textOf, workItem, workRows } from '../../helpers/ui/work-item-fixtures.js';

const ISO = '2026-10-01T14:00:00.000Z';
const ADMIN_ID = userId(8);

function userRecord(n, fields) {
  return {
    id: userId(n),
    version: 2,
    createdAtIso: ISO,
    createdByUserId: ADMIN_ID,
    updatedAtIso: ISO,
    updatedByUserId: ADMIN_ID,
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    signInStatus: 'Password set',
    lastSignInAtIso: null,
    activeSessionCount: 0,
    linkedIdentities: [],
    ...fields,
  };
}

// A user with no credential, and a program-scoped user with no programs.
const NO_PASSWORD = userRecord(61, {
  name: 'Jordan New',
  email: 'jordan.new@test.local',
  role: 'qas',
  programCodes: ['HAVEN'],
  credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
  signInStatus: 'Not set up',
});
const NO_PROGRAMS = userRecord(62, { name: 'Pat Unscoped', email: 'pat.unscoped@test.local', role: 'qa_lead', programCodes: [] });
const SETUP_USERS = [NO_PASSWORD, NO_PROGRAMS];

const directory = SETUP_USERS.map((u) => ({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: [...u.programCodes] }));
const items = () => SETUP_USERS.map((u) => workItem('finish_setup', { id: u.id, context: {} }));

function keyboardUser() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

/** Run `check` until it passes, moving the fake clock between tries. */
async function eventually(check, tries = 60) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    try {
      return check();
    } catch (error) {
      last = error;
      await advance(100);
    }
  }
  throw last;
}

function rowOrThrow(id) {
  const row = rowFor(id);
  if (!row) throw new Error(`No My Work row for ${id}`);
  return row;
}

async function openAdminWork() {
  const view = await openMyWork({ role: 'administrator', items: items(), directory });
  for (const u of SETUP_USERS) view.fake.on('GET', `/api/users/${u.id}`, reply(200, { data: structuredClone(u), meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
  return view;
}

/** The enabled command `name` on the routed page: a button, or an item of its More actions menu. */
async function commandOffered(user, name) {
  const main = mainRegion();
  const button = within(main)
    .queryAllByRole('button', { name })
    .find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  if (button) return button;
  const trigger = [...main.querySelectorAll('button[aria-haspopup="menu"]')].at(-1);
  if (!trigger) return null;
  await user.click(trigger);
  const menu = await eventually(() => screen.getByRole('menu'));
  return within(menu).queryByRole('menuitem', { name });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeMyWork();
  resetBrowserState();
});

describe('Finish setup in the Administrator My Work', () => {
  // @spec IAM-SCOPE-010
  it('lists each user to finish setting up as a "Finish setup" row whose link opens that user', async () => {
    await openAdminWork();
    await eventually(() => expect(workRows()).toHaveLength(SETUP_USERS.length));
    for (const u of SETUP_USERS) {
      const row = rowFor(u.id);
      expect(row, u.name).not.toBeNull();
      expect(textOf(row)).toContain(WORK_VERB_LABELS.finish_setup);
      const links = [...row.querySelectorAll('a[href]')];
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe(routeFor({ type: 'user', id: u.id, focus: null }));
      expect(links[0].getAttribute('href')).toBe(`#/users/${u.id}`);
    }
  });

  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('opens the user page of a user with no password, where "Create setup link" is offered', async () => {
    await openAdminWork();
    const user = keyboardUser();
    const row = await eventually(() => rowOrThrow(NO_PASSWORD.id));
    await user.click(row.querySelector('a[href]'));
    await eventually(() => expect(window.location.hash).toBe(`#/users/${NO_PASSWORD.id}`));
    await eventually(() => expect(textOf(within(mainRegion()).getByRole('heading', { level: 1 }))).toContain('Jordan New'));
    const offered = await commandOffered(user, /^Create setup link$/i);
    expect(offered).not.toBeNull();
  });

  // @spec UI-WORK-SOURCE-021, IAM-SCOPE-010
  it('opens the user page of a program-scoped user with no programs, where Edit (to assign programs) is offered', async () => {
    await openAdminWork();
    const user = keyboardUser();
    const row = await eventually(() => rowOrThrow(NO_PROGRAMS.id));
    await act(async () => {
      row.querySelector('a[href]').click();
    });
    await eventually(() => expect(window.location.hash).toBe(`#/users/${NO_PROGRAMS.id}`));
    await eventually(() => expect(textOf(within(mainRegion()).getByRole('heading', { level: 1 }))).toContain('Pat Unscoped'));
    const offered = await commandOffered(user, /^Edit$/i);
    expect(offered).not.toBeNull();
  });
});
