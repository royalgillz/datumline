// Working-draft validation of a report definition in the shared reporting
// module: validateWorkingDraft(draft, { programs, encounterTypes, catalog,
// forPublish }) of src/domain/metrics/report.js (decision G258 of
// docs/research/slice11/decisions-11.md), the pure half of the rules the
// server applies on `update` and `publish`. Name uniqueness needs the store
// and is the server's half (tests/api/reports/definition-validation.test.js).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Report definition record, Validation, Builder
// metrics) and decision G264 (Inactive programs and encounter types are
// accepted; an unknown or removed one is not).
//
// Contract the tests fix where the design leaves the shape open (sub-slice
// 11a plan, area A2):
//   - the result is `{ ok, fields: [{ path, code, message }] }`, every failure
//     together, `ok` true exactly when `fields` is empty;
//   - every path is the dotted path under `workingDraft` the server answers
//     with (`workingDraft.metrics.2.key`), array indexes as numbers;
//   - `programs` are MDATA program records (`id` the program code,
//     `status`, embedded `encounterTypes`), `encounterTypes` the flat list of
//     their `{ id, label, status }` entries; a removed encounter type is one
//     absent from every list; `catalog` is METRICS;
//   - an empty fixed-period bound is the empty string;
//   - "on that metric's path" is `workingDraft.metrics.<i>` or a path below
//     it; "on that path" for a program code or encounter type is the list
//     entry `...programCodes.<i>` or the list itself.
//
// Test data only: every code, label and ID below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { METRICS } from '../../src/domain/metrics.js';
import { PERIOD_PRESETS } from '../../src/domain/metrics/periods.js';
import { validateWorkingDraft } from '../../src/domain/metrics/report.js';

import { buildEncounterType, buildProgramRecord, HAVEN, OTHER } from '../helpers/server/mdata-record-builders.js';

const ET_ACTIVE = buildEncounterType('Inbound call');
const ET_INACTIVE = buildEncounterType('Outbound follow-up', 'inactive');
const ET_OTHER = buildEncounterType('Callback', 'active');
/** An encounter type ID no program lists (unknown, or removed from its program). */
const ET_REMOVED = buildEncounterType('Removed entry').id;

const PROGRAMS = Object.freeze([
  buildProgramRecord(HAVEN, { status: 'active', encounterTypes: [ET_ACTIVE, ET_INACTIVE] }),
  // An Inactive program stays selectable for historical reports (G264).
  buildProgramRecord(OTHER, { status: 'inactive', encounterTypes: [ET_OTHER] }),
]);
const ENCOUNTER_TYPES = Object.freeze(PROGRAMS.flatMap((p) => p.encounterTypes));

const RELATIVE_PRESETS = PERIOD_PRESETS.filter((preset) => preset !== 'custom');

/** A working draft that passes every rule (publishable). */
function draft(overrides = {}) {
  const { filters, ...rest } = overrides;
  return {
    name: 'Quality by program',
    description: 'Monthly quality figures for the program leads.',
    audience: 'qa_lead',
    filters: {
      programCodes: [HAVEN],
      statuses: [],
      classifications: [],
      encounterTypeIds: [],
      period: { kind: 'relative', preset: 'last_30_days' },
      ...filters,
    },
    groupBy: 'program',
    metrics: [{ key: 'quality.avg_score', params: {} }],
    chartType: 'table',
    ...rest,
  };
}

function validate(workingDraft, { forPublish = true } = {}) {
  return validateWorkingDraft(workingDraft, { programs: PROGRAMS, encounterTypes: ENCOUNTER_TYPES, catalog: METRICS, forPublish });
}

/** The failing paths, sorted; asserts the result shape on the way. */
function pathsOf(result) {
  expect(Array.isArray(result.fields)).toBe(true);
  for (const field of result.fields) {
    expect(typeof field.path).toBe('string');
    expect(field.path.startsWith('workingDraft.')).toBe(true);
    expect(typeof field.code).toBe('string');
    expect(typeof field.message).toBe('string');
    expect(field.message.trim().length).toBeGreaterThan(0);
  }
  expect(result.ok).toBe(result.fields.length === 0);
  return result.fields.map((f) => f.path).sort();
}

