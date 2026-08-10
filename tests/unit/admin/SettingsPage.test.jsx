// The settings page, src/admin/SettingsPage.jsx registered as PAGE_COMPONENTS
// `settings` for #/settings (build slice 10, sub-slice 10a, area A13;
// decisions G222 to G224 and G242): an Organization section and an Evaluation
// section, each a read-only definition list with "Edit" opening a Sheet; the
// organization form pre-fills the endorsement line "<NAME> · CALL QUALITY"
// when the Administrator changes the name, and saves both through
// `updateOrganization`; the evaluation form saves `minEncounterDate` through
// EVAL's `updateEvaluation`.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-specs.md MDATA-ORG-009, and the
//     master-data design (Organization settings: `endorsementLine` is stored
//     explicitly, "the settings form pre-fills `<NAME> · CALL QUALITY` when
//     the name changes, and the Administrator saves both"; Write Actions:
//     `POST /api/settings/settings/actions/updateOrganization` with
//     `baseVersion` and the whole `organization` section);
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md
//     (Evaluation settings: `POST /api/settings/settings/actions/updateEvaluation`
//     with `{ baseVersion, evaluation: { minEncounterDate } }`);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-006 (marker owned by the slice 9 plan);
//   - decisions G224 and G242 in docs/research/slice10/decisions-10.md.
//
// `<NAME>` is the organization name as typed. The test types an upper-case
// name, so the expectation holds whether or not the form also upper-cases it.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight): each section is introduced by
// an h2 "Organization" or "Evaluation" and holds a <dl> and an "Edit" button;
// the organization form's fields are labelled "Organization name" (or
// "Name"), "Endorsement line", "Support contact" and "Time zone"; the
// evaluation form's date field is labelled "Earliest encounter date"; each
// form's save button reads "Save".
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { endorsementFor } from '../../../src/admin/SettingsPage.jsx';

import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { ADMIN_BOOTSTRAP, FIND, closeAdminScreen, openAdminScreen, openDialog, sectionOf, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const ORGANIZATION_PATH = '/api/settings/settings/actions/updateOrganization';
const EVALUATION_PATH = '/api/settings/settings/actions/updateEvaluation';
const ORGANIZATION = ADMIN_BOOTSTRAP.data.settings.organization;
const EVALUATION = ADMIN_BOOTSTRAP.data.settings.evaluation;
// The version of the settings record that admin-fixtures' GET /api/settings/settings serves.
const SETTINGS_VERSION = 3;
const NEW_NAME = 'NORTHWIND';
const PREFILLED = `${NEW_NAME} · CALL QUALITY`;

/** Echo a settings write with the section from the request, at the next version. */
function savedSettings(section) {
  return (request) =>
    reply(200, {
      data: { id: 'settings', version: SETTINGS_VERSION + 1, organization: { ...ORGANIZATION }, evaluation: { ...EVALUATION }, [section]: request.body?.[section] },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 43 },
    });
}

async function openSettings() {
  const page = await openAdminScreen({
    hash: '#/settings',
    handlers: { [`POST ${ORGANIZATION_PATH}`]: savedSettings('organization'), [`POST ${EVALUATION_PATH}`]: savedSettings('evaluation') },
  });
  await waitFor(() => expect(sectionOf(/^Organization/, { needs: 'dl' })).not.toBeNull(), FIND);
  return page;
}

/** Open the Edit Sheet of the section introduced by `heading`. */
async function editSection(user, heading) {
  const section = sectionOf(heading, { needs: 'dl' });
  await user.click(within(section).getByRole('button', { name: /^Edit/ }));
  return screen.findByRole('dialog', {}, FIND);
}

const nameField = (sheet) => within(sheet).getByRole('textbox', { name: /^(Organization name|Name)/ });
const endorsementField = (sheet) => within(sheet).getByRole('textbox', { name: /^Endorsement line/ });

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the settings sections', () => {
  // @spec UI-DS-PAGE-006, UI-ADMIN-SET-001
  it('shows Organization and Evaluation as read-only definition lists, each with Edit opening a Sheet', async () => {
    const { user } = await openSettings();

    const organization = sectionOf(/^Organization/, { needs: 'dl' });
    const orgList = organization.querySelector('dl');
    expect(squash(orgList.textContent)).toContain(ORGANIZATION.name);
    expect(squash(orgList.textContent)).toContain(ORGANIZATION.endorsementLine);
    expect(within(organization).queryAllByRole('textbox'), 'no value looks editable outside the Sheet').toHaveLength(0);

    const evaluation = sectionOf(/^Evaluation/, { needs: 'dl' });
    expect(evaluation, 'the Evaluation section').not.toBeNull();
    expect(evaluation.querySelector('dl')).not.toBeNull();
    expect(within(evaluation).queryAllByRole('textbox')).toHaveLength(0);
    expect(openDialog(), 'no Sheet is open before Edit').toBeNull();

    const sheet = await editSection(user, /^Organization/);
    expect(nameField(sheet)).toHaveValue(ORGANIZATION.name);
    expect(endorsementField(sheet)).toHaveValue(ORGANIZATION.endorsementLine);
  });
});

