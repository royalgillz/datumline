// The quiet axis of UI-DS-VIZ-009 on one drawn Recharts chart: every tick
// text in --text-muted at caption size (12) inside the tabular-number chart
// area, and, where a value axis tick reads 0, a 1 px --border-control axis
// line at that zero (the x axis line for a vertical value axis, the y axis
// line for horizontal bars). Test data only.
import { expect } from 'vitest';

const isZero = (tick) => /^0(?:\.0+)?%?$/.test(tick.textContent.trim());

/** Assert the quiet axis on every Recharts surface inside `figure` that draws a cartesian axis; `name` labels failures. */
export function expectQuietAxes(figure, name) {
  const surfaces = [...figure.querySelectorAll('svg.recharts-surface')].filter((svg) => svg.querySelector('.recharts-cartesian-axis'));
  expect(surfaces.length, `${name} draws its axes`).toBeGreaterThan(0);
  for (const svg of surfaces) {
    const ticks = [...svg.querySelectorAll('.recharts-cartesian-axis-tick-value')];
    expect(ticks.length, name).toBeGreaterThan(0);
    for (const tick of ticks) {
      expect(tick.getAttribute('fill'), `${name} ${tick.textContent}`).toBe('var(--text-muted)');
      expect(String(tick.getAttribute('font-size')), `${name} ${tick.textContent}`).toBe('12');
      expect(tick.closest('[class*="tabular-nums"]'), `${name} ${tick.textContent} sits in ChartArea`).not.toBeNull();
    }
    const yZero = [...svg.querySelectorAll('.recharts-yAxis .recharts-cartesian-axis-tick-value')].find(isZero);
    const xZero = [...svg.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick-value')].find(isZero);
    const checks = [
      yZero && { line: svg.querySelector('.recharts-xAxis .recharts-cartesian-axis-line'), at: Number(yZero.getAttribute('y')), from: 'y1', to: 'y2' },
      xZero && { line: svg.querySelector('.recharts-yAxis .recharts-cartesian-axis-line'), at: Number(xZero.getAttribute('x')), from: 'x1', to: 'x2' },
    ].filter(Boolean);
    for (const { line, at, from, to } of checks) {
      expect(line, `${name} zero baseline`).not.toBeNull();
      expect(line.getAttribute('stroke'), name).toBe('var(--border-control)');
      expect(['1', null], name).toContain(line.getAttribute('stroke-width'));
      expect(Number(line.getAttribute(from)), name).toBe(Number(line.getAttribute(to)));
      expect(Math.abs(Number(line.getAttribute(from)) - at), `${name} baseline at zero`).toBeLessThanOrEqual(1);
    }
  }
}
