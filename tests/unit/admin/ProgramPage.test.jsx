// The program page of Program Management, src/admin/ProgramPage.jsx
// registered as PAGE_COMPONENTS `program` for #/programs/:code (build slice
// 10, sub-slice 10a, area A12; decisions G222 to G226 and G254): the
// program's settings as a definition list with Edit opening a Sheet that
// sends `update`; the return reason list in order with label and status and
// add, relabel, reorder, deactivate and remove through the return reason
// actions, the secondary and destructive ones in the row overflow menu; and
// the offered flags as separate Red Flag and Critical Failure checklists,
// each saved through `setProgramAssignment` with only the changed flags.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-specs.md MDATA-RTN-023,
//     MDATA-ASSIGN-003, MDATA-ASSIGN-004, and the master-data design (Return
//     reason list; Flag-to-program association; Write Actions and Errors:
//     the program action endpoints and bodies, `baseVersion` and
//     `Idempotency-Key` on every action; `position` a zero-based index into
//     the list after the change, as the A4 server tests read it);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-005, 006, 010 and UI-DS-LABEL-001;
//   - UI-NAV-DIRTY-003 (master-data sheets register; marker kept until
//     slice 11) and decision G254.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight):
//   - the settings definition list holds the program name, with an "Edit"
//     button opening a Sheet whose name field is labelled "Name" and whose
//     submit button reads "Save";
//   - the return reason section is headed "Return reasons" and its add
//     button reads "Add return reason" or "New return reason", opening a
//     Sheet with "Code" and "Label" fields; the row overflow menu (a menu
//     button on each row) holds "Edit" (or "Rename"), "Move up", "Move down",
//     "Deactivate" and "Remove"; a destructive item may ask for confirmation
//     in a dialog first;
//   - each checklist is a group (fieldset or section) named or headed by the
//     kind label of FLAG_KIND_LABELS ("Red Flag", "Critical Failure", singular
//     or plural), with one checkbox per Active flag of that kind named by the
//     flag code, checked when the flag's programCodes holds the program, and
//     its own "Save" button.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FLAG_KIND_LABELS, RECORD_STATUS_LABELS, label } from '@/ui/labels.js';
import { reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  FIND,
  FLAGS,
  PROGRAMS,
  checkboxFor,
  closeAdminScreen,
  confirmIfAsked,
  mainRegion,
  openAdminScreen,
  openDialog,
  rowContaining,
  rowsOf,
  runRowCommand,
  sectionOf,
  squash,
} from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HAVEN = PROGRAMS.haven;
const HASH = '#/programs/HAVEN';
const ACTIONS = '/api/programs/HAVEN/actions';
const ASSIGN_PATH = '/api/flags/actions/setProgramAssignment';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RED_FLAG = new RegExp(FLAG_KIND_LABELS.red_flag, 'i');
const CRITICAL_FAILURE = new RegExp(FLAG_KIND_LABELS.critical_failure, 'i');

async function openProgram(options = {}) {
  const page = await openAdminScreen({ hash: HASH, ...options });
  await within(mainRegion()).findAllByText(HAVEN.name, { exact: false }, FIND);
  return page;
}

/** The "Edit" button of the settings definition list: the nearest one around the list. */
function editButtonOf(list) {
  for (let node = list; node && node !== document.body; node = node.parentElement) {
    const button = within(node).queryAllByRole('button', { name: /^Edit/ })[0];
    if (button) return button;
  }
  throw new Error('No Edit button for the settings');
}

async function returnReasonSection() {
  let section = null;
  await waitFor(() => {
    section = sectionOf(/^Return reasons/i);
    expect(section).not.toBeNull();
    expect(rowsOf(section).length).toBeGreaterThan(0);
  }, FIND);
  return section;
}

/** The checklist of a flag kind: the section named or headed by its label that holds checkboxes. */
async function checklist(pattern) {
  let section = null;
  await waitFor(() => {
    section = sectionOf(pattern, { needs: '[role="checkbox"], input[type="checkbox"]' });
    expect(section).not.toBeNull();
  }, FIND);
  return section;
}

