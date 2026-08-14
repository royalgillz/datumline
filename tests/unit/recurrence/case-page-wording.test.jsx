// App-level tests of the slice-8 case page wording on
// src/recurrence/RecurrenceCasePage.jsx at #/recurrence/:id (sub-slice 8,
// area A1): the h1 as the case display label and the metadata line holding
// the stored RC- ID in monospace with Copy (decision G180); the Timeline and
// the Action log both newest first, each status entry phrased as an event
// through CASE_STATUS_EVENT_LABELS, and the header metadata as wrapping items
// with no separator of their own (decision G192); and the case-panel halves
// of UI-DS-LABEL-017 and 018: an action key in the case's allowedActions with
// no label is listed in the case action panel (section `case-actions`,
// decision G184) as "An action this version of Groundline does not support:
// {key}. Reload to update." and is never an enabled control.
//
// Staged under tests/_pending/slice8/unit/recurrence/; the sub-slice 8
// pre-flight moves it to tests/unit/recurrence/, so the relative imports below
// are written for that final place. The same pre-flight updates the "Opened:
// {status}", "{from} to {to}" and oldest-first action log assertions of
// tests/unit/recurrence/RecurrenceCasePage.test.jsx to this wording
// (UI-PAGE-RECUR-017 stays [x]).
//
// Expected behavior comes from docs/research/slice8/decisions-8.md (G180,
// G184, G192), docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page and its wording) and the design-system design
// (Formatting and Labels; IDs in monospace).
//
// Citations: UI-DS-LABEL-017 and 018 stay [ ] after slice 8 (their cross-page
// coverage is slice 11, decisions-6 G148). The new UI-PAGE-RECUR metadata spec
// (G180) and timeline spec (G192) and the UI-DS caseLabel and
// CASE_STATUS_EVENT_LABELS specs are written in the pre-flight; it adds their
// IDs to the @spec lines marked "pre-flight" below.
//
// Assumptions where no design fixes the detail: the Copy control's accessible
// name starts with "Copy"; the metadata line is the smallest element of the
// page header holding both the ID and the status; its items wrap as a
// flex-wrap row, the codebase's wrapping pattern.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CASE_STATUS_EVENT_LABELS, CASE_STATUS_LABELS, REQUIRED_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { mainRegion, pageH1s, pageHeader, squash, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import {
  AT,
  CASE_ID,
  CN_ID,
  CN_NAME,
  FLAG,
  LOG,
  ROUTE,
  caseRecord,
  caseSection,
  closeCasePage,
  historyCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const UNKNOWN_KEY = 'escalateToDirector';
const UNKNOWN_ENTRY = Object.freeze({ action: UNKNOWN_KEY, requires: Object.freeze({ note: true }), minLength: 10 });
const SEPARATOR = /^[·|/,]$/;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
});

/** The page header's "Copy case ID" button (the case ID itself shows only when a copy fails). */
function copyButton() {
  const header = pageHeader();
  return header ? (within(header).queryAllByRole('button', { name: 'Copy case ID' })[0] ?? null) : null;
}

/** The smallest element of the page header holding both the Copy case ID button and `statusText`. */
function metadataLine(statusText) {
  let node = copyButton();
  while (node && !squash(node.textContent).includes(squash(statusText))) node = node.parentElement;
  return node;
}

/** Text nodes in main that hold the case ID. */
function idTextNodes() {
  const walker = document.createTreeWalker(mainRegion(), NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.nodeValue ?? '').includes(CASE_ID)) hits.push(n);
  return hits;
}

/** The first `time[datetime]` of each list item of a case section, in document order. */
function itemTimes(sectionId) {
  return [...(caseSection(sectionId)?.querySelectorAll('li') ?? [])]
    .map((li) => li.querySelector('time[datetime]')?.getAttribute('datetime'))
    .filter(Boolean);
}

function isEnabled(el) {
  return !el.disabled && el.getAttribute('aria-disabled') !== 'true';
}

// ---------------------------------------------------------------------------

