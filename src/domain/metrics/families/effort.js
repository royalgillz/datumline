// The active-time metric family (reporting design: Active time (Time to
// audit)). `effort.active_minutes` reads the Measured attempts population;
// `effort.my_active_minutes` reads the actor's own measured attempts. Each
// attempt's minutes are the current-method `activeSeconds` of its chain's
// elements over 60, and a figure is their median. This family is the only
// reader of EVAL's `activeTime[]`; no SLA figure reads it (RPT-EFFORT-012),
// and no figure, marker or row carries an element or a person's seconds.
import { ACTIVE_TIME_METHOD_KEY } from '../../workflow.js';

import { attemptDateKey } from '../periods.js';
import { evaluatorOf, measuredAttemptRow } from '../rows.js';

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const isCurrentMethod = (element) => element.methodKey === ACTIVE_TIME_METHOD_KEY;

/**
 * The figure over one population's attempts of `params.stageType` dated in
 * the period: `not_measured` (no element) and `other_method` (no
 * current-method element) are excluded, and `markers.seeded` counts the
 * measured attempts with a summed element of `source: "seed"`.
 */
function effortFigure(populationName) {
  return (ctx, params) => {
    const { included } = ctx.inPeriod(ctx.population(populationName), attemptDateKey);
    const rows = [];
    const excluded = {};
    let seeded = 0;
    for (const attempt of included) {
      if (attempt.stageType !== params.stageType) continue;
      const summed = attempt.activeTime.filter(isCurrentMethod);
      const reason = attempt.activeTime.length === 0 ? 'not_measured' : summed.length === 0 ? 'other_method' : null;
      if (reason) {
        excluded[reason] = (excluded[reason] ?? 0) + 1;
        continue;
      }
      if (summed.some((element) => element.source === 'seed')) seeded += 1;
      rows.push(measuredAttemptRow(attempt, summed, ctx));
    }
    return {
      value: median(rows.map((row) => row.activeMinutes)),
      n: rows.length,
      excluded,
      markers: { seeded },
      drillRows: { population: rows },
    };
  };
}

/** Frozen evaluators of the active-time family. */
// @spec RPT-EFFORT-001, RPT-EFFORT-002, RPT-EFFORT-003, RPT-EFFORT-004, RPT-EFFORT-005, RPT-EFFORT-009, RPT-EFFORT-010, RPT-EFFORT-012
export const EFFORT_EVALUATORS = Object.freeze({
  'effort.active_minutes': evaluatorOf(effortFigure('measured_attempts')),
  'effort.my_active_minutes': evaluatorOf(effortFigure('own_measured_attempts')),
});
