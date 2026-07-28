// routeFor: entity references to URLs (UI-NAV, Entity references).
import { describe, expect, it } from 'vitest';
import { matchRoute, routeFor } from '@/shell/routes.js';
import { isNoMatch } from '../helpers/routing.jsx';

const FOCUS_KEYS = ['summary', 'decision', 'rework_reason', 'coaching', 'verification', 'sla', 'reopening', 'timeline'];

describe('routeFor', () => {
  // @spec UI-NAV-LINK-001
  it('maps every shared entity key to a URL the route table resolves', () => {
    const refs = [
      { type: 'evaluation', id: 'EV-1034' },
      { type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1034' } },
      { type: 'recurrence_case', id: 'RC-0012' },
      { type: 'sla_configuration_request', id: 'SCR-0004' },
      { type: 'breach_category_change_set', id: 'BCS-0002' },
      { type: 'care_navigator', id: 'CN-0007' },
      { type: 'user', id: 'USR-0009' },
      { type: 'program', id: 'HAVEN' },
      { type: 'system', id: 'system', focus: 'nightly-backup' },
    ];
    for (const ref of refs) {
      const href = routeFor(ref);
      expect(typeof href, ref.type).toBe('string');
      expect(href.startsWith('#/'), ref.type).toBe(true);
      expect(isNoMatch(matchRoute(href)), ref.type).toBe(false);
    }
  });

  // @spec UI-NAV-LINK-002
  it('evaluation: #/evaluations/{id}', () => {
    expect(routeFor({ type: 'evaluation', id: 'EV-1034' })).toBe('#/evaluations/EV-1034');
  });

  // @spec UI-NAV-LINK-002
  it('evaluation with focus: #/evaluations/{id}?focus={focus}', () => {
    expect(routeFor({ type: 'evaluation', id: 'EV-1034', focus: 'decision' })).toBe(
      '#/evaluations/EV-1034?focus=decision',
    );
  });

  // @spec UI-NAV-LINK-003
  it('sla_attempt: #/evaluations/{extra.evaluationId}?focus=sla&attempt={id}', () => {
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1040' } })).toBe(
      '#/evaluations/EV-1040?focus=sla&attempt=SLA-0007',
    );
  });

  // @spec UI-NAV-LINK-004
  it('recurrence_case: #/recurrence/{id}', () => {
    expect(routeFor({ type: 'recurrence_case', id: 'RC-0012' })).toBe('#/recurrence/RC-0012');
  });

  // @spec UI-NAV-LINK-005
  it('sla_configuration_request: #/governance/sla-configuration-requests/{id}', () => {
    expect(routeFor({ type: 'sla_configuration_request', id: 'SCR-0004' })).toBe(
      '#/governance/sla-configuration-requests/SCR-0004',
    );
  });

  // @spec UI-NAV-LINK-006
  it('breach_category_change_set: #/governance/breach-category-change-sets/{id}', () => {
    expect(routeFor({ type: 'breach_category_change_set', id: 'BCS-0002' })).toBe(
      '#/governance/breach-category-change-sets/BCS-0002',
    );
  });

  // @spec UI-NAV-LINK-007
  it('care_navigator: #/care-navigators/{id}', () => {
    expect(routeFor({ type: 'care_navigator', id: 'CN-0007' })).toBe('#/care-navigators/CN-0007');
  });

  // @spec UI-NAV-LINK-008
  it('user: #/users/{id}', () => {
    expect(routeFor({ type: 'user', id: 'USR-0009' })).toBe('#/users/USR-0009');
  });

  // @spec UI-NAV-LINK-009
  it('program: #/programs/{id} with the program code', () => {
    expect(routeFor({ type: 'program', id: 'HAVEN' })).toBe('#/programs/HAVEN');
    expect(matchRoute(routeFor({ type: 'program', id: 'HAVEN' })).params).toEqual({ code: 'HAVEN' });
  });

  // @spec UI-NAV-LINK-010
  it('system: #/admin/health?job={focus}', () => {
    expect(routeFor({ type: 'system', id: 'system', focus: 'nightly-backup' })).toBe(
      '#/admin/health?job=nightly-backup',
    );
  });

  // @spec UI-NAV-LINK-011
  it('returns null for a type not in its table', () => {
    expect(routeFor({ type: 'unknown_thing', id: 'X-1' })).toBeNull();
    expect(routeFor({ type: 'notification', id: 'NTF-1' })).toBeNull();
    expect(routeFor({ type: '', id: 'X-1' })).toBeNull();
  });

  // @spec UI-NAV-LINK-014, UI-NAV-LINK-010
  it('system without a job focus: null, since #/admin/health?job={focus} cannot be built', () => {
    for (const focus of [undefined, null, '']) {
      expect(routeFor({ type: 'system', id: 'system', focus }), String(focus)).toBeNull();
    }
    expect(routeFor({ type: 'system', id: 'system' })).toBeNull();
    // The job name is the only value the system URL needs; the id is not used.
    expect(routeFor({ type: 'system', focus: 'nightly-backup' })).toBe('#/admin/health?job=nightly-backup');
  });

  // @spec UI-NAV-LINK-014, UI-NAV-LINK-003
  it('sla_attempt without extra.evaluationId or without its own id: null', () => {
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007' })).toBeNull();
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: {} })).toBeNull();
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: null } })).toBeNull();
    expect(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: '' } })).toBeNull();
    expect(routeFor({ type: 'sla_attempt', extra: { evaluationId: 'EV-1040' } })).toBeNull();
  });

  // @spec UI-NAV-LINK-014
  it('every type but system without an id: null', () => {
    const types = [
      'evaluation',
      'recurrence_case',
      'sla_configuration_request',
      'breach_category_change_set',
      'care_navigator',
      'user',
      'program',
    ];
    for (const type of types) {
      for (const id of [undefined, null, '']) {
        expect(routeFor({ type, id, focus: 'summary' }), `${type} ${String(id)}`).toBeNull();
      }
    }
  });

  // @spec UI-NAV-LINK-013
  it('passes every NOTIF evaluation focus key unchanged in the focus query parameter', () => {
    for (const focus of FOCUS_KEYS) {
      const href = routeFor({ type: 'evaluation', id: 'EV-1034', focus });
      expect(href).toBe(`#/evaluations/EV-1034?focus=${focus}`);
      const match = matchRoute(href);
      expect(match.params).toEqual({ id: 'EV-1034' });
      expect(match.query).toEqual({ focus });
    }
  });

  // @spec UI-NAV-LINK-002, UI-NAV-LINK-003
  it('produces URLs whose query matchRoute reads back', () => {
    const match = matchRoute(routeFor({ type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1040' } }));
    expect(match.params).toEqual({ id: 'EV-1040' });
    expect(match.query).toEqual({ focus: 'sla', attempt: 'SLA-0007' });
  });
});