function expectValid(workingDraft, options) {
  expect(pathsOf(validate(workingDraft, options))).toEqual([]);
}

function expectFailsExactly(workingDraft, paths, options) {
  expect(pathsOf(validate(workingDraft, options))).toEqual([...paths].sort());
}

/** Some failing path is `base` or lies below it. */
function expectFailsUnder(workingDraft, base, options) {
  const paths = pathsOf(validate(workingDraft, options));
  expect(paths.some((p) => p === base || p.startsWith(`${base}.`)), `expected a failure at ${base}, got ${JSON.stringify(paths)}`).toBe(true);
  return paths;
}

describe('validateWorkingDraft: every failure together', () => {
  // @spec RPT-VALID-001
  it('accepts a complete working draft', () => {
    const result = validate(draft());
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual([]);
  });

  // @spec RPT-VALID-001
  it('returns every failing rule in one result, each on its path under workingDraft', () => {
    const many = draft({
      name: 'ab',
      audience: 'qas',
      groupBy: 'program',
      chartType: 'line',
      metrics: [
        { key: 'quality.avg_score', params: {} },
        { key: 'review.decisions', params: {} },
        { key: 'queue.overdue', params: {} },
      ],
    });
    expectFailsExactly(many, ['workingDraft.name', 'workingDraft.audience', 'workingDraft.metrics.2.key', 'workingDraft.chartType']);
  });
});

describe('validateWorkingDraft: metrics present on update, required on publish', () => {
  // @spec RPT-VALID-002
  it('accepts an empty metrics list when the draft is saved (update)', () => {
    expectValid(draft({ metrics: [] }), { forPublish: false });
  });

  // @spec RPT-VALID-002
  it('still reports the other rules of an incomplete draft on update', () => {
    expectFailsExactly(draft({ metrics: [], audience: 'administrator' }), ['workingDraft.audience'], { forPublish: false });
  });

  // @spec RPT-VALID-003
  it('rejects a draft with no metric on publish, on workingDraft.metrics', () => {
    expectFailsExactly(draft({ metrics: [] }), ['workingDraft.metrics'], { forPublish: true });
  });
});

describe('validateWorkingDraft: name, description and audience', () => {
  // @spec RPT-VALID-004
  it.each([
    ['two characters', 'ab'],
    ['two characters once trimmed', '   ab   '],
    ['only spaces', '      '],
    ['81 characters', 'x'.repeat(81)],
    ['81 characters once trimmed', `  ${'y'.repeat(81)}  `],
  ])('rejects a name of %s on workingDraft.name', (_label, name) => {
    expectFailsExactly(draft({ name }), ['workingDraft.name']);
  });

  // @spec RPT-VALID-004
  it.each([
    ['3 characters', 'abc'],
    ['3 characters with surrounding spaces', '  abc  '],
    ['80 characters', 'z'.repeat(80)],
    ['80 characters with surrounding spaces', ` ${'w'.repeat(80)} `],
  ])('accepts a name of %s', (_label, name) => {
    expectValid(draft({ name }));
  });

  // @spec RPT-VALID-006
  it('rejects a description over 1,000 characters on workingDraft.description and accepts 1,000 or none', () => {
    expectFailsExactly(draft({ description: 'd'.repeat(1001) }), ['workingDraft.description']);
    expectValid(draft({ description: 'd'.repeat(1000) }));
    expectValid(draft({ description: 'Line one.\nLine two.' }));
    const { description: _omitted, ...withoutDescription } = draft();
    expectValid(withoutDescription);
  });

  // @spec RPT-VALID-007
  it.each(['qas', 'ops_personnel', 'administrator', 'everyone', ''])('rejects the audience %j on workingDraft.audience', (audience) => {
    expectFailsExactly(draft({ audience }), ['workingDraft.audience']);
  });

  // @spec RPT-VALID-007
  it.each(['qa_lead', 'ops_lead', 'program_director'])('accepts the listed audience role key %s', (audience) => {
    expectValid(draft({ audience }));
  });
});

