// The report builder, #/reports/builder with the `id` query (reporting
// design, Report screens: Report builder). The Administrator edits one
// definition's working draft on a full page (UI-DS Decisions, the builder as
// a full page): the fields in the design's order, the metric picker offering
// exactly the grouping's allow-list, a live preview that runs the unsaved
// working draft on the server, and the lifecycle buttons the status allows,
// each sent as its own intent with the record's baseVersion. The first save
// of a new draft replaces the address with its ID while the form stays
// mounted; any other move of the `id` query (another ID, or none) mounts a
// fresh form. A live-update refetch re-runs only the preview; the form's typed
// state is never replaced. Without a boot (the shell preview) it is the
// route's placeholder page.
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

import { METRICS } from '../domain/metrics/catalog.js';
import { PERIOD_PRESETS } from '../domain/metrics/periods.js';
import { allowedMetricsFor, BUILDER_METRICS } from '../domain/metrics/report.js';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { useRouter } from '../shell/router.jsx';
import { useUnsavedChanges } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { Card } from '../ui/Card.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { Combobox } from '../ui/Combobox.jsx';
import { DateInput } from '../ui/DateTimeInput.jsx';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { Field, FieldError } from '../ui/Field.jsx';
import { displayTimeZone } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import {
  CLASSIFICATION_LABELS,
  label,
  PERIOD_PRESET_LABELS,
  REPORT_AUDIENCE_LABELS,
  REPORT_CHART_TYPE_LABELS,
  REPORT_DEFINITION_STATUS_LABELS,
  REPORT_GROUP_BY_LABELS,
  REPORT_PERIOD_KIND_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
} from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { RadioGroup, RadioGroupItem, SegmentedControl } from '../ui/RadioGroup.jsx';
import { Select } from '../ui/Select.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { useReportQuery } from './reportQuery.js';
import { ACTION_DONE, allowedActions, definitionName, definitionPath, sendDefinitionAction } from './reportDefinitions.js';
import { metricName, periodWords, ReportFigures, ReportSkeleton, resultPeriod } from './reportView.jsx';

const FORM_ID = 'report-builder';
const PREVIEW_DELAY_MS = 400;
const NONE = Object.freeze([]);
const EMPTY_DRAFT = Object.freeze({
  name: '',
  description: '',
  audience: 'qa_lead',
  filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'relative', preset: 'last_30_days' } },
  groupBy: 'program',
  metrics: [],
  chartType: 'table',
});
const BUTTONS = Object.freeze([
  { action: 'update', label: 'Save draft' },
  { action: 'publish', label: 'Publish' },
  { action: 'archive', label: 'Archive' },
  { action: 'unarchive', label: 'Unarchive' },
  { action: 'delete', label: 'Delete' },
]);
const CONFIRM = Object.freeze({
  archive: 'Its audience no longer sees it on the Reports page. Earlier exports stay reconcilable.',
  delete: 'The draft moves to the deleted drafts, where it can be restored.',
});
/** The parameter choices a builder metric takes (Builder metrics; a rubric grouping supplies its own code). */
const PARAM_CHOICES = Object.freeze({
  classification: { label: 'Classification', options: Object.keys(CLASSIFICATION_LABELS).map((key) => ({ value: key, label: label(CLASSIFICATION_LABELS, key) })) },
  stageType: { label: 'Stage', options: Object.keys(STAGE_LABELS).map((key) => ({ value: key, label: label(STAGE_LABELS, key) })) },
  statistic: { label: 'Statistic', options: [{ value: 'median', label: 'Median' }, { value: 'mean', label: 'Mean' }] },
});
/** The control each working-draft path names, for the error summary's links. */
const FIELD_IDS = Object.freeze({
  name: 'report-name',
  description: 'report-description',
  audience: 'report-audience',
  'filters.programCodes': 'report-programs',
  'filters.encounterTypeIds': 'report-encounter-types',
  'filters.statuses': 'report-statuses',
  'filters.classifications': 'report-classifications',
  'filters.period': 'report-period',
  groupBy: 'report-group-by',
  metrics: 'report-add-metric',
  chartType: 'report-chart-type',
});

