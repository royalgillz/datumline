// The SLA configuration proposal Sheet (SLA design, Governance Screens:
// Proposal Sheets), opened from SLA settings: one number input per allowance
// (per effective severity for QA Lead Review) and the alert policy inputs,
// in the shared proposal frame of CalendarEditor.jsx.
import { useState } from 'react';

import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { ALERT_POLICY_FIELD_LABELS, governanceFieldLabel, label } from '../ui/labels.js';
import { ProposalSheet } from './CalendarEditor.jsx';

const DUE_SOON = 'alertPolicy.dueSoonRemainingFraction';
const FOLLOW_UP = 'alertPolicy.followUpAfterOverdueBusinessHours';

/** Every allowance leaf of an SLA configuration value as [path, hours]. */
export function allowanceEntries(allowances) {
  return Object.entries(allowances ?? {}).flatMap(([stage, value]) =>
    typeof value === 'number' || value === null
      ? [[`allowancesBusinessHours.${stage}`, value]]
      : Object.entries(value).map(([severity, hours]) => [`allowancesBusinessHours.${stage}.${severity}`, hours]),
  );
}

const numberOrNull = (text) => (String(text).trim() === '' ? null : Number(text));

function formOf(config) {
  const fraction = config.alertPolicy?.dueSoonRemainingFraction;
  const followUp = config.alertPolicy?.followUpAfterOverdueBusinessHours;
  return {
    allowances: Object.fromEntries(allowanceEntries(config.allowancesBusinessHours).map(([path, hours]) => [path, hours === null ? '' : String(hours)])),
    // The due-soon share is entered as a percent of the allowance.
    dueSoonPercent: typeof fraction === 'number' ? String(Math.round(fraction * 10000) / 100) : '',
    followUp: followUp === null || followUp === undefined ? '' : String(followUp),
  };
}

function valueOf(form) {
  const allowancesBusinessHours = {};
  for (const [path, text] of Object.entries(form.allowances)) {
    const [, stage, severity] = path.split('.');
    if (severity === undefined) allowancesBusinessHours[stage] = numberOrNull(text);
    else allowancesBusinessHours[stage] = { ...allowancesBusinessHours[stage], [severity]: numberOrNull(text) };
  }
  const percent = numberOrNull(form.dueSoonPercent);
  return {
    allowancesBusinessHours,
    alertPolicy: {
      dueSoonRemainingFraction: percent === null ? null : percent / 100,
      followUpAfterOverdueBusinessHours: numberOrNull(form.followUp),
    },
  };
}

/**
 * The SLA configuration proposal Sheet.
 * @spec SLA-SCREEN-009, SLA-GOV-053, UI-DS-PAGE-006
 */
export function SlaConfigEditor({ program, slaConfig, timeZone, role, onClose, onDone }) {
  const [initial] = useState(() => formOf(slaConfig));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const proposedValue = valueOf(form);
  const changed = JSON.stringify(proposedValue) !== JSON.stringify(valueOf(initial));
  const error = (path) => errors[`proposedValue.${path}`];

  return (
    <ProposalSheet
      subject="sla_config"
      programCode={program}
      record={slaConfig}
      timeZone={timeZone}
      role={role}
      proposedValue={proposedValue}
      valueChanged={changed}
      errors={errors}
      setErrors={setErrors}
      onClose={onClose}
      onDone={onDone}
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="pb-2 text-sm font-semibold text-text">Allowances in business hours</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {Object.entries(form.allowances).map(([path, text]) => (
            <Field key={path} label={governanceFieldLabel(path)} error={error(path)}>
              <Input
                type="number"
                inputMode="decimal"
                step="0.25"
                min="0.25"
                max="90"
                value={text}
                onChange={(event) => setForm((f) => ({ ...f, allowances: { ...f.allowances, [path]: event.target.value } }))}
              />
            </Field>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="pb-2 text-sm font-semibold text-text">Alert policy</legend>
        <Field label={label(ALERT_POLICY_FIELD_LABELS, 'dueSoonRemainingFraction')} hint="Percent of the allowance still left." error={error(DUE_SOON)}>
          <Input type="number" inputMode="decimal" min="1" max="100" value={form.dueSoonPercent} onChange={(event) => setForm((f) => ({ ...f, dueSoonPercent: event.target.value }))} />
        </Field>
        <Field
          label={label(ALERT_POLICY_FIELD_LABELS, 'followUpAfterOverdueBusinessHours')}
          hint="Business hours after the deadline. Leave empty for one business day after the deadline."
          error={error(FOLLOW_UP)}
        >
          <Input type="number" inputMode="decimal" step="0.25" min="0.25" max="90" value={form.followUp} onChange={(event) => setForm((f) => ({ ...f, followUp: event.target.value }))} />
        </Field>
      </fieldset>
    </ProposalSheet>
  );
}
