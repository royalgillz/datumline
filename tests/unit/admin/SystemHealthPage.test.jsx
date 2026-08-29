// The System health page, src/admin/SystemHealthPage.jsx registered as
// PAGE_COMPONENTS `admin.health` for #/admin/health (build slice 10,
// sub-slice 10b, area B12; decisions G222, G223 and G240 in
// docs/research/slice10/decisions-10.md): the panel of GET /api/admin/health
// with the server and browser blocks labelled separately, APP_VERSION in the
// browser block (UI-DS-BRAND-021), the notifications block with each non-zero
// counter in warning tone and its no-recipient reasons through
// NOTIFICATION_LEDGER_REASON_LABELS (NOTIF-HEALTH-005), times in
// settings.organization.timezone (UI-DS-TZ-005), and the `job` query
// parameter: a value naming a job scrolls to and highlights that job's row,
// any other value (such as `health`, the My Work item's focus) opens the page
// top with no warning (NOTIF-LINK-007, G237, G240).
//
// Staged under tests/_pending/slice10/unit/admin/; the 10b pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place. admin-fixtures.js is staged by 10a at
// tests/_pending/slice10/helpers/ui/ and moved to tests/helpers/ui/.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-BRAND-021, UI-DS-TZ-005, UI-DS-LABEL-001;
//   - docs/intent/notifications/notifications-specs.md NOTIF-HEALTH-002 to
//     005 (the counters and the `{ count, reasons }` shape) and NOTIF-LINK-007;
//   - the data-platform design (System Health: the panel object as the body
//     of GET /api/admin/health; "the UI shows [it] next to the client health
//     block, labeled separately as server and browser");
//   - the design-system design (Display timezone rule, step 4: system health
//     belongs to no program);
//   - decision G240 (layout, job focus, unknown job values, warning tone).
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10b pre-flight):
//   - the blocks are introduced by h2 headings starting "Server", "Browser",
//     "Jobs" and "Notifications", each heading inside its own block element
//     (a `section` or a Card) that holds nothing of the other blocks;
//   - each job is a row of the Jobs table naming the job's `name`;
//   - the highlighted job row carries the attribute `data-highlighted` (the
//     evaluation page's deep-link highlight) and the page calls
//     `scrollIntoView` on it or on an element inside it;
//   - a notifications counter is one row (a `tr`, an `li`, or a `dt` with its
//     `dd`) whose label matches /no recipient/i, /stale event/i or
//     /closed by reconcil/i and whose text holds the count; warning tone is a
//     `status-warning` token class on the row or inside it (the SaveStatus
//     and ShellBanners tests check tone the same way);
//   - every instant renders through DateTime as `<time dateTime={iso}>`.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional; the panel carries no PHI.

import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatClockOffset, formatStoreSize } from '../../../src/admin/SystemHealthPage.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { JOB_OUTCOME_LABELS, NOTIFICATION_LEDGER_REASON_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { ADMIN_BOOTSTRAP, FIND, closeAdminScreen, mainRegion, openAdminScreen, rowContaining, sectionOf, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HEALTH_PATH = '/api/admin/health';
// The organization zone (UTC+5, no daylight saving) differs from the machine
// zone and from every program calendar, so a time shown in another zone shows.
const ORG_ZONE = 'Asia/Karachi';
const MACHINE_ZONE = 'Pacific/Kiritimati';
const ORIGINAL_TZ = process.env.TZ;
const SERVER_APP_VERSION = '0.0.0-server-fixture';

const STARTED_AT = '2026-10-08T03:15:00.000Z';
const SCAN_FINISHED_AT = '2026-10-08T15:40:00.000Z';

const COUNTERS = Object.freeze({
  noRecipient: /no recipient/i,
  staleEvents: /stale event/i,
  closedByReconcile: /closed by reconcil/i,
});