const clone = (value) => structuredClone(value);
/** Key-order independent equality of two plain values. */
function same(a, b) {
  const canonical = (value) =>
    Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])])) : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** The chart types a grouping and its metrics allow (Validation, chart rules). */
function chartAllowed(chartType, draft) {
  const personal = draft.groupBy === 'care_navigator' || draft.groupBy === 'qas';
  if (chartType === 'table') return true;
  if (personal) return false;
  if (chartType === 'metric_cards') return draft.groupBy === 'none';
  if (chartType === 'line') return draft.groupBy === 'week' || draft.groupBy === 'month';
  if (chartType === 'classification_bar') return draft.metrics.some((m) => m.key === 'quality.classification_mix');
  return true;
}

/** A new metric with the first choice of each parameter it needs. */
function newMetric(key, groupBy) {
  const params = {};
  for (const name of METRICS[key]?.params ?? NONE) {
    if (name === 'rubricCode' && groupBy === 'rubric') continue;
    if (PARAM_CHOICES[name]) params[name] = PARAM_CHOICES[name].options[0].value;
  }
  return { key, params };
}

/** `value` once it has held still for `ms`; the first value at once. */
function useSettled(value, ms) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (settled === null && value !== null) {
      setSettled(value);
      return undefined;
    }
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms, settled]);
  return settled;
}

/**
 * @spec RPT-SCREEN-013, RPT-SCREEN-014, RPT-SCREEN-015, RPT-SCREEN-016, RPT-SCREEN-017, RPT-SCREEN-018, RPT-SCREEN-019, RPT-SCREEN-020, RPT-SCREEN-023
 * @spec RPT-DEF-019, RPT-DEF-020, RPT-CALC-011, UI-NAV-ROUTE-043, UI-NAV-DIRTY-003, UI-DS-PAGE-005, UI-NAV-DEV-014
 */
export function ReportBuilderPage(props) {
  const { boot } = useShellBoot();
  const id = props.query?.id ?? null;
  // A move to another `id` or to none mounts a fresh form; only the first save's replace keeps it (adopt).
  const held = useRef({ key: 0, id });
  if (held.current.id !== id) held.current = { key: held.current.key + 1, id };
  if (!boot) return <PlaceholderPage {...props} />;
  return <BuilderScreen key={held.current.key} boot={boot} id={id} adopt={(newId) => (held.current = { ...held.current, id: newId })} />;
}