/** The "Save" button of a checklist: the nearest one in the checklist or its enclosing sections. */
function saveButtonOf(section) {
  for (let node = section; node && node !== document.body; node = node.parentElement) {
    const button = within(node).queryAllByRole('button', { name: /^Save/ })[0];
    if (button) return button;
  }
  throw new Error('No Save button for the checklist');
}

function codesIn(section) {
  return within(section)
    .queryAllByRole('checkbox', { hidden: true })
    .map((box) => Object.values(FLAGS).find((flag) => checkboxFor(section, flag.code) === box)?.code)
    .filter(Boolean)
    .sort();
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the program settings', () => {
  // @spec UI-DS-PAGE-006, UI-DS-PAGE-005, UI-ADMIN-PAGE-002
  it('renders the settings as a definition list whose Edit opens a Sheet that sends update with the base version', async () => {
    const page = await openProgram();
    const list = mainRegion().querySelector('dl');
    expect(list, 'the settings definition list').not.toBeNull();
    expect(squash(list.textContent)).toContain(HAVEN.name);
    expect(within(list).queryAllByRole('textbox'), 'no read-only value in a form control').toHaveLength(0);

    await page.user.click(editButtonOf(list));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    const name = within(sheet).getByRole('textbox', { name: /^Name/ });
    expect(name).toHaveValue(HAVEN.name);
    await page.user.clear(name);
    await page.user.type(name, 'Haven Care Line East');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(page.writes(`${ACTIONS}/update`)).toHaveLength(1), FIND);
    const [request] = page.writes(`${ACTIONS}/update`);
    expect(request.body).toMatchObject({ baseVersion: HAVEN.version, name: 'Haven Care Line East' });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
  });

  // @spec UI-NAV-DIRTY-003, UI-ADMIN-SHEET-002
  it('registers the edit Sheet: a changed name holds an in-app move behind "Leave without saving?"', async () => {
    const page = await openProgram();
    await page.user.click(editButtonOf(mainRegion().querySelector('dl')));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Name/ }), ' East');

    await page.navigateTo('#/work');

    await waitFor(() => expect(openDialog(/Leave without saving\?/)).not.toBeNull(), FIND);
    expect(window.location.hash).toBe(HASH);
    expect(page.writes(`${ACTIONS}/update`)).toHaveLength(0);
  });
});

