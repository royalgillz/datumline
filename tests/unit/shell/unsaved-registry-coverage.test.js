// @vitest-environment node
// Registry coverage for the forms registered with the unsaved-changes guard
// (UI-NAV-DIRTY-003, the shell-and-navigation design's "Final list of
// registered forms", decision G283). A source scan over src/: every module that
// calls useUnsavedChanges is listed here with the label it registers, every
// form DIRTY-003 names reaches one of those registrations through its host
// (useActionDialog, AdminSheet or ProposalSheet), and the import Sheets and the
// Change password dialog reach none. A new registration, or a removed one,
// fails this file until the list and the design agree.
//
// The register-and-guard behavior of each form is exercised by the render
// tests that cite DIRTY-003 beside it (ScoringForm, the admin Sheets, the
// governance flows, report-builder-guard, ExportDialog); this file checks the
// list is whole.
import path from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, stripComments } from '../helpers/tokens-theme-build.js';

// The V1.103 files are not part of the Groundline client.
const EXCLUDED = [/^src\/lib\//, /^src\/components\//, /^src\/App\.jsx$/, /^src\/main\.jsx$/];

function sourceFiles(dir = 'src') {
  const out = [];
  for (const name of readdirSync(path.join(REPO_ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (EXCLUDED.some((re) => re.test(rel))) continue;
    if (statSync(path.join(REPO_ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(jsx?|mjs)$/.test(name)) out.push(rel);
  }
  return out;
}

const read = (rel) => stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
const FILES = sourceFiles();
const callers = (pattern) => FILES.filter((rel) => pattern.test(read(rel))).sort();

// Every direct registration, by module, with the label expression it registers.
const REGISTRATIONS = {
  'src/scoring/ScoringForm.jsx': /useUnsavedChanges\(\{[\s\S]*?label,/, // the evaluation ID, or "New evaluation"
  'src/evaluation/dialogs/actionDialog.jsx': /useUnsavedChanges\(\{[\s\S]*?label: guardLabel/,
  'src/recurrence/CaseActionPanel.jsx': /useUnsavedChanges\(\{[\s\S]*?label: `\$\{displayLabel\}: /,
  'src/admin/adminKit.jsx': /useUnsavedChanges\(\{[\s\S]*?label: title/,
  'src/governance/CalendarEditor.jsx': /useUnsavedChanges\(\{[\s\S]*?label: `\$\{programCode\} \$\{subjectLabel\.toLowerCase\(\)\} proposal`/,
  'src/governance/BreachCategoriesPage.jsx': /useUnsavedChanges\(\{[\s\S]*?label: `\$\{programCode\} breach category /,
  'src/insights/ReportBuilderPage.jsx': /useUnsavedChanges\(\{[\s\S]*?label: 'Report builder'/,
  'src/work/ExportCsv.jsx': /useUnsavedChanges\(\{[\s\S]*?label: 'Export CSV'/,
};

// Each form DIRTY-003 names, and the module that hosts it with its registering host.
const HOSTED = [
  ['new evaluation and rework scoring', 'src/scoring/ScoringForm.jsx', /useUnsavedChanges\(/],
  ['Delete draft dialog', 'src/evaluation/dialogs/DeleteDraftDialog.jsx', /useActionDialog\(/],
  ['Restore dialog', 'src/evaluation/dialogs/RestoreDraftDialog.jsx', /useActionDialog\(/],
  ['QA Lead decision, coaching and verification panels', 'src/evaluation/ActionPanel.jsx', /useActionDialog\(/],
  ['recurrence case action panel and its confirmations', 'src/recurrence/CaseActionPanel.jsx', /useActionDialog\(|useUnsavedChanges\(/],
  ['reopen dialog', 'src/evaluation/dialogs/ReopenDialog.jsx', /useActionDialog\(/],
  ['Care Navigator correction dialog', 'src/evaluation/dialogs/CorrectCareNavigatorDialog.jsx', /useActionDialog\(/],
  ['encounter correction dialog', 'src/evaluation/dialogs/CorrectEncounterDialog.jsx', /useActionDialog\(/],
  ['reassignment dialog', 'src/evaluation/dialogs/ReassignStageOwnerDialog.jsx', /useActionDialog\(/],
  ['report builder', 'src/insights/ReportBuilderPage.jsx', /useUnsavedChanges\(/],
  ['export dialog', 'src/work/ExportCsv.jsx', /useUnsavedChanges\(/],
  ['governance decision dialogs', 'src/governance/GovernanceDecisionDialog.jsx', /useActionDialog\(/],
  ['SLA configuration proposal', 'src/governance/SlaConfigEditor.jsx', /<ProposalSheet\b/],
  ['calendar proposal', 'src/governance/CalendarEditor.jsx', /<ProposalSheet\b/],
  ['breach category draft', 'src/governance/BreachCategoriesPage.jsx', /useUnsavedChanges\(/],
  ['user Sheets', 'src/admin/UserPage.jsx', /<AdminSheet\b/],
  ['program Sheets', 'src/admin/ProgramsPage.jsx', /<AdminSheet\b/],
  ['program detail Sheets', 'src/admin/ProgramPage.jsx', /<AdminSheet\b/],
  ['Care Navigator Sheets', 'src/admin/CareNavigatorAdmin.jsx', /<AdminSheet\b/],
  ['rubric library Sheets', 'src/admin/RubricLibrary.jsx', /<AdminSheet\b/],
  ['flag library Sheets', 'src/admin/FlagLibrary.jsx', /<AdminSheet\b/],
  ['snippet library Sheets', 'src/admin/SnippetLibrary.jsx', /<AdminSheet\b/],
];

const REGISTERING = /useUnsavedChanges\(|useActionDialog\(|<AdminSheet\b|<ProposalSheet\b/;

describe('the final list of forms registered for unsaved changes (G283)', () => {
  // @spec UI-NAV-DIRTY-003
  it('lists every useUnsavedChanges call in the client with its label, and every form DIRTY-003 names reaches one', () => {
    expect(callers(/useUnsavedChanges\(\{/).filter((rel) => rel !== 'src/shell/unsavedChanges.jsx')).toEqual(Object.keys(REGISTRATIONS).sort());
    for (const [rel, labelPattern] of Object.entries(REGISTRATIONS)) expect(read(rel), rel).toMatch(labelPattern);

    // The report builder carries its record key; the export dialog registers only while the reason is not empty.
    expect(read('src/insights/ReportBuilderPage.jsx')).toMatch(/recordKey: record \? definitionPath\(record\.id\)/);
    expect(read('src/insights/reportDefinitions.js')).toMatch(/DEFINITIONS_PATH = '\/api\/report-definitions'/);
    expect(read('src/work/ExportCsv.jsx')).toMatch(/label: 'Export CSV', isDirty: !result && reason !== ''/);

    for (const [form, rel, host] of HOSTED) expect(read(rel), form).toMatch(host);
  });

  // @spec UI-NAV-DIRTY-003
  it('never registers the import Sheets or the Change password dialog', () => {
    for (const rel of ['src/admin/ImportSheet.jsx', 'src/shell/ChangePasswordDialog.jsx']) expect(read(rel), rel).not.toMatch(REGISTERING);
  });
});