describe('the case header (G180)', () => {
  // @spec UI-PAGE-RECUR-002, MDATA-READ-028, UI-PAGE-RECUR-026, UI-DS-LABEL-044
  it.each(['qa_lead', 'ops_lead', 'program_director'])('names the case in the h1 by its display label for a one-program %s', async (role) => {
    await openCasePage({ role, record: caseRecord('routed', { allowedActions: role === 'program_director' ? [] : [LOG] }) });
    const h1s = pageH1s();
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe(squash(`${CN_NAME} · ${FLAG.code}`));
    expect(h1s[0].textContent).not.toContain(CASE_ID);
  });

  // @spec MDATA-READ-028, UI-DS-LABEL-044
  it('falls back to the careNavigatorId in the label when the bootstrap has no Care Navigator for the case', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }), careNavigators: [] });
    expect(squash(pageH1s()[0]?.textContent)).toBe(squash(`${CN_ID} · ${FLAG.code}`));
  });

  // Walkthrough S23: the stored RC- ID is reached through the copy action, not read in the header.
  // @spec UI-PAGE-RECUR-002, UI-DS-STYLE-003, UI-PAGE-RECUR-026
  it('offers the stored RC- ID only through a "Copy case ID" button on the metadata line, and shows it nowhere in main', async () => {
    expect(CASE_ID.startsWith('RC-')).toBe(true);
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });

    const line = metadataLine(label(CASE_STATUS_LABELS, 'action_logged'));
    expect(line, 'the metadata line').not.toBeNull();
    expect(pageH1s()[0].contains(line)).toBe(false);
    expect(idTextNodes(), 'no rendering of the ID in main').toEqual([]);

    const copy = within(line).getAllByRole('button', { name: /^Copy/ });
    expect(copy.map((b) => squash(b.textContent))).toEqual([squash('Copy case ID')]);
    const clipboard = stubClipboard();
    try {
      await act(async () => {
        fireEvent.click(copy[0]);
      });
      await settle(20);
      expect(clipboard.writeText).toHaveBeenCalledWith(CASE_ID);
      expect(idTextNodes(), 'a successful copy shows no ID').toEqual([]);
    } finally {
      clipboard.restore();
    }
  });

  // @spec UI-PAGE-RECUR-042
  it('shows "Could not copy. Case ID: {ID}" in monospace beside the button when the copy fails', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });
    const line = metadataLine(label(CASE_STATUS_LABELS, 'action_logged'));
    const previous = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(() => Promise.reject(new Error('denied'))) } });
    try {
      await act(async () => {
        fireEvent.click(copyButton());
      });
      await settle(20);
      expect(squash(line.textContent)).toContain(squash(`Could not copy. Case ID: ${CASE_ID}`));
      const shown = [...line.querySelectorAll('.font-mono')].filter((el) => squash(el.textContent) === CASE_ID && !el.closest('.sr-only'));
      expect(shown, 'the ID shown in monospace for selecting by hand').toHaveLength(1);
      const live = [...line.querySelectorAll('[aria-live="polite"]')].map((el) => squash(el.textContent));
      expect(live.some((t) => t.includes(squash(`Could not copy. Case ID: ${CASE_ID}`)))).toBe(true);
    } finally {
      if (previous) Object.defineProperty(window.navigator, 'clipboard', previous);
      else delete window.navigator.clipboard;
    }
  });

  // Walkthrough S23: on the page background the neutral badge read as loose grey text.
  // @spec UI-PAGE-RECUR-041
  it('shows the status as a bordered pill in the StatusPill shape and colours', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });
    const statusText = label(CASE_STATUS_LABELS, 'action_logged');
    const line = metadataLine(statusText);
    const pill = [...line.children].find((item) => squash(item.textContent) === squash(statusText));
    expect(pill, 'the status item').toBeTruthy();
    const classes = pill.className.split(/\s+/);
    for (const name of ['rounded-full', 'border', 'border-border', 'text-neutral-pill-fg', 'bg-neutral-pill-bg']) expect(classes, name).toContain(name);
  });

  // @spec UI-PAGE-RECUR-002, UI-PAGE-RECUR-026
  it('lays the metadata out as wrapping items, each its own element, with no separator item to start or end a line', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE] }) });
    const statusText = label(CASE_STATUS_LABELS, 'action_logged');
    const line = metadataLine(statusText);
    expect(line, 'the metadata line').not.toBeNull();
    expect(line.className).toContain('flex-wrap');

    const items = [...line.children];
    const itemOf = (matches) => items.findIndex((item) => matches(squash(item.textContent)));
    const indexes = [
      items.findIndex((item) => item.contains(copyButton())),
      itemOf((t) => t.includes(squash(statusText))),
      itemOf((t) => t.includes(squash(label(REQUIRED_ACTION_LABELS, 'formal_retraining')))),
      itemOf((t) => /Haven|HAVEN/.test(t)),
    ];
    for (const index of indexes) expect(index, 'each metadata value is an item of the line').toBeGreaterThanOrEqual(0);
    expect(new Set(indexes).size, 'one item per value').toBe(4);

    const separators = [
      ...items.filter((item) => SEPARATOR.test((item.textContent ?? '').trim())),
      ...[...line.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && SEPARATOR.test((n.nodeValue ?? '').trim())),
    ];
    expect(separators, 'no separator stands as an item of its own').toEqual([]);
  });
});

