// The settings page (route `settings`, #/settings; administration design,
// Settings): the h1 "Settings" from the first render, then the Organization
// and Evaluation sections, each a definition list with "Edit" opening a
// Sheet. The organization Sheet pre-fills the endorsement line from a changed
// name until the Administrator writes the line by hand (MDATA-ORG-009) and
// saves the whole section; the evaluation Sheet saves the earliest encounter
// date through EVAL's `updateEvaluation`, offered to `evaluation.administer`.
import { useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { DEFAULT_MIN_ENCOUNTER_DATE } from '../domain/workflow.js';
import { useRead } from '../governance/SlaSettingsPage.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Button } from '../ui/Button.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { formatLocalDate, formatZoneName } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { READING_WIDTH, TERM_COLUMNS } from '../ui/layout.js';
import { AdminSheet, useAdminWrite } from './adminKit.jsx';

const SETTINGS_PATH = '/api/settings/settings';
const ORGANIZATION_PATH = `${SETTINGS_PATH}/actions/updateOrganization`;
const EVALUATION_PATH = `${SETTINGS_PATH}/actions/updateEvaluation`;

/**
 * The endorsement line pre-filled from an organization name (MDATA-ORG-009):
 * the name in capitals followed by the stored line's part from its first
 * " · " on, so a line in MDATA's default form keeps that form;
 * null (no pre-fill) for a stored line without the separator. The client
 * holds no endorsement text of its own (UI-DS-BRAND-006).
 */
export function endorsementFor(name, storedLine) {
  const line = String(storedLine ?? '');
  const at = line.indexOf(' · ');
  return at < 0 ? null : `${String(name ?? '').trim().toUpperCase()}${line.slice(at)}`;
}

/**
 * The `settings` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-SET-001, UI-ADMIN-SET-004, UI-ADMIN-SET-005, UI-DS-PAGE-006
 */
export function SettingsPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <Settings />;
}

function Settings() {
  const { boot } = useShellBoot();
  const { capabilities } = useSession();
  const toast = useOptionalToast();
  const send = useAdminWrite();
  const read = useRead(boot, SETTINGS_PATH);
  const [sheet, setSheet] = useState(null);
  const record = read.data ?? null;
  const organization = record?.organization ?? {};
  const minEncounterDate = record?.evaluation?.minEncounterDate ?? DEFAULT_MIN_ENCOUNTER_DATE;

  /** Sends `{ baseVersion, [section]: values }`; a 422 comes back keyed by the section's field names. */
  async function save(path, section, values, title) {
    const result = await send({ path, body: { baseVersion: record.version, [section]: values } });
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title });
      read.reload();
    } else if (result.kind === 'stale') read.reload();
    const prefix = `${section}.`;
    return { ...result, fields: Object.fromEntries(Object.entries(result.fields ?? {}).map(([path_, m]) => [path_.startsWith(prefix) ? path_.slice(prefix.length) : path_, m])) };
  }

  const loading = !record;
  const body = (rows) =>
    read.error && !record ? (
      <EmptyState variant="error" error={read.error} onRetry={read.reload} />
    ) : loading ? (
      <Skeleton className="h-28 w-full" />
    ) : (
      <dl className={`${TERM_COLUMNS} rounded-lg border border-border bg-surface p-5 text-sm`}>
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="font-medium text-muted">{term}</dt>
            <dd className="min-w-0 break-words">{value ? value : <span className="text-muted">None</span>}</dd>
          </div>
        ))}
      </dl>
    );

  return (
    <div className={`flex flex-col gap-8 ${READING_WIDTH}`}>
      <PageHeader title="Settings" />
      <Section id="settings-organization" title="Organization" onEdit={record ? () => setSheet('organization') : null}>
        {body([
          ['Organization name', organization.name],
          ['Endorsement line', organization.endorsementLine],
          ['Support contact', organization.supportContact],
          ['Time zone', organization.timezone ? formatZoneName(organization.timezone) : null],
        ])}
      </Section>
      <Section
        id="settings-evaluation"
        title="Evaluation"
        onEdit={record && holdsCapability(capabilities, 'evaluation.administer') ? () => setSheet('evaluation') : null}
      >
        {body([['Earliest encounter date', formatLocalDate(minEncounterDate)]])}
      </Section>

      {sheet === 'organization' ? (
        <OrganizationSheet
          organization={organization}
          onClose={() => setSheet(null)}
          onSubmit={(values) => save(ORGANIZATION_PATH, 'organization', values, 'Organization saved')}
        />
      ) : null}
      {sheet === 'evaluation' ? (
        <AdminSheet
          kind="settings"
          registerId="evaluation"
          recordKey={SETTINGS_PATH}
          title="Edit evaluation settings"
          fields={[{ name: 'minEncounterDate', label: 'Earliest encounter date', type: 'date', required: true }]}
          initial={{ minEncounterDate }}
          onClose={() => setSheet(null)}
          onSubmit={(values, { changed }) =>
            Object.keys(changed).length === 0 ? undefined : save(EVALUATION_PATH, 'evaluation', { minEncounterDate: values.minEncounterDate }, 'Evaluation settings saved')
          }
        />
      ) : null}
    </div>
  );
}