/** A GET /api/admin/health body in the data-platform design's shape; `notifications` replaces the counters. */
function panel({ notifications } = {}) {
  return {
    server: { appVersion: SERVER_APP_VERSION, nodeVersion: 'v24.16.0', startedAtIso: STARTED_AT, uptimeSec: 45900, pid: 4242, host: '127.0.0.1' },
    store: {
      kind: 'json',
      schemaVersion: 1,
      storeEpoch: '01JA4M3Z8KEPOCH00000000000',
      storeRev: 42,
      sizeBytes: 182044,
      origin: {},
      lastCommitAtIso: '2026-10-08T15:55:00.000Z',
      lastWriteDurationMs: 12,
      lastWriteError: null,
      lastBackupAtIso: '2026-10-08T15:00:00.000Z',
      backupCount: 4,
      validation: { status: 'ok', warnings: [] },
      integrityViolations: [],
      migrations: [],
    },
    jobs: [
      { name: 'store.backup', lastOutcome: 'ok', lastFinishedAtIso: '2026-10-08T15:00:00.000Z', failures: 0, ranSinceStartup: true },
      { name: 'sla.scan', lastOutcome: 'failed', lastFinishedAtIso: SCAN_FINISHED_AT, failures: 3, ranSinceStartup: true },
      { name: 'notifications.reconcile-work', lastOutcome: 'ok', lastFinishedAtIso: '2026-10-08T15:50:00.000Z', failures: 0, ranSinceStartup: true },
      { name: 'iam.prune', lastOutcome: 'ok', lastFinishedAtIso: '2026-10-08T04:00:00.000Z', failures: 0, ranSinceStartup: true },
    ],
    jobWarnings: [],
    live: { sseConnections: 2, changeLogSize: 40, oldestBufferedRev: 3 },
    requests: { last5xxAtIso: null, count5xxLastHour: 0, conflictsLastHour: 0, storeBusyLastHour: 0, idempotentReplaysLastHour: 0 },
    conditions: [{ name: 'iam.sessions', owner: 'IAM', degraded: false, message: null, details: {} }],
    notifications: notifications ?? {
      noRecipientLast24h: { count: 0, reasons: [] },
      staleEventsLast24h: 0,
      workClosedByReconcileLast24h: 0,
    },
  };
}

const NO_RECIPIENT_REASONS = Object.freeze([
  { reason: 'no_eligible_recipient', type: 'evaluation_submitted', entityType: 'evaluation', entityId: 'EV-1042', programCode: 'HAVEN', createdAtIso: '2026-10-08T14:00:00.000Z' },
  { reason: 'episode_ended', type: 'sla_missing_owner', entityType: 'evaluation', entityId: 'EV-1043', programCode: 'HARBOR', createdAtIso: '2026-10-08T12:30:00.000Z' },
]);

let scrolled;
let originalScrollIntoView;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  process.env.TZ = MACHINE_ZONE;
  scrolled = [];
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this);
  };
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** The Administrator bootstrap with the organization zone set to ORG_ZONE. */
function bootstrapInOrgZone() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  body.data.settings.organization.timezone = ORG_ZONE;
  return body;
}

/** Open #/admin/health`query` over `body` and wait for the Jobs table to list sla.scan. */
async function openHealth({ query = '', body = panel() } = {}) {
  const page = await openAdminScreen({ hash: `#/admin/health${query}`, bootstrap: bootstrapInOrgZone(), handlers: { [`GET ${HEALTH_PATH}`]: reply(200, body) } });
  await waitFor(() => expect(page.fake.requestsTo('GET', HEALTH_PATH).length).toBeGreaterThan(0), FIND);
  await waitFor(() => expect(jobRow('sla.scan')).not.toBeNull(), FIND);
  return page;
}

function section(heading, needs) {
  return sectionOf(heading, needs ? { needs } : undefined);
}

function jobsSection() {
  return section(/^Jobs/);
}

function jobRow(name) {
  const jobs = jobsSection();
  return jobs ? rowContaining(jobs, name) : null;
}

function classesIn(elements) {
  return elements.flatMap((el) => [el, ...el.querySelectorAll('*')]).flatMap((el) => [...el.classList]);
}

