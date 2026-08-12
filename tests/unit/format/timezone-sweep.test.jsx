// The display timezone rule swept across every screen (build slice 11,
// sub-slice 11b, area B8): with the machine zone set to one that no source
// uses (Pacific/Kiritimati, UTC+14), every displayed instant still reads in
// the zone the four-step rule selects, never the browser zone.
//
//   - UI-DS-TZ-002: the times inside an SLA attempt on a My Work row show in
//     the attempt's calendarSnapshot.timezone (one Pacific and one Eastern
//     attempt side by side);
//   - UI-DS-TZ-003: an evaluation's own times show in its content.timezone;
//   - UI-DS-TZ-009: My Work "Due today" and the notification center's days
//     are chosen per item with the rule, so two items with one deadline
//     instant land in different groups;
//   - UI-DS-TZ-006: no client source reads the browser zone or local-time
//     getters, every formatted instant names a zone, and the slice-11 times
//     (the report period, the report's "Figures as of" suffix, the export
//     confirmation and the export file's metadata) read in the organization
//     zone, which reporting results return as `period.timezone`.
//
// TZ-002, 003 and 009 are implemented slice-3 rules that
// this sweep re-verifies under a foreign machine zone for the 11b marker pass
// (tests/unit/format/display-timezone.test.js is the other citing test).
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels, "Display timezone rule" (the four steps, no
//     further fallback, grouping by day per item; reporting periods, presets
//     and "Figures as of" use step 4 and name `period.timezone`);
//   - docs/intent/reporting/reporting-design.md (Period basis and time zones:
//     the viewer's zone is `settings.organization.timezone`; CSV Export:
//     metadata "generated at (UTC and the viewer's zone)", written by the
//     server; the confirmation "Exported 48 rows. ...");
//   - UI-NAV-LIVE-004 (the figures-as-of suffix on Insights and report
//     routes, decision G282) and decisions G270, G271 and G277 in
//     docs/research/slice11/decisions-11.md.
//
// Module contracts (G270, G271, G277): src/insights/ReportPage.jsx renders
// `#/reports/:id` and supplies the paused-banner suffix from its run result's
// `asOfIso`; ExportCsvButton({ kind, body, rowSetLabel }) from
// src/work/ExportCsv.jsx opens the export dialog and saves the server's CSV
// through src/data/exports.js saveCsv.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import '../helpers/primitives-part1.jsx';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { groupNotifications } from '../../../src/shell/pages/NotificationsPage.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { UnsavedChangesProvider } from '../../../src/shell/unsavedChanges.jsx';
import { DateTime } from '../../../src/ui/DateTime.jsx';
import { displayTimeZone, evaluationZone } from '../../../src/ui/format.js';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { ExportCsvButton } from '../../../src/work/ExportCsv.jsx';
import { advance, reply } from '../../helpers/server/boot-fake-api.js';
import { capabilitiesFor, exportResponse, fakeExportBoot, stubBlobUrls } from '../../helpers/ui/export-fixtures.js';
import { eventSourceTarget, heartbeatEvent } from '../../helpers/ui/fake-event-source.js';
import { closeReportBoot, REPORT_DEFINITIONS_FIXTURE as D, reportBoot } from '../../helpers/ui/report-fixtures.js';
import {
  authMeFor,
  CALENDARS,
  closeMyWork,
  groupHeading,
  groupOfRow,
  openAttempt,
  openMyWork,
  rowFor,
  textOf,
  workItem,
} from '../../helpers/ui/work-item-fixtures.js';
import { norm } from '../helpers/formatting.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { listGroundlineFiles, stripComments } from '../helpers/tokens-theme-build.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 120000);

const ORIGINAL_TZ = process.env.TZ;
// A machine zone no source below uses: an instant shown in it reads "GMT+14"
// and falls on a different calendar day from every source zone.
const MACHINE_ZONE = 'Pacific/Kiritimati';
// The organization zone of the fake bootstrap (work-item-fixtures
// ORGANIZATION_TIMEZONE) and the `period.timezone` the report fixtures return.
const ORG_ABBREVIATIONS = ['EDT', 'EST'];
const MACHINE_MARKS = /GMT\+14|\+14:00|Line Islands/;
const SECOND = 1000;

