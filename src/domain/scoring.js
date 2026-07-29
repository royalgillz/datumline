// EVAL's weighted scoring (evaluation-workflow design, Scoring form):
// `computeWeightedScore(rubrics, results)` returns
// `{ score, scoredCount, applicable }` for a program's rubric set.
//
//   - `rubrics` is `[{ code, weight }]` (a draft configuration, a
//     configuration snapshot or a form configuration; other keys are ignored).
//   - `results` is keyed by rubric code; each result's `rating` is an integer
//     1 to 5, `"na"`, or null for unrated (a missing result is unrated too).
//   - N/A removes a rubric's weight from both numerator and denominator; an
//     unrated rubric contributes nothing and is not counted as scored.
//   - `score` is the weighted percentage rounded to one decimal, or null when
//     no weight applies (no rubric rated 1 to 5), never 0. The null reaches
//     MDATA's `classifyScore` unchanged, which returns no classification.
//   - `scoredCount` counts rubrics rated 1 to 5 or N/A; `applicable` is the
//     total weight of rubrics rated 1 to 5. A rubric without a numeric weight
//     counts as weight 0.
//
// The score is computed from integer points (rating times weight), so for the
// whole-number weights MDATA stores the ratio is exact before rounding.
// Pure module: no clock, randomness, environment or storage.
// @spec EVAL-FORM-009, EVAL-FORM-014, EVAL-FORM-016

/** The value of `rating` that marks a rubric N/A. */
export const NA_RATING = 'na';

/** The lowest and highest rating. */
export const MIN_RATING = 1;
export const MAX_RATING = 5;

/**
 * True when `rating` is a rating from 1 to 5.
 * @param {unknown} rating
 * @returns {boolean}
 */
export function isNumericRating(rating) {
  return Number.isInteger(rating) && rating >= MIN_RATING && rating <= MAX_RATING;
}

/**
 * The weighted score of `results` against `rubrics`.
 * @param {ReadonlyArray<{ code: string, weight?: number }>} rubrics in scoring-form order
 * @param {Readonly<Record<string, { rating?: unknown } | null | undefined>>} results keyed by rubric code
 * @returns {{ score: number | null, scoredCount: number, applicable: number }}
 * @spec EVAL-FORM-009, EVAL-FORM-014
 */
export function computeWeightedScore(rubrics, results) {
  let applicable = 0;
  let points = 0;
  let scoredCount = 0;
  for (const rubric of rubrics ?? []) {
    const result = results?.[rubric.code];
    const rating = result?.rating;
    if (rating === NA_RATING) {
      scoredCount += 1;
      continue;
    }
    if (!isNumericRating(rating)) continue;
    scoredCount += 1;
    const weight = typeof rubric.weight === 'number' && Number.isFinite(rubric.weight) ? rubric.weight : 0;
    applicable += weight;
    points += rating * weight;
  }
  // score% = points / (MAX_RATING * applicable) * 100, kept to one decimal.
  const score = applicable > 0 ? Math.round((points * 1000) / (MAX_RATING * applicable)) / 10 : null;
  return { score, scoredCount, applicable };
}
