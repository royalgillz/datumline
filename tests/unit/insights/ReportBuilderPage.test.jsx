// The Report Builder, src/insights/ReportBuilderPage.jsx registered as
// PAGE_COMPONENTS `reports.builder` for #/reports/builder and
// #/reports/builder?id={RPD id} (build slice 11, sub-slice 11b, area B7;
// decisions G277, G278 and G283 in docs/research/slice11/decisions-11.md).
//
// The Administrator edits a report definition's working draft on a full page
// (not a Sheet): name, a description Textarea, the audience RadioGroup,
// program and encounter-type Comboboxes, statuses and classifications, the
// period kind as a SegmentedControl, the grouping, the metric picker offering
// BUILDER_METRICS[groupBy], the chart type RadioGroup, a "Preview as" picker
// of active users in the audience role, a live preview pane that runs the
// unsaved working draft on the server, and the lifecycle buttons (Save draft,
// Publish, Archive, Unarchive, Delete) sent as intents with an
// Idempotency-Key and the record's baseVersion. Field errors of a 422 show
// beside each field with an error summary; a STALE_VERSION answer shows the
// conflict banner. A live-update refetch re-runs only the preview and never
// replaces the form's local state.
//
// Expected behavior comes from:
//   - docs/intent/reporting/reporting-design.md, Custom Report Builder:
//     Report definition record (working draft fields), Lifecycle (which action
//     applies from which status), Validation (422 paths under workingDraft),
//     Builder metrics (the allow-list per grouping; care_navigator and qas
//     allow only `table`), Visibility and running (Builder preview body
//     `{ definition, previewAsUserId? }`, an active user of the audience role),
//     and Live updates and caching ("A refetch never replaces a report
//     definition being edited in the builder ... only its preview re-runs");
//   - docs/intent/reporting/reporting-specs.md RPT-DEF-019, RPT-DEF-020 and
//     RPT-CALC-011;
//   - docs/intent/data-platform/data-platform-design.md (intents carry an
//     Idempotency-Key and baseVersion; `409 STALE_VERSION` with
//     `error.details.latest`; `error.fields` maps a path to its message);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-FORM-007 (Textarea for multiline fields), FORM-023 (Combobox for
//     searchable lists), A11Y-002 (RadioGroup or SegmentedControl for an
//     exclusive choice shown at once), A11Y-018 and 019 (field errors beside
//     each field and a summary linking to each), PAGE-005 (the builder is the
//     recorded exception: a full page, not a Sheet; G277), cited per G256;
//   - RPT-SCREEN-013 to 020 (reporting design, Report screens: the report
//     builder) and UI-NAV-ROUTE-043 (the builder's `id` query; the first save
//     of a new draft replaces the address, keeping the form mounted).
//
// DOM contract these tests read beside the design text (G277):
//   - field names: "Name" (textbox), "Description" (textarea), "Audience"
//     (radiogroup), "Programs" and "Encounter types" (Combobox triggers),
//     "Period" (radiogroup: the period kind), "Group by" (a Select or a
//     radiogroup), "Chart type" (radiogroup), "Add metric" (a Combobox or
//     Select whose options are named by the catalog labels) and "Preview as"
//     (a Combobox or Select whose options are user names); option and radio
//     names come from the G280 label maps;
//   - the preview pane is a region named "Preview";
//   - the lifecycle buttons are named "Save draft", "Publish", "Archive",
//     "Unarchive" and "Delete"; Archive and Delete may ask for confirmation in
//     a dialog whose confirming button starts with the same word;
//   - the 422 summary's links each hold the failing field's message;
//   - the STALE_VERSION banner's text mentions that the report was changed.
//
// Vitest project 'ui' (jsdom), real timers. Roles: Administrator (the other
// five roles meet the route guard in report-builder-guard.test.jsx). Test data
// only: every name and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { METRICS } from '../../../src/domain/metrics.js';
import { BUILDER_METRICS } from '../../../src/domain/metrics/report.js';
import {
  label,
  REPORT_AUDIENCE_LABELS,
  REPORT_CHART_TYPE_LABELS,
  REPORT_GROUP_BY_LABELS,
  REPORT_PERIOD_KIND_LABELS,
} from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { changeEvent, eventSourceTarget, heartbeatEvent, resyncEvent } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY_USERS } from '../../helpers/ui/work-item-fixtures.js';
import {
  closeReportBoot,
  DEFINITIONS_PATH,
  FIND,
  nameOf,
  REPORT_DEFINITIONS_FIXTURE as D,
  reportBoot,
  RUN_PATH,
} from '../../helpers/ui/report-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CHART_TYPES = Object.freeze(['table', 'metric_cards', 'classification_bar', 'bar', 'line']);
const FILTER_KEYS = Object.freeze(['classifications', 'encounterTypeIds', 'period', 'programCodes', 'statuses']);
const CONTROL_ROLES = Object.freeze(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'switch', 'radiogroup', 'group', 'spinbutton', 'button']);

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const mainRegion = () => document.getElementById('main-content') ?? document.querySelector('main');
const inMain = () => within(mainRegion());
const builderHash = (id) => `#/reports/builder?id=${id}`;
const editPath = (id) => `${DEFINITIONS_PATH}/${id}`;
const actionPath = (id, action) => `${DEFINITIONS_PATH}/${id}/actions/${action}`;