describe('the return reason list', () => {
  // @spec MDATA-RTN-023, UI-DS-LABEL-001, UI-ADMIN-PAGE-004
  it('shows the return reasons in list order, each with its label and its status through RECORD_STATUS_LABELS', async () => {
    await openProgram();
    const section = await returnReasonSection();
    const rows = rowsOf(section).map((row) => squash(row.textContent));
    const order = HAVEN.returnReasons.map((entry) => rows.findIndex((text) => text.includes(entry.label)));
    expect(order.every((index) => index >= 0), 'every entry is listed').toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const entry of HAVEN.returnReasons) {
      expect(squash(rowContaining(section, entry.label).textContent), entry.code).toContain(label(RECORD_STATUS_LABELS, entry.status));
    }
  });

  // @spec MDATA-RTN-023, UI-ADMIN-PAGE-004
  it('adds a return reason through addReturnReason with code, label and the program base version', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await page.user.click(within(section.parentElement ?? section).getAllByRole('button', { name: /^(Add|New) return reason/i })[0]);
    const sheet = await screen.findByRole('dialog', {}, FIND);
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Code/ }), 'tone_concern');
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Label/ }), 'Tone concern');
    await page.user.click(within(sheet).getByRole('button', { name: /^(Save|Add)/ }));

    await waitFor(() => expect(page.writes(`${ACTIONS}/addReturnReason`)).toHaveLength(1), FIND);
    const [request] = page.writes(`${ACTIONS}/addReturnReason`);
    expect(request.body).toMatchObject({ baseVersion: HAVEN.version, code: 'tone_concern', label: 'Tone concern' });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
  });

  // @spec UI-ADMIN-SHEET-001
  it('titles the Sheets "New return reason" and "Edit {label}", with labelled fields and Save, and closes after a confirmed save', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await page.user.click(within(section.parentElement ?? section).getAllByRole('button', { name: /^(Add|New) return reason/i })[0]);
    const created = await screen.findByRole('dialog', { name: 'New return reason' }, FIND);
    expect(within(created).getByRole('textbox', { name: /^Code/ })).toHaveValue('');
    expect(within(created).getByRole('textbox', { name: /^Label/ })).toHaveValue('');
    expect(within(created).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);

    await runRowCommand(page.user, rowContaining(section, 'Evidence missing'), /^Edit/);
    const edited = await screen.findByRole('dialog', { name: 'Edit Evidence missing' }, FIND);
    const field = within(edited).getByRole('textbox', { name: /^Label/ });
    await page.user.clear(field);
    await page.user.type(field, 'Evidence not cited');
    await page.user.click(within(edited).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(page.writes(`${ACTIONS}/updateReturnReason`)).toHaveLength(1), FIND);
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);
  });

  // @spec MDATA-RTN-023, UI-DS-PAGE-005, UI-ADMIN-PAGE-004
  it('relabels an entry through updateReturnReason, keeping its code', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, 'Evidence missing'), /^(Edit|Rename|Relabel)/);
    const sheet = await screen.findByRole('dialog', {}, FIND);
    const field = within(sheet).getByRole('textbox', { name: /^Label/ });
    expect(field).toHaveValue('Evidence missing');
    await page.user.clear(field);
    await page.user.type(field, 'Evidence not cited');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(page.writes(`${ACTIONS}/updateReturnReason`)).toHaveLength(1), FIND);
    const { body } = page.writes(`${ACTIONS}/updateReturnReason`)[0];
    expect(body).toMatchObject({ baseVersion: HAVEN.version, code: 'evidence_missing', label: 'Evidence not cited' });
    expect(body.status).toBeUndefined();
  });

  // @spec MDATA-RTN-023, UI-ADMIN-PAGE-004, UI-DS-PAGE-011
  it.each([
    ['Move up', 'Evidence missing', { code: 'evidence_missing', position: 0 }],
    ['Move down', 'Evidence missing', { code: 'evidence_missing', position: 2 }],
  ])('reorders an entry with "%s" through updateReturnReason with its new zero-based position', async (command, entryLabel, expected) => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, entryLabel), new RegExp(`^${command}`));

    await waitFor(() => expect(page.writes(`${ACTIONS}/updateReturnReason`)).toHaveLength(1), FIND);
    const { body } = page.writes(`${ACTIONS}/updateReturnReason`)[0];
    expect(body).toMatchObject({ baseVersion: HAVEN.version, ...expected });
    expect(body.label).toBeUndefined();
    expect(body.status).toBeUndefined();
  });

  // @spec MDATA-RTN-023, UI-ADMIN-PAGE-004
  it('deactivates an entry through updateReturnReason with status inactive', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, 'Rating too high'), /^Deactivate/);
    await confirmIfAsked(page.user, /^Deactivate/, () => page.writes(`${ACTIONS}/updateReturnReason`).length > 0);

    const { body } = page.writes(`${ACTIONS}/updateReturnReason`)[0];
    expect(body).toMatchObject({ baseVersion: HAVEN.version, code: 'rating_too_high', status: 'inactive' });
  });

  // @spec MDATA-RTN-023, UI-ADMIN-PAGE-004, UI-ADMIN-LIST-004
  it('removes an entry through removeReturnReason with its code', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, 'N/A misapplied'), /^Remove/);
    await confirmIfAsked(page.user, /^Remove/, () => page.writes(`${ACTIONS}/removeReturnReason`).length > 0);

    const [request] = page.writes(`${ACTIONS}/removeReturnReason`);
    expect(request.body).toMatchObject({ baseVersion: HAVEN.version, code: 'na_misapplied' });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
  });

  // @spec UI-DS-PAGE-010, MDATA-RTN-023, UI-ADMIN-LIST-003
  it('places the secondary and destructive row actions in a row overflow menu, not as a button on every row', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    for (const row of rowsOf(section)) {
      expect(within(row).queryAllByRole('button', { name: /^(Remove|Deactivate|Move up|Move down)/, hidden: true }), squash(row.textContent)).toHaveLength(0);
      expect(row.querySelector('button[aria-haspopup="menu"]'), 'the row overflow menu button').not.toBeNull();
    }
    await page.user.click(rowContaining(section, 'Evidence missing').querySelector('button[aria-haspopup="menu"]'));
    const menu = await screen.findByRole('menu', {}, FIND);
    expect(within(menu).getByRole('menuitem', { name: /^Remove/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/ })).toBeInTheDocument();
  });

  // @spec UI-ADMIN-LIST-003
  it('names the row trigger "More actions for {label}" and lists Edit, Move up, Move down, Deactivate, Remove in that order', async () => {
    const page = await openProgram();
    const section = await returnReasonSection();
    const row = rowContaining(section, 'Evidence missing');
    const triggers = within(row).getAllByRole('button', { name: 'More actions for Evidence missing', hidden: true });
    expect(triggers).toHaveLength(1);
    await page.user.click(triggers[0]);
    const menu = await screen.findByRole('menu', {}, FIND);
    expect(within(menu).getAllByRole('menuitem').map((item) => squash(item.textContent))).toEqual(['Edit', 'Move up', 'Move down', 'Deactivate', 'Remove']);
  });
});