/** The elements of the counter whose label matches `labelRe`: its `tr` or `li`, or its `dt` and `dd`. */
function counterRow(root, labelRe) {
  const matching = [...root.querySelectorAll('*')].filter((el) => labelRe.test(squash(el.textContent)));
  const label = matching.find((el) => ![...el.children].some((child) => labelRe.test(squash(child.textContent))));
  if (!label) throw new Error(`No notifications counter labelled ${labelRe}`);
  const row = label.closest('tr, li');
  if (row && root.contains(row)) return [row];
  const term = label.closest('dt');
  if (term) return [term, term.nextElementSibling].filter(Boolean);
  return [label.parentElement];
}

const textOf = (elements) => squash(elements.map((el) => el.textContent).join(' '));
const hasWarningTone = (elements) => classesIn(elements).some((name) => /status-warning/.test(name));
const containsCount = (elements, count) => new RegExp(`(^|\\D)${count}(\\D|$)`).test(textOf(elements));

describe('the server and browser blocks', () => {
  // @spec UI-DS-BRAND-021, UI-ADMIN-HEALTH-001
  it('shows APP_VERSION in the browser block, labelled apart from the server block and its own appVersion', async () => {
    await openHealth();

    const server = section(/^Server/, '*');
    const browser = section(/^Browser/, '*');
    expect(server, 'a block headed Server').not.toBeNull();
    expect(browser, 'a block headed Browser').not.toBeNull();
    expect(server.contains(browser) || browser.contains(server), 'the two blocks are separate').toBe(false);

    expect(squash(browser.textContent)).toContain(APP_VERSION);
    expect(squash(server.textContent)).toContain(SERVER_APP_VERSION);
    expect(squash(server.textContent)).not.toContain(APP_VERSION);
  });

  // @spec UI-DS-TZ-005
  it('shows the panel times in the organization time zone, not the machine zone', async () => {
    await openHealth();

    for (const iso of [STARTED_AT, SCAN_FINISHED_AT]) {
      const time = mainRegion().querySelector(`time[datetime="${iso}"]`);
      expect(time, `a <time> for ${iso}`).not.toBeNull();
      expect(time.getAttribute('title')).toBe(formatDateTime(iso, { timeZone: ORG_ZONE }));
      expect(time.getAttribute('title')).not.toBe(formatDateTime(iso, { timeZone: MACHINE_ZONE }));
      expect(squash(time.parentElement.textContent)).not.toContain('(timezone missing)');
    }
  });
});

describe('NOTIF-HEALTH-005: the notifications counters', () => {
  // @spec NOTIF-HEALTH-005, UI-ADMIN-HEALTH-003
  it.each([
    { key: 'noRecipient', notifications: { noRecipientLast24h: { count: 2, reasons: NO_RECIPIENT_REASONS }, staleEventsLast24h: 0, workClosedByReconcileLast24h: 0 }, count: 2 },
    { key: 'staleEvents', notifications: { noRecipientLast24h: { count: 0, reasons: [] }, staleEventsLast24h: 7, workClosedByReconcileLast24h: 0 }, count: 7 },
    { key: 'closedByReconcile', notifications: { noRecipientLast24h: { count: 0, reasons: [] }, staleEventsLast24h: 0, workClosedByReconcileLast24h: 5 }, count: 5 },
  ])('shows a non-zero $key counter as a warning and the zero counters without one', async ({ key, notifications, count }) => {
    await openHealth({ body: panel({ notifications }) });
    const block = section(/^Notifications/, '*');
    expect(block, 'a block headed Notifications').not.toBeNull();

    const warned = counterRow(block, COUNTERS[key]);
    expect(containsCount(warned, count), `the ${key} row shows ${count}`).toBe(true);
    expect(hasWarningTone(warned), `the ${key} row is in warning tone`).toBe(true);

    for (const [other, labelRe] of Object.entries(COUNTERS)) {
      if (other === key) continue;
      const quiet = counterRow(block, labelRe);
      expect(containsCount(quiet, 0), `the ${other} row shows 0`).toBe(true);
      expect(hasWarningTone(quiet), `the zero ${other} row has no warning tone`).toBe(false);
    }
  });

  // @spec NOTIF-HEALTH-005, UI-ADMIN-HEALTH-003
  it('shows no warning tone in the notifications block when every counter is zero', async () => {
    await openHealth();
    const block = section(/^Notifications/, '*');

    for (const [key, labelRe] of Object.entries(COUNTERS)) {
      const row = counterRow(block, labelRe);
      expect(containsCount(row, 0), `${key} shows 0`).toBe(true);
      expect(hasWarningTone(row), `${key} has no warning tone`).toBe(false);
    }
  });

  // @spec NOTIF-HEALTH-005, UI-DS-LABEL-001, UI-ADMIN-HEALTH-003
  it('lists the no-recipient reasons through NOTIFICATION_LEDGER_REASON_LABELS, never as raw keys', async () => {
    await openHealth({ body: panel({ notifications: { noRecipientLast24h: { count: 2, reasons: NO_RECIPIENT_REASONS }, staleEventsLast24h: 0, workClosedByReconcileLast24h: 0 } }) });
    const block = section(/^Notifications/, '*');
    const text = squash(block.textContent);

    for (const entry of NO_RECIPIENT_REASONS) {
      expect(text).toContain(NOTIFICATION_LEDGER_REASON_LABELS[entry.reason]);
      expect(text).not.toContain(entry.reason);
      expect(text).toContain(entry.entityId);
    }
  });
});

