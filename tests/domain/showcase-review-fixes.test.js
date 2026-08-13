// Showcase review fixes in the shared reporting module (reporting design: Headline templates, The
// MetricValue contract; Decisions rows "Chart headline templates", "Most common headline with a
// tie"): one stage name, grouped counts in a display, and the return reasons tie wording.
//
// Vitest project 'server' (node). Test data only.
import { describe, expect, it } from 'vitest';

import { mostCommonHeadline } from '../../src/domain/metrics/charts.js';
import { stagePhrase } from '../../src/domain/metrics/summary.js';
import { metricValue } from '../../src/domain/metrics/values.js';
import { SLA_STAGE_TYPES } from '../../src/domain/constants.js';
import { STAGE_LABELS } from '../../src/ui/labels.js';

describe('stage names in chart headlines', () => {
  // @spec RPT-CHART-060
  it('returns the STAGE_LABELS name of every SLA stage', () => {
    for (const stage of SLA_STAGE_TYPES) expect(stagePhrase(stage), stage).toBe(STAGE_LABELS[stage]);
  });
});

describe('grouped counts in a display', () => {
  const basis = { fromDate: '2026-09-09', toDate: '2026-10-08', programCodes: ['TSTP'], timezoneRule: 'program' };

  // @spec RPT-VALUE-032
  it('writes x and y of a rate with a comma thousands separator', () => {
    const figure = metricValue({ key: 'sla.finalized_compliance', unit: 'rate', numerator: 1355, denominator: 1380, basis });
    expect(figure.display).toBe('98.2% (1,355 of 1,380)');
  });

  // @spec RPT-VALUE-032
  it('writes n of a score and a whole count with a comma thousands separator', () => {
    expect(metricValue({ key: 'quality.avg_score', unit: 'score', value: 78.7, n: 1234, basis }).display).toBe('78.7% (n = 1,234)');
    expect(metricValue({ key: 'queue.recurrence_active', unit: 'count', value: 12345, n: 12345, basis }).display).toBe('12,345');
  });
});

describe('the Why work is returned tie wording', () => {
  const row = (label, value) => ({ label, figure: { value } });

  // @spec RPT-CHART-046
  it('reads "(on the 1 return)" when both reasons were cited on the one return', () => {
    const text = mostCommonHeadline([row('Evidence missing', 1), row('N/A misapplied', 1)], { one: 'return reason', many: 'return reasons', of: '1 return', total: 1 });
    expect(text).toBe('Evidence missing and N/A misapplied were the most common return reasons (on the 1 return)');
  });

  // @spec RPT-CHART-046
  it('reads "(each on all n returns)" when the shared count equals every return, and keeps "x each of y" otherwise', () => {
    expect(mostCommonHeadline([row('A', 3), row('B', 3)], { one: 'return reason', many: 'return reasons', of: '3 returns', total: 3 })).toBe(
      'A and B were the most common return reasons (each on all 3 returns)',
    );
    expect(mostCommonHeadline([row('A', 2), row('B', 2)], { one: 'return reason', many: 'return reasons', of: '5 returns', total: 5 })).toBe(
      'A and B were the most common return reasons (2 each of 5 returns)',
    );
  });
});