function BuilderScreen({ boot, id, adopt }) {
  const { snapshot } = useShellBoot();
  const { navigate } = useRouter();
  const toast = useOptionalToast();
  const [record, setRecord] = useState(null);
  const [form, setForm] = useState(id ? null : clone(EMPTY_DRAFT));
  const [baseline, setBaseline] = useState(id ? null : clone(EMPTY_DRAFT));
  const [loadError, setLoadError] = useState(null);
  const [failure, setFailure] = useState(null); // { kind: 'fields' | 'stale' | 'error', fields, message, requestId, latest }
  const [pending, setPending] = useState(null); // an action awaiting its confirmation
  const [busy, setBusy] = useState(false);
  const [previewAs, setPreviewAs] = useState(null);
  const [reads, setReads] = useState(0);
  // The ID this form already holds: the first save's replace to ?id= reads nothing.
  const heldId = useRef(null);

  useEffect(() => {
    if (!id || id === heldId.current) return undefined;
    let live = true;
    boot.get(definitionPath(id)).then(
      (body) => {
        if (!live) return;
        const definition = body?.data ?? null;
        heldId.current = definition?.id ?? id;
        setRecord(definition);
        setForm(clone(definition.workingDraft));
        setBaseline(clone(definition.workingDraft));
        setLoadError(null);
      },
      (error) => live && setLoadError(error),
    );
    return () => {
      live = false;
    };
  }, [boot, id, reads]);

  const dirty = Boolean(form && baseline && !same(form, baseline));
  useUnsavedChanges({
    id: FORM_ID,
    label: 'Report builder',
    isDirty: dirty,
    text: () => [form?.name, form?.description].filter(Boolean).join('\n'),
    recordKey: record ? definitionPath(record.id) : undefined,
  });

  const programs = snapshot?.bootstrap?.programs ?? NONE;
  const users = snapshot?.bootstrap?.users ?? NONE;
  const audienceUsers = form ? users.filter((u) => u.role === form.audience && u.status === 'active') : NONE;
  const asUser = audienceUsers.some((u) => u.id === previewAs) ? previewAs : null;

  // The preview runs the working draft as typed, once typing pauses; a refetch re-runs it alone.
  const draft = useSettled(form, PREVIEW_DELAY_MS);
  const previewable = Boolean(draft && draft.metrics.length > 0);
  const previewBody = previewable ? { definition: draft, ...(asUser ? { previewAsUserId: asUser } : {}) } : {};
  const preview = useReportQuery('run', previewBody, { enabled: previewable });

  function edit(change) {
    setForm((held) => change(clone(held)));
  }

  /** The working-draft field error at `path` (a 422's `workingDraft.<path>`). */
  const fieldError = (path) => (failure?.kind === 'fields' ? (failure.fields[`workingDraft.${path}`] ?? null) : null);
  const metricErrors = (index) =>
    failure?.kind === 'fields'
      ? Object.entries(failure.fields)
          .filter(([path]) => path === `workingDraft.metrics.${index}` || path.startsWith(`workingDraft.metrics.${index}.`))
          .map(([, message]) => message)
      : NONE;

  /** The server derives `latestPublishedVersion` and `hasUnpublishedChanges` (RPT-CALC-002), and an action's answer carries neither, so the record is read again after each action. */
  function reread(definitionId) {
    boot.get(definitionPath(definitionId)).then(
      (body) => {
        const fresh = body?.data;
        if (fresh) setRecord((held) => (held && held.id === fresh.id && held.version <= fresh.version ? fresh : held));
      },
      () => {},
    );
  }

  /** One lifecycle action as its own intent; Publish saves typed changes first. */
  async function act(action) {
    setFailure(null);
    setBusy(true);
    try {
      let current = record;
      if (!current) {
        current = await sendDefinitionAction(boot, { action: 'create', workingDraft: form });
        heldId.current = current.id;
        adopt(current.id);
        setRecord(current);
        setForm(clone(current.workingDraft));
        setBaseline(clone(current.workingDraft));
        toast?.({ variant: 'success', title: `${definitionName(current)} ${ACTION_DONE.create}` });
        navigate(`#/reports/builder?id=${encodeURIComponent(current.id)}`, { replace: true, sameForm: true });
        return true;
      }
      if (action === 'update' || (action === 'publish' && dirty)) {
        current = await sendDefinitionAction(boot, { action: 'update', id: current.id, baseVersion: current.version, workingDraft: form });
        setRecord(current);
        setForm(clone(current.workingDraft));
        setBaseline(clone(current.workingDraft));
        if (action === 'update') {
          reread(current.id);
          toast?.({ variant: 'success', title: `${definitionName(current)} ${ACTION_DONE.update}` });
          return true;
        }
      }
      const next = await sendDefinitionAction(boot, { action, id: current.id, baseVersion: current.version });
      setRecord(next);
      setBaseline(clone(next.workingDraft ?? form));
      if (action !== 'delete') reread(next.id);
      toast?.({ variant: 'success', title: `${definitionName(next)} ${ACTION_DONE[action]}` });
      if (action === 'delete') navigate('#/reports');
      return true;
    } catch (error) {
      if (error?.code === 'NOTHING_TO_PUBLISH') setFailure({ kind: 'info', version: error.details?.latestPublishedVersion ?? null });
      else if (error?.code === 'VALIDATION_FAILED') setFailure({ kind: 'fields', fields: { ...(error.fields ?? {}) }, message: error.message });
      else if (error?.code === 'STALE_VERSION' || error?.code === 'VERSION_CONFLICT') setFailure({ kind: 'stale', latest: error.details?.latest ?? null });
      else setFailure({ kind: 'error', message: error?.message, requestId: error?.requestId ?? error?.details?.requestId ?? null });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadError && !form) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Report builder" />
        <EmptyState variant="error" error={{ message: loadError.message, details: { requestId: loadError.requestId ?? loadError.details?.requestId } }} onRetry={() => setReads((n) => n + 1)} />
      </div>
    );
  }
  if (!form) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Report builder" />
        <ReportSkeleton content={null} />
      </div>
    );
  }

  const offered = allowedActions(record);
  const buttons = BUTTONS.filter(({ action }) => offered.includes(action) || (action === 'update' && offered.includes('create')));
  // Publish is drawn unavailable while the working draft, saved and typed, equals the latest published version, as the
  // server's read of the record states it; the client derives no definition state (RPT-CALC-002).
  const published = record && 'hasUnpublishedChanges' in record ? record : null;
  const nothingToPublish = Boolean(published && offered.includes('publish') && published.latestPublishedVersion !== null && !published.hasUnpublishedChanges && !dirty);
  const orgZone = displayTimeZone({}, snapshot?.bootstrap) ?? undefined;
  const encounterTypes = programs.flatMap((program) =>
    (program.encounterTypes ?? []).filter((type) => type && typeof type === 'object' && type.id).map((type) => ({ value: type.id, label: `${type.label ?? type.id} (${program.name ?? program.code})` })),
  );
  const period = form.filters.period;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Report builder"
        description={
          record ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>{record.deleted ? 'Deleted draft' : label(REPORT_DEFINITION_STATUS_LABELS, record.status)}</span>
              <span className="font-mono">{record.id}</span>
            </span>
          ) : (
            'A new report draft'
          )
        }
      />
      <FailureNotice failure={failure} onLatest={(latest) => {
        heldId.current = latest.id;
        setRecord(latest);
        setForm(clone(latest.workingDraft));
        setBaseline(clone(latest.workingDraft));
        setFailure(null);
      }} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <form className="flex flex-col gap-5" onSubmit={(event) => event.preventDefault()}>
          <Field label="Name" id={FIELD_IDS.name} required error={fieldError('name')}>
            <Input value={form.name} maxLength={80} onChange={(event) => edit((d) => ({ ...d, name: event.target.value }))} />
          </Field>
          <Field label="Description" id={FIELD_IDS.description} error={fieldError('description')}>
            <Textarea value={form.description ?? ''} maxLength={1000} onChange={(event) => edit((d) => ({ ...d, description: event.target.value }))} />
          </Field>
          <RadioGroup label="Audience" id={FIELD_IDS.audience} error={fieldError('audience')} value={form.audience} onValueChange={(value) => edit((d) => ({ ...d, audience: value }))}>
            {Object.keys(REPORT_AUDIENCE_LABELS).map((key) => (
              <RadioGroupItem key={key} value={key} label={label(REPORT_AUDIENCE_LABELS, key)} />
            ))}
          </RadioGroup>
          <Field label="Programs" id={FIELD_IDS['filters.programCodes']} hint="None chosen: every program in the reader's scope." error={fieldError('filters.programCodes')}>
            <Combobox
              multiple
              options={programs.map((p) => ({ value: p.code ?? p.id, label: p.name ?? p.code }))}
              value={form.filters.programCodes}
              placeholder="Every program"
              onValueChange={(value) => edit((d) => ({ ...d, filters: { ...d.filters, programCodes: value } }))}
            />
          </Field>
          <Field label="Encounter types" id={FIELD_IDS['filters.encounterTypeIds']} hint="None chosen: every encounter type." error={fieldError('filters.encounterTypeIds')}>
            <Combobox
              multiple
              options={encounterTypes}
              value={form.filters.encounterTypeIds}
              placeholder="Every encounter type"
              onValueChange={(value) => edit((d) => ({ ...d, filters: { ...d.filters, encounterTypeIds: value } }))}
            />
          </Field>
          <CheckboxGroup
            legend="Statuses"
            id={FIELD_IDS['filters.statuses']}
            error={fieldError('filters.statuses')}
            options={Object.keys(STATUS_LABELS).filter((key) => key !== 'draft').map((key) => ({ value: key, label: label(STATUS_LABELS, key) }))}
            value={form.filters.statuses}
            onChange={(value) => edit((d) => ({ ...d, filters: { ...d.filters, statuses: value } }))}
          />
          <CheckboxGroup
            legend="Classifications"
            id={FIELD_IDS['filters.classifications']}
            error={fieldError('filters.classifications')}
            options={Object.keys(CLASSIFICATION_LABELS).map((key) => ({ value: key, label: label(CLASSIFICATION_LABELS, key) }))}
            value={form.filters.classifications}
            onChange={(value) => edit((d) => ({ ...d, filters: { ...d.filters, classifications: value } }))}
          />
          <div className="flex flex-col gap-3">
            <SegmentedControl
              label="Period"
              id={FIELD_IDS['filters.period']}
              error={fieldError('filters.period')}
              value={period.kind}
              onValueChange={(kind) =>
                edit((d) => ({ ...d, filters: { ...d.filters, period: kind === 'fixed' ? { kind: 'fixed', fromDate: '', toDate: '' } : { kind: 'relative', preset: 'last_30_days' } } }))
              }
              options={Object.keys(REPORT_PERIOD_KIND_LABELS).map((key) => ({ value: key, label: label(REPORT_PERIOD_KIND_LABELS, key) }))}
            />
            {period.kind === 'fixed' ? (
              <div className="flex flex-wrap gap-4">
                {[
                  ['fromDate', 'From'],
                  ['toDate', 'To'],
                ].map(([name, text]) => (
                  <Field key={name} label={text} className="w-48">
                    <DateInput timeZone={orgZone} value={period[name] ?? ''} onChange={(event) => edit((d) => ({ ...d, filters: { ...d.filters, period: { ...d.filters.period, [name]: event.target.value } } }))} />
                  </Field>
                ))}
              </div>
            ) : (
              <Field label="Preset" className="w-64">
                <Select
                  options={PERIOD_PRESETS.filter((key) => key !== 'custom').map((key) => ({ value: key, label: label(PERIOD_PRESET_LABELS, key) }))}
                  value={period.preset}
                  onValueChange={(preset) => edit((d) => ({ ...d, filters: { ...d.filters, period: { kind: 'relative', preset } } }))}
                />
              </Field>
            )}
          </div>
          <Field label="Group by" id={FIELD_IDS.groupBy} error={fieldError('groupBy')} className="w-64">
            <Select
              options={Object.keys(REPORT_GROUP_BY_LABELS).map((key) => ({ value: key, label: label(REPORT_GROUP_BY_LABELS, key) }))}
              value={form.groupBy}
              onValueChange={(groupBy) =>
                edit((d) => {
                  const allowed = allowedMetricsFor(groupBy);
                  const metrics = d.metrics
                    .filter((m) => allowed.includes(m.key))
                    .map((m) => {
                      if (groupBy !== 'rubric' || !m.params?.rubricCode) return m;
                      const { rubricCode: _code, ...params } = m.params;
                      return { ...m, params };
                    });
                  const next = { ...d, groupBy, metrics };
                  return chartAllowed(next.chartType, next) ? next : { ...next, chartType: 'table' };
                })
              }
            />
          </Field>
          <MetricList
            metrics={form.metrics}
            groupBy={form.groupBy}
            errorFor={metricErrors}
            listError={fieldError('metrics')}
            onChange={(metrics) => edit((d) => {
              const next = { ...d, metrics };
              return chartAllowed(next.chartType, next) ? next : { ...next, chartType: 'table' };
            })}
          />
          <RadioGroup label="Chart type" id={FIELD_IDS.chartType} error={fieldError('chartType')} value={form.chartType} onValueChange={(chartType) => edit((d) => ({ ...d, chartType }))}>
            {Object.keys(REPORT_CHART_TYPE_LABELS).map((key) => (
              <RadioGroupItem key={key} value={key} label={label(REPORT_CHART_TYPE_LABELS, key)} disabled={!chartAllowed(key, form)} />
            ))}
          </RadioGroup>
          <div className="flex flex-wrap gap-2 border-t border-border pt-4">
            {buttons.map(({ action, label: text }) => (
              <Button
                key={action}
                type="button"
                variant={action === 'update' ? 'primary' : action === 'delete' ? 'danger' : 'secondary'}
                loading={busy && !pending}
                disabledReason={action === 'publish' && nothingToPublish ? `Nothing new to publish: the working draft equals version ${published.latestPublishedVersion}.` : undefined}
                onClick={() => (CONFIRM[action] ? setPending(action) : act(action))}
              >
                {text}
              </Button>
            ))}
          </div>
        </form>
        <Preview preview={preview} previewable={previewable} draft={draft} programs={programs} users={audienceUsers} asUser={asUser} onAs={setPreviewAs} />
      </div>
      {pending ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => (open ? undefined : setPending(null))}
          title={`${BUTTONS.find((b) => b.action === pending).label} ${definitionName(record)}?`}
          description={CONFIRM[pending]}
          confirmLabel={BUTTONS.find((b) => b.action === pending).label}
          confirmVariant={pending === 'delete' ? 'danger' : 'primary'}
          onConfirm={() => act(pending)}
        />
      ) : null}
    </div>
  );
}

