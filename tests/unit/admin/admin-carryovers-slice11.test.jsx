// The administration carry-overs of build slice 11, sub-slice 11b (slice-10
// closure W8, C3, C10, C18, C20 and C24): import preview field names, job
// names on System health, the program Settings weights table and bands, the
// flag checklist buttons, the audit filter copy and the organization time
// zone name.
//
// Spec citations: UI-ADMIN-IMP-007, UI-ADMIN-HEALTH-008, UI-ADMIN-PAGE-008,
// UI-ADMIN-PAGE-009, UI-ADMIN-AUDIT-008 and UI-ADMIN-SET-005 (administration
// design, Decisions rows "Import preview field names", "Job names on System
// health", "Program settings weights and bands", "Flag checklist buttons",
// "Filter copy"; design-system "Time zone names").
//
// Vitest project 'ui' (jsdom), real timers through openAdminScreen. Test data
// only: every name, code and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatZoneName } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, IMPORT_COLUMN_LABELS, JOB_LABELS, label } from '../../../src/ui/labels.js';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { FIND, closeAdminScreen, mainRegion, openAdminScreen, PROGRAMS, RUBRICS, sectionOf, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

const mainText = () => squash(mainRegion()?.textContent);

describe('the import preview', () => {
  // @spec UI-ADMIN-IMP-007, UI-DS-LABEL-064
  it('names each value by its kind\'s IMPORT_COLUMN_LABELS entry, never by the raw key', async () => {
    const preview = {
      kind: 'careNavigators',
      encoding: 'utf-8',
      ignoredColumns: [],
      counts: { create: 1, merge: 0, unchanged: 0, skip: 0 },
      previewToken: 'a'.repeat(64),
      rows: [
        {
          line: 2,
          outcome: 'create',
          reason: 'New Care Navigator',
          matchedId: null,
          matchedVersion: null,
          values: { name: 'Morgan Ellis', employeeId: 'E-1044', programCodes: ['HAVEN'] },
          notes: [],
          unresolvedProgramTokens: [],
        },
      ],
    };
    const page = await openAdminScreen({ hash: '#/care-navigators', handlers: { 'POST /api/care-navigators/queries/importPreview': reply(200, { data: preview }) } });
    await page.user.click(await within(mainRegion()).findByRole('button', { name: /^Import/ }, FIND));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    await page.user.upload(sheet.querySelector('input[type="file"]'), new File(['name,programs,employeeId\r\nMorgan Ellis,HAVEN,E-1044\r\n'], 'cn.csv', { type: 'text/csv' }));
    const table = await within(sheet).findByRole('table', { name: 'Preview' }, FIND);
    const text = squash(table.textContent);
    const names = IMPORT_COLUMN_LABELS.careNavigators;
    expect(text).toContain(`${names.employeeId}: E-1044`);
    expect(text).toContain(`${names.name}: Morgan Ellis`);
    expect(text).toContain(`${names.programCodes}: HAVEN`);
    expect(text).not.toContain('employeeId:');
    expect(text).not.toContain('programCodes:');
  });
});

describe('System health', () => {
  // @spec UI-ADMIN-HEALTH-008, UI-DS-LABEL-063
  it('names each job by its JOB_LABELS entry with the job identifier beneath in the ID font', async () => {
    const body = {
      server: { appVersion: '0.0.0-test', nodeVersion: 'v24.16.0', startedAtIso: '2026-10-08T03:00:00.000Z', uptimeSec: 60, pid: 1, host: '127.0.0.1' },
      store: { kind: 'json', schemaVersion: 2, storeEpoch: 'E', storeRev: 1, sizeBytes: 1, origin: {}, lastCommitAtIso: null, lastWriteDurationMs: 1, lastWriteError: null, lastBackupAtIso: null, backupCount: 0, validation: { status: 'ok', warnings: [] }, integrityViolations: [], migrations: [] },
      jobs: [{ name: 'sla.scan', lastOutcome: 'ok', lastFinishedAtIso: '2026-10-08T15:00:00.000Z', failures: 0, ranSinceStartup: true }],
      jobWarnings: [],
      live: { sseConnections: 0, changeLogSize: 0, oldestBufferedRev: 0 },
      requests: { last5xxAtIso: null, count5xxLastHour: 0, conflictsLastHour: 0, storeBusyLastHour: 0, idempotentReplaysLastHour: 0 },
      conditions: [],
      notifications: { noRecipientLast24h: { count: 0, reasons: [] }, staleEventsLast24h: 0, workClosedByReconcileLast24h: 0 },
    };
    await openAdminScreen({ hash: '#/admin/health', handlers: { 'GET /api/admin/health': reply(200, body) } });
    let cell = null;
    await waitFor(() => {
      cell = [...mainRegion().querySelectorAll('td')].find((td) => squash(td.textContent).startsWith(JOB_LABELS['sla.scan']));
      expect(cell).toBeTruthy();
    }, FIND);
    const id = [...cell.querySelectorAll('.font-mono')].find((el) => squash(el.textContent) === 'sla.scan');
    expect(id, 'the identifier in the ID font').toBeTruthy();
    expect(squash(cell.textContent).indexOf(JOB_LABELS['sla.scan'])).toBeLessThan(squash(cell.textContent).indexOf('sla.scan'));
  });
});

