// Opening a notification from the bell while a registered form is dirty
// (sub-slice 4a, area A7): the unsaved-changes guard runs before anything is
// sent, Stay sends nothing and leaves the item unread, and markRead is sent
// only once the guard passes (Leave without saving, or Save and leave after
// every save is confirmed).
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below resolve from there.
//
// Expected behavior comes from the shell-and-navigation design (Notification
// Bell and Center: Opening a notification; Unsaved-Changes Guard) and the
// plan notes of 4a A7 ("Notification open runs the guard first and calls
// markRead only after it passes; Stay sends nothing"). The no-dirty-form path
// of UI-NAV-OPEN-001 and 002 is tested in notification-open.test.jsx (slice
// 3). The App is the black box with the fake evaluation page of
// tests/unit/helpers/registered-form.jsx (vi.mock below) as the page holding
// the dirty form; the bell is the surface, because the notification center is
// a page of its own and no registered form stays mounted beside it.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '@/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  controlledSave,
  dialogButton,
  FIND,
  findUnsavedChangesDialog,
  formField,
  NEW_EVALUATION_HASH,
  openFormWorkspace,
  queryUnsavedChangesDialog,
  quiet,
  resetRegisteredForms,
  setFormSave,
} from '../helpers/registered-form.jsx';
import { AUTH_ME_QAS, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetAppGlobals } from '../../helpers/server/signin-app-harness.js';

const pageMock0 = vi.hoisted(() => async () => {
  const { FakeEvaluationPage } = await import('../helpers/registered-form.jsx');
  return { EvaluationPage: FakeEvaluationPage };
});
vi.mock('@/evaluation/EvaluationPage.jsx', pageMock0);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('@/evaluation/EvaluationPage.jsx', pageMock0);
});

const TYPED = 'Agent skipped the identity check.';
const FORM_LABEL = 'New evaluation';
const FORM_ID = 'evaluation:new';