/** A group of checkboxes named by its legend. */
function CheckboxGroup({ legend, id, error, options, value, onChange }) {
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset id={id} aria-describedby={errorId} className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-muted">{legend}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {options.map((option) => (
          <Field key={option.value} label={option.label}>
            <Checkbox
              checked={value.includes(option.value)}
              onCheckedChange={(checked) => onChange(checked ? [...value, option.value] : value.filter((v) => v !== option.value))}
            />
          </Field>
        ))}
      </div>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </fieldset>
  );
}

/**
 * The chosen metrics, each with its parameter inputs and a remove button,
 * and the "Add metric" picker offering exactly the grouping's allow-list.
 * @spec RPT-SCREEN-014, RPT-DEF-020
 */
function MetricList({ metrics, groupBy, errorFor, listError, onChange }) {
  const offered = (BUILDER_METRICS[groupBy] ?? NONE).map((key) => ({ value: key, label: METRICS[key]?.label ?? key }));
  return (
    <div className="flex flex-col gap-3">
      <span className="text-sm font-medium text-muted">Metrics</span>
      {metrics.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {metrics.map((metric, i) => {
            const params = (METRICS[metric.key]?.params ?? NONE).filter((name) => PARAM_CHOICES[name] && !(name === 'rubricCode' && groupBy === 'rubric'));
            const errors = errorFor(i);
            return (
              <li key={`${metric.key}-${i}`} className="flex flex-col gap-2 rounded-md border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium">{metricName(metric)}</span>
                  <IconButton aria-label={`Remove ${metricName(metric)}`} size={32} onClick={() => onChange(metrics.filter((_, j) => j !== i))}>
                    <X aria-hidden="true" focusable="false" className="size-4" />
                  </IconButton>
                </div>
                {params.map((name) => (
                  <Field key={name} label={PARAM_CHOICES[name].label} className="w-56">
                    <Select
                      options={PARAM_CHOICES[name].options}
                      value={metric.params?.[name]}
                      onValueChange={(value) => onChange(metrics.map((m, j) => (j === i ? { ...m, params: { ...m.params, [name]: value } } : m)))}
                    />
                  </Field>
                ))}
                {errors.map((message) => (
                  <FieldError key={message}>{message}</FieldError>
                ))}
              </li>
            );
          })}
        </ul>
      ) : null}
      <Field label="Add metric" id={FIELD_IDS.metrics} error={listError} className="w-72">
        <Combobox options={offered} value={null} placeholder="Choose a metric" onValueChange={(key) => key && onChange([...metrics, newMetric(key, groupBy)])} />
      </Field>
    </div>
  );
}