const nameField = () => inMain().getByRole('textbox', { name: /^Name/ });
const descriptionField = () => inMain().getByLabelText(/^Description/);

/** Every directory user the fake answers to a GET /api/users, filtered by `role` and `status` when the query names them. */
function usersResponder(request, params) {
  const users = Object.values(DIRECTORY_USERS)
    .filter((u) => !params.get('role') || params.get('role').split(',').includes(u.role))
    .filter((u) => !params.get('status') || params.get('status').split(',').includes(u.status))
    .map((u) => ({ ...u, programCodes: [...u.programCodes] }));
  return reply(200, { data: users, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: users.length } });
}

/** Open the builder as the Administrator at `hash`, with the user directory scripted. */
async function openBuilder({ hash = builderHash(D.changed.id), responses = {} } = {}) {
  return reportBoot({ role: 'administrator', hash, responses: { 'GET /api/users': usersResponder, ...responses } });
}

/** Wait until the builder shows `definition`'s working draft. */
async function loaded(definition) {
  await waitFor(() => expect(nameField()).toHaveValue(definition.workingDraft.name), FIND);
}

/** The run queries the builder sent with a working draft (the preview). */
function previewRuns(page) {
  return page.requests('POST', RUN_PATH).filter((r) => r.body && r.body.definition);
}

/** The reads of report definitions (the list and every single read). */
function definitionReads(page) {
  return page.fake.requests.filter((r) => r.method === 'GET' && (r.path === DEFINITIONS_PATH || r.path.startsWith(`${DEFINITIONS_PATH}/`)));
}

/** Replace the text of `field` with `text`. */
async function typeInto(user, field, text) {
  await user.clear(field);
  await user.type(field, text);
}

/** Replace the text of `field` with `text` in one paste: one re-render instead of one per keystroke. */
async function pasteInto(user, field, text) {
  await user.clear(field);
  await user.click(field);
  await user.paste(text);
}

/** The grouping control: a radiogroup or a Select or Combobox trigger named "Group by". */
function groupByControl() {
  return inMain().queryByRole('radiogroup', { name: /^Group by/ }) ?? inMain().getByRole('combobox', { name: /^Group by/ });
}

/** Whether `control` (a radiogroup, or a Select or Combobox trigger) offers a choice named `name`; leaves it closed. */
async function offers(user, control, name) {
  if (control.getAttribute('role') === 'radiogroup') return within(control).queryByRole('radio', { name }) !== null;
  await user.click(control);
  const option = screen.queryByRole('option', { name });
  await user.keyboard('{Escape}');
  return option !== null;
}

/** The option names a Select or Combobox trigger offers; leaves it closed. */
async function optionNames(user, control) {
  await user.click(control);
  const names = screen.queryAllByRole('option').map((option) => squash(option.textContent));
  await user.keyboard('{Escape}');
  return names;
}

/** Choose `name` in `control` (a radiogroup, or a Select or Combobox trigger). */
async function choose(user, control, name) {
  if (control.getAttribute('role') === 'radiogroup') {
    await user.click(within(control).getByRole('radio', { name }));
    return;
  }
  await user.click(control);
  await user.click(await screen.findByRole('option', { name }, FIND));
}

