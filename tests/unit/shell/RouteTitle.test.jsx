// RouteTitle (UI-DS Typography, IDs in monospace): the route title with the
// record ID it shows set in the monospace stack, for the breadcrumb's
// current crumb and the placeholder page's h1.
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { RouteTitle, recordIdInTitle } from '@/shell/RouteTitle.jsx';
import { matchRoute, routeById } from '@/shell/routes.js';

function renderTitle(hash, record) {
  const match = matchRoute(hash);
  const { container } = render(
    <h1>
      <RouteTitle route={routeById(match.routeId)} params={match.params} record={record} />
    </h1>,
  );
  const h1 = container.querySelector('h1');
  return { text: h1.textContent, mono: [...h1.querySelectorAll('.font-mono')].map((el) => el.textContent) };
}

describe('record ID in a route title', () => {
  // @spec UI-DS-STYLE-003
  it('finds the ID a title is, starts with or ends with, and nothing else', () => {
    expect(recordIdInTitle('EV-1034', { id: 'EV-1034' })).toBe('EV-1034');
    expect(recordIdInTitle('EV-1034 print view', { id: 'EV-1034' })).toBe('EV-1034');
    expect(recordIdInTitle('SLA configuration request SCR-0001', { id: 'SCR-0001' })).toBe('SCR-0001');
    expect(recordIdInTitle('Test CN One', { id: 'CN-0007' })).toBeNull();
    expect(recordIdInTitle('My Work', {})).toBeNull();
    // A value inside a word is not an ID shown by the title.
    expect(recordIdInTitle('Breach category change set X', { id: 'e' })).toBeNull();
  });

  const cases = [
    ['#/evaluations/EV-1034', 'EV-1034', ['EV-1034']],
    ['#/evaluations/EV-1034/print', 'EV-1034 print view', ['EV-1034']],
    // Before the case loads its title is "Recurrence case", never the raw ID (UI-NAV-ROUTE-045).
    ['#/recurrence/RC-0003', 'Recurrence case', []],
    ['#/programs/HAVEN', 'HAVEN', ['HAVEN']],
    ['#/governance/breach-category-change-sets/BCS-0004', 'Breach category change set BCS-0004', ['BCS-0004']],
    ['#/work', 'My Work', []],
    ['#/insights/drill', 'Figure drill-down', []],
  ];
  for (const [hash, text, mono] of cases) {
    // @spec UI-DS-STYLE-003
    it(`renders "${text}" for ${hash} with ${mono.length ? mono.join(', ') : 'no part'} in monospace`, () => {
      expect(renderTitle(hash)).toEqual({ text, mono });
    });
  }

  // @spec UI-DS-STYLE-003
  it("renders a loaded record's name, which is not an ID, in the sans stack", () => {
    expect(renderTitle('#/care-navigators/CN-0007', { name: 'Test CN One' })).toEqual({ text: 'Test CN One', mono: [] });
    expect(renderTitle('#/care-navigators/CN-0007')).toEqual({ text: 'CN-0007', mono: ['CN-0007'] });
  });
});
