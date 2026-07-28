// resolveEntityHref: routeFor plus the route table's capability check, the
// lookup EntityLink uses to decide between a link and plain text
// (UI-NAV, Entity references).
import { describe, expect, it } from 'vitest';
import { resolveEntityHref } from '@/shell/routes.js';
import { CAPS } from '../helpers/routing.jsx';

describe('resolveEntityHref', () => {
  // @spec UI-NAV-LINK-012
  it('returns the routeFor URL when the reader may open the resolved route', () => {
    expect(resolveEntityHref({ type: 'evaluation', id: 'EV-1034', focus: 'sla' }, CAPS.qas)).toBe(
      '#/evaluations/EV-1034?focus=sla',
    );
    expect(resolveEntityHref({ type: 'recurrence_case', id: 'RC-0012' }, CAPS.qa_lead)).toBe('#/recurrence/RC-0012');
    expect(resolveEntityHref({ type: 'user', id: 'USR-0009' }, CAPS.administrator)).toBe('#/users/USR-0009');
    expect(resolveEntityHref({ type: 'program', id: 'HAVEN' }, CAPS.administrator)).toBe('#/programs/HAVEN');
    expect(resolveEntityHref({ type: 'system', id: 'system', focus: 'nightly-backup' }, CAPS.administrator)).toBe(
      '#/admin/health?job=nightly-backup',
    );
  });

  // @spec UI-NAV-LINK-012
  it('returns null when the type is unknown', () => {
    expect(resolveEntityHref({ type: 'unknown_thing', id: 'X-1' }, CAPS.administrator)).toBeNull();
  });

  // @spec UI-NAV-LINK-012
  it('returns null when the reader lacks the capability of the resolved route', () => {
    // QAS: no recurrence.read, no users.manage, no masterdata.manage, no careNavigator.profile.read.
    expect(resolveEntityHref({ type: 'recurrence_case', id: 'RC-0012' }, CAPS.qas)).toBeNull();
    expect(resolveEntityHref({ type: 'user', id: 'USR-0009' }, CAPS.qas)).toBeNull();
    expect(resolveEntityHref({ type: 'program', id: 'HAVEN' }, CAPS.qa_lead)).toBeNull();
    expect(resolveEntityHref({ type: 'care_navigator', id: 'CN-0007' }, CAPS.qas)).toBeNull();
    expect(resolveEntityHref({ type: 'system', id: 'system', focus: 'nightly-backup' }, CAPS.program_director)).toBeNull();
    expect(
      resolveEntityHref({ type: 'sla_configuration_request', id: 'SCR-0004' }, CAPS.ops_personnel),
    ).toBeNull();
  });

  // @spec UI-NAV-LINK-012
  it('links a Care Navigator profile for Operational Personnel, who hold only the profile capability', () => {
    expect(resolveEntityHref({ type: 'care_navigator', id: 'CN-0007' }, CAPS.ops_personnel)).toBe(
      '#/care-navigators/CN-0007',
    );
  });

  // @spec UI-NAV-LINK-012
  it('returns null for every reference when the reader holds no capability', () => {
    const refs = [
      { type: 'evaluation', id: 'EV-1034' },
      { type: 'sla_attempt', id: 'SLA-0007', extra: { evaluationId: 'EV-1034' } },
      { type: 'recurrence_case', id: 'RC-0012' },
      { type: 'breach_category_change_set', id: 'BCS-0002' },
      { type: 'care_navigator', id: 'CN-0007' },
      { type: 'user', id: 'USR-0009' },
    ];
    for (const ref of refs) {
      expect(resolveEntityHref(ref, []), ref.type).toBeNull();
    }
  });
});