const metricPicker = () => inMain().getByRole('combobox', { name: /^Add metric/ });
const previewAsPicker = () => inMain().getByRole('combobox', { name: /^Preview as/ });

/** A lifecycle button in main that is present and enabled, or null. */
function enabledAction(name) {
  const button = inMain().queryByRole('button', { name: new RegExp(`^${name}\\b`) });
  return button && !button.disabled && button.getAttribute('aria-disabled') !== 'true' ? button : null;
}

/** Click a lifecycle button, then the confirming button of a dialog when one opens. */
async function runAction(user, name) {
  const button = enabledAction(name);
  expect(button, `an enabled "${name}" button`).not.toBeNull();
  await user.click(button);
  const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1);
  if (dialog) await user.click(within(dialog).getByRole('button', { name: new RegExp(`^${name}\\b`) }));
}

/** The text of every element `control` names in aria-describedby. */
function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => squash(document.getElementById(id)?.textContent))
    .join(' ');
}

/** Open the live stream and confirm it with a heartbeat. */
async function openStream(page) {
  let source;
  await waitFor(() => {
    source = page.sources.live().find((s) => eventSourceTarget(s).path === '/api/events');
    if (!source) throw new Error('the live stream is not open');
  }, FIND);
  await act(async () => {
    source.open();
    source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  await page.settle();
  return source;
}

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeReportBoot();
  page = undefined;
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the builder form', () => {
  // @spec UI-DS-PAGE-005, UI-DS-FORM-007, UI-DS-FORM-023, UI-DS-A11Y-002, RPT-SCREEN-013
  it('opens an existing definition as a full page with its working draft in a Textarea, Comboboxes, RadioGroups and a SegmentedControl', async () => {
    page = await openBuilder();
    await loaded(D.changed);

    const main = mainRegion();
    expect(main.querySelectorAll('h1')).toHaveLength(1);
    expect(nameField().closest('[role="dialog"], [data-slot="sheet"]'), 'the form is on the page, not in a Sheet').toBeNull();
    expect(document.querySelector('[role="dialog"]'), 'no overlay is open').toBeNull();
    expect(page.requests('GET', editPath(D.changed.id)).length + page.requests('GET', DEFINITIONS_PATH).length, 'the definition was read').toBeGreaterThan(0);

    const description = descriptionField();
    expect(description.tagName).toBe('TEXTAREA');
    expect(description).toHaveValue(D.changed.workingDraft.description);

    for (const name of [/^Programs?/, /^Encounter types?/]) {
      const trigger = inMain().getByRole('combobox', { name });
      expect(trigger.getAttribute('data-slot'), `${name} is a Combobox`).toBe('combobox-trigger');
    }

    const audience = inMain().getByRole('radiogroup', { name: /^Audience/ });
    expect(within(audience).getByRole('radio', { name: label(REPORT_AUDIENCE_LABELS, 'qa_lead') })).toBeChecked();

    const period = inMain().getByRole('radiogroup', { name: /^Period/ });
    expect(within(period).getByRole('radio', { name: label(REPORT_PERIOD_KIND_LABELS, 'relative') })).toBeChecked();
    expect(within(period).getByRole('radio', { name: label(REPORT_PERIOD_KIND_LABELS, 'fixed') })).not.toBeChecked();

    const chart = inMain().getByRole('radiogroup', { name: /^Chart type/ });
    for (const type of CHART_TYPES) expect(within(chart).getByRole('radio', { name: label(REPORT_CHART_TYPE_LABELS, type) })).toBeInTheDocument();
    expect(within(chart).getByRole('radio', { name: label(REPORT_CHART_TYPE_LABELS, 'table') })).toBeChecked();
  });

  // @spec RPT-DEF-019
  it('offers no Care Navigator filter: no control names a Care Navigator and no preview body carries a Care Navigator filter', async () => {
    page = await openBuilder();
    await loaded(D.changed);
    await waitFor(() => expect(previewRuns(page).length).toBeGreaterThan(0), FIND);

    const main = mainRegion();
    const careNavigatorControls = CONTROL_ROLES.flatMap((role) => within(main).queryAllByRole(role, { name: /care navigator/i }));
    expect(careNavigatorControls.map((el) => `${el.getAttribute('role') ?? el.tagName}: ${squash(el.textContent)}`)).toEqual([]);
    expect(within(main).queryAllByLabelText(/care navigator/i).filter((el) => el.getAttribute('role') !== 'radio')).toEqual([]);

    for (const run of previewRuns(page)) {
      expect(Object.keys(run.body.definition.filters).sort()).toEqual(FILTER_KEYS);
    }
  });

  // @spec RPT-DEF-020
  it('offers grouping by Care Navigator, and with it only the table chart and the Care Navigator metric allow-list', async () => {
    page = await openBuilder();
    await loaded(D.changed);

    const careNavigator = label(REPORT_GROUP_BY_LABELS, 'care_navigator');
    expect(await offers(page.user, groupByControl(), careNavigator), 'the Care Navigator grouping').toBe(true);
    await choose(page.user, groupByControl(), careNavigator);

    const chart = inMain().getByRole('radiogroup', { name: /^Chart type/ });
    const table = within(chart).getByRole('radio', { name: label(REPORT_CHART_TYPE_LABELS, 'table') });
    expect(table).toBeEnabled();
    for (const type of CHART_TYPES.filter((t) => t !== 'table')) {
      const radio = within(chart).queryByRole('radio', { name: label(REPORT_CHART_TYPE_LABELS, type) });
      if (radio) expect(radio, `${type} is not offered with the Care Navigator grouping`).toBeDisabled();
    }

    const offered = await optionNames(page.user, metricPicker());
    for (const key of BUILDER_METRICS.care_navigator) expect(offered, key).toContain(METRICS[key].label);
    const notAllowed = Object.keys(METRICS).filter((key) => !BUILDER_METRICS.care_navigator.includes(key));
    for (const key of notAllowed) expect(offered, `${key} is not in the Care Navigator allow-list`).not.toContain(METRICS[key].label);
  });

  // @spec RPT-SCREEN-014
  it('offers in the metric picker exactly the allow-list of the chosen grouping', async () => {
    page = await openBuilder();
    await loaded(D.changed);

    for (const groupBy of ['qas', 'rubric', 'program']) {
      await choose(page.user, groupByControl(), label(REPORT_GROUP_BY_LABELS, groupBy));
      const offered = await optionNames(page.user, metricPicker());
      const expected = BUILDER_METRICS[groupBy].map((key) => METRICS[key].label);
      expect(offered.filter((name) => Object.values(METRICS).some((m) => m.label === name)).sort(), groupBy).toEqual([...expected].sort());
    }
  });
});

