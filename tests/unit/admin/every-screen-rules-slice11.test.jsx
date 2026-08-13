// The every-screen rules the slice-11 closure builds (design-system design,
// Page patterns: Content width, Record status in lists, Links in table cells,
// Definition lists): one status tag through its label map, underlined brand
// links in table cells, list pages that fill the content column, definition
// list pages capped at the reading width with their header inside the cap,
// and one term column width for every definition list of a page.
//
// Spec citations: UI-DS-PAGE-018, UI-DS-PAGE-019, UI-DS-PAGE-020 and
// UI-DS-PAGE-021 (design-system design, Page patterns, and the Decisions rows
// "Content width", "Record status in lists", "Links in table cells",
// "Definition list term column", "Feeds of cards and the content width" and
// "Home of the shared layout classes").
//
// DOM contract these tests read beside the design text: a status tag is
// `[data-slot="record-status"]`; the shared classes are the strings exported
// by src/ui/layout.js (CELL_LINK, TERM_COLUMNS, READING_WIDTH).
//
// Vitest project 'ui' (jsdom), real timers through openAdminScreen. Test data
// only: every name, code and ID is fictional.

import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CELL_LINK, READING_WIDTH, TERM_COLUMNS } from '../../../src/ui/layout.js';
import { DELETED_RECORD_LABEL } from '../../../src/ui/labels.js';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { CARE_NAVIGATORS, FIND, closeAdminScreen, mainRegion, openAdminScreen, squash } from '../../helpers/ui/admin-fixtures.js';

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

const classesOf = (text) => text.split(/\s+/).filter(Boolean);
const hasClasses = (el, text) => classesOf(text).every((c) => el.classList.contains(c));

/** Every status tag in main, once at least one has rendered. */
async function statusTags() {
  let tags = [];
  await waitFor(() => {
    tags = [...mainRegion().querySelectorAll('[data-slot="record-status"]')];
    expect(tags.length).toBeGreaterThan(0);
  }, FIND);
  return tags;
}

/** The status tag of the row (or card) holding `text`. */
function tagOf(text) {
  const rows = [...mainRegion().querySelectorAll('tr, li, [role="row"], [data-slot="card"]')].filter((el) => (el.textContent ?? '').includes(text));
  const row = rows.find((el) => !rows.some((other) => other !== el && el.contains(other)));
  return row?.querySelector('[data-slot="record-status"]') ?? null;
}

/** The element holding the routed page's h1, below main. */
function pageRoot() {
  const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
  let el = h1;
  while (el.parentElement && el.parentElement !== mainRegion() && !el.parentElement.matches('[data-routed-page]')) el = el.parentElement;
  return el;
}

describe('record status in lists', () => {
  // @spec UI-DS-PAGE-019
  it('shows an Active program as the neutral tag', async () => {
    await openAdminScreen({ hash: '#/programs' });
    await statusTags();
    const active = tagOf('HAVEN');
    expect(squash(active?.textContent)).toBe('Active');
    expect(active.className).toMatch(/\btext-text\b/);
    expect(active.className).not.toMatch(/\btext-muted\b/);
  });

  // @spec UI-DS-PAGE-019
  it('shows an Inactive program as the muted tag', async () => {
    await openAdminScreen({ hash: '#/programs?status=inactive' });
    await statusTags();
    const inactive = tagOf('SPARE');
    expect(squash(inactive?.textContent)).toBe('Inactive');
    expect(inactive.className).toMatch(/\btext-muted\b/);
  });

  // @spec UI-DS-PAGE-019
  it('shows a deleted record as the word Deleted struck through, in the same tag', async () => {
    const deleted = { ...structuredClone(CARE_NAVIGATORS.casey), deleted: { atIso: '2026-10-02T15:00:00.000Z', byUserId: null, reason: 'Entered twice by mistake.' } };
    await openAdminScreen({
      hash: '#/care-navigators?status=deleted',
      handlers: { 'GET /api/care-navigators': reply(200, { data: [deleted], meta: { storeEpoch: 'E', storeRev: 42, nextCursor: null, total: 1 } }) },
    });
    await statusTags();
    const tag = tagOf('Casey Lin');
    expect(squash(tag?.textContent)).toBe(DELETED_RECORD_LABEL);
    expect(tag.className).toMatch(/\bline-through\b/);
  });

  // @spec UI-DS-PAGE-019
  it.each(['#/care-navigators', '#/programs?tab=rubrics', '#/programs?tab=flags', '#/programs/HAVEN', '#/users'])('uses the same tag for every status cell of %s', async (hash) => {
    await openAdminScreen({ hash });
    const tags = await statusTags();
    for (const tag of tags) expect(['Active', 'Inactive', DELETED_RECORD_LABEL]).toContain(squash(tag.textContent));
    const cells = [...mainRegion().querySelectorAll('td')].filter((td) => ['Active', 'Inactive'].includes(squash(td.textContent)));
    for (const cell of cells) expect(cell.querySelector('[data-slot="record-status"]'), 'a status cell holds the tag').not.toBeNull();
  });

  // @spec UI-DS-PAGE-019
  it('uses the same tag on the narrow cards of a list', async () => {
    setViewportWidth(390);
    await openAdminScreen({ hash: '#/programs' });
    await statusTags();
    expect(squash(tagOf('HAVEN')?.textContent)).toBe('Active');
  });
});

describe('links in table cells', () => {
  // @spec UI-DS-PAGE-020
  it.each(['#/users', '#/programs', '#/care-navigators'])('draws every link in a list cell of %s as underlined brand text', async (hash) => {
    await openAdminScreen({ hash });
    let links = [];
    await waitFor(() => {
      links = [...mainRegion().querySelectorAll('td a[href]')];
      expect(links.length, 'cell links').toBeGreaterThan(0);
    }, FIND);
    for (const link of links) expect(hasClasses(link, CELL_LINK), `${squash(link.textContent)} ${link.className}`).toBe(true);
  });
});

describe('content width', () => {
  // @spec UI-DS-PAGE-018
  it('fills the content column on a list page', async () => {
    await openAdminScreen({ hash: '#/care-navigators' });
    await statusTags();
    expect(pageRoot().className, 'the Care Navigators list fills the column').not.toMatch(/\bmax-w-/);
  });

  // @spec UI-DS-PAGE-018
  it('caps a definition-list page at the reading width with its header inside the cap', async () => {
    await openAdminScreen({ hash: '#/settings' });
    await waitFor(() => expect(mainRegion().querySelectorAll('dl').length).toBeGreaterThan(1), FIND);
    const root = pageRoot();
    expect(hasClasses(root, READING_WIDTH), `Settings is capped at the reading width: ${root.className}`).toBe(true);
    expect(root.contains(within(mainRegion()).getByRole('heading', { level: 1 })), 'the header inside the cap').toBe(true);
    for (const dl of mainRegion().querySelectorAll('dl')) expect(dl.className, 'no card narrower than the cap').not.toMatch(/\bmax-w-/);
  });
});

describe('definition lists', () => {
  // @spec UI-DS-PAGE-021
  it.each(['#/settings', '#/programs/HAVEN'])('gives every definition list of %s one term column width', async (hash) => {
    await openAdminScreen({ hash });
    let lists = [];
    await waitFor(() => {
      lists = [...mainRegion().querySelectorAll('dl')];
      expect(lists.length, 'definition lists').toBeGreaterThan(0);
    }, FIND);
    for (const dl of lists) expect(hasClasses(dl, TERM_COLUMNS), dl.className).toBe(true);
  });
});
