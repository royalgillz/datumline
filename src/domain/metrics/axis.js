// Round value-axis ticks for the Insights charts (design-system design, Chart
// grammar rule 7; reporting design, Chart grammar): a pure helper shared by
// RPT's chart domains and the client charts that draw them.
//
//   roundTicks(top, maxIntervals = 5) -> number[]

/**
 * Round value-axis ticks (design-system chart grammar, Round ticks): from 0 in one step of 1, 2 or 5 times a
 * power of ten, the smallest step that reaches `top` in at most `maxIntervals`, ending on the first tick at or
 * above `top`.
 * @spec UI-DS-VIZ-011
 */
export function roundTicks(top, maxIntervals = 5) {
  if (!(top > 0)) return [0];
  const scale = 10 ** Math.floor(Math.log10(top / maxIntervals));
  const step = [1, 2, 5, 10].map((m) => m * scale).find((s) => Math.ceil(top / s - 1e-9) <= maxIntervals);
  const count = Math.ceil(top / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}
