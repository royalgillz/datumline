// routeFor carries the version comparison pair (sub-slice 5a, area A5,
// decision G102): routeFor({ type: "evaluation", id, focus, extra: { compare:
// "a..b" } }) appends compare={a}..{b} after focus, so RPT's rating pair rows,
// the timeline's Compare links and the rework-round link never build an
// evaluation URL by hand.
//
// Staged under tests/_pending/unit/shell/; the 5a pre-flight moves it
// unchanged to tests/unit/shell/. Imports use the `@` alias (src/), so the
// move changes nothing.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Entity references table) and decision G102 in
// docs/research/slice5/decisions-5.md.
//
// Specs: UI-NAV-LINK-015 (the compare pair, G102), beside the evaluation link
// spec (UI-NAV-LINK-002) and the route spec that passes `compare` to the page
// (UI-NAV-ROUTE-009).
//
// Contract choices where no design fixes the detail:
//   - `extra.compare` is read for type `evaluation` only; any other type
//     ignores it, as `extra.evaluationId` is read for `sla_attempt` only.
//   - A missing `compare` (null, undefined or the empty string) leaves the
//     URL without the parameter; it never makes routeFor return null, since
//     the evaluation URL needs only its ID.
//   - The value is URL-encoded like every other routeFor value.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';
import { matchRoute, resolveEntityHref, routeFor } from '@/shell/routes.js';
import { CAPS } from '../helpers/routing.jsx';

describe('routeFor with a compare pair', () => {
  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002, UI-NAV-ROUTE-009
  it('evaluation with compare: #/evaluations/{id}?compare={a}..{b}', () => {
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', extra: { compare: '2..3' } })).toBe('#/evaluations/EV-1034?compare=2..3');
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002, UI-NAV-ROUTE-009
  it('evaluation with focus and compare: compare follows focus', () => {
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', focus: 'timeline', extra: { compare: '3..4' } })).toBe(
      '#/evaluations/EV-1034?focus=timeline&compare=3..4',
    );
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', focus: 'rework_reason', extra: { compare: '1..2' } })).toBe(
      '#/evaluations/EV-1034?focus=rework_reason&compare=1..2',
    );
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002, UI-NAV-ROUTE-009
  it('resolves to the evaluation route with the pair and the focus unchanged in its query', () => {
    const match = matchRoute(routeFor({ type: 'evaluation', id: 'EV-1034', focus: 'timeline', extra: { compare: '3..4' } }));
    expect(match.routeId).toBe('evaluation');
    expect(match.params).toEqual({ id: 'EV-1034' });
    expect(match.query).toEqual({ focus: 'timeline', compare: '3..4' });
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002
  it('passes the pair as given and leaves its checking to the page (a reversed pair stays reversed)', () => {
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', extra: { compare: '4..3' } })).toBe('#/evaluations/EV-1034?compare=4..3');
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002
  it('URL-encodes the compare value like every other value', () => {
    const href = routeFor({ type: 'evaluation', id: 'EV-1034', extra: { compare: '2..3&focus=sla' } });
    expect(href).toBe('#/evaluations/EV-1034?compare=2..3%26focus%3Dsla');
    expect(matchRoute(href).query).toEqual({ compare: '2..3&focus=sla' });
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-002, UI-NAV-LINK-014
  it('leaves compare out when it is missing, and the URL needs no compare to exist', () => {
    for (const compare of [undefined, null, '']) {
      expect(routeFor({ type: 'evaluation', id: 'EV-1034', extra: { compare } }), String(compare)).toBe('#/evaluations/EV-1034');
      expect(routeFor({ type: 'evaluation', id: 'EV-1034', focus: 'timeline', extra: { compare } }), String(compare)).toBe(
        '#/evaluations/EV-1034?focus=timeline',
      );
    }
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', extra: {} })).toBe('#/evaluations/EV-1034');
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-014
  it('still returns null for an evaluation reference without an ID, whatever the pair', () => {
    expect(routeFor({ type: 'evaluation', id: '', extra: { compare: '2..3' } })).toBeNull();
    expect(routeFor({ type: 'evaluation', extra: { compare: '2..3' } })).toBeNull();
  });
});

describe('compare belongs to the evaluation route only', () => {
  // @spec UI-NAV-LINK-015, UI-NAV-LINK-003, UI-NAV-LINK-004
  it('ignores extra.compare on the other entity types', () => {
    expect(routeFor({ type: 'recurrence_case', id: 'RC-0012', extra: { compare: '2..3' } })).toBe('#/recurrence/RC-0012');
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1040', compare: '2..3' } })).toBe(
      '#/evaluations/EV-1040?focus=sla&attempt=SLA-0007',
    );
  });

  // @spec UI-NAV-LINK-015
  it.each([
    [{ type: 'system', focus: 'notification_sweep' }],
    [{ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1040' } }],
    [{ type: 'recurrence_case', id: 'RC-0012' }],
    [{ type: 'sla_configuration_request', id: 'SCR-0003' }],
    [{ type: 'breach_category_change_set', id: 'BCS-0004' }],
    [{ type: 'care_navigator', id: 'CN-0005' }],
    [{ type: 'user', id: 'USR-0006' }],
    [{ type: 'program', id: 'HAVEN' }],
  ])('builds the same URL for %o with or without extra.compare', (ref) => {
    const plain = routeFor(ref);
    expect(plain).not.toBeNull();
    const withCompare = routeFor({ ...ref, extra: { ...(ref.extra ?? {}), compare: '2..3' } });
    expect(withCompare).toBe(plain);
    expect(withCompare).not.toContain('compare=');
  });

  // @spec UI-NAV-LINK-015, UI-NAV-LINK-012
  it('keeps the pair through EntityLink resolution for a reader who can open evaluations', () => {
    const ref = { type: 'evaluation', id: 'EV-1034', focus: 'timeline', extra: { compare: '2..3' } };
    expect(resolveEntityHref(ref, CAPS.qa_lead)).toBe('#/evaluations/EV-1034?focus=timeline&compare=2..3');
    expect(resolveEntityHref(ref, CAPS.program_director)).toBe('#/evaluations/EV-1034?focus=timeline&compare=2..3');
  });
});