describe('the organization form', () => {
  // @spec MDATA-ORG-009, UI-ADMIN-SET-003, UI-ADMIN-SET-002
  it('pre-fills the endorsement line "<NAME> · CALL QUALITY" when the name changes, and saves both with the rest of the section', async () => {
    const { user, writes } = await openSettings();
    const sheet = await editSection(user, /^Organization/);

    await user.clear(nameField(sheet));
    await user.type(nameField(sheet), NEW_NAME);
    expect(endorsementField(sheet)).toHaveValue(PREFILLED);

    await user.click(within(sheet).getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(writes(ORGANIZATION_PATH)).toHaveLength(1), FIND);
    const { body } = writes(ORGANIZATION_PATH)[0];
    expect(body.baseVersion).toBe(SETTINGS_VERSION);
    expect(body.organization).toEqual({ ...ORGANIZATION, name: NEW_NAME, endorsementLine: PREFILLED });
  });

  // @spec MDATA-ORG-009, UI-ADMIN-SET-003
  it('saves the endorsement line the Administrator writes over the pre-fill', async () => {
    const { user, writes } = await openSettings();
    const sheet = await editSection(user, /^Organization/);

    await user.clear(nameField(sheet));
    await user.type(nameField(sheet), NEW_NAME);
    await user.clear(endorsementField(sheet));
    await user.type(endorsementField(sheet), 'NORTHWIND HEALTH · QA');

    await user.click(within(sheet).getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(writes(ORGANIZATION_PATH)).toHaveLength(1), FIND);
    expect(writes(ORGANIZATION_PATH)[0].body.organization).toMatchObject({ name: NEW_NAME, endorsementLine: 'NORTHWIND HEALTH · QA' });
  });

  // @spec MDATA-ORG-009, UI-ADMIN-SET-003
  it('leaves the endorsement line unchanged while the name is not changed', async () => {
    const { user } = await openSettings();
    const sheet = await editSection(user, /^Organization/);

    await user.clear(within(sheet).getByRole('textbox', { name: /^Support contact/ }));
    await user.type(within(sheet).getByRole('textbox', { name: /^Support contact/ }), 'help@example.test');
    expect(endorsementField(sheet)).toHaveValue(ORGANIZATION.endorsementLine);
  });
});

describe('the endorsement pre-fill', () => {
  // The suffix is the stored line's own, from its first " · " on, never a fixed " · CALL QUALITY".
  // @spec MDATA-ORG-009, UI-ADMIN-SET-003
  it('takes the stored line from its first separator on, after the new name in capitals, and pre-fills nothing without a separator', () => {
    expect(endorsementFor('northwind', 'ACME CARE · QA DESK · EAST')).toBe('NORTHWIND · QA DESK · EAST');
    expect(endorsementFor('northwind health', 'ACME CARE · CALL QUALITY')).toBe('NORTHWIND HEALTH · CALL QUALITY');
    expect(endorsementFor('northwind', 'ACME CARE QUALITY')).toBeNull();
  });
});

describe('the evaluation form', () => {
  // @spec UI-DS-PAGE-006, UI-ADMIN-SET-004
  it('saves the earliest encounter date through updateEvaluation from the Evaluation Sheet', async () => {
    const { user, writes } = await openSettings();
    const sheet = await editSection(user, /^Evaluation/);

    const field = within(sheet).getByLabelText(/encounter date/i);
    fireEvent.change(field, { target: { value: '2025-06-01' } });
    await user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(writes(EVALUATION_PATH)).toHaveLength(1), FIND);
    expect(writes(EVALUATION_PATH)[0].body).toEqual({ baseVersion: SETTINGS_VERSION, evaluation: { minEncounterDate: '2025-06-01' } });
    expect(writes(ORGANIZATION_PATH)).toHaveLength(0);
  });
});