describe('the Jobs table', () => {
  // @spec UI-ADMIN-HEALTH-002
  it('shows each job with its outcome label, finish time and failure count, and Run now sends the run action with an Idempotency-Key', async () => {
    const body = panel();
    const page = await openHealth({ body });
    const rows = [...jobsSection().querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(body.jobs.length);
    const scan = jobRow('sla.scan');
    const text = squash(scan.textContent);
    expect(text).toContain(JOB_OUTCOME_LABELS.failed);
    expect(scan.querySelector(`time[datetime="${SCAN_FINISHED_AT}"]`)).not.toBeNull();
    expect([...scan.querySelectorAll('td')].map((td) => squash(td.textContent)), 'the failure count cell').toContain('3');
    expect(squash(jobRow('store.backup').textContent)).toContain(JOB_OUTCOME_LABELS.ok);

    await page.user.click(within(scan).getByRole('button', { name: 'Run now: sla.scan' }));
    const RUN_PATH = '/api/jobs/sla.scan/actions/run';
    await waitFor(() => expect(page.writes(RUN_PATH)).toHaveLength(1), FIND);
    expect(page.writes(RUN_PATH)[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('the job query parameter', () => {
  // @spec NOTIF-LINK-007, UI-ADMIN-HEALTH-004
  it('scrolls to and highlights the named job row, and no other row', async () => {
    await openHealth({ query: '?job=sla.scan' });

    const row = jobRow('sla.scan');
    await waitFor(() => expect(row.hasAttribute('data-highlighted')).toBe(true), FIND);
    await waitFor(() => expect(scrolled.some((el) => el === row || row.contains(el))).toBe(true), FIND);
    for (const other of ['store.backup', 'notifications.reconcile-work', 'iam.prune']) {
      expect(jobRow(other).hasAttribute('data-highlighted'), `${other} is not highlighted`).toBe(false);
    }
  });

  // @spec NOTIF-LINK-007, UI-ADMIN-HEALTH-005
  it.each(['health', 'no.such.job'])('opens the page top with no highlight and no warning for job=%s, which names no job', async (job) => {
    await openHealth({ query: `?job=${job}` });
    // Give a focus effect the time it would take to run.
    await new Promise((resolve) => setTimeout(resolve, 300));

    const rows = ['store.backup', 'sla.scan', 'notifications.reconcile-work', 'iam.prune'].map(jobRow);
    expect(rows.some((row) => row.hasAttribute('data-highlighted'))).toBe(false);
    expect(scrolled.some((el) => rows.some((row) => el === row || row.contains(el))), 'no job row is scrolled to').toBe(false);
    expect(within(mainRegion()).queryAllByRole('alert')).toHaveLength(0);
    expect(squash(mainRegion().textContent)).not.toMatch(/unknown job|no job named|job not found|does not exist/i);
  });
});

describe('the clock offset and store size readings', () => {
  // @spec UI-ADMIN-HEALTH-006
  it('reads the offset in whole seconds with a duration and direction from one minute on, and the size in KB or MB', async () => {
    expect(formatClockOffset(-5803009400)).toBe('-5803009 s (server 67d 3h behind this browser)');
    expect(formatClockOffset(90000)).toBe('90 s (server 2m ahead of this browser)');
    expect(formatClockOffset(1200)).toBe('1 s');
    expect(formatClockOffset(-400)).toBe('0 s');
    expect(formatClockOffset(undefined)).toBe('0 s');
    expect(formatStoreSize(182044)).toBe('178 KB');
    expect(formatStoreSize(1048576)).toBe('1.0 MB');
    expect(formatStoreSize(7912345)).toBe('7.5 MB');

    await openHealth();
    await waitFor(() => expect(squash(section(/^Server/).textContent)).toContain('178 KB'), FIND);
  });
});

describe('the demo clock section', () => {
  const DEMO_PATH = '/api/admin/demo-clock';
  const ADVANCE_PATH = '/api/admin/demo-clock/actions/advance';
  const FROZEN = '2026-10-08T16:00:00.000Z';
  const LATER = '2026-10-08T16:15:00.000Z';

  async function openWithDemo(demoReply) {
    const page = await openAdminScreen({
      hash: '#/admin/health',
      bootstrap: bootstrapInOrgZone(),
      handlers: {
        [`GET ${HEALTH_PATH}`]: reply(200, panel()),
        [`GET ${DEMO_PATH}`]: demoReply,
        [`POST ${ADVANCE_PATH}`]: reply(200, { data: { nowIso: LATER }, effects: { created: [], changed: [] }, meta: { storeEpoch: 'E1', storeRev: 2, auditEventIds: [], idempotentReplay: false } }),
      },
    });
    await waitFor(() => expect(page.fake.requestsTo('GET', DEMO_PATH).length).toBeGreaterThan(0), FIND);
    await waitFor(() => expect(jobRow('sla.scan')).not.toBeNull(), FIND);
    return page;
  }

  // @spec UI-ADMIN-HEALTH-009
  it('shows the server time in the organization zone and moves it forward 15 minutes with one advance action', async () => {
    const page = await openWithDemo(reply(200, { data: { nowIso: FROZEN, startedAtIso: FROZEN } }));
    await waitFor(() => expect(section(/^Demo clock/)).not.toBeNull(), FIND);
    const demo = section(/^Demo clock/);
    expect(demo.querySelector(`time[datetime="${FROZEN}"]`)).not.toBeNull();
    expect(squash(demo.textContent)).toContain(squash(formatDateTime(FROZEN, { timeZone: ORG_ZONE, variant: 'datetime' })));

    await page.user.click(within(demo).getByRole('button', { name: '+15 min' }));
    await waitFor(() => expect(page.writes(ADVANCE_PATH)).toHaveLength(1), FIND);
    expect(page.writes(ADVANCE_PATH)[0].body).toEqual({ minutes: 15 });
    expect(page.writes(ADVANCE_PATH)[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(section(/^Demo clock/).querySelector(`time[datetime="${LATER}"]`)).not.toBeNull(), FIND);
    expect(within(section(/^Demo clock/)).getByRole('button', { name: '+1 hour' })).toBeTruthy();
  });

  // @spec UI-ADMIN-HEALTH-009
  it('shows no Demo clock section when the server has no demo clock', async () => {
    await openWithDemo(replyError(404, 'NOT_FOUND', 'This page does not exist.'));
    expect(section(/^Demo clock/)).toBeNull();
  });
});