describe('the flag checklists', () => {
  // @spec MDATA-ASSIGN-003, UI-ADMIN-PAGE-005
  it("shows the program's flags as separate Red Flag and Critical Failure checklists, checked where the flag offers the program", async () => {
    await openProgram();
    const redFlags = await checklist(RED_FLAG);
    const criticalFailures = await checklist(CRITICAL_FAILURE);
    expect(redFlags).not.toBe(criticalFailures);
    expect(redFlags.contains(criticalFailures) || criticalFailures.contains(redFlags), 'two separate checklists').toBe(false);

    expect(codesIn(redFlags)).toEqual(['RF-01', 'RF-02']);
    expect(codesIn(criticalFailures)).toEqual(['CF-01', 'CF-02']);
    expect(checkboxFor(redFlags, 'RF-01')).toBeChecked();
    expect(checkboxFor(redFlags, 'RF-02')).not.toBeChecked();
    expect(checkboxFor(criticalFailures, 'CF-01')).toBeChecked();
    expect(checkboxFor(criticalFailures, 'CF-02')).not.toBeChecked();
  });

  // @spec MDATA-ASSIGN-004, UI-ADMIN-PAGE-006
  it('saves the Red Flag checklist through setProgramAssignment with only the changed flags, each with its base version', async () => {
    const page = await openProgram();
    const redFlags = await checklist(RED_FLAG);
    await page.user.click(checkboxFor(redFlags, 'RF-01'));
    await page.user.click(checkboxFor(redFlags, 'RF-02'));
    await page.user.click(saveButtonOf(redFlags));

    await waitFor(() => expect(page.writes(ASSIGN_PATH)).toHaveLength(1), FIND);
    const [request] = page.writes(ASSIGN_PATH);
    const byFlag = (a, b) => a.flagId.localeCompare(b.flagId);
    expect({ ...request.body, items: [...request.body.items].sort(byFlag) }).toEqual({
      programCode: 'HAVEN',
      kind: 'red_flag',
      items: [
        { flagId: FLAGS.rf1.id, baseVersion: FLAGS.rf1.version, assigned: false },
        { flagId: FLAGS.rf2.id, baseVersion: FLAGS.rf2.version, assigned: true },
      ].sort(byFlag),
    });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
  });

  // @spec MDATA-ASSIGN-004, UI-ADMIN-PAGE-006
  it('leaves out a flag whose checkbox went back to its saved state, and sends the Critical Failure checklist with kind critical_failure', async () => {
    const page = await openProgram();
    const criticalFailures = await checklist(CRITICAL_FAILURE);
    await page.user.click(checkboxFor(criticalFailures, 'CF-02'));
    await page.user.click(checkboxFor(criticalFailures, 'CF-02'));
    await page.user.click(checkboxFor(criticalFailures, 'CF-01'));
    await page.user.click(saveButtonOf(criticalFailures));

    await waitFor(() => expect(page.writes(ASSIGN_PATH)).toHaveLength(1), FIND);
    expect(page.writes(ASSIGN_PATH)[0].body).toEqual({
      programCode: 'HAVEN',
      kind: 'critical_failure',
      items: [{ flagId: FLAGS.cf1.id, baseVersion: FLAGS.cf1.version, assigned: false }],
    });
    expect(page.writes('/api/flags/' + FLAGS.cf1.id + '/actions/update'), 'never through the flag update action').toHaveLength(0);
  });
});