/** Focus the control a summary link names, or the first focusable inside it. */
function focusControl(id) {
  const target = document.getElementById(id);
  if (!target) return;
  const focusable = target.matches('input, textarea, button, select, [tabindex]') ? target : target.querySelector('input, textarea, button, select, [tabindex]:not([tabindex="-1"])');
  focusable?.focus();
}

/**
 * A refused save: the 422 error summary linking each message to its field,
 * the conflict banner of a stale version (the typed draft kept), or the
 * refusal's message with its request ID; nothing new to publish is an info
 * notice, not a failure.
 * @spec RPT-SCREEN-019, RPT-SCREEN-020, RPT-SCREEN-024, UI-DS-A11Y-018, UI-DS-A11Y-019
 */
function FailureNotice({ failure, onLatest }) {
  if (!failure) return null;
  if (failure.kind === 'info') {
    return (
      <Banner variant="info" title="Nothing new to publish">
        {failure.version ? `The working draft equals version ${failure.version}, which stays the latest published version.` : 'The working draft equals the latest published version.'}
      </Banner>
    );
  }
  if (failure.kind === 'stale') {
    return (
      <Banner
        variant="warning"
        title="This report was changed by someone else."
        actions={
          failure.latest ? (
            <Button variant="secondary" size={32} onClick={() => onLatest(failure.latest)}>
              Load the latest version
            </Button>
          ) : null
        }
      >
        Your typed changes are kept and were not saved. Loading the latest version replaces them.
      </Banner>
    );
  }
  if (failure.kind === 'fields') {
    const entries = Object.entries(failure.fields);
    return (
      <Banner variant="danger" title="Check these fields">
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {entries.map(([path, message]) => {
            const short = path.replace(/^workingDraft\./, '');
            const id = FIELD_IDS[short] ?? (short.startsWith('metrics') ? FIELD_IDS.metrics : FIELD_IDS[short.split('.').slice(0, 2).join('.')]);
            return (
              <li key={path}>
                {id ? (
                  <a
                    href={`#${id}`}
                    className="underline underline-offset-2"
                    onClick={(event) => {
                      event.preventDefault();
                      focusControl(id);
                    }}
                  >
                    {message}
                  </a>
                ) : (
                  message
                )}
              </li>
            );
          })}
        </ul>
      </Banner>
    );
  }
  return (
    <Banner variant="danger" title="The change was not saved">
      {failure.message}
      {failure.requestId ? (
        <>
          {' '}
          <RequestId requestId={failure.requestId} className="justify-start" />
        </>
      ) : null}
    </Banner>
  );
}

