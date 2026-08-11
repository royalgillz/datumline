// The report-cell drill target in the shared module (sub-slice 11a, area A8;
// decision G259): encodeDrillTarget and decodeDrillTarget of
// src/domain/metrics/drillTarget.js (through src/domain/metrics.js) carry
// `definitionId`, `publishedVersion` and `groupKey` in the table order of
// docs/intent/reporting/reporting-design.md (Drill-target encoding, Report
// cells), and the strict drilldownQueryRequest of src/domain/schemas/reports.js
// takes them with none of the period, program, filter or page inputs. The
// server half (the drilled rows reproduce the cell) is
// tests/api/reports/report-drilldown.test.js.
//
// Test data only: every ID below is made up.
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { decodeDrillTarget, encodeDrillTarget } from '../../src/domain/metrics.js';
import { drilldownQueryRequest } from '../../src/domain/schemas/reports.js';

import { testUlid } from '../helpers/server/seeded-random.js';

const DEFINITION_ID = `RPD-${testUlid(1, Date.parse('2026-09-01T00:00:00.000Z'))}`;

const cell = (overrides = {}) => ({
  key: 'rubric.avg_rating',
  params: {},
  part: 'population',
  definitionId: DEFINITION_ID,
  publishedVersion: 2,
  groupKey: 'L10',
  asOfIso: '2026-10-05T14:00:00.000Z',
  storeEpoch: 'EPOCH-RPT-01JA4M2Q7X',
  fp: '0123456789abcdef',
  ...overrides,
});

describe('the report-cell drill target', () => {
  // @spec RPT-DRILL-022, RPT-DRILL-038
  it('encodes the definition, version and group key in the table order and decodes them unchanged', () => {
    const query = encodeDrillTarget(cell());
    expect([...new URLSearchParams(query).keys()]).toEqual(['key', 'part', 'definitionId', 'publishedVersion', 'groupKey', 'asOfIso', 'storeEpoch', 'fp']);
    expect(decodeDrillTarget(query)).toEqual({ target: cell(), errors: {} });
    // A totals cell has no groupKey.
    const { groupKey: _none, ...totals } = cell();
    expect(decodeDrillTarget(encodeDrillTarget(totals))).toEqual({ target: totals, errors: {} });
  });

  // @spec RPT-DRILL-023, RPT-DRILL-038
  it('refuses a report cell link with a period, programs or filter, without its version, or with a malformed definition or version', () => {
    const base = encodeDrillTarget(cell());
    for (const [extra, name] of [
      ['preset=last_30_days', 'preset'],
      ['fromDate=2026-09-01', 'fromDate'],
      ['programCodes=HAVEN', 'programCodes'],
      ['filter=status%3Dclosed', 'filter'],
    ]) {
      expect(Object.keys(decodeDrillTarget(`${base}&${extra}`).errors), name).toEqual([name]);
    }
    expect(Object.keys(decodeDrillTarget(encodeDrillTarget(cell({ publishedVersion: undefined }))).errors)).toEqual(['publishedVersion']);
    expect(Object.keys(decodeDrillTarget(base.replace('publishedVersion=2', 'publishedVersion=0')).errors)).toEqual(['publishedVersion']);
    expect(Object.keys(decodeDrillTarget(base.replace(DEFINITION_ID, 'RPV-1')).errors)).toEqual(['definitionId']);
    // A figure link never names a version or group key without its definition.
    const { definitionId: _id, ...figure } = cell();
    expect(Object.keys(decodeDrillTarget(encodeDrillTarget(figure)).errors).sort()).toEqual(['groupKey', 'publishedVersion']);
  });

  // @spec RPT-DRILL-038
  it('is a valid strict drill-down request, which refuses the same mixtures', () => {
    expect(drilldownQueryRequest.safeParse(cell()).success).toBe(true);
    expect(drilldownQueryRequest.safeParse({ ...cell(), limit: 50 }).success).toBe(true);
    for (const extra of [{ preset: 'last_30_days' }, { programCodes: ['HAVEN'] }, { filter: { status: 'closed' } }, { page: 'me' }, { publishedVersion: undefined }]) {
      expect(drilldownQueryRequest.safeParse({ ...cell(), ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    const { definitionId: _id, ...figure } = cell();
    expect(drilldownQueryRequest.safeParse(figure).success).toBe(false);
  });
});
