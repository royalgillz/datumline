// routeFor builds the evaluation print view URL (sub-slice 10b, area Z):
// routeFor({ type: "evaluation", id, extra: { view: "print" } }) returns
// #/evaluations/{id}/print, so the header Print button never builds the
// URL by hand (UI-NAV-LINK-001).
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Entity references table, the `evaluation` row) and the route table row
// `evaluation.print`.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';
import { matchRoute, routeFor } from '@/shell/routes.js';

describe('routeFor with the print view', () => {
  // @spec UI-NAV-LINK-017
  it('evaluation with extra.view print: #/evaluations/{id}/print, matched by the evaluation.print route', () => {
    const href = routeFor({ type: 'evaluation', id: 'EV-1034', extra: { view: 'print' } });
    expect(href).toBe('#/evaluations/EV-1034/print');
    expect(matchRoute(href)).toMatchObject({ routeId: 'evaluation.print', params: { id: 'EV-1034' } });
    expect(routeFor({ type: 'evaluation', id: 'EV-1034' })).toBe('#/evaluations/EV-1034');
  });
});
