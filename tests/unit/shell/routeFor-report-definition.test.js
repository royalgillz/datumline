// Links to report definitions (sub-slice 11b, area B1, decision G281):
// `routeFor` gains the entity type `report_definition`, which opens the
// report page `#/reports/{id}` (the Administrator reaches the builder from
// there), and the top-bar SaveStatus maps DATA's collection
// `reportDefinitions` to that type, so a conflicted or failed
// report-definition intent links to its report and reads its action through
// REPORT_DEFINITION_ACTION_LABELS (G280), never the evaluation's flat
// ACTION_LABELS.
//
// //
// Expected behavior comes from:
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
//     (Entity links: routeFor, EntityLink; Save Status and Live Status) and
//     UI-NAV-LINK-011, 012, 014 and 015 (unknown type, capability check,
//     missing id, `extra.compare` ignored by every type but evaluation),
//     UI-NAV-ROUTE-015 (`#/reports/:id`, `reports.read`), UI-NAV-SAVE-010;
//   - decisions G280 and G281 in docs/research/slice11/decisions-11.md.
//
// Spec citations: UI-NAV-LINK-018 (routeFor type report_definition),
// UI-NAV-SAVE-019 (the save-status link and action label of a
// report-definition intent) and UI-DS-LABEL-062
// (REPORT_DEFINITION_ACTION_LABELS).
//
// Vitest project 'ui' (jsdom). Plain .js, so the SaveStatus tree is built
// with createElement. Test data only: every ID and name is fictional.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/app/session.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { SaveStatus } from '@/shell/SaveStatus.jsx';
import { PreviewRouterProvider } from '@/shell/router.jsx';
import { matchRoute, resolveEntityHref, routeFor } from '@/shell/routes.js';
import { REPORT_DEFINITION_ACTION_LABELS } from '@/ui/labels.js';
import { ToastProvider } from '@/ui/Toast.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { resetBrowserState } from '../helpers/shell.jsx';
import { ROLE_KEYS } from '../helpers/routing.jsx';
import { BOOTSTRAP, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';

const RPD_ID = 'RPD-01JA4M3Z8K0000000000000031';
const RPD_ID_B = 'RPD-01JA4M3Z8K0000000000000032';
const REPORT_HREF = `#/reports/${RPD_ID}`;
const READERS = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const NOW_ISO = '2026-12-04T17:03:00.000Z';

const textOf = (element) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('routeFor: type report_definition', () => {
  // @spec UI-NAV-ROUTE-015, UI-NAV-LINK-018
  it('opens the report page #/reports/{id}', () => {
    const href = routeFor({ type: 'report_definition', id: RPD_ID });
    expect(href).toBe(REPORT_HREF);
    const match = matchRoute(href);
    expect(match.routeId).toBe('report');
    expect(match.params.id).toBe(RPD_ID);
  });

  // @spec UI-NAV-LINK-014, UI-NAV-LINK-018
  it.each([[undefined], [null], ['']])('returns null for a report_definition reference whose id is %p', (id) => {
    expect(routeFor({ type: 'report_definition', id })).toBeNull();
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-018
  it('URL-encodes the id and ignores extra.compare', () => {
    expect(routeFor({ type: 'report_definition', id: 'RPD-A/B C' })).toBe('#/reports/RPD-A%2FB%20C');
    expect(routeFor({ type: 'report_definition', id: RPD_ID, extra: { compare: 3 } })).toBe(REPORT_HREF);
  });

  // @spec UI-NAV-LINK-012, UI-NAV-LINK-018
  it('links for every reports.read role and renders plain text for QAS and Operational Personnel', () => {
    const ref = { type: 'report_definition', id: RPD_ID };
    for (const role of ROLE_KEYS) {
      const expected = READERS.includes(role) ? REPORT_HREF : null;
      expect(resolveEntityHref(ref, capabilitiesFor(role)), role).toBe(expected);
    }
  });
});

// ---------------------------------------------------------------------------
// SaveStatus: DATA's entityRef { collection: 'reportDefinitions', id }

const ADMIN = Object.freeze({ id: 'USR-01JA4M3Z8K0000000000000008', name: 'Test Administrator', role: 'administrator', programCodes: [] });

function failedIntent(overrides) {
  return Object.freeze({
    action: 'update',
    entityRef: { collection: 'reportDefinitions', id: RPD_ID },
    state: 'failed',
    code: 'INTERNAL_ERROR',
    httpStatus: 500,
    message: 'Groundline hit an unexpected error. Try again.',
    requestId: 'req-rpd-0101',
    atIso: NOW_ISO,
    retryable: false,
    ...overrides,
  });
}

/** A boot double with the surface useShellBoot() reads and the intents module the popover calls. */
function fakeBoot(intents) {
  const snapshot = Object.freeze({
    state: 'ready',
    user: ADMIN,
    branding: null,
    bootstrap: { ...BOOTSTRAP.data, user: { ...ADMIN, capabilities: [...capabilitiesFor('administrator')] } },
    failure: null,
    stillLoading: false,
    nextHealthCheckAtIso: null,
    userSwitched: null,
    loadStatus: Object.freeze({ state: 'loaded', lastLoadedAtIso: NOW_ISO, lastFailure: null }),
    saveStatus: Object.freeze({ state: 'failed', lastSavedAtIso: NOW_ISO, intents: Object.freeze({ ...intents }) }),
    liveStatus: Object.freeze({ state: 'live', lastConfirmedAtIso: NOW_ISO, storeEpoch: STORE_EPOCH, storeRev: 42, isLeader: true, stale: false, serverOffsetMs: 0 }),
  });
  return {
    intents: {
      send: vi.fn(),
      submit: vi.fn(),
      retry: vi.fn((key) => ({ key, promise: Promise.resolve({}) })),
      discard: vi.fn(),
      review: vi.fn(),
      markShown: vi.fn(),
      registerHandlers: vi.fn(() => () => {}),
      pendingForSignOut: vi.fn(() => []),
    },
    notifications: null,
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    onLiveEvent: () => () => {},
  };
}

function renderSaveStatus(boot) {
  return render(
    h(
      SessionProvider,
      { user: ADMIN, capabilities: capabilitiesFor('administrator'), boot, state: 'ready' },
      h(PreviewRouterProvider, { initialPath: '#/reports' }, h(ToastProvider, null, h(TooltipProvider, null, h(SaveStatus)))),
    ),
  );
}

async function openFailedPopover() {
  const user = userEvent.setup();
  await act(async () => {
    await user.click(screen.getByRole('button', { name: /Not saved/ }));
  });
  return screen.findByRole('dialog');
}

/** The popover entry holding the request ID. */
function entryOf(dialog, requestId) {
  return within(dialog).getByText(requestId).closest('li');
}

beforeEach(() => {
  resetBrowserState();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW_ISO));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SaveStatus: a report-definition intent', () => {
  // @spec UI-NAV-SAVE-010, UI-DS-LABEL-001, UI-NAV-SAVE-019, UI-DS-LABEL-062
  it('links a reportDefinitions reference to #/reports/{id} and names publish by REPORT_DEFINITION_ACTION_LABELS', async () => {
    renderSaveStatus(fakeBoot({ k1: failedIntent({ action: 'publish', requestId: 'req-rpd-0201' }) }));
    const dialog = await openFailedPopover();
    const entry = entryOf(dialog, 'req-rpd-0201');
    const link = entry.querySelector('a[href]');
    expect(link, 'a record link').toBeTruthy();
    expect(link.getAttribute('href').endsWith(REPORT_HREF)).toBe(true);
    expect(textOf(link)).toBe(RPD_ID);
    expect(textOf(entry)).toContain(REPORT_DEFINITION_ACTION_LABELS.publish);
    expect(textOf(dialog)).not.toContain('Unknown');
    expect(textOf(dialog)).not.toContain('New evaluation');
  });

  // @spec UI-NAV-SAVE-010, UI-DS-LABEL-001, UI-NAV-SAVE-019, UI-DS-LABEL-062
  it('reads a report-definition update and each lifecycle action from its own map, never the evaluation labels', async () => {
    const actions = ['update', 'archive', 'unarchive', 'delete', 'restore'];
    const intents = Object.fromEntries(
      actions.map((action, i) => [`k${i}`, failedIntent({ action, requestId: `req-rpd-03${i}`, entityRef: { collection: 'reportDefinitions', id: i === 0 ? RPD_ID : RPD_ID_B } })]),
    );
    renderSaveStatus(fakeBoot(intents));
    const dialog = await openFailedPopover();
    actions.forEach((action, i) => {
      const text = textOf(entryOf(dialog, `req-rpd-03${i}`));
      expect(text, action).toContain(REPORT_DEFINITION_ACTION_LABELS[action]);
    });
    expect(textOf(dialog)).not.toContain('Unknown');
  });
});
