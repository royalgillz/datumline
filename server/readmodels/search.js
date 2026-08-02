// UI-NAV's records search read model (shell-and-navigation design: Global
// Search and Command Palette, Search read model). `searchRecords(ctx, actor,
// body)` runs inside DATA's request pipeline as the `records` query of
// collection `search`, over the committed snapshot, and never logs `q`.
//
// Every record is scoped by IAM's `canSee` before it is matched, counted or
// limited, and a type is searched only when the caller holds the capability
// of its record route. Evaluations match on the reader's projection (IAM's
// `project`, the base of EVAL's read projection): a summary-projection draft
// has no content, so it matches on its ID only; a returned evaluation shows
// its latest version to every reader but the assigned QAS. MRNs match on
// exact equality of normalized values, and a result carries `mrnMasked`
// only. Matching is case-insensitive: IDs and MRNs on equality, names, codes
// and emails on containment.
//
//   ctx = { view, now, iam: { canSee, project } }
//
// Test data only: this module holds no record and no PHI.
import { normalizeMrn } from '../../src/domain/masking.js';
import { caseLabelFor } from '../../src/domain/metrics/rows.js';
import { SEARCH_TYPES } from '../../src/domain/schemas/search.js';

/** The capability of each result type's record route (UI-NAV route table). */
const TYPE_CAPABILITY = Object.freeze({
  evaluation: 'evaluation.read',
  care_navigator: 'careNavigator.profile.read',
  recurrence_case: 'recurrence.read',
  program: 'masterdata.manage',
  flag: 'masterdata.manage',
  user: 'users.manage',
});

/** Results that matched more exactly come first within a group. */
const MATCH_RANK = Object.freeze({ id: 0, mrn: 1, code: 2, email: 3, name: 4 });

/** The first `matchedBy` whose field matches, or null. */
function firstMatch(checks) {
  for (const [matchedBy, matched] of checks) if (matched) return matchedBy;
  return null;
}

/** Search functions per type: each returns the type's results `{ entity, label, secondary, matchedBy, mrnMasked? }` for the caller. */
const SEARCHERS = {
  evaluation(ctx, actor, q) {
    const mrn = normalizeMrn(q.text);
    const out = [];
    for (const record of ctx.view.list('evaluations', {})) {
      if (record.deleted || !ctx.iam.canSee(actor, 'evaluations', record, ctx.view)) continue;
      const projected = ctx.iam.project('evaluations', record, actor, {});
      if (!projected) continue;
      const content = projected.content ?? {};
      const matchedBy = firstMatch([
        ['id', q.equals(projected.id)],
        ['mrn', typeof content.mrn === 'string' && mrn.length > 0 && normalizeMrn(content.mrn) === mrn],
        ['name', q.within(content.careNavigatorNameSnapshot) || q.within(q.careNavigatorName(content.careNavigatorId))],
      ]);
      if (!matchedBy) continue;
      const result = { entity: { type: 'evaluation', id: projected.id }, label: projected.id, secondary: content.careNavigatorNameSnapshot ?? null, matchedBy };
      if (typeof content.mrnMasked === 'string') result.mrnMasked = content.mrnMasked;
      out.push(result);
    }
    return out;
  },
  care_navigator(ctx, actor, q) {
    return visible(ctx, actor, 'careNavigators')
      .filter((cn) => q.within(cn.name))
      .map((cn) => ({ entity: { type: 'care_navigator', id: cn.id }, label: cn.name, secondary: listText(cn.programCodes), matchedBy: 'name' }));
  },
  // The label is the case display label; `secondary` the program code.
  // @spec UI-NAV-SEARCH-005
  recurrence_case(ctx, actor, q) {
    const out = [];
    const directory = { careNavigators: ctx.view.list('careNavigators', {}), programs: ctx.view.list('programs', {}).filter((p) => !p.deleted) };
    for (const record of visible(ctx, actor, 'recurrenceCases')) {
      const cnName = q.careNavigatorName(record.careNavigatorId);
      const matchedBy = firstMatch([
        ['id', q.equals(record.id)],
        ['code', q.within(record.flagCode)],
        ['name', q.within(cnName)],
      ]);
      if (matchedBy) out.push({ entity: { type: 'recurrence_case', id: record.id }, label: caseLabelFor(record, directory, actor), secondary: record.programCode ?? null, matchedBy });
    }
    return out;
  },
  program(ctx, actor, q) {
    return codeOrName(visible(ctx, actor, 'programs'), q, (p) => ({ type: 'program', id: p.id, code: p.id, name: p.name }));
  },
  // The entity reference carries `extra.programCode`, the first program in
  // code order, so routeFor opens that program's flag checklists.
  // @spec UI-NAV-SEARCH-022
  flag(ctx, actor, q) {
    return codeOrName(visible(ctx, actor, 'flags'), q, (f) => {
      const [programCode] = [...(f.programCodes ?? [])].sort();
      return { type: 'flag', id: f.id, code: f.code, name: f.name, ...(programCode ? { extra: { programCode } } : {}) };
    });
  },
  user(ctx, actor, q) {
    const out = [];
    for (const user of visible(ctx, actor, 'users')) {
      const matchedBy = firstMatch([
        ['name', q.within(user.name)],
        ['email', q.within(user.email)],
      ]);
      if (matchedBy) out.push({ entity: { type: 'user', id: user.id }, label: user.name, secondary: user.email ?? null, matchedBy });
    }
    return out;
  },
};