describe('validateWorkingDraft: the period', () => {
  const PERIOD = 'workingDraft.filters.period';

  // @spec RPT-VALID-008
  it.each([
    ['a fromDate that is not a real date', { kind: 'fixed', fromDate: '2026-02-30', toDate: '2026-03-31' }],
    ['a toDate in the wrong form', { kind: 'fixed', fromDate: '2026-03-01', toDate: '2026/03/31' }],
    ['a fromDate later than toDate', { kind: 'fixed', fromDate: '2026-10-09', toDate: '2026-10-08' }],
    ['a preset', { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30', preset: 'last_30_days' }],
  ])('rejects a fixed period with %s on workingDraft.filters.period', (_label, period) => {
    expectFailsExactly(draft({ filters: { period } }), [PERIOD]);
  });

  // @spec RPT-VALID-008
  it('accepts a fixed period of valid ordered date keys, a single day included', () => {
    expectValid(draft({ filters: { period: { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' } } }));
    expectValid(draft({ filters: { period: { kind: 'fixed', fromDate: '2026-10-08', toDate: '2026-10-08' } } }));
  });

  // @spec RPT-VALID-009
  it.each([
    ['an empty fromDate', { kind: 'fixed', fromDate: '', toDate: '2026-10-31' }],
    ['an empty toDate', { kind: 'fixed', fromDate: '2026-10-01', toDate: '' }],
    ['both bounds empty', { kind: 'fixed', fromDate: '', toDate: '' }],
  ])('accepts a fixed period with %s', (_label, period) => {
    expectValid(draft({ filters: { period } }));
  });

  // @spec RPT-VALID-010
  it.each([
    ['the preset custom', { kind: 'relative', preset: 'custom' }],
    ['a preset not in the preset table', { kind: 'relative', preset: 'next_week' }],
    ['a fromDate beside its preset', { kind: 'relative', preset: 'last_7_days', fromDate: '2026-10-01' }],
    ['both dates beside its preset', { kind: 'relative', preset: 'current_month', fromDate: '2026-10-01', toDate: '2026-10-31' }],
  ])('rejects a relative period with %s on workingDraft.filters.period', (_label, period) => {
    expectFailsExactly(draft({ filters: { period } }), [PERIOD]);
  });

  // @spec RPT-VALID-010
  it.each(RELATIVE_PRESETS)('accepts a relative period with the preset %s', (preset) => {
    expectValid(draft({ filters: { period: { kind: 'relative', preset } } }));
  });
});

describe('validateWorkingDraft: master-data references', () => {
  // @spec RPT-VALID-011
  it('rejects a program code no program record has, on that entry', () => {
    const paths = expectFailsUnder(draft({ filters: { programCodes: [HAVEN, 'ZZQX'] } }), 'workingDraft.filters.programCodes');
    expect(paths).not.toContain('workingDraft.filters.programCodes.0');
    expect(paths.every((p) => p.startsWith('workingDraft.filters.programCodes'))).toBe(true);
  });

  // @spec RPT-VALID-011
  it('rejects an encounter type ID that is unknown or removed from its program, on that entry', () => {
    const paths = expectFailsUnder(draft({ filters: { encounterTypeIds: [ET_ACTIVE.id, ET_REMOVED] } }), 'workingDraft.filters.encounterTypeIds');
    expect(paths).not.toContain('workingDraft.filters.encounterTypeIds.0');
    expect(paths.every((p) => p.startsWith('workingDraft.filters.encounterTypeIds'))).toBe(true);
  });

  // @spec RPT-VALID-011
  it('accepts an Inactive program and an Inactive encounter type (G264)', () => {
    expectValid(draft({ filters: { programCodes: [HAVEN, OTHER], encounterTypeIds: [ET_ACTIVE.id, ET_INACTIVE.id, ET_OTHER.id] } }));
  });

  // @spec RPT-VALID-011
  it('accepts empty program and encounter type lists (every program in the viewer scope)', () => {
    expectValid(draft({ filters: { programCodes: [], encounterTypeIds: [] } }));
  });
});

describe('validateWorkingDraft: metrics against the builder allow-list', () => {
  // @spec RPT-VALID-012
  it.each([
    ['status', 'quality.avg_score'],
    ['rubric', 'quality.evaluations'],
    ['qas', 'quality.red_flag_rate'],
    ['classification', 'quality.meets_rate'],
    ['program', 'queue.overdue'],
    ['none', 'sla.outcome'],
    ['month', 'effort.active_minutes'],
    ['week', 'no.such_metric'],
  ])('rejects, for groupBy %s, the metric %s on that metric path', (groupBy, key) => {
    const paths = expectFailsUnder(draft({ groupBy, chartType: 'table', metrics: [{ key, params: {} }] }), 'workingDraft.metrics.0');
    expect(paths.every((p) => p.startsWith('workingDraft.metrics.0'))).toBe(true);
  });

  // @spec RPT-VALID-012
  it.each([
    ['an unknown classification', { classification: 'excellent' }],
    ['a missing parameter', {}],
  ])('rejects quality.classification_mix with %s on that metric path', (_label, params) => {
    const paths = expectFailsUnder(
      draft({ metrics: [{ key: 'quality.avg_score', params: {} }, { key: 'quality.classification_mix', params }] }),
      'workingDraft.metrics.1',
    );
    expect(paths.every((p) => p.startsWith('workingDraft.metrics.1'))).toBe(true);
  });

  // @spec RPT-VALID-012
  it('rejects a metric that appears twice, on the repeated metric path', () => {
    const paths = pathsOf(
      validate(
        draft({
          metrics: [
            { key: 'quality.avg_score', params: {} },
            { key: 'review.decisions', params: {} },
            { key: 'quality.avg_score', params: {} },
          ],
        }),
      ),
    );
    // The later entry fails (reporting design, Validation).
    expect(paths).toEqual(['workingDraft.metrics.2']);
  });

  // @spec RPT-VALID-012
  it('takes no rubricCode for a rubric metric of a rubric report, and refuses one on its params path', () => {
    expectValid(draft({ groupBy: 'rubric', metrics: [{ key: 'rubric.avg_rating', params: {} }] }));
    expectFailsExactly(draft({ groupBy: 'rubric', metrics: [{ key: 'rubric.avg_rating', params: { rubricCode: 'R1' } }] }), ['workingDraft.metrics.0.params.rubricCode']);
  });

  // @spec RPT-VALID-012
  it('allows quality.classification_mix once per classification', () => {
    expectValid(
      draft({
        metrics: [
          { key: 'quality.classification_mix', params: { classification: 'meets_standard' } },
          { key: 'quality.classification_mix', params: { classification: 'critical' } },
        ],
      }),
    );
  });

  // @spec RPT-VALID-012
  it.each([
    ['submission.time_to_submit', 'statistic', 'max'],
    ['sla.median_duration', 'stageType', 'x'],
  ])('rejects %s with %s outside its value domain on that params path', (key, param, value) => {
    expectFailsExactly(draft({ metrics: [{ key, params: { [param]: value } }] }), [`workingDraft.metrics.0.params.${param}`]);
  });

  // @spec RPT-VALID-012
  it('accepts a parameterised metric with valid params', () => {
    expectValid(draft({ metrics: [{ key: 'quality.classification_mix', params: { classification: 'meets_standard' } }] }));
  });
});

describe('validateWorkingDraft: chart rules', () => {
  // @spec RPT-VALID-013
  it.each(['none', 'program', 'status'])('rejects chartType line with groupBy %s on workingDraft.chartType', (groupBy) => {
    expectFailsExactly(draft({ groupBy, chartType: 'line', metrics: [{ key: 'evaluations.submitted', params: {} }] }), ['workingDraft.chartType']);
  });

  // @spec RPT-VALID-013
  it.each(['week', 'month'])('accepts chartType line with groupBy %s', (groupBy) => {
    expectValid(draft({ groupBy, chartType: 'line' }));
  });

  // @spec RPT-VALID-014
  it('rejects chartType classification_bar without quality.classification_mix on workingDraft.metrics', () => {
    expectFailsExactly(draft({ chartType: 'classification_bar', metrics: [{ key: 'quality.meets_rate', params: {} }] }), ['workingDraft.metrics']);
  });

  // @spec RPT-VALID-014
  it('accepts chartType classification_bar with quality.classification_mix among its metrics', () => {
    expectValid(
      draft({
        chartType: 'classification_bar',
        metrics: [
          { key: 'quality.avg_score', params: {} },
          { key: 'quality.classification_mix', params: { classification: 'high' } },
        ],
      }),
    );
  });

  // @spec RPT-VALID-015
  it.each(['program', 'week', 'month'])('rejects chartType metric_cards with groupBy %s on workingDraft.chartType', (groupBy) => {
    expectFailsExactly(draft({ groupBy, chartType: 'metric_cards' }), ['workingDraft.chartType']);
  });

  // @spec RPT-VALID-015
  it('accepts chartType metric_cards with groupBy none', () => {
    expectValid(draft({ groupBy: 'none', chartType: 'metric_cards' }));
  });

  // @spec RPT-VALID-016
  it.each([
    ['care_navigator', 'bar'],
    ['qas', 'bar'],
    ['care_navigator', 'classification_bar'],
  ])('rejects groupBy %s with chartType %s on workingDraft.chartType', (groupBy, chartType) => {
    const metrics =
      chartType === 'classification_bar'
        ? [{ key: 'quality.classification_mix', params: { classification: 'medium' } }]
        : [{ key: 'quality.avg_score', params: {} }];
    expectFailsExactly(draft({ groupBy, chartType, metrics }), ['workingDraft.chartType']);
  });

  // @spec RPT-VALID-016
  it.each(['care_navigator', 'qas'])('accepts groupBy %s with chartType table', (groupBy) => {
    expectValid(draft({ groupBy, chartType: 'table' }));
  });
});

describe('validateWorkingDraft: unknown fields', () => {
  // @spec RPT-VALID-017
  it.each([
    ['a sort field', { sort: { key: 'quality.avg_score', direction: 'desc' } }, 'workingDraft.sort'],
    ['a limit field', { limit: 10 }, 'workingDraft.limit'],
    ['a top N field', { topN: 5 }, 'workingDraft.topN'],
    ['an unknown field', { owner: 'someone' }, 'workingDraft.owner'],
  ])('rejects %s on its own path', (_label, extra, path) => {
    expectFailsExactly({ ...draft(), ...extra }, [path]);
  });

  // @spec RPT-VALID-017
  it('rejects a Care Navigator filter (not offered by the builder) and an unknown metric field on their paths', () => {
    const base = draft();
    expectFailsExactly({ ...base, filters: { ...base.filters, careNavigatorIds: ['CN-1'] } }, ['workingDraft.filters.careNavigatorIds']);
    expectFailsExactly({ ...base, metrics: [{ key: 'quality.avg_score', params: {}, sort: 'desc' }] }, ['workingDraft.metrics.0.sort']);
    const paths = expectFailsUnder({ ...base, filters: { ...base.filters, period: { kind: 'relative', preset: 'last_7_days', limit: 3 } } }, 'workingDraft.filters.period');
    expect(paths.every((p) => p.startsWith('workingDraft.filters.period'))).toBe(true);
  });
});

describe('validateWorkingDraft: enumerated values', () => {
  // @spec RPT-VALID-018
  it('rejects the status draft and an unknown status key on their entries', () => {
    expectFailsExactly(draft({ filters: { statuses: ['submitted', 'draft'] } }), ['workingDraft.filters.statuses.1']);
    expectFailsExactly(draft({ filters: { statuses: ['pending_review'] } }), ['workingDraft.filters.statuses.0']);
  });

  // @spec RPT-VALID-018
  it('accepts every status key except draft', () => {
    expectValid(draft({ filters: { statuses: ['submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'] } }));
  });

  // @spec RPT-VALID-018
  it('rejects an unknown classification key on its entry and accepts the four keys', () => {
    expectFailsExactly(draft({ filters: { classifications: ['meets_standard', 'excellent'] } }), ['workingDraft.filters.classifications.1']);
    expectValid(draft({ filters: { classifications: ['meets_standard', 'medium', 'high', 'critical'] } }));
  });

  // @spec RPT-VALID-018
  it.each(['target', 'team', 'day'])('rejects the groupBy %s on workingDraft.groupBy', (groupBy) => {
    expectFailsUnder(draft({ groupBy }), 'workingDraft.groupBy');
  });

  // @spec RPT-VALID-018
  it.each(['pie', 'scatter', ''])('rejects the chartType %j on workingDraft.chartType', (chartType) => {
    expectFailsUnder(draft({ chartType }), 'workingDraft.chartType');
  });
});