/** Every time of day in `text` with the zone name that follows it. */
function zonesNamed(text) {
  return [...norm(String(text ?? '')).matchAll(/\b\d{1,2}:\d{2}(?: [AP]M)? ([A-Z][A-Za-z]{1,4}(?:[+-]\d{1,2})?)/g)].map((m) => m[1]);
}

beforeEach(() => {
  process.env.TZ = MACHINE_ZONE;
});

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

// ---------------------------------------------------------------------------
// The implemented steps, under a foreign machine zone

describe('My Work under a machine zone unlike every attempt zone', () => {
  afterEach(() => {
    closeMyWork();
  });

  // One deadline instant, 05:00 UTC on Oct 9: 10:00 PM PDT on Oct 8 (today
  // in Los Angeles at the noon EDT clock), 1:00 AM EDT on Oct 9 (tomorrow in
  // New York), and 7:00 PM on Oct 9 in the machine zone, where the clock
  // already reads Oct 9, so a browser-zone rule would put both rows under
  // Due today with times in GMT+14.
  const DEADLINE = '2026-10-09T05:00:00.000Z';
  const attemptIn = (n, calendar) =>
    openAttempt({ n, calendar, dueSoonAtIso: '2026-10-09T03:00:00.000Z', deadlineIso: DEADLINE, followUpAtIso: '2026-10-09T09:00:00.000Z' });
  const ITEMS = [workItem('review', { id: 'EV-9301', sla: attemptIn(1, CALENDARS.PT) }), workItem('review', { id: 'EV-9302', sla: attemptIn(2, CALENDARS.ET) })];

  // A row shows its attempt's deadline as a time only in the Waiting on others group ("expected by", UI-WORK-ROW-015);
  // the other rows carry the relative SlaChip.
  const WAITING = [
    workItem('awaiting_qa_review', { id: 'EV-9301', sla: attemptIn(1, CALENDARS.PT) }),
    workItem('awaiting_qa_review', { id: 'EV-9302', sla: attemptIn(2, CALENDARS.ET) }),
  ];

  // @spec UI-DS-TZ-002
  it("shows each row's SLA deadline in its attempt's calendarSnapshot.timezone", async () => {
    await openMyWork({ role: 'qas', items: WAITING });
    // The Waiting on others group opens collapsed.
    const toggle = within(groupHeading('Waiting on others')).getByRole('button');
    if (toggle.getAttribute('aria-expanded') !== 'true') {
      await act(async () => {
        toggle.click();
      });
    }
    const west = rowFor('EV-9301');
    const east = rowFor('EV-9302');
    expect(west, 'the Pacific row').not.toBeNull();
    expect(east, 'the Eastern row').not.toBeNull();
    expect(norm(textOf(west))).toContain('expected by Oct 8, 10:00 PM PDT');
    expect(norm(textOf(east))).toContain('expected by Oct 9, 1:00 AM EDT');
    expect(norm(textOf(west)) + norm(textOf(east))).not.toMatch(MACHINE_MARKS);
  });

  // @spec UI-DS-TZ-009
  it("puts each row under Due today by the day of its own attempt zone, not the browser's", async () => {
    await openMyWork({ role: 'qa_lead', items: ITEMS });
    expect(groupOfRow(rowFor('EV-9301'))).toMatch(/^Due today/);
    expect(groupOfRow(rowFor('EV-9302'))).toMatch(/^Upcoming/);
  });
});

