// @vitest-environment node
//
// The `flag` results of the records search read model carry the program a
// flag result opens (sub-slice 10a, decision G227): `searchRecords` in
// server/readmodels/search.js gives each flag result's entity reference
// `extra.programCode`, the first of the flag's `programCodes` in code order,
// and no `programCode` when the flag offers no program, so routeFor opens the
// program page at its flag checklists or the flag library.
//
// Expected behavior comes from the shell-and-navigation design (Search read
// model; Entity references, `flag` row) and UI-NAV-SEARCH-022, UI-NAV-LINK-016.
// The read model is called directly over an in-memory view; the HTTP surface
// is covered by records-search.test.js.
//
// Test data only.
import { describe, expect, it } from 'vitest';

import { searchRecords } from '../../../server/readmodels/search.js';
import { routeFor } from '../../../src/shell/routes.js';

const FLAGS = [
  { id: 'FLG-01JA4M3Z8K0000000000000011', code: 'RF-31', kind: 'red_flag', name: 'Callback missed', programCodes: ['ZETA', 'HARBOR'], status: 'active', deleted: null },
  { id: 'FLG-01JA4M3Z8K0000000000000012', code: 'RF-32', kind: 'red_flag', name: 'Callback unlogged', programCodes: [], status: 'inactive', deleted: null },
];

function ctxOver(collections) {
  return {
    view: { list: (collection) => collections[collection] ?? [] },
    iam: { canSee: () => true, project: (_collection, record) => record },
  };
}

const ADMIN = { capabilities: new Set(['masterdata.manage']) };

describe('flag search results', () => {
  // @spec UI-NAV-SEARCH-022
  it('carry extra.programCode, the first program in code order, and none for a flag that offers no program', () => {
    const { groups } = searchRecords(ctxOver({ flags: FLAGS }), ADMIN, { q: 'Callback', types: ['flag'], limit: 50 });
    const items = groups.find((g) => g.type === 'flag').items;
    const byId = Object.fromEntries(items.map((item) => [item.entity.id, item.entity]));

    expect(byId[FLAGS[0].id]).toEqual({ type: 'flag', id: FLAGS[0].id, extra: { programCode: 'HARBOR' } });
    expect(byId[FLAGS[1].id]).toEqual({ type: 'flag', id: FLAGS[1].id });
    expect(FLAGS[0].programCodes, 'the stored list is not reordered').toEqual(['ZETA', 'HARBOR']);

    expect(routeFor(byId[FLAGS[0].id])).toBe('#/programs/HARBOR?tab=flags');
    expect(routeFor(byId[FLAGS[1].id])).toBe('#/programs?tab=flags');
  });
});