describe('the live preview', () => {
  // @spec RPT-SCREEN-015
  it('runs the working draft from the form, shows its rows, and previews as an active user of the audience role', async () => {
    page = await openBuilder();
    await loaded(D.changed);

    await waitFor(() => expect(previewRuns(page).length).toBeGreaterThan(0), FIND);
    const first = previewRuns(page)[0];
    expect(first.body.definition).toEqual(D.changed.workingDraft);
    expect(first.body.definitionId, 'a preview names no stored definition').toBeUndefined();
    expect(first.body.publishedVersion).toBeUndefined();

    const preview = inMain().getByRole('region', { name: /^Preview/ });
    await waitFor(() => expect(squash(preview.textContent)).toContain('Harbor'), FIND);
    expect(squash(preview.textContent)).toContain('Haven');

    const people = await optionNames(page.user, previewAsPicker());
    expect(people).toEqual(expect.arrayContaining([DIRECTORY_USERS.qaLead.name, DIRECTORY_USERS.qaLeadTwo.name]));
    for (const other of [DIRECTORY_USERS.opsPersonnel, DIRECTORY_USERS.qas, DIRECTORY_USERS.inactiveQas]) {
      expect(people, `${other.name} is not a ${D.changed.workingDraft.audience}`).not.toContain(other.name);
    }

    await choose(page.user, previewAsPicker(), DIRECTORY_USERS.qaLeadTwo.name);
    await waitFor(() => expect(previewRuns(page).at(-1).body.previewAsUserId).toBe(DIRECTORY_USERS.qaLeadTwo.id), FIND);
    expect(previewRuns(page).at(-1).body.definition).toEqual(D.changed.workingDraft);
  });

  // @spec RPT-CALC-011
  it('re-runs only the preview on a change event and keeps the typed form state, even when the stored definition changed', async () => {
    page = await openBuilder();
    await loaded(D.changed);
    const source = await openStream(page);

    const typedName = 'Weekly quality by program, edited here';
    const typedDescription = 'Typed in the builder and not yet saved.';
    await pasteInto(page.user, nameField(), typedName);
    await pasteInto(page.user, descriptionField(), typedDescription);
    await waitFor(() => expect(previewRuns(page).at(-1).body.definition.name).toBe(typedName), FIND);
    await waitFor(() => expect(previewRuns(page).at(-1).body.definition.description).toBe(typedDescription), FIND);

    // Another session renames the stored definition; the change reaches this tab.
    const stored = page.server.definitions.get(D.changed.id);
    page.server.definitions.set(D.changed.id, {
      ...stored,
      version: stored.version + 1,
      workingDraft: { ...stored.workingDraft, name: 'Renamed in another session', description: 'Changed elsewhere.' },
    });
    const readsBefore = definitionReads(page).length;
    const runsBefore = previewRuns(page).length;
    const { payload, id } = changeEvent(43, [
      { collection: 'reportDefinitions', id: D.changed.id, version: stored.version + 1, op: 'updated' },
      { collection: 'evaluations', id: 'EV-01JA4M3Z8K0000000000000901', version: 3, op: 'updated' },
    ]);
    await act(async () => {
      source.emit('change', payload, { id });
    });

    await waitFor(() => expect(previewRuns(page).length).toBeGreaterThan(runsBefore), { timeout: 8000 });
    await page.settle();
    expect(nameField()).toHaveValue(typedName);
    expect(descriptionField()).toHaveValue(typedDescription);
    expect(previewRuns(page).at(-1).body.definition.name, 'the preview runs the local form state').toBe(typedName);
    expect(definitionReads(page).length, 'no definition read replaces the form').toBe(readsBefore);
  });

  // @spec RPT-CALC-011
  it('re-runs only the preview on a resync and keeps the typed form state', async () => {
    page = await openBuilder();
    await loaded(D.changed);
    const source = await openStream(page);

    const typedName = 'Quality by program after resync';
    await typeInto(page.user, nameField(), typedName);
    await waitFor(() => expect(previewRuns(page).at(-1).body.definition.name).toBe(typedName), FIND);

    const readsBefore = definitionReads(page).length;
    const runsBefore = previewRuns(page).length;
    await act(async () => {
      source.emit('resync', resyncEvent('gap', { storeRev: 50 }));
    });

    await waitFor(() => expect(previewRuns(page).length).toBeGreaterThan(runsBefore), { timeout: 8000 });
    await page.settle();
    expect(nameField()).toHaveValue(typedName);
    expect(previewRuns(page).at(-1).body.definition.name).toBe(typedName);
    expect(definitionReads(page).length, 'no definition read replaces the form').toBe(readsBefore);
  });
});

