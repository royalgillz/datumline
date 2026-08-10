// The shared import Sheet, src/admin/ImportSheet.jsx
// (ImportSheet({ kind, previewPath, commitPath }); build slice 10, sub-slice
// 10a, area A13; decisions G222 to G224, G241 and G254), opened by "Import" on
// the Care Navigator directory (CareNavigatorAdmin) and on the Flags tab of
// #/programs (FlagLibrary): file choice, the preview the server computes
// (every row with its reason, notes and unresolved program tokens), Commit
// with the preview's token, and, when the commit answers `409 IMPORT_STALE`,
// the fresh preview from `details.preview` shown for the Administrator to
// approve again. The mechanism itself (decode, parse, token, staleness) is
// tested in tests/api/master-data/import-mechanism.test.js.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-specs.md MDATA-IMPORT-013, and the
//     master-data design (Shared CSV Import Mechanism: preview
//     `{ fileName, contentBase64 }` to `.../queries/importPreview`, commit
//     `{ fileName, contentBase64, previewToken }` to `.../actions/importCommit`;
//     "A different token writes nothing and returns `409 IMPORT_STALE` with
//     the fresh preview in `details.preview`, which the screen shows for the
//     Administrator to approve again");
//   - docs/intent/workspace-ui/shell-and-navigation UI-NAV-DIRTY-003 with
//     decision G254: the import Sheets do not register with the
//     unsaved-changes guard (marker kept until slice 11).
//
// The preview body follows the staged API tests: { kind, encoding,
// ignoredColumns, counts, previewToken, rows: [{ line, outcome, reason,
// matchedId, matchedVersion, values, notes, unresolvedProgramTokens }] }.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight): the Sheet (role dialog) holds
// one <input type="file">; the preview is requested on file choice and
// repeated by "Preview" (UI-ADMIN-IMP-001); the commit button reads
// "Commit"; a commit is sent only when the Administrator presses Commit.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { FIND, closeAdminScreen, mainRegion, openAdminScreen, openDialog, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const KINDS = [
  {
    kind: 'careNavigators',
    hash: '#/care-navigators',
    previewPath: '/api/care-navigators/queries/importPreview',
    commitPath: '/api/care-navigators/actions/importCommit',
    fileName: 'care-navigators.csv',
    csv: 'name,programs,employeeId\r\nMorgan Ellis,HAVEN,E-650\r\n=SUM(A1),Nowhere,\r\nDrew Park,HAVEN,E-700\r\n',
  },
  {
    kind: 'flags',
    hash: '#/programs?tab=flags',
    previewPath: '/api/flags/queries/importPreview',
    commitPath: '/api/flags/actions/importCommit',
    fileName: 'flags.csv',
    csv: 'code,kind,name,description,severity,programs\r\nRF-09,red_flag,Late callback,Callback after the promised time.,high,HAVEN\r\n=RF-10,red_flag,,No name given.,high,Nowhere\r\nRF-11,red_flag,Wrong form,Used the wrong intake form.,medium,HAVEN\r\n',
  },
];

const FORMULA_NOTE = 'Starts with a formula character';
const SKIP_REASON = 'Name is required';
const STALE_REASON = 'Taken by a record created after the first preview';

function previewRow(line, outcome, { reason = null, notes = [], unresolvedProgramTokens = [], values = {} } = {}) {
  return { line, outcome, reason, matchedId: null, matchedVersion: null, values, notes, unresolvedProgramTokens };
}

function previewOf(kind, token, rows) {
  const counts = { create: 0, merge: 0, unchanged: 0, skip: 0 };
  for (const row of rows) counts[row.outcome] += 1;
  return { kind, encoding: 'utf-8', ignoredColumns: [], counts, previewToken: token.repeat(64), rows };
}

/** The first preview: lines 2 and 4 create, line 3 skips with a formula note and an unresolved token. */
function firstPreview(kind) {
  return previewOf(kind, 'a', [
    previewRow(2, 'create'),
    previewRow(3, 'skip', { reason: SKIP_REASON, notes: [FORMULA_NOTE], unresolvedProgramTokens: [{ token: 'Nowhere', reason: 'unknown' }] }),
    previewRow(4, 'create'),
  ]);
}

/** The fresh preview after a concurrent change: line 2 now skips. */
function freshPreview(kind) {
  return previewOf(kind, 'b', [
    previewRow(2, 'skip', { reason: STALE_REASON }),
    previewRow(3, 'skip', { reason: SKIP_REASON, notes: [FORMULA_NOTE], unresolvedProgramTokens: [{ token: 'Nowhere', reason: 'unknown' }] }),
    previewRow(4, 'create'),
  ]);
}

const toBase64 = (text) => btoa(text);

