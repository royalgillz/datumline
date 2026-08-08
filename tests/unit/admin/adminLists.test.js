// adminListQuery(listName, params), the pure serializer of the administration
// list parameters in src/admin/adminLists.js (build slice 10, sub-slice 10a,
// area A12; decision G225): each administration list keeps its filters in the
// URL through the shell's buildQuery (stable key order, null and undefined
// left out), separate from the evaluation-only FilterBar and listUrl. Here,
// the Program Management status filter that shows Inactive programs
// (MDATA-PLIFE-016); the screen half, with replace navigation, is
// tests/unit/admin/ProgramsPage.test.jsx.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/. Imports use the `@` alias (src/), so the move changes
// nothing.
//
// Expected behavior comes from decision G225 in
// docs/research/slice10/decisions-10.md, UI-NAV-URL-002 (buildQuery) and the
// master-data design (Program lifecycle: "admin lists show Inactive programs
// under a filter"; the GET filter `status=`).
//
// Contract choice where no design fixes the detail yet: the Program
// Management list is named `programs` and its status parameter `status`.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';
import { adminListQuery } from '@/admin/adminLists.js';
import { buildQuery, matchRoute } from '@/shell/routes.js';

describe('adminListQuery', () => {
  // @spec MDATA-PLIFE-016, UI-ADMIN-LIST-001
  it('serializes the programs status filter through buildQuery', () => {
    expect(adminListQuery('programs', { status: 'inactive' })).toBe(buildQuery({ status: 'inactive' }));
    expect(adminListQuery('programs', { status: 'inactive' })).toBe('?status=inactive');
  });

  // @spec MDATA-PLIFE-016, UI-ADMIN-LIST-001
  it('leaves out null and undefined values and returns "" for the default list', () => {
    expect(adminListQuery('programs', { status: null })).toBe('');
    expect(adminListQuery('programs', { status: undefined })).toBe('');
    expect(adminListQuery('programs', {})).toBe('');
  });

  // @spec MDATA-PLIFE-016, UI-ADMIN-LIST-001
  it('round-trips through the route table: #/programs with the query is the programs route with the same status', () => {
    const match = matchRoute(`#/programs${adminListQuery('programs', { status: 'inactive' })}`);
    expect(match.routeId).toBe('programs');
    expect(match.query.status).toBe('inactive');
  });

  // @spec MDATA-PLIFE-016, UI-ADMIN-LIST-001
  it('is pure: the same input gives the same string, the params are not changed and the location is not touched', () => {
    const params = Object.freeze({ status: 'inactive' });
    const hash = window.location.hash;
    expect(adminListQuery('programs', params)).toBe(adminListQuery('programs', params));
    expect(params).toEqual({ status: 'inactive' });
    expect(window.location.hash).toBe(hash);
  });
});