/** The live records of a collection the caller can see, in the caller's projection. */
function visible(ctx, actor, collection) {
  return ctx.view
    .list(collection, {})
    .filter((record) => !record.deleted && ctx.iam.canSee(actor, collection, record, ctx.view))
    .map((record) => ctx.iam.project(collection, record, actor, {}))
    .filter(Boolean);
}

function codeOrName(records, q, fieldsOf) {
  const out = [];
  for (const record of records) {
    const { type, id, code, name, extra } = fieldsOf(record);
    const matchedBy = firstMatch([
      ['code', q.within(code)],
      ['name', q.within(name)],
    ]);
    if (matchedBy) out.push({ entity: extra ? { type, id, extra } : { type, id }, label: name ?? code, secondary: code, matchedBy });
  }
  return out;
}

function listText(values) {
  return Array.isArray(values) && values.length > 0 ? values.join(', ') : null;
}

/**
 * The grouped search results for the caller.
 * @param {{ view: object, iam: { canSee: Function, project: Function } }} ctx
 * @param {object} actor IAM Actor
 * @param {{ q: string, types?: string[], limit: number }} body the validated request body
 * @returns {{ groups: Array<{ type: string, total: number, items: object[] }> }}
 */
// @spec UI-NAV-SEARCH-001, UI-NAV-SEARCH-003, UI-NAV-SEARCH-004, UI-NAV-SEARCH-005, UI-NAV-SEARCH-006, UI-NAV-SEARCH-007, UI-NAV-SEARCH-008, UI-NAV-SEARCH-010, UI-NAV-SEARCH-011, UI-NAV-SEARCH-012, UI-NAV-SEARCH-013, UI-NAV-SEARCH-014, UI-NAV-SEARCH-017, UI-NAV-SEARCH-018, UI-NAV-SEARCH-019, UI-NAV-SEARCH-020, IAM-MRN-005, IAM-MRN-006, IAM-MRN-007
export function searchRecords(ctx, actor, body) {
  const text = body.q.trim();
  const lower = text.toLowerCase();
  const cnNames = new Map(ctx.view.list('careNavigators', {}).map((cn) => [cn.id, cn.name]));
  const q = {
    text,
    equals: (value) => typeof value === 'string' && value.toLowerCase() === lower,
    within: (value) => typeof value === 'string' && value.toLowerCase().includes(lower),
    careNavigatorName: (id) => cnNames.get(id) ?? null,
  };
  const wanted = body.types ?? SEARCH_TYPES;
  const groups = [];
  for (const type of SEARCH_TYPES) {
    if (!wanted.includes(type) || actor.capabilities?.has(TYPE_CAPABILITY[type]) !== true) continue;
    const matches = SEARCHERS[type](ctx, actor, q).sort((a, b) => MATCH_RANK[a.matchedBy] - MATCH_RANK[b.matchedBy]);
    if (matches.length > 0) groups.push({ type, total: matches.length, items: matches.slice(0, body.limit) });
  }
  return { groups };
}