describe('an evaluation time and the notification center days', () => {
  const BOOT = Object.freeze({
    settings: { organization: { name: 'Test Org', timezone: 'Asia/Karachi' } },
    programCalendars: [{ programCode: 'HAVEN', timezone: 'America/Los_Angeles' }],
  });

  // @spec UI-DS-TZ-003
  it("shows an evaluation's decision time in its content.timezone, not its program calendar, the organization or the browser zone", () => {
    const evaluation = { id: 'EV-9303', programCode: 'HAVEN', content: { encounterLocal: '2026-10-02T14:10', timezone: 'America/Denver' } };
    render(<DateTime iso="2026-10-05T16:29:00.000Z" timeZone={displayTimeZone({ evaluation }, BOOT)} />);
    const time = document.querySelector('time');
    expect(norm(time.textContent)).toBe('Oct 5, 2026, 10:29 AM MDT');
    expect(norm(time.getAttribute('title'))).toBe('Oct 5, 2026, 10:29 AM MDT');
  });

  // @spec UI-DS-TZ-009
  it("groups notification center days by each notification's own display zone", () => {
    // 03:30 UTC on Oct 6: Oct 5 in Chicago, Oct 6 in Karachi and in the machine zone.
    const createdAtIso = '2026-10-06T03:30:00.000Z';
    const zoned = { id: 'NTF-01TESTNTF0000000000000001', type: 'sla_due_soon', createdAtIso, params: { timezone: 'America/Chicago' } };
    const plain = { id: 'NTF-01TESTNTF0000000000000002', type: 'sla_due_soon', createdAtIso, params: {} };
    const days = groupNotifications([zoned, plain], BOOT);
    expect(days.map((d) => d.key)).toEqual(['2026-10-05', '2026-10-06']);
    expect(days[0].entries.flat().map((n) => n.id)).toEqual([zoned.id]);
    expect(days[1].entries.flat().map((n) => n.id)).toEqual([plain.id]);
  });
});

// ---------------------------------------------------------------------------
// No browser zone anywhere in the client source