/** Open the page, press Import, choose the file and wait for the preview to show. */
async function openImport(setup, handlers) {
  const page = await openAdminScreen({ hash: setup.hash, handlers });
  await page.user.click(await within(mainRegion()).findByRole('button', { name: /^Import/ }, FIND));
  const sheet = await screen.findByRole('dialog', {}, FIND);
  const input = sheet.querySelector('input[type="file"]');
  expect(input, 'the Sheet holds a file input').not.toBeNull();
  await page.user.upload(input, new File([setup.csv], setup.fileName, { type: 'text/csv' }));
  // The file choice sends the preview; "Preview" only repeats it (administration design, Import
  // Sheet, step 1; UI-ADMIN-IMP-001), so it is not pressed here.
  return { page, sheet };
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe.each(KINDS)('the $kind import Sheet', (setup) => {
  // @spec MDATA-IMPORT-013, UI-ADMIN-IMP-004, UI-ADMIN-IMP-003
  it('shows the fresh preview from a 409 IMPORT_STALE commit and commits again only on approval, with the fresh token', async () => {
    const meta = { storeEpoch: STORE_EPOCH, storeRev: 43 };
    const { page, sheet } = await openImport(setup, {
      [`POST ${setup.previewPath}`]: reply(200, { data: firstPreview(setup.kind), meta }),
      [`POST ${setup.commitPath}`]: [
        replyError(409, 'IMPORT_STALE', 'The data changed since the preview. Review the new preview and commit again.', { preview: freshPreview(setup.kind) }),
        reply(200, { data: [], meta }),
      ],
    });

    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(1), FIND);
    expect(page.writes(setup.previewPath)[0].body).toEqual({ fileName: setup.fileName, contentBase64: toBase64(setup.csv) });
    await waitFor(() => expect(squash(sheet.textContent)).toContain(SKIP_REASON), FIND);
    expect(squash(sheet.textContent)).toContain(FORMULA_NOTE);
    expect(squash(sheet.textContent)).toContain('Nowhere');
    expect(squash(sheet.textContent)).not.toContain(STALE_REASON);

    await page.user.click(within(sheet).getByRole('button', { name: /^Commit/ }));
    await waitFor(() => expect(page.writes(setup.commitPath)).toHaveLength(1), FIND);
    expect(page.writes(setup.commitPath)[0].body).toEqual({ fileName: setup.fileName, contentBase64: toBase64(setup.csv), previewToken: 'a'.repeat(64) });

    const open = () => openDialog() ?? sheet;
    await waitFor(() => expect(squash(open().textContent)).toContain(STALE_REASON), FIND);
    expect(squash(open().textContent)).toContain(SKIP_REASON);
    expect(page.writes(setup.commitPath), 'the fresh preview waits for the Administrator').toHaveLength(1);
    expect(page.writes(setup.previewPath), 'the fresh preview comes from details.preview, not a new request').toHaveLength(1);

    await page.user.click(within(open()).getByRole('button', { name: /^Commit/ }));
    await waitFor(() => expect(page.writes(setup.commitPath)).toHaveLength(2), FIND);
    expect(page.writes(setup.commitPath)[1].body).toEqual({ fileName: setup.fileName, contentBase64: toBase64(setup.csv), previewToken: 'b'.repeat(64) });
  });
});