function notification(n, extra = {}) {
  const evaluationId = `EV-${1040 + n}`;
  const createdAtIso = new Date(Date.parse('2026-10-08T15:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: `NOTIF-01JA4M3Z8K${String(n).padStart(16, '0')}`,
    version: 2,
    createdAtIso,
    updatedAtIso: createdAtIso,
    recipientUserId: AUTH_ME_QAS.data.user.id,
    type: 'rework_requested',
    category: 'workflow',
    priority: 'action',
    params: { evaluationId },
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'rework_reason' },
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}`,
    workKey: null,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
    linkAvailable: true,
    ...extra,
  };
}

function markReadPath(item) {
  return `/api/notifications/${item.id}/actions/markRead`;
}

function markReadOk(item) {
  return reply(200, {
    data: { ...item, version: item.version + 1, readAtIso: '2026-10-08T16:00:00.000Z' },
    effects: { created: [], changed: [{ collection: 'notifications', id: item.id, version: item.version + 1 }] },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
  });
}

function hrefOf(item) {
  return routeFor({ type: item.link.entityType, id: item.link.entityId, focus: item.link.focus ?? undefined });
}

/** The innermost `li` row whose text names `entityId`. */
function rowFor(container, entityId) {
  const rows = [...container.querySelectorAll('li')].filter((li) => (li.textContent ?? '').includes(entityId));
  const row = rows.find((li) => !rows.some((other) => other !== li && li.contains(other)));
  if (!row) throw new Error(`No notification row names ${entityId}`);
  return row;
}

let workspace;

/** The QAS on a dirty new evaluation with one unread notification in the bell. */
async function dirtyWithNotification() {
  const item = notification(1);
  workspace = await openFormWorkspace({ hash: NEW_EVALUATION_HASH, items: [item] });
  workspace.fake.on('POST', markReadPath(item), markReadOk(item));
  await screen.findByRole('button', { name: 'Notifications, 1 unread' }, FIND);
  await workspace.user.type(formField(FORM_LABEL), TYPED);
  return { item, ...workspace };
}

async function openBell(user) {
  await user.click(screen.getByRole('button', { name: /^Notifications/ }));
  return screen.findByRole('dialog', {}, FIND);
}

async function clickRowLink(user, item) {
  const popover = await openBell(user);
  await user.click(rowFor(popover, item.link.entityId).querySelector('a[href]'));
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  workspace?.live.restore();
  workspace = undefined;
  resetAppGlobals();
  resetRegisteredForms();
  resetBrowserState();
});

describe('opening a notification while a registered form is dirty', () => {
  // @spec UI-NAV-OPEN-001
  it('runs the unsaved-changes guard before sending anything, by click', async () => {
    const { fake, item, user } = await dirtyWithNotification();

    await clickRowLink(user, item);

    const dialog = await findUnsavedChangesDialog();
    expect(dialog.textContent).toContain(FORM_LABEL);
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    expect(window.location.hash).toBe(NEW_EVALUATION_HASH);
  });

  // @spec UI-NAV-OPEN-001
  it('runs the unsaved-changes guard before sending anything, by Enter on the row link', async () => {
    const { fake, item, user } = await dirtyWithNotification();

    const popover = await openBell(user);
    rowFor(popover, item.link.entityId).querySelector('a[href]').focus();
    await user.keyboard('{Enter}');

    await findUnsavedChangesDialog();
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    expect(window.location.hash).toBe(NEW_EVALUATION_HASH);
  });

  // @spec UI-NAV-OPEN-005
  it('sends no request and leaves the notification unread when the user selects Stay', async () => {
    const { fake, item, user } = await dirtyWithNotification();
    await clickRowLink(user, item);
    const requestsBefore = fake.requests.length;

    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Stay'));

    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull());
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    // No action of any kind went out (reads such as a summary refresh are not the user's).
    expect(fake.requests.slice(requestsBefore).filter((r) => r.path.includes('/actions/'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Notifications, 1 unread' })).toBeInTheDocument();
    expect(window.location.hash).toBe(NEW_EVALUATION_HASH);
    expect(formField(FORM_LABEL)).toHaveValue(TYPED);
  });

  // @spec UI-NAV-OPEN-002
  it('sends markRead and opens the link after Leave without saving', async () => {
    const { fake, item, user } = await dirtyWithNotification();
    await clickRowLink(user, item);

    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)), FIND);
    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', markReadPath(item))[0].body).toEqual({ baseVersion: item.version });
  });

  // @spec UI-NAV-OPEN-002, UI-NAV-DIRTY-023
  it('sends markRead only after Save and leave has every save confirmed', async () => {
    const save = controlledSave();
    setFormSave(FORM_ID, save.handler);
    const { fake, item, user } = await dirtyWithNotification();
    await clickRowLink(user, item);

    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Save and leave'));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    expect(window.location.hash).toBe(NEW_EVALUATION_HASH);

    await act(async () => save.resolve(0));

    await waitFor(() => expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(1), FIND);
    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)), FIND);
  });

  // @spec UI-NAV-OPEN-002, UI-NAV-DIRTY-022
  it('sends no markRead and stays when a save under Save and leave fails', async () => {
    const save = controlledSave();
    setFormSave(FORM_ID, save.handler);
    const { fake, item, user } = await dirtyWithNotification();
    await clickRowLink(user, item);

    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Save and leave'));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    await act(async () => save.reject(0));
    await quiet();

    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
    expect(window.location.hash).toBe(NEW_EVALUATION_HASH);
    expect(formField(FORM_LABEL)).toHaveValue(TYPED);
  });

  // @spec UI-NAV-OPEN-002
  it('sends no markRead for an item already read, and still opens it after Leave without saving', async () => {
    const item = notification(2, { readAtIso: '2026-10-08T15:30:00.000Z' });
    workspace = await openFormWorkspace({ hash: NEW_EVALUATION_HASH, items: [item] });
    const { fake, user } = workspace;
    await user.type(formField(FORM_LABEL), TYPED);

    await clickRowLink(user, item);
    await user.click(dialogButton(await findUnsavedChangesDialog(), 'Leave without saving'));

    await waitFor(() => expect(window.location.hash).toBe(hrefOf(item)), FIND);
    await quiet();
    expect(fake.requestsTo('POST', markReadPath(item))).toHaveLength(0);
  });
});