describe('the lifecycle buttons', () => {
  // @spec RPT-SCREEN-016
  it.each([
    ['a never-published draft', D.draft, ['Save draft', 'Publish', 'Delete']],
    ['a published definition', D.changed, ['Save draft', 'Publish', 'Archive']],
    ['an archived definition', D.archived, ['Save draft', 'Unarchive']],
  ])('offers on %s only the actions its status allows', async (_, definition, expected) => {
    page = await openBuilder({ hash: builderHash(definition.id) });
    await loaded(definition);
    const offered = ['Save draft', 'Publish', 'Archive', 'Unarchive', 'Delete'].filter((name) => enabledAction(name));
    expect(offered).toEqual(expected);
  });

  // @spec RPT-SCREEN-024
  it('draws Publish unavailable with its reason while a published definition has nothing new to publish, and enables it once the form changes', async () => {
    page = await openBuilder({ hash: builderHash(D.review.id) });
    await loaded(D.review);

    const publish = inMain().getByRole('button', { name: /^Publish\b/ });
    expect(enabledAction('Publish'), 'Publish is drawn but unavailable').toBeNull();
    expect(squash(mainRegion().textContent)).toContain('Nothing new to publish');

    await pasteInto(page.user, nameField(), 'Critical failures by program, renamed');
    await waitFor(() => expect(enabledAction('Publish')).not.toBeNull(), FIND);
  });

  // @spec RPT-SCREEN-024
  it('answers a 409 NOTHING_TO_PUBLISH with an info notice and leaves no failure in the save status', async () => {
    page = await openBuilder({
      responses: {
        [`POST ${actionPath(D.changed.id, 'publish')}`]: replyError(409, 'NOTHING_TO_PUBLISH', 'The working draft equals version 2, so there is nothing to publish.', { latestPublishedVersion: 2 }),
      },
    });
    await loaded(D.changed);

    await runAction(page.user, 'Publish');

    await waitFor(() => expect(squash(mainRegion().textContent)).toContain('Nothing new to publish'), FIND);
    expect(squash(mainRegion().textContent)).not.toContain('The change was not saved');
    await page.settle();
    expect(squash(document.querySelector('header')?.textContent), 'the top bar keeps no "Not saved"').not.toContain('Not saved');
  });

  // @spec RPT-SCREEN-017
  it('saves the typed working draft through the update intent with baseVersion and an Idempotency-Key', async () => {
    page = await openBuilder();
    await loaded(D.changed);

    const typedName = 'Weekly quality by program, saved';
    await typeInto(page.user, nameField(), typedName);
    await runAction(page.user, 'Save draft');

    await waitFor(() => expect(page.actions(D.changed.id, 'update')).toHaveLength(1), FIND);
    const [sent] = page.actions(D.changed.id, 'update');
    expect(sent.body.baseVersion).toBe(D.changed.version);
    expect(sent.body.workingDraft).toEqual({ ...D.changed.workingDraft, name: typedName });
    expect(typeof sent.headers['idempotency-key']).toBe('string');
    expect(sent.headers['idempotency-key'].length).toBeGreaterThan(0);
  });

  // @spec RPT-SCREEN-017
  it.each([
    ['Publish', 'publish', D.changed],
    ['Archive', 'archive', D.review],
    ['Unarchive', 'unarchive', D.archived],
    ['Delete', 'delete', D.draft],
  ])('sends %s as the %s intent with baseVersion and an Idempotency-Key', async (button, action, definition) => {
    page = await openBuilder({ hash: builderHash(definition.id) });
    await loaded(definition);

    await runAction(page.user, button);

    await waitFor(() => expect(page.actions(definition.id, action)).toHaveLength(1), FIND);
    const [sent] = page.actions(definition.id, action);
    expect(sent.body.baseVersion).toBe(definition.version);
    expect(typeof sent.headers['idempotency-key']).toBe('string');
    expect(sent.headers['idempotency-key'].length).toBeGreaterThan(0);
  });

  // @spec RPT-SCREEN-018, UI-NAV-ROUTE-043
  it('creates a new draft on its first save and replaces the address with its ID while the form stays mounted', async () => {
    page = await openBuilder({ hash: '#/reports/builder' });
    const field = await waitFor(() => nameField(), FIND);
    const historyLength = window.history.length;

    const typedName = 'Escalations by encounter type';
    await typeInto(page.user, field, typedName);
    await runAction(page.user, 'Save draft');

    await waitFor(() => expect(page.requests('POST', DEFINITIONS_PATH)).toHaveLength(1), FIND);
    const [created] = page.requests('POST', DEFINITIONS_PATH);
    expect(created.body.workingDraft.name).toBe(typedName);
    expect(typeof created.headers['idempotency-key']).toBe('string');

    const record = [...page.server.definitions.values()].find((d) => d.workingDraft.name === typedName);
    expect(record, 'the fake server holds the new draft').toBeDefined();
    expect(record.id).toMatch(/^RPD-/);
    await waitFor(() => expect(window.location.hash).toBe(builderHash(record.id)), FIND);
    expect(window.history.length, 'the address was replaced, not pushed').toBe(historyLength);
    expect(nameField(), 'the same form element').toBe(field);
    expect(nameField()).toHaveValue(typedName);
  });

  // @spec RPT-SCREEN-023
  it('starts an empty new draft when the address moves from a definition to #/reports/builder, keeping nothing of the definition', async () => {
    page = await openBuilder({ hash: builderHash(D.changed.id) });
    await loaded(D.changed);
    await waitFor(() => expect(previewRuns(page).length).toBeGreaterThan(0), FIND);

    await page.navigateTo('#/reports/builder');

    await waitFor(() => expect(nameField()).toHaveValue(''), FIND);
    expect(descriptionField()).toHaveValue('');
    expect(squash(mainRegion().textContent)).toContain('A new report draft');
    expect(squash(mainRegion().textContent), 'no ID of the earlier definition').not.toContain(D.changed.id);
    expect(inMain().queryByRole('button', { name: /^Remove / }), 'no metric of the earlier definition').toBeNull();
    expect(squash(within(inMain().getByRole('region', { name: 'Preview' })).getByText(/Add a metric/).textContent)).toContain('Add a metric to preview');
    expect(enabledAction('Publish'), 'a new draft offers no Publish').toBeNull();

    // Moving back to the definition reads it again.
    await page.navigateTo(builderHash(D.changed.id));
    await loaded(D.changed);
  });

  // @spec RPT-SCREEN-023
  it('shows the other definition when the address moves from one definition ID to another, keeping nothing of the first', async () => {
    page = await openBuilder({ hash: builderHash(D.changed.id) });
    await loaded(D.changed);
    const firstForm = nameField();

    await page.navigateTo(builderHash(D.draft.id));

    await loaded(D.draft);
    expect(nameField(), 'a fresh form, not the earlier one').not.toBe(firstForm);
    expect(squash(mainRegion().textContent)).toContain(D.draft.id);
    expect(squash(mainRegion().textContent), 'no ID of the earlier definition').not.toContain(D.changed.id);
  });
});