describe('the program page', () => {
  const HAVEN = PROGRAMS.haven;

  // @spec UI-ADMIN-PAGE-008
  it('shows the rubric weights as a Code, Name and Weight table with a Total row, and the bands as "{band} {from} to {to}"', async () => {
    await openAdminScreen({ hash: '#/programs/HAVEN' });
    await within(mainRegion()).findAllByText(HAVEN.name, { exact: false }, FIND);
    let table = null;
    await waitFor(() => {
      table = [...mainRegion().querySelectorAll('table')].find((t) => [...t.querySelectorAll('thead th')].map((th) => squash(th.textContent)).join('|') === 'Code|Name|Weight');
      expect(table).toBeTruthy();
    }, FIND);
    const rows = [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => squash(td.textContent)));
    expect(rows).toEqual([
      ['L1', RUBRICS.greeting.name, '40%'],
      ['L2', RUBRICS.needs.name, '60%'],
    ]);
    expect(squash(table.querySelector('tfoot').textContent)).toBe('Total100%');

    const band = mainRegion().querySelector('[data-slot="threshold-band"]');
    expect(band, 'the bands drawn as ThresholdBand').not.toBeNull();
    // The captions are in the band's accessible name (UI-DS-PRIM-021); the boundaries stand under the bar on screen.
    expect(band.getAttribute('aria-label').replace(/^.*Bands: /, '').split(', ')).toEqual([
      `${label(CLASSIFICATION_LABELS, 'critical')} 0 to 65`,
      `${label(CLASSIFICATION_LABELS, 'high')} 65 to 75`,
      `${label(CLASSIFICATION_LABELS, 'medium')} 75 to 85`,
      `${label(CLASSIFICATION_LABELS, 'meets_standard')} 85 to 100`,
    ]);
  });

  // @spec UI-ADMIN-PAGE-009
  it('ends each flag checklist in its own named button, "Save Red Flags" and "Save Critical Failures", pinned to the bottom of its card', async () => {
    await openAdminScreen({ hash: '#/programs/HAVEN?tab=flags' });
    let buttons = [];
    await waitFor(() => {
      buttons = ['Save Red Flags', 'Save Critical Failures'].map((name) => within(mainRegion()).queryByRole('button', { name }));
      expect(buttons.every(Boolean)).toBe(true);
    }, FIND);
    for (const button of buttons) {
      const card = button.closest('fieldset');
      expect(card, 'the button sits in its checklist card').not.toBeNull();
      expect(card.className).toMatch(/\bh-full\b/);
      expect(button.parentElement.className).toMatch(/\bmt-auto\b/);
    }
    expect(buttons[0].closest('fieldset')).not.toBe(buttons[1].closest('fieldset'));
  });
});

describe('the audit history filters', () => {
  // @spec UI-ADMIN-AUDIT-008
  it('read "All record types", "All actions", "All actors" and "All programs" while unset', async () => {
    await openAdminScreen({ hash: '#/audit' });
    await waitFor(() => expect(mainText()).toContain('All record types'), FIND);
    for (const text of ['All record types', 'All actions', 'All actors', 'All programs']) expect(mainText()).toContain(text);
    const combos = within(mainRegion()).getAllByRole('combobox').map((c) => squash(c.textContent));
    expect(combos).not.toContain('All');
  });
});

describe('the organization time zone', () => {
  // @spec UI-ADMIN-SET-005
  it('shows the zone through formatZoneName and offers zones written the same way', async () => {
    const page = await openAdminScreen({ hash: '#/settings' });
    let organization = null;
    await waitFor(() => {
      organization = sectionOf(/^Organization/, { needs: 'dl' });
      expect(organization).not.toBeNull();
    }, FIND);
    const shown = formatZoneName('America/New_York');
    expect(shown).toBe('Eastern Time (America/New_York)');
    expect(squash(organization.textContent)).toContain(squash(shown));

    await page.user.click(within(organization).getByRole('button', { name: /^Edit/ }));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    const zone = within(sheet).getByRole('combobox', { name: /^Time zone/ });
    expect(squash(zone.textContent)).toBe(squash(shown));
  });
});
