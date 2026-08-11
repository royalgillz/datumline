// App-level tests for the access-change confirmation on the user page,
// src/admin/UserPage.jsx (sub-slice 10b, area B9; decisions G222 and G223 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the identity-access design (Access changes: a
// role change, a program removal or a deactivation can leave the user
// responsible for work they can no longer reach; `update` (when role or
// programs change) and `deactivate` carry `confirmedOpenWorkIds[]`; "The UI
// shows the list from accessChangePreview and sends its IDs"; a missing item
// is `422 ACCESS_CHANGE_NOT_CONFIRMED` with `details.openWork` listing the
// current items) and its Actions table (`POST
// /api/users/queries/accessChangePreview {userId, role, programCodes,
// status}`).
//
// The preview answers `data: { userId, openWork: [{ collection, id,
// programCode, kind }] }`, the shape MDATA's program deactivation preview
// uses (`{ programCode, openWork }`); the open-work item shape is the one
// IAM's error table gives for `details.openWork`.
//
// DOM contract these tests rely on (G222 owner design, written by the 10b
// pre-flight): Edit opens a Sheet with a Role field and a program checklist;
// Save there (or Deactivate from the page) asks the preview first and, while
// the preview lists open work, shows each item's ID in the open dialog with a
// confirming button (Confirm, Save, Change access, Deactivate or Continue);
// nothing is sent to `update` or `deactivate` before that confirmation.
//
// The App is the black box (tests/helpers/ui/admin-fixtures.js
// openAdminScreen, 10a).
//
// Final location: tests/unit/admin/access-change-confirm.test.jsx (Vitest
// project "ui"). Test data only: every name, email and ID is fictional.

import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState } from '../helpers/shell.jsx';

import { OPEN_WORK_KIND_LABELS, ROLE_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import {
  ADMIN_BOOTSTRAP,
  ADMIN_USER_ID,
  checkboxFor,
  chooseOption,
  closeAdminScreen,
  FIND,
  openAdminScreen,
  openDialog,
  runCommand,
  squash,
} from '../../helpers/ui/admin-fixtures.js';

const ISO = '2026-09-01T14:00:00.000Z';

const LEAD = Object.freeze({
  id: userId(31),
  version: 3,
  createdAtIso: ISO,
  createdByUserId: ADMIN_USER_ID,
  updatedAtIso: ISO,
  updatedByUserId: ADMIN_USER_ID,
  name: 'Riley Lead',
  email: 'riley.lead@test.local',
  role: 'qa_lead',
  programCodes: Object.freeze(['HAVEN']),
  status: 'active',
  deactivation: null,
  credentialState: Object.freeze({ hasPassword: true, linkedProviders: Object.freeze([]), pendingLink: null }),
  signInStatus: 'Password set',
  lastSignInAtIso: null,
  activeSessionCount: 1,
  linkedIdentities: Object.freeze([]),
});

const PREVIEW_PATH = '/api/users/queries/accessChangePreview';
const UPDATE_PATH = `/api/users/${LEAD.id}/actions/update`;
const DEACTIVATE_PATH = `/api/users/${LEAD.id}/actions/deactivate`;

const OPEN_WORK = Object.freeze([
  Object.freeze({ collection: 'evaluations', id: 'EV-1201', programCode: 'HAVEN', kind: 'sla_owner' }),
  Object.freeze({ collection: 'evaluations', id: 'EV-1202', programCode: 'HAVEN', kind: 'sla_owner' }),
]);
const LATE_ITEM = Object.freeze({ collection: 'evaluations', id: 'EV-1203', programCode: 'HAVEN', kind: 'sla_owner' });

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });
const previewReply = (openWork) => reply(200, { data: { userId: LEAD.id, openWork: structuredClone(openWork) }, meta: meta() });
const actionReply = (changes) =>
  reply(200, { data: { ...structuredClone(LEAD), ...changes, version: LEAD.version + 1 }, effects: { created: [], changed: [] }, meta: meta({ auditEventIds: [], idempotentReplay: false }) });

function bootstrapWithLead() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  body.data.users.push({ id: LEAD.id, name: LEAD.name, role: LEAD.role, status: LEAD.status, programCodes: [...LEAD.programCodes] });
  return body;
}

