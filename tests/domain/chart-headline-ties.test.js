// The "most common" headline of the breach reasons and Why work is returned charts when the top count is shared
// (reporting design, Charts: Headline templates). A headline never names one winner of a tie. Test data only.
import { describe, expect, it } from 'vitest';

import { mostCommonHeadline } from '../../src/domain/metrics/charts.js';

const row = (label, value) => ({ label, figure: { value } });
const BREACH = { one: 'breach reason', many: 'breach reasons' };

describe('mostCommonHeadline', () => {
  // @spec RPT-CHART-046
  it('names the single most common row with x of y', () => {
    expect(mostCommonHeadline([row('Missing Information', 4), row('Technical / System Issue', 3)], { ...BREACH, of: 7 })).toBe(
      'Missing Information was the most common breach reason (4 of 7)',
    );
  });

  // @spec RPT-CHART-046
  it('names every row of a shared top count, with "each"', () => {
    expect(mostCommonHeadline([row('Missing Information', 3), row('Technical / System Issue', 3), row('Staffing', 1)], { ...BREACH, of: 7 })).toBe(
      'Missing Information and Technical / System Issue were the most common breach reasons (3 each of 7)',
    );
    expect(
      mostCommonHeadline([row('Late audit', 2), row('Rubric ambiguous', 2), row('Wrong program', 2)], { one: 'return reason', many: 'return reasons', of: '4 returns' }),
    ).toBe('Late audit, Rubric ambiguous and Wrong program were the most common return reasons (2 each of 4 returns)');
  });
});