describe('the client source never reads the browser zone', () => {
  const code = () =>
    listGroundlineFiles({ extensions: ['.js', '.jsx'] })
      .filter(({ rel }) => rel.startsWith('src/'))
      .map(({ abs, rel }) => ({ rel, text: stripComments(readFileSync(abs, 'utf8')) }));

  // Local-time getters and setters, the resolved browser zone, and zone-less locale formatting.
  const BROWSER_ZONE =
    /\.(?:getHours|getMinutes|getDate|getDay|getMonth|getFullYear|getTimezoneOffset|setHours|setDate|setMonth|setFullYear)\s*\(|resolvedOptions\(\)\s*\.\s*timeZone|\.toLocale(?:Date|Time)?String\s*\(\s*\)/g;

  /** The text of a call or JSX element starting at `index`, up to its balanced end. */
  function callAt(text, index) {
    let depth = 0;
    for (let i = index; i < text.length; i += 1) {
      const c = text[i];
      if (c === '(' || c === '{') depth += 1;
      else if (c === ')' || c === '}') {
        depth -= 1;
        if (depth === 0 && c === ')') return text.slice(index, i + 1);
      } else if (c === '>' && depth === 0 && text[index] === '<') return text.slice(index, i + 1);
    }
    return text.slice(index);
  }

  // @spec UI-DS-TZ-006
  it('has no local-time getter, resolved browser zone or zone-less locale formatting in any Groundline client file', () => {
    const files = code();
    expect(files.length, 'Groundline client files to scan').toBeGreaterThan(50);
    const offenders = files.flatMap(({ rel, text }) => [...text.matchAll(BROWSER_ZONE)].map((m) => `${rel}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  // @spec UI-DS-TZ-006
  it('passes a timeZone to every formatDateTime call and DateTime element outside the formatter itself', () => {
    const offenders = [];
    let seen = 0;
    for (const { rel, text } of code()) {
      if (rel === 'src/ui/format.js' || rel === 'src/ui/DateTime.jsx') continue;
      for (const m of text.matchAll(/\bformatDateTime\(|<DateTime\b/g)) {
        const call = callAt(text, m.index);
        if (/^formatDateTime\(\s*\)$/.test(call)) continue;
        seen += 1;
        if (!/\btimeZone\b/.test(call)) offenders.push(`${rel}: ${call.slice(0, 120)}`);
      }
    }
    expect(seen, 'formatted instants found').toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });

  // The display timezone rule has no further fallback: no zone taken from another step, the organization or UTC.
  // @spec UI-DS-TZ-006
  it('falls back from no display zone to another zone anywhere in the client', () => {
    const FALLBACK = /\?\?\s*context\.timeZone\b|\?\?\s*orgZone\b|organization\?\.timezone\s*\?\?\s*'UTC'|calendarSnapshot\?\.timezone\s*\?\?(?!\s*(?:''|""))/g;
    // A zone used as a grouping key or shown as a name with an empty default (`?? ''`) formats no instant.
    const offenders = code().flatMap(({ rel, text }) => [...text.matchAll(FALLBACK)].map((m) => `${rel}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });
});

describe("the zone of an evaluation's instants on lists, cards and panels", () => {
  const BOOT = Object.freeze({
    settings: { organization: { name: 'Test Org', timezone: 'Asia/Karachi' } },
    programCalendars: [{ programCode: 'HAVEN', timezone: 'Pacific/Kiritimati' }],
  });
  const ISO = '2026-10-05T16:29:00.000Z';
  const shown = (timeZone) => {
    const view = render(<DateTime iso={ISO} timeZone={timeZone} variant="compact" />);
    const text = norm(document.querySelector('time').textContent);
    view.unmount();
    return text;
  };

  // @spec UI-DS-TZ-003, UI-DS-TZ-006
  it("reads a summary row in its flat timezone, a record read in content.timezone, and a summary-projection draft in its program's zone", () => {
    // Denver is MDT on Oct 5; Kiritimati is UTC+14 (a "GMT+14" name); Karachi (the organization) is never used.
    expect(shown(evaluationZone({ id: 'EV-9310', programCode: 'HAVEN', timezone: 'America/Denver' }, BOOT))).toMatch(/MDT/);
    expect(shown(evaluationZone({ id: 'EV-9311', programCode: 'HAVEN', content: { timezone: 'America/Denver' } }, BOOT))).toMatch(/MDT/);
    const draft = shown(evaluationZone({ id: 'EV-9312', programCode: 'HAVEN', status: 'draft' }, BOOT));
    expect(draft).toMatch(/GMT\+14/);
    expect(draft).not.toMatch(/PKT|GMT\+5/);
  });

  // @spec UI-DS-TZ-006
  it('marks the zone missing for a row whose evaluation timezone is absent, with no fallback to the program or organization zone', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = render(<DateTime iso={ISO} timeZone={evaluationZone({ id: 'EV-9313', programCode: 'HAVEN', timezone: null }, BOOT)} recordKey="evaluation:EV-9313" variant="compact" />);
    expect(norm(document.querySelector('time').parentElement.textContent)).toMatch(/\(timezone missing\)/);
    view.unmount();
    errors.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// The slice-11 times: report period, figures-as-of, export confirmation and metadata

describe('a report page under a machine zone unlike the organization zone', () => {
  afterEach(() => {
    closeReportBoot();
  });

  const main = () => document.getElementById('main-content');
  const pausedBanners = () => [...document.querySelectorAll('[role="status"], [role="alert"]')].filter((el) => /Live updates paused/.test(el.textContent ?? ''));

  /** Open the stream and send one heartbeat, so the stale rule starts from a live connection. */
  async function goLive(page) {
    const source = page.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
    if (!source) return;
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await page.settle(20);
  }

  // @spec UI-DS-TZ-006
  it('names the resolved period in the organization zone, and every time of day on the page in that zone', async () => {
    const page = await reportBoot({ role: 'qa_lead', hash: `#/reports/${D.changed.id}`, clock: 'fake' });
    await page.settle(40);
    expect(page.requests('POST', '/api/reports/queries/run').length, 'the report ran').toBeGreaterThan(0);
    const text = norm(textOf(main()));
    expect(text).toContain('Sep 9 to Oct 8, 2026 (Eastern Time)');
    expect(text).not.toMatch(MACHINE_MARKS);
    for (const zone of zonesNamed(text)) expect(ORG_ABBREVIATIONS).toContain(zone);
  });

  // @spec UI-DS-TZ-006
  it('gives the paused banner the figures-as-of time of the run result in the organization zone, never the browser zone', async () => {
    const page = await reportBoot({ role: 'program_director', hash: `#/reports/${D.director.id}`, clock: 'fake' });
    await page.settle(40);
    await goLive(page);
    await advance(122 * SECOND);
    await page.settle(10);

    const banners = pausedBanners();
    expect(banners).toHaveLength(1);
    const text = norm(textOf(banners[0]));
    // The run result's asOfIso is START_ISO, 16:00 UTC: 12:00 PM EDT, and 6:00 AM on Oct 9 in the machine zone.
    expect(text).toMatch(/Figures as of 12:00( PM)? EDT/);
    expect(text).not.toMatch(MACHINE_MARKS);
    for (const zone of zonesNamed(text)) expect(ORG_ABBREVIATIONS).toContain(zone);
  });
});

describe('an export under a machine zone unlike the organization zone', () => {
  let blobs;
  beforeEach(() => {
    blobs = stubBlobUrls();
  });
  afterEach(() => {
    blobs.restore();
  });

  // The server writes the metadata block, its "Generated at" row in UTC and the organization zone.
  const CSV = [
    'Field,Value',
    'Product,Groundline',
    'Organization,Test Org',
    'Export kind,All Evaluations',
    'Generated at,2026-10-08T16:00:00.000Z (Oct 8 2026 12:00 PM EDT)',
    'Row count,3',
    '',
    'ID,Status,MRN',
    'EV-1001,Submitted for QA Lead Review,***-***-1001',
    'EV-1002,Submitted for QA Lead Review,***-***-1002',
    'EV-1003,Submitted for QA Lead Review,***-***-1003',
  ].join('\r\n');

  // @spec UI-DS-TZ-006
  it('shows the export confirmation with no time in the browser zone and saves the metadata the server wrote, unchanged', async () => {
    const account = authMeFor('qa_lead').data.user;
    const csv = `${String.fromCharCode(0xfeff)}${CSV}\r\n`;
    const boot = fakeExportBoot({ responses: [reply(200, exportResponse({ rowCount: 3, csv }))], userId: account.id });
    render(
      <SessionProvider user={account} capabilities={capabilitiesFor('qa_lead')} boot={boot} state="ready">
        <UnsavedChangesProvider>
          <HashRouterProvider>
            <TooltipProvider>
              <ExportCsvButton kind="evaluations" body={{ kind: 'filter', filter: { status: ['submitted'] }, sort: '-updatedAtIso' }} rowSetLabel="All 3 matching" />
            </TooltipProvider>
          </HashRouterProvider>
        </UnsavedChangesProvider>
      </SessionProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    const dialog = await waitFor(
      () => {
        const open = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')][0];
        expect(open, 'the export dialog is open').toBeDefined();
        return open;
      },
      { timeout: 15000 },
    );
    const send = within(dialog)
      .getAllByRole('button')
      .find((b) => /^\s*(Export|Download)\b/i.test(b.textContent ?? ''));
    expect(send, 'the dialog has a send button').toBeDefined();
    await user.click(send);
    await within(dialog).findByText(/Exported 3 rows\./, {}, { timeout: 15000 });

    const shown = norm(textOf(dialog));
    expect(shown).not.toMatch(MACHINE_MARKS);
    for (const zone of zonesNamed(shown)) expect(ORG_ABBREVIATIONS).toContain(zone);

    await waitFor(() => expect(blobs.created).toHaveLength(1));
    expect(await blobs.bytesOf(blobs.created[0].blob)).toEqual(new TextEncoder().encode(csv));
  });
});