describe('failed saves', () => {
  const NAME_ERROR = 'Use 3 to 80 characters for the name.';
  const DESCRIPTION_ERROR = 'Use at most 1,000 characters for the description.';

  // @spec UI-DS-A11Y-018, UI-DS-A11Y-019, RPT-SCREEN-019
  it('shows each 422 field message beside its field and a summary whose links move focus to the field', async () => {
    const invalid = reply(422, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some fields need attention.',
        fields: { 'workingDraft.name': NAME_ERROR, 'workingDraft.description': DESCRIPTION_ERROR },
        details: { requestId: 'req-builder-422' },
      },
    });
    page = await openBuilder({ responses: { [`POST ${actionPath(D.changed.id, 'update')}`]: invalid } });
    await loaded(D.changed);

    await typeInto(page.user, nameField(), 'No');
    await runAction(page.user, 'Save draft');

    await waitFor(() => expect(describedText(nameField())).toContain(NAME_ERROR), FIND);
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(descriptionField())).toContain(DESCRIPTION_ERROR);
    expect(descriptionField()).toHaveAttribute('aria-invalid', 'true');
    expect(nameField(), 'the typed value stays').toHaveValue('No');

    const hash = window.location.hash;
    for (const [message, field] of [
      [NAME_ERROR, nameField],
      [DESCRIPTION_ERROR, descriptionField],
    ]) {
      const link = inMain()
        .getAllByRole('link')
        .find((a) => squash(a.textContent).includes(message));
      expect(link, `a summary link for "${message}"`).toBeDefined();
      await page.user.click(link);
      expect(document.activeElement).toBe(field());
      expect(window.location.hash, 'a summary link never navigates').toBe(hash);
    }
  });

  // @spec RPT-SCREEN-020
  it('shows the conflict banner on STALE_VERSION and keeps the typed working draft', async () => {
    const latest = { ...D.changed, version: D.changed.version + 1, workingDraft: { ...D.changed.workingDraft, name: 'Renamed in another session' } };
    page = await openBuilder({
      responses: {
        [`POST ${actionPath(D.changed.id, 'update')}`]: replyError(409, 'STALE_VERSION', 'This report definition was changed by someone else.', { latest }),
      },
    });
    await loaded(D.changed);

    const typedName = 'My local edit of the weekly report';
    await typeInto(page.user, nameField(), typedName);
    await runAction(page.user, 'Save draft');

    await waitFor(() => {
      const banners = [...mainRegion().querySelectorAll('[role="alert"], [role="status"]')].filter((el) => /changed/i.test(el.textContent));
      expect(banners.length).toBeGreaterThan(0);
    }, FIND);
    expect(nameField()).toHaveValue(typedName);
    expect(page.actions(D.changed.id, 'update'), 'no automatic retry').toHaveLength(1);
    expect(nameOf(page.server.definitions.get(D.changed.id)), 'the server record is untouched').toBe(D.changed.workingDraft.name);
  });
});
