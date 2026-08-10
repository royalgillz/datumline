// routeFor for the `flag` entity type (sub-slice 10a, decision G227): a flag
// search result opens its first program's page at the flag checklists, or
// the flag library when the flag offers no program; both URLs resolve to the
// administration routes, so only masterdata.manage holders get a link.
//
// Expected behavior comes from the shell-and-navigation design, Entity
// references (`flag` row and the fallback sentence), and UI-NAV-LINK-016.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';
import { matchRoute, resolveEntityHref, routeFor } from '@/shell/routes.js';
import { capabilitiesFor } from '@/domain/capabilities.js';

const FLAG_ID = 'FLG-01JA4M3Z8K0000000000000001';

describe('routeFor type flag', () => {
  // @spec UI-NAV-LINK-016
  it('opens the program page at its flags with extra.programCode, and the flag library without one', () => {
    expect(routeFor({ type: 'flag', id: FLAG_ID, extra: { programCode: 'HAVEN' } })).toBe('#/programs/HAVEN?tab=flags');
    expect(routeFor({ type: 'flag', id: FLAG_ID, extra: { programCode: 'A B' } })).toBe('#/programs/A%20B?tab=flags');
    for (const extra of [undefined, {}, { programCode: null }, { programCode: '' }]) {
      expect(routeFor({ type: 'flag', id: FLAG_ID, extra }), JSON.stringify(extra)).toBe('#/programs?tab=flags');
    }

    const page = matchRoute(routeFor({ type: 'flag', id: FLAG_ID, extra: { programCode: 'HAVEN' } }));
    expect(page).toMatchObject({ routeId: 'program', params: { code: 'HAVEN' }, query: { tab: 'flags' } });
    const library = matchRoute(routeFor({ type: 'flag', id: FLAG_ID }));
    expect(library).toMatchObject({ routeId: 'programs', query: { tab: 'flags' } });
  });

  // @spec UI-NAV-LINK-016, UI-NAV-LINK-012
  it('links a flag only for a reader who may open Program Management', () => {
    const ref = { type: 'flag', id: FLAG_ID, extra: { programCode: 'HAVEN' } };
    expect(resolveEntityHref(ref, capabilitiesFor('administrator'))).toBe('#/programs/HAVEN?tab=flags');
    expect(resolveEntityHref(ref, capabilitiesFor('qa_lead'))).toBeNull();
  });
});