// Added with the 10a build (builder C): the page frame, the tab=flags landing,
// the Sheet refusals of the administration design (Shared Conventions, Sends
// and results) and the polite reorder announcement.

const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };

describe('the page frame', () => {
  // @spec UI-ADMIN-PAGE-001
  it('shows one h1 with the code, the status and Deactivate in the header, then Settings, Encounter types, Return reasons and Flags', async () => {
    await openProgram();
    const h1s = within(mainRegion()).getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe('HAVEN');
    const header = mainRegion().querySelector('[data-slot="page-header"]');
    expect(squash(header.textContent)).toContain(label(RECORD_STATUS_LABELS, 'active'));
    expect(within(header).getByRole('button', { name: /^Deactivate$/ })).toBeInTheDocument();
    expect(within(header).queryByRole('button', { name: /^Activate$/ })).toBeNull();
    const h2s = within(mainRegion())
      .getAllByRole('heading', { level: 2 })
      .map((h) => squash(h.textContent));
    expect(h2s.filter((text) => ['Settings', 'Encounter types', 'Return reasons', 'Flags'].includes(text))).toEqual(['Settings', 'Encounter types', 'Return reasons', 'Flags']);
  });

  // @spec UI-ADMIN-PAGE-001
  it('offers Activate, not Deactivate, on an Inactive program', async () => {
    await openAdminScreen({ hash: '#/programs/SPARE' });
    await within(mainRegion()).findAllByText(PROGRAMS.spare.name, { exact: false }, FIND);
    const header = mainRegion().querySelector('[data-slot="page-header"]');
    expect(squash(header.textContent)).toContain(label(RECORD_STATUS_LABELS, 'inactive'));
    expect(within(header).getByRole('button', { name: /^Activate$/ })).toBeInTheDocument();
    expect(within(header).queryByRole('button', { name: /^Deactivate$/ })).toBeNull();
  });

  // @spec UI-ADMIN-PAGE-007
  it('moves focus to the Flags heading when the page opens with tab=flags', async () => {
    await openAdminScreen({ hash: `${HASH}?tab=flags` });
    await checklist(RED_FLAG);
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('H2');
      expect(squash(document.activeElement.textContent)).toBe('Flags');
    }, FIND);
  });
});

