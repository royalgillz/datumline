// Program deactivation from Program Management (build slice 10, sub-slice
// 10a, area A12): on #/programs/:code, Deactivate first calls
// `POST /api/programs/queries/deactivationPreview` with `{ programCode }`,
// shows the open work it lists by stage, and sends
// `POST /api/programs/:code/actions/deactivate` with `confirmOpenWork: true`
// only after the Administrator confirms that listed work; with no open work
// the request carries no confirmation; Cancel sends nothing; and a
// `409 OPEN_WORK_CONFIRMATION_REQUIRED` (work opened after the preview) shows
// the open work of `details.openWork` and waits for a fresh confirmation.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-specs.md MDATA-PLIFE-019, and the
//     master-data design, Deactivation with open work (preview, confirmation,
//     check at commit; `openWork` entries `{ stage, count, evaluationIds }`,
//     drafts first, the stage being EVAL's status key);
//   - Write Actions and Errors (`baseVersion` and `Idempotency-Key` on every
//     action; `409 OPEN_WORK_CONFIRMATION_REQUIRED` with `details.openWork`).
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight):
//   - "Deactivate" is a page header action of the program page, as a button
//     or as an item of the header's overflow menu ("More actions");
//   - the preview is a dialog with a "Deactivate" button and "Cancel"; when
//     it lists open work, each stage shows its status label (STATUS_LABELS,
//     long or short form) with its count, and the confirmation may also take
//     a checkbox the Administrator ticks before Deactivate.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { STATUS_LABELS } from '@/ui/labels.js';
import { reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { FIND, PROGRAMS, closeAdminScreen, mainRegion, openAdminScreen, openDialog, openOverflowMenu, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HAVEN = PROGRAMS.haven;
const HASH = '#/programs/HAVEN';
const PREVIEW_PATH = '/api/programs/queries/deactivationPreview';
const DEACTIVATE_PATH = '/api/programs/HAVEN/actions/deactivate';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const OPEN_WORK = Object.freeze([
  Object.freeze({ stage: 'draft', count: 2, evaluationIds: Object.freeze(['EV-2101', 'EV-2102']) }),
  Object.freeze({ stage: 'submitted', count: 1, evaluationIds: Object.freeze(['EV-2103']) }),
]);
const LATE_WORK = Object.freeze([Object.freeze({ stage: 'draft', count: 3, evaluationIds: Object.freeze(['EV-2201', 'EV-2202', 'EV-2203']) })]);

const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
const preview = (openWork) => reply(200, { data: { programCode: 'HAVEN', openWork }, meta });
const deactivated = () => reply(200, { data: { ...structuredClone(HAVEN), status: 'inactive', version: HAVEN.version + 1 }, meta });
const openWorkRefusal = (openWork) =>
  replyError(409, 'OPEN_WORK_CONFIRMATION_REQUIRED', 'This program has open work. Confirm it to deactivate.', { openWork });

async function openProgram(handlers) {
  const page = await openAdminScreen({ hash: HASH, handlers });
  await within(mainRegion()).findAllByText(HAVEN.name, { exact: false }, FIND);
  return page;
}

/** Start Deactivate from the program page header: its button, or its item in the header's overflow menu. */
async function startDeactivate(user) {
  const header = mainRegion().querySelector('[data-slot="page-header"]') ?? mainRegion().querySelector('h1').parentElement;
  const button = within(header).queryAllByRole('button', { name: /^Deactivate/ })[0];
  if (button) {
    await user.click(button);
    return;
  }
  const menu = await openOverflowMenu(user, header);
  await user.click(within(menu).getByRole('menuitem', { name: /^Deactivate/ }));
}

async function previewDialog() {
  let dialog = null;
  await waitFor(() => {
    dialog = openDialog(/Deactivate/);
    expect(dialog).not.toBeNull();
  }, FIND);
  return dialog;
}

/** Confirm the listed work: tick every unticked checkbox of the dialog, then Deactivate. */
async function confirmDeactivate(user, dialog) {
  for (const box of within(dialog).queryAllByRole('checkbox')) {
    if (box.getAttribute('aria-checked') !== 'true' && !box.checked) await user.click(box);
  }
  await user.click(within(dialog).getByRole('button', { name: /^Deactivate/ }));
}

/** The open-work confirmation box of the dialog, by its label. */
function confirmBox(dialog) {
  return within(dialog).getByRole('checkbox', { name: /I understand the open work stays open/ });
}

function deactivateButton(dialog) {
  return within(dialog).getByRole('button', { name: /^Deactivate/ });
}

function statusTexts(status) {
  const entry = STATUS_LABELS[status];
  return [entry.long, entry.short];
}

/** The element of `dialog` that names the stage's status label and its count. */
function stageLine(dialog, stage, count) {
  const texts = statusTexts(stage);
  const candidates = [...dialog.querySelectorAll('li, tr, dd, dt, p, div')].filter((node) => {
    const text = squash(node.textContent);
    return texts.some((t) => text.includes(t)) && new RegExp(`\\b${count}\\b`).test(text);
  });
  // The innermost one: no other candidate inside it.
  return candidates.find((node) => !candidates.some((other) => other !== node && node.contains(other))) ?? null;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('deactivating a program from Program Management', () => {
  // @spec MDATA-PLIFE-019, UI-ADMIN-DEACT-001, UI-ADMIN-DEACT-003
  it('shows the preview first and, with no open work, deactivates without confirmOpenWork', async () => {
    const page = await openProgram({ [`POST ${PREVIEW_PATH}`]: preview([]), [`POST ${DEACTIVATE_PATH}`]: deactivated() });
    await startDeactivate(page.user);

    const dialog = await previewDialog();
    expect(page.writes(PREVIEW_PATH)).toHaveLength(1);
    expect(page.writes(PREVIEW_PATH)[0].body).toEqual({ programCode: 'HAVEN' });
    expect(page.writes(DEACTIVATE_PATH), 'nothing is deactivated before the Administrator confirms').toHaveLength(0);

    await confirmDeactivate(page.user, dialog);
    await waitFor(() => expect(page.writes(DEACTIVATE_PATH)).toHaveLength(1), FIND);
    const [request] = page.writes(DEACTIVATE_PATH);
    expect(request.body.baseVersion).toBe(HAVEN.version);
    expect(request.body.confirmOpenWork).not.toBe(true);
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
    const order = page.fake.paths();
    expect(order.indexOf(`POST ${PREVIEW_PATH}`)).toBeLessThan(order.indexOf(`POST ${DEACTIVATE_PATH}`));
  });

  // @spec MDATA-PLIFE-019, UI-ADMIN-DEACT-002
  it('lists the open work by stage with counts and sends confirmOpenWork: true only after the Administrator confirms it', async () => {
    const page = await openProgram({ [`POST ${PREVIEW_PATH}`]: preview(OPEN_WORK), [`POST ${DEACTIVATE_PATH}`]: deactivated() });
    await startDeactivate(page.user);

    const dialog = await previewDialog();
    await waitFor(() => expect(stageLine(dialog, 'draft', 2), 'drafts and their count').not.toBeNull(), FIND);
    expect(stageLine(dialog, 'submitted', 1), 'submitted evaluations and their count').not.toBeNull();
    expect(page.writes(DEACTIVATE_PATH), 'the listed work is not yet confirmed').toHaveLength(0);

    // Unconfirmed: the box is clear, Deactivate is disabled and a press sends nothing.
    expect(confirmBox(dialog)).not.toBeChecked();
    expect(deactivateButton(dialog)).toBeDisabled();
    await page.user.click(deactivateButton(dialog)).catch(() => {});
    expect(page.writes(DEACTIVATE_PATH), 'no deactivation before the box is ticked').toHaveLength(0);

    await confirmDeactivate(page.user, dialog);
    await waitFor(() => expect(page.writes(DEACTIVATE_PATH)).toHaveLength(1), FIND);
    expect(page.writes(DEACTIVATE_PATH)[0].body).toMatchObject({ baseVersion: HAVEN.version, confirmOpenWork: true });
  });

  // @spec MDATA-PLIFE-019, UI-ADMIN-DEACT-001
  it('sends nothing when the Administrator cancels the listed open work', async () => {
    const page = await openProgram({ [`POST ${PREVIEW_PATH}`]: preview(OPEN_WORK), [`POST ${DEACTIVATE_PATH}`]: deactivated() });
    await startDeactivate(page.user);
    const dialog = await previewDialog();
    await waitFor(() => expect(stageLine(dialog, 'draft', 2)).not.toBeNull(), FIND);

    await page.user.click(within(dialog).getByRole('button', { name: /^Cancel/ }));

    await waitFor(() => expect(openDialog(/Deactivate/)).toBeNull(), FIND);
    expect(page.writes(DEACTIVATE_PATH)).toHaveLength(0);
  });

  // @spec MDATA-PLIFE-019, UI-ADMIN-DEACT-004
  it('shows the open work of a 409 OPEN_WORK_CONFIRMATION_REQUIRED and sends confirmOpenWork: true only after a fresh confirmation', async () => {
    const page = await openProgram({
      [`POST ${PREVIEW_PATH}`]: preview([]),
      [`POST ${DEACTIVATE_PATH}`]: [openWorkRefusal(LATE_WORK), deactivated()],
    });
    await startDeactivate(page.user);
    await confirmDeactivate(page.user, await previewDialog());

    await waitFor(() => expect(page.writes(DEACTIVATE_PATH)).toHaveLength(1), FIND);
    expect(page.writes(DEACTIVATE_PATH)[0].body.confirmOpenWork).not.toBe(true);

    let dialog = null;
    await waitFor(() => {
      dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => stageLine(d, 'draft', 3));
      expect(dialog, 'the open work the server found, with its count').toBeDefined();
    }, FIND);
    expect(page.writes(DEACTIVATE_PATH), 'no automatic resend').toHaveLength(1);
    // The confirmation is asked afresh: the box is clear and Deactivate disabled until it is ticked.
    expect(confirmBox(dialog)).not.toBeChecked();
    expect(deactivateButton(dialog)).toBeDisabled();

    await confirmDeactivate(page.user, dialog);
    await waitFor(() => expect(page.writes(DEACTIVATE_PATH)).toHaveLength(2), FIND);
    expect(page.writes(DEACTIVATE_PATH)[1].body).toMatchObject({ baseVersion: HAVEN.version, confirmOpenWork: true });
    expect(screen.queryByText(/Unknown \(/)).toBeNull();
  });
});