describe('the preview', () => {
  const setup = KINDS[0];
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };

  // @spec UI-ADMIN-IMP-003
  it('keeps Commit disabled for a preview with no create or merge, and enables it once one has; the commit carries an Idempotency-Key', async () => {
    const nothing = previewOf(setup.kind, 'c', [previewRow(2, 'unchanged'), previewRow(3, 'skip', { reason: SKIP_REASON })]);
    const merging = previewOf(setup.kind, 'd', [previewRow(2, 'merge'), previewRow(3, 'skip', { reason: SKIP_REASON })]);
    const { page, sheet } = await openImport(setup, {
      [`POST ${setup.previewPath}`]: [reply(200, { data: nothing, meta }), reply(200, { data: merging, meta })],
      [`POST ${setup.commitPath}`]: reply(200, { data: [], meta }),
    });
    await waitFor(() => expect(squash(sheet.textContent)).toContain(SKIP_REASON), FIND);
    expect(within(sheet).getByRole('button', { name: /^Commit/ })).toBeDisabled();
    expect(page.writes(setup.commitPath)).toHaveLength(0);

    await page.user.click(within(sheet).getByRole('button', { name: /^Preview/ }));
    await waitFor(() => expect(within(sheet).getByRole('button', { name: /^Commit/ })).toBeEnabled(), FIND);
    expect(page.writes(setup.commitPath), 'nothing is committed before Commit is pressed').toHaveLength(0);
    await page.user.click(within(sheet).getByRole('button', { name: /^Commit/ }));
    await waitFor(() => expect(page.writes(setup.commitPath)).toHaveLength(1), FIND);
    expect(page.writes(setup.commitPath)[0].body).toEqual({ fileName: setup.fileName, contentBase64: toBase64(setup.csv), previewToken: 'd'.repeat(64) });
    expect(page.writes(setup.commitPath)[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  // @spec UI-ADMIN-IMP-001
  it('sends the preview query with the file name and base64 content when the file is chosen, and again on "Preview"', async () => {
    const { page, sheet } = await openImport(setup, { [`POST ${setup.previewPath}`]: reply(200, { data: firstPreview(setup.kind), meta }) });

    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(1), FIND);
    const body = { fileName: setup.fileName, contentBase64: toBase64(setup.csv) };
    expect(page.writes(setup.previewPath)[0].body).toEqual(body);
    await waitFor(() => expect(squash(sheet.textContent)).toContain(SKIP_REASON), FIND);

    const preview = within(sheet).getByRole('button', { name: /^Preview/ });
    await waitFor(() => expect(preview).toBeEnabled(), FIND);
    await page.user.click(preview);
    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(2), FIND);
    expect(page.writes(setup.previewPath)[1].body).toEqual(body);
    expect(page.writes(setup.commitPath)).toHaveLength(0);
  });

  // @spec UI-ADMIN-IMP-002
  it('shows the encoding note, the counts and each row with its line, outcome, values, skip reason, notes and unresolved program tokens', async () => {
    const shown = {
      ...previewOf(setup.kind, 'c', [
        previewRow(2, 'create', { values: { name: 'Morgan Ellis', employeeId: 'E-650' } }),
        previewRow(3, 'skip', {
          reason: SKIP_REASON,
          notes: [FORMULA_NOTE],
          unresolvedProgramTokens: [
            { token: 'Nowhere', reason: 'unknown' },
            { token: 'SPARE', reason: 'inactive' },
          ],
        }),
        previewRow(4, 'unchanged', { values: { name: 'Drew Park' } }),
      ]),
      encoding: 'windows-1252',
      encodingNote: 'Read as Windows-1252',
    };
    const { page, sheet } = await openImport(setup, { [`POST ${setup.previewPath}`]: reply(200, { data: shown, meta }) });
    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(1), FIND);
    await waitFor(() => expect(squash(sheet.textContent)).toContain('Read as Windows-1252'), FIND);

    const text = squash(sheet.textContent);
    expect(text).toContain('Create: 1');
    expect(text).toContain('Skip: 1');
    expect(text).toContain('Unchanged: 1');
    const rows = within(within(sheet).getByRole('table', { name: 'Preview' })).getAllByRole('row').slice(1);
    expect(rows.map((row) => squash(within(row).getAllByRole('cell')[0].textContent))).toEqual(['2', '3', '4']);
    expect(squash(rows[0].textContent)).toContain('Create');
    expect(squash(rows[0].textContent)).toContain('Morgan Ellis');
    expect(squash(rows[0].textContent)).toContain('E-650');
    const skipped = squash(rows[1].textContent);
    expect(skipped).toContain('Skip');
    expect(skipped).toContain(SKIP_REASON);
    expect(skipped).toContain(FORMULA_NOTE);
    expect(skipped).toMatch(/Nowhere\W+not found/);
    expect(skipped).toMatch(/SPARE\W+Inactive/);
    expect(squash(rows[2].textContent)).toContain('Unchanged');
  });

  // @spec UI-ADMIN-IMP-006
  it('shows a Skip reason in the danger ink and a Create or Merge reason in the neutral ink', async () => {
    const created = 'New Care Navigator';
    const merged = 'Matches by name; attaches the employee ID';
    const shown = previewOf(setup.kind, 'd', [
      previewRow(2, 'create', { reason: created }),
      previewRow(3, 'merge', { reason: merged }),
      previewRow(4, 'skip', { reason: SKIP_REASON }),
    ]);
    const { page, sheet } = await openImport(setup, { [`POST ${setup.previewPath}`]: reply(200, { data: shown, meta }) });
    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(1), FIND);
    await waitFor(() => expect(squash(sheet.textContent)).toContain(SKIP_REASON), FIND);
    const tone = (text) => within(sheet).getByText(text).className;
    expect(tone(SKIP_REASON)).toMatch(/\btext-status-danger-fg\b/);
    for (const text of [created, merged]) expect(tone(text), text).not.toMatch(/status-danger/);
  });
});

describe('closing an import Sheet', () => {
  // @spec UI-NAV-DIRTY-003, UI-ADMIN-IMP-005
  it('closes with a chosen file and no unsaved-changes question, since the import Sheet does not register (G254)', async () => {
    const setup = KINDS[0];
    const { page } = await openImport(setup, {
      [`POST ${setup.previewPath}`]: reply(200, { data: firstPreview(setup.kind), meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
    });
    await waitFor(() => expect(page.writes(setup.previewPath)).toHaveLength(1), FIND);

    await page.user.keyboard('{Escape}');

    await waitFor(() => expect(openDialog()).toBeNull(), FIND);
    expect(screen.queryByText('Leave without saving?')).toBeNull();
    expect(page.writes(setup.commitPath)).toHaveLength(0);
  });
});