describe('Sheet and confirmation refusals', () => {
  // @spec UI-ADMIN-SHEET-003
  it('shows a 422 message at its field and keeps the Sheet open with the typed values', async () => {
    const refusal = reply(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields: { name: 'Another program already uses this name.' }, details: { requestId: 'req-422' } },
    });
    const page = await openProgram({ handlers: { [`POST ${ACTIONS}/update`]: refusal } });
    await page.user.click(editButtonOf(mainRegion().querySelector('dl')));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    const name = within(sheet).getByRole('textbox', { name: /^Name/ });
    await page.user.clear(name);
    await page.user.type(name, 'Harbor Outreach');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(within(sheet).getByText('Another program already uses this name.')).toBeInTheDocument(), FIND);
    const message = within(sheet).getByText('Another program already uses this name.');
    expect(name.getAttribute('aria-describedby') ?? '').toContain(message.closest('[id]').id);
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveValue('Harbor Outreach');
    expect(screen.getByRole('dialog')).toBe(sheet);
  });

  // @spec UI-ADMIN-SHEET-004
  it('on 409 STALE_VERSION reloads the program, keeps the typed values, says so, and saves again on the reloaded version', async () => {
    const latest = { ...structuredClone(HAVEN), version: HAVEN.version + 2, description: 'Changed elsewhere.' };
    const page = await openProgram({
      handlers: {
        [`GET /api/programs/HAVEN`]: [reply(200, { data: structuredClone(HAVEN), meta }), reply(200, { data: latest, meta })],
        [`POST ${ACTIONS}/update`]: [
          replyError(409, 'STALE_VERSION', 'This record changed.', { latest, baseVersion: HAVEN.version, version: latest.version }),
          reply(200, { data: { ...latest, name: 'Haven Care Line East', version: latest.version + 1 }, meta }),
        ],
      },
    });
    await page.user.click(editButtonOf(mainRegion().querySelector('dl')));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    const name = within(sheet).getByRole('textbox', { name: /^Name/ });
    await page.user.clear(name);
    await page.user.type(name, 'Haven Care Line East');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(within(sheet).getByText('This record changed while you were editing. Review it and save again.')).toBeInTheDocument(), FIND);
    expect(name).toHaveValue('Haven Care Line East');
    await waitFor(() => expect(squash(mainRegion().querySelector('dl').textContent)).toContain('Changed elsewhere.'), FIND);

    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(page.writes(`${ACTIONS}/update`)).toHaveLength(2), FIND);
    expect(page.writes(`${ACTIONS}/update`)[1].body).toMatchObject({ baseVersion: latest.version, name: 'Haven Care Line East' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
  });

  // @spec UI-ADMIN-SHEET-005, UI-ADMIN-LIST-004
  it('on 409 ENTITY_REFERENCED shows the server message with the reference counts and changes nothing', async () => {
    const refusal = replyError(409, 'ENTITY_REFERENCED', 'Evaluations use this return reason.', {
      entityType: 'returnReason',
      id: 'HAVEN/na_misapplied',
      total: 3,
      byKind: { returnDecisions: 3 },
      programCodes: [],
    });
    const page = await openProgram({ handlers: { [`POST ${ACTIONS}/removeReturnReason`]: refusal } });
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, 'N/A misapplied'), /^Remove/);
    const dialog = await waitFor(() => {
      const found = openDialog(/Remove N\/A misapplied\?/);
      expect(found).not.toBeNull();
      return found;
    }, FIND);
    await page.user.click(within(dialog).getByRole('button', { name: /^Remove$/ }));

    await waitFor(() => expect(squash(dialog.textContent)).toContain('Evaluations use this return reason. (3 return decisions)'), FIND);
    expect(page.writes(`${ACTIONS}/removeReturnReason`)).toHaveLength(1);
    expect(rowContaining(await returnReasonSection(), 'N/A misapplied'), 'the row stays listed').not.toBeNull();
  });
});