/**
 * The preview region: the working draft as typed, run on the server as the
 * chosen reader of the audience would see it, rendered as the report page
 * renders it.
 * @spec RPT-SCREEN-015, RPT-CALC-011, UI-WORK-TABLE-045
 */
function Preview({ preview, previewable, draft, programs, users, asUser, onAs }) {
  const { data, status, error, refreshing, refetch } = preview;
  const failed = status.state === 'failed';
  let body;
  if (!previewable) body = <p className="text-sm text-muted">Add a metric to preview the report.</p>;
  else if (failed) {
    const failureOf = error ?? status.lastFailure;
    body = <EmptyState variant="error" error={{ message: failureOf?.message, details: { requestId: failureOf?.requestId ?? failureOf?.details?.requestId } }} onRetry={refetch} />;
  } else if (!data) body = <ReportSkeleton content={draft} />;
  else {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">{periodWords(resultPeriod(data))}</p>
        {data.warnings?.length ? (
          <Banner variant="warning" title="Review this report">
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {data.warnings.map((warning, i) => (
                <li key={`${warning.code}-${i}`}>{warning.message}</li>
              ))}
            </ul>
          </Banner>
        ) : null}
        {/* Its own sideways scroll; inside a scroll box a sticky header would stick to the box and cover the first rows. */}
        <div className="min-w-0 overflow-x-auto [&_th]:static">
          <ReportFigures result={data} metrics={draft.metrics} chartType={draft.chartType} run={null} programs={programs} label="Preview" />
        </div>
      </div>
    );
  }
  return (
    <DensityProvider>
      <Card aria-labelledby="report-preview-heading" className="flex min-w-0 flex-col gap-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="report-preview-heading" className="text-h2">
            Preview
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            {refreshing && !failed ? <span className="text-small text-muted">Updating</span> : null}
            {data && !failed && previewable && draft.chartType === 'table' ? <DensityControl /> : null}
          </div>
        </div>
        <Field label="Preview as" hint="An active user of the audience role. None chosen: what you see." className="w-72 max-w-full">
          <Combobox options={users.map((u) => ({ value: u.id, label: u.name }))} value={asUser} placeholder="Choose a reader" onValueChange={onAs} />
        </Field>
        {body}
      </Card>
    </DensityProvider>
  );
}
