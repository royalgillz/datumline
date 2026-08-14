// The rubric heatmap headline (RPT-CHART-066): `lowestRatingHeadline(columns)` in
// src/domain/metrics/charts.js, which `chartFor('rubric_heatmap')` writes. Expected values come from
// docs/intent/reporting/reporting-design.md, Charts (Headline templates: Rubric heatmap). Test data
// only: the codes are made up.
import { describe, expect, it } from 'vitest';

import { lowestRatingHeadline } from '../../src/domain/metrics/charts.js';

const column = (rubricCode, value, n = 5) => ({ rubricCode, label: `${rubricCode} name`, average: { value, n, display: `${value.toFixed(1)} (n = ${n})` } });

describe('the rubric heatmap headline', () => {
  // @spec RPT-CHART-066
  it('names every code tied at the displayed one decimal, in column order', () => {
    const columns = [column('L1', 3.8), column('L2', 4.0), column('L5', 3.76), column('L6', 3.84), column('L9', 4.1), column('L10', 3.8)];
    expect(lowestRatingHeadline(columns)).toBe('Lowest average rating: L1, L5, L6 and L10, 3.8');
  });

  // @spec RPT-CHART-066
  it('names one code when the lowest is alone, and leaves out columns with n under 3', () => {
    expect(lowestRatingHeadline([column('L1', 3.8), column('L5', 3.2), column('L6', 2.0, 2)])).toBe('Lowest average rating: L5, 3.2');
    expect(lowestRatingHeadline([column('L1', 4.2), column('L2', 4.2)])).toBe('Lowest average rating: L1 and L2, 4.2');
    expect(lowestRatingHeadline([column('L6', 2.0, 2)])).toBeNull();
  });
});