describe('the reorder announcement', () => {
  // @spec UI-DS-PAGE-011
  it('announces a move politely as "{label} moved to position {n}"', async () => {
    const moved = { ...structuredClone(HAVEN), version: HAVEN.version + 1, returnReasons: [HAVEN.returnReasons[1], HAVEN.returnReasons[0], HAVEN.returnReasons[2]] };
    const page = await openProgram({ handlers: { [`POST ${ACTIONS}/updateReturnReason`]: reply(200, { data: moved, meta }) } });
    const section = await returnReasonSection();
    await runRowCommand(page.user, rowContaining(section, 'Evidence missing'), /^Move up/);

    const announcement = await screen.findByText('Evidence missing moved to position 1', {}, FIND);
    expect(announcement.closest('[aria-live="polite"]')).not.toBeNull();
    await waitFor(() => {
      const rows = rowsOf(section).map((row) => squash(row.textContent));
      expect(rows.findIndex((t) => t.includes('Evidence missing'))).toBeLessThan(rows.findIndex((t) => t.includes('Rating too high')));
    }, FIND);
  });
});

describe('the encounter type list', () => {
  const encounterSection = async () => {
    let section = null;
    await waitFor(() => {
      section = sectionOf(/^Encounter types/i);
      expect(section).not.toBeNull();
      expect(rowsOf(section).length).toBeGreaterThan(0);
    }, FIND);
    return section;
  };

  // @spec UI-ADMIN-PAGE-003
  it('lists the encounter types in order with their status and adds one through addEncounterType with the program base version', async () => {
    const page = await openProgram();
    const section = await encounterSection();
    const rows = rowsOf(section).map((row) => squash(row.textContent));
    expect(rows[0]).toContain('Inbound call');
    expect(rows[1]).toContain('Outbound call');
    expect(rows[0]).toContain(label(RECORD_STATUS_LABELS, 'active'));

    await page.user.click(within(section.parentElement ?? section).getAllByRole('button', { name: /^Add encounter type$/ })[0]);
    const sheet = await screen.findByRole('dialog', {}, FIND);
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Label/ }), 'Video call');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save$/ }));

    await waitFor(() => expect(page.writes(`${ACTIONS}/addEncounterType`)).toHaveLength(1), FIND);
    const [request] = page.writes(`${ACTIONS}/addEncounterType`);
    expect(request.body).toEqual({ baseVersion: HAVEN.version, label: 'Video call' });
    expect(request.headers['idempotency-key']).toMatch(UUID_V4);
  });

  // @spec UI-ADMIN-LIST-004
  it('states the effect in the confirmation and sends nothing when the Administrator cancels', async () => {
    const page = await openProgram();
    const section = await encounterSection();
    const entry = HAVEN.encounterTypes[1];
    await runRowCommand(page.user, rowContaining(section, entry.label), /^Remove$/);
    let dialog = null;
    await waitFor(() => {
      dialog = openDialog(new RegExp(`Remove ${entry.label}\?`));
      expect(dialog).not.toBeNull();
    }, FIND);
    expect(squash(dialog.textContent)).toContain('The encounter type is removed from this program.');
    await page.user.click(within(dialog).getByRole('button', { name: /^Cancel$/ }));
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);
    expect(page.writes(`${ACTIONS}/removeEncounterType`)).toHaveLength(0);
  });

  // @spec UI-ADMIN-PAGE-003, UI-ADMIN-LIST-004
  it.each([
    ['Deactivate', 'updateEncounterType', { status: 'inactive' }],
    ['Remove', 'removeEncounterType', {}],
  ])('%s asks first and then sends %s with the encounter type ID', async (command, action, extra) => {
    const page = await openProgram();
    const section = await encounterSection();
    const entry = HAVEN.encounterTypes[1];
    await runRowCommand(page.user, rowContaining(section, entry.label), new RegExp(`^${command}$`));
    await waitFor(() => expect(openDialog(new RegExp(`${command} ${entry.label}\?`))).not.toBeNull(), FIND);
    expect(page.writes(`${ACTIONS}/${action}`), 'nothing before the confirmation').toHaveLength(0);
    await confirmIfAsked(page.user, new RegExp(`^${command}$`), () => page.writes(`${ACTIONS}/${action}`).length > 0);

    expect(page.writes(`${ACTIONS}/${action}`)[0].body).toEqual({ baseVersion: HAVEN.version, encounterTypeId: entry.id, ...extra });
  });
});