describe('the Timeline and the Action log (G192)', () => {
  // @spec UI-PAGE-RECUR-017, UI-PAGE-RECUR-027, UI-DS-LABEL-045
  it('lists the status changes newest first, each phrased as an event', async () => {
    const record = historyCase();
    await openCasePage({ role: 'program_director', record });

    const newestFirst = [...record.statusHistory].sort((a, b) => Date.parse(b.atIso) - Date.parse(a.atIso));
    expect(itemTimes('timeline')).toEqual(newestFirst.map((e) => e.atIso));
    const items = [...caseSection('timeline').querySelectorAll('li')];
    expect(items).toHaveLength(newestFirst.length);
    newestFirst.forEach((entry, i) => {
      expect(squash(items[i].textContent), entry.toStatus).toContain(squash(label(CASE_STATUS_EVENT_LABELS, entry.toStatus)));
    });
    expect(squash(items[0].textContent)).toContain(squash('Resolved'));
    expect(squash(items.at(-1).textContent)).toContain(squash('Case opened'));

    const text = squash(caseSection('timeline').textContent);
    expect(text).not.toContain(squash('Opened:'));
    for (const entry of record.statusHistory.filter((e) => e.fromStatus)) {
      expect(text).not.toContain(squash(`${label(CASE_STATUS_LABELS, entry.fromStatus)} to ${label(CASE_STATUS_LABELS, entry.toStatus)}`));
    }
  });

  // @spec UI-PAGE-RECUR-017, UI-PAGE-RECUR-027, UI-DS-LABEL-045
  it('phrases the adjustment below threshold as "Adjusted below threshold"', async () => {
    const record = caseRecord('adjusted_below_threshold');
    await openCasePage({ role: 'qa_lead', record });
    const items = [...caseSection('timeline').querySelectorAll('li')];
    expect(squash(items[0]?.textContent)).toContain(squash('Adjusted below threshold'));
    expect(squash(items.at(-1)?.textContent)).toContain(squash('Case opened'));
    expect(squash(caseSection('timeline').textContent)).not.toContain(squash(`${label(CASE_STATUS_LABELS, 'open')} to`));
  });

  // @spec UI-PAGE-RECUR-011, UI-PAGE-RECUR-027
  it('lists the action log newest first, as the Timeline is', async () => {
    await openCasePage({ role: 'program_director', record: historyCase() });
    const times = itemTimes('action-log');
    expect(times.length).toBeGreaterThan(4);
    for (let i = 1; i < times.length; i += 1) {
      expect(Date.parse(times[i - 1]), `entry ${i - 1} is not older than entry ${i}`).toBeGreaterThanOrEqual(Date.parse(times[i]));
    }
    expect(times[0]).toBe(AT.resolved);
    expect(times.at(-1)).toBe(AT.opened);
  });
});

describe('an action key the client has no label for, on the case panel', () => {
  let errorSpy;
  let warnSpy;
  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  const UNSUPPORTED = `An action this version of Groundline does not support: ${UNKNOWN_KEY}. Reload to update.`;

  function expectNoControlFor(root) {
    const controls = [...root.querySelectorAll('button, a[href], input, textarea, select, [role="radio"], [role="button"], [role="menuitem"]')];
    for (const control of controls.filter(isEnabled)) {
      const name = `${control.textContent ?? ''} ${control.getAttribute('aria-label') ?? ''} ${control.getAttribute('value') ?? ''}`;
      expect(name, 'no enabled control for the unknown key').not.toContain(UNKNOWN_KEY);
      expect(name, 'no enabled control for an unknown label').not.toContain('Unknown (');
    }
  }

  // @spec UI-DS-LABEL-017, UI-DS-LABEL-018
  it('lists it in the case action panel as unsupported, beside the actions it can offer', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('action_logged', { allowedActions: [LOG, ROUTE, UNKNOWN_ENTRY] }) });
    const panel = caseSection('case-actions');
    expect(panel, 'the case action panel').not.toBeNull();
    expect(squash(panel.textContent)).toContain(squash(UNSUPPORTED));
    expect(within(panel).getAllByRole('radio'), 'only the two labelled actions are cards').toHaveLength(2);
    expect(within(panel).queryByRole('radio', { name: new RegExp(UNKNOWN_KEY) })).toBeNull();
    expectNoControlFor(mainRegion());
  });

  // @spec UI-DS-LABEL-017, UI-DS-LABEL-018
  it('renders no enabled control when it is the only key the case offers', async () => {
    await openCasePage({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [UNKNOWN_ENTRY] }) });
    const panel = caseSection('case-actions');
    expect(panel, 'the case action panel').not.toBeNull();
    expect(squash(panel.textContent)).toContain(squash(UNSUPPORTED));
    expect(within(panel).queryAllByRole('radio')).toEqual([]);
    expectNoControlFor(mainRegion());
  });
});