function TextField({ label: fieldLabel, value, onChange, error, required }) {
  return (
    <Field label={fieldLabel} error={error} required={required}>
      <Input value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

function Section({ id, title, onEdit, children }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={id} className="text-h2">
          {title}
        </h2>
        {onEdit ? (
          <Button variant="secondary" size={32} onClick={onEdit}>
            Edit
          </Button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/**
 * The zones the Settings Sheet offers, each written through formatZoneName, the stored zone kept first when the
 * platform does not list it.
 * @spec UI-ADMIN-SET-005, UI-DS-FMT-035
 */
function zoneOptions(current) {
  const listed = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const zones = current && !listed.includes(current) ? [current, ...listed] : listed;
  return zones.map((zone) => ({ value: zone, label: formatZoneName(zone) }));
}

/**
 * The organization Sheet: a name change pre-fills the endorsement line until
 * the Administrator edits the line; Save sends every field of the section.
 * @spec UI-ADMIN-SET-002, UI-ADMIN-SET-003, MDATA-ORG-009, UI-ADMIN-SHEET-001, UI-ADMIN-SHEET-002
 */
function OrganizationSheet({ organization, onSubmit, onClose }) {
  const handEdited = useRef(false);
  const setEndorsement = useRef(null);
  const initial = {
    name: organization.name ?? '',
    endorsementLine: organization.endorsementLine ?? '',
    supportContact: organization.supportContact ?? '',
    timezone: organization.timezone ?? '',
  };
  const text = (name, fieldLabel, extra = {}) => ({ name, label: fieldLabel, ...extra });
  const fields = [
    text('name', 'Organization name', {
      required: true,
      type: 'custom',
      render: ({ value, setValue, error }) => (
        <TextField
          label="Organization name"
          required
          value={value}
          error={error}
          onChange={(next) => {
            setValue(next);
            const prefill = handEdited.current ? null : endorsementFor(next, initial.endorsementLine);
            if (prefill) setEndorsement.current?.(prefill);
          }}
        />
      ),
    }),
    text('endorsementLine', 'Endorsement line', {
      required: true,
      type: 'custom',
      render: ({ value, setValue, error }) => {
        setEndorsement.current = setValue;
        return (
          <TextField
            label="Endorsement line"
            required
            value={value}
            error={error}
            onChange={(next) => {
              handEdited.current = true;
              setValue(next);
            }}
          />
        );
      },
    }),
    text('supportContact', 'Support contact'),
    text('timezone', 'Time zone', { required: true, type: 'select', options: zoneOptions(initial.timezone) }),
  ];
  return (
    <AdminSheet
      kind="settings"
      registerId="organization"
      recordKey={SETTINGS_PATH}
      title="Edit organization settings"
      fields={fields}
      initial={initial}
      onClose={onClose}
      onSubmit={(values, { changed }) => (Object.keys(changed).length === 0 ? undefined : onSubmit(values))}
    />
  );
}