function openLead(handlers) {
  return openAdminScreen({
    hash: `#/users/${LEAD.id}`,
    bootstrap: bootstrapWithLead(),
    handlers: {
      'GET /api/users': reply(200, { data: [structuredClone(LEAD)], meta: meta({ nextCursor: null, total: 1 }) }),
      [`GET /api/users/${LEAD.id}`]: reply(200, { data: structuredClone(LEAD), meta: meta() }),
      ...handlers,
    },
  });
}

async function findDialog(pattern) {
  let found = null;
  await waitFor(() => {
    found = openDialog(pattern);
    if (!found) throw new Error(`No open dialog matching ${pattern}`);
  }, FIND);
  return found;
}

const CONFIRM = /^(Confirm|Save|Change access|Deactivate|Continue)/i;

/** Wait until an open dialog lists every ID, check nothing was sent to `path`, then confirm in that dialog. */
async function confirmListed(user, ids, fake, path) {
  const dialog = await findDialog(new RegExp(ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')));
  for (const id of ids) expect(squash(dialog.textContent)).toContain(id);
  expect(fake.requestsTo('POST', path)).toHaveLength(0);
  const buttons = within(dialog).getAllByRole('button', { name: CONFIRM }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  await user.click(buttons.at(-1));
}

async function openEdit(user) {
  await runCommand(user, /^Edit$/i);
  return findDialog(/Riley Lead|Edit/i);
}

// Each test renders the App (data-platform design, Test seams: App renders in jsdom tests).
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  closeAdminScreen();
});

describe('access-change confirmation', () => {
  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-001, UI-ADMIN-ACCESS-002
  it('previews a role change, lists the open work it would strand, and sends those IDs as confirmedOpenWorkIds', async () => {
    const { user, fake } = await openLead({ [`POST ${PREVIEW_PATH}`]: previewReply(OPEN_WORK), [`POST ${UPDATE_PATH}`]: actionReply({ role: 'qas' }) });
    const sheet = await openEdit(user);
    await chooseOption(user, /^Role$/i, ROLE_LABELS.qas, sheet);
    await user.click(within(sheet).getByRole('button', { name: /^Save/i }));

    await waitFor(() => expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', PREVIEW_PATH)[0].body).toEqual({ userId: LEAD.id, role: 'qas', programCodes: ['HAVEN'], status: 'active' });
    // Each item reads its ID, its kind and its program (UI-ADMIN-ACCESS-002).
    const listed = await findDialog(/EV-1201/);
    expect(squash(listed.textContent)).toContain(`EV-1201, ${OPEN_WORK_KIND_LABELS.sla_owner}, HAVEN`);

    await confirmListed(user, ['EV-1201', 'EV-1202'], fake, UPDATE_PATH);
    await waitFor(() => expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(1), FIND);
    const body = fake.requestsTo('POST', UPDATE_PATH)[0].body;
    expect(body).toMatchObject({ baseVersion: 3, role: 'qas' });
    expect([...body.confirmedOpenWorkIds].sort()).toEqual(['EV-1201', 'EV-1202']);
  });

  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-001, UI-ADMIN-ACCESS-002
  it('previews a program change with the proposed programs and sends the listed IDs with the update', async () => {
    const { user, fake } = await openLead({ [`POST ${PREVIEW_PATH}`]: previewReply(OPEN_WORK), [`POST ${UPDATE_PATH}`]: actionReply({ programCodes: ['HARBOR'] }) });
    const sheet = await openEdit(user);
    await user.click(checkboxFor(sheet, 'HAVEN'));
    await user.click(checkboxFor(sheet, 'HARBOR'));
    await user.click(within(sheet).getByRole('button', { name: /^Save/i }));

    await waitFor(() => expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', PREVIEW_PATH)[0].body).toEqual({ userId: LEAD.id, role: 'qa_lead', programCodes: ['HARBOR'], status: 'active' });

    await confirmListed(user, ['EV-1201', 'EV-1202'], fake, UPDATE_PATH);
    await waitFor(() => expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(1), FIND);
    const body = fake.requestsTo('POST', UPDATE_PATH)[0].body;
    expect(body.programCodes).toEqual(['HARBOR']);
    expect([...body.confirmedOpenWorkIds].sort()).toEqual(['EV-1201', 'EV-1202']);
  });

  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-001, UI-ADMIN-ACCESS-002
  it('previews a deactivation with status inactive and sends the listed IDs with deactivate', async () => {
    const { user, fake } = await openLead({ [`POST ${PREVIEW_PATH}`]: previewReply(OPEN_WORK), [`POST ${DEACTIVATE_PATH}`]: actionReply({ status: 'inactive' }) });
    await runCommand(user, /^Deactivate/i);

    await waitFor(() => expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', PREVIEW_PATH)[0].body).toEqual({ userId: LEAD.id, role: 'qa_lead', programCodes: ['HAVEN'], status: 'inactive' });

    await confirmListed(user, ['EV-1201', 'EV-1202'], fake, DEACTIVATE_PATH);
    await waitFor(() => expect(fake.requestsTo('POST', DEACTIVATE_PATH)).toHaveLength(1), FIND);
    const body = fake.requestsTo('POST', DEACTIVATE_PATH)[0].body;
    expect(body.baseVersion).toBe(3);
    expect([...body.confirmedOpenWorkIds].sort()).toEqual(['EV-1201', 'EV-1202']);
  });

  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-003
  it('sends an empty confirmedOpenWorkIds when the preview lists no open work', async () => {
    const { user, fake } = await openLead({ [`POST ${PREVIEW_PATH}`]: previewReply([]), [`POST ${UPDATE_PATH}`]: actionReply({ role: 'qas' }) });
    const sheet = await openEdit(user);
    await chooseOption(user, /^Role$/i, ROLE_LABELS.qas, sheet);
    await user.click(within(sheet).getByRole('button', { name: /^Save/i }));

    await waitFor(() => expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(1), FIND);
    // A confirmation, if the screen still asks for one, lists nothing to strand.
    await waitFor(() => {
      if (fake.requestsTo('POST', UPDATE_PATH).length > 0) return;
      const dialog = openDialog(/open work|no open work|change access/i);
      if (dialog && dialog !== sheet) {
        const button = within(dialog).queryAllByRole('button', { name: CONFIRM }).at(-1);
        if (button) button.click();
      }
      throw new Error('update not sent yet');
    }, FIND);
    expect(fake.requestsTo('POST', UPDATE_PATH)[0].body).toMatchObject({ role: 'qas', confirmedOpenWorkIds: [] });
  });

  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-004
  it('shows the current open work from a 422 ACCESS_CHANGE_NOT_CONFIRMED and sends those IDs on the next confirmation', async () => {
    const { user, fake } = await openLead({
      [`POST ${PREVIEW_PATH}`]: previewReply(OPEN_WORK),
      [`POST ${UPDATE_PATH}`]: [
        replyError(422, 'ACCESS_CHANGE_NOT_CONFIRMED', 'Confirm the open work this change affects.', { openWork: structuredClone([...OPEN_WORK, LATE_ITEM]) }),
        actionReply({ role: 'qas' }),
      ],
    });
    const sheet = await openEdit(user);
    await chooseOption(user, /^Role$/i, ROLE_LABELS.qas, sheet);
    await user.click(within(sheet).getByRole('button', { name: /^Save/i }));
    await confirmListed(user, ['EV-1201', 'EV-1202'], fake, UPDATE_PATH);
    await waitFor(() => expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(1), FIND);

    // The refused update changed nothing; the screen now lists the late item too.
    const dialog = await findDialog(/EV-1203/);
    const buttons = within(dialog).getAllByRole('button', { name: CONFIRM }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    await user.click(buttons.at(-1));
    await waitFor(() => expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(2), FIND);
    expect([...fake.requestsTo('POST', UPDATE_PATH)[1].body.confirmedOpenWorkIds].sort()).toEqual(['EV-1201', 'EV-1202', 'EV-1203']);
  });

  // @spec IAM-ACCESS-008, UI-ADMIN-ACCESS-005, UI-ADMIN-USER-008
  it('asks no preview for an edit that changes neither role, programs nor status', async () => {
    const { user, fake } = await openLead({ [`POST ${UPDATE_PATH}`]: actionReply({ name: 'Riley Lead-Morgan' }) });
    const sheet = await openEdit(user);
    const name = within(sheet).getByLabelText(/^Name/i);
    await user.clear(name);
    await user.type(name, 'Riley Lead-Morgan');
    await user.click(within(sheet).getByRole('button', { name: /^Save/i }));
    await waitFor(() => expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', UPDATE_PATH)[0].body).toMatchObject({ baseVersion: 3, name: 'Riley Lead-Morgan' });
    expect(Object.keys(fake.requestsTo('POST', UPDATE_PATH)[0].body).sort(), 'only the changed field beside baseVersion').toEqual(['baseVersion', 'name']);
    expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(0);
  });
});
