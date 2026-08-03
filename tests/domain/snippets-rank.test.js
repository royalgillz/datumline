// The pure snippet ranking of build slice 4 in the shared domain module:
// `rankSnippets(snippets, { programCode, fieldKind, rubricCode, rating,
// flagCode, query })` in src/domain/snippets.js, which the scoring form's
// slash-insert picker calls over the bootstrap snippets.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Data Model, Snippet (Ranking): it keeps only Active, non-deleted snippets of
// that program and field kind; drops a snippet with a set `rubricCode`,
// `ratingBand` or `flagCode` tag whose value differs from the context's value
// for it (the band of `rating` for `ratingBand`: low for 1 or 2, mid for 3,
// high for 4 or 5), an absent context value counting as different; keeps only
// titles that contain `query` case-insensitively when `query` is not empty;
// and orders by the number of tags that match the context (most first), then
// by title case-insensitively. An untagged snippet is general and appears
// after every tagged match.
//
// Read where the design names no more: a tag is set when it holds a value
// (a stored snippet may hold null or leave an optional tag out, as the
// create handler accepts either), and the result holds the input snippet
// objects. Not asserted: how a rating outside 1 to 5 (`na`) is banded, and
// the order among snippets with equal tag counts and titles that differ only
// in case.
//
// Final location: tests/domain/snippets-rank.test.js (imports are relative to
// that location).
//
// Test data only: every phrase below is synthetic.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { rankSnippets } from '../../src/domain/snippets.js';

const LIVE = Object.freeze({ status: 'active', deleted: null });

/** A stored-shape snippet: HAVEN rubric_comment, Active, untagged unless overridden. */
function snippet(id, title, overrides = {}) {
  return {
    id,
    programCode: 'HAVEN',
    fieldKind: 'rubric_comment',
    title,
    body: `Body of ${title}.`,
    rubricCode: null,
    ratingBand: null,
    flagCode: null,
    ...LIVE,
    ...overrides,
  };
}

/** The rubric-comment context of rubric L3 rated 2 (band low) in HAVEN. */
const RUBRIC_CONTEXT = Object.freeze({ programCode: 'HAVEN', fieldKind: 'rubric_comment', rubricCode: 'L3', rating: 2, flagCode: null, query: '' });

function rankedIds(snippets, context) {
  return rankSnippets(snippets, context).map((s) => s.id);
}

describe('rankSnippets keeps only what the picker may offer (MDATA-SNIP-017)', () => {
  // @spec MDATA-SNIP-017
  it('keeps only Active, non-deleted snippets', () => {
    const list = [
      snippet('SNP-A', 'Active general'),
      snippet('SNP-I', 'Inactive general', { status: 'inactive' }),
      snippet('SNP-D', 'Deleted general', { deleted: { atIso: '2026-10-05T14:30:00.000Z', byUserId: 'USR-ADMIN', reason: 'Retired.' } }),
      snippet('SNP-DI', 'Deleted inactive', { status: 'inactive', deleted: { atIso: '2026-10-05T14:30:00.000Z', byUserId: 'USR-ADMIN', reason: 'Retired.' } }),
    ];
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(['SNP-A']);
  });

  // @spec MDATA-SNIP-017
  it('keeps only snippets of the context programCode and fieldKind', () => {
    const list = [
      snippet('SNP-L', 'Haven rubric comment'),
      snippet('SNP-O', 'Other program rubric comment', { programCode: 'OTHER' }),
      snippet('SNP-F', 'Haven flag comment', { fieldKind: 'flag_comment' }),
      snippet('SNP-C', 'Haven coaching notes', { fieldKind: 'coaching_notes' }),
    ];
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(['SNP-L']);
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, programCode: 'OTHER' })).toEqual(['SNP-O']);
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, fieldKind: 'flag_comment', rubricCode: null, rating: null })).toEqual(['SNP-F']);
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, programCode: 'SPARE' })).toEqual([]);
  });

  // @spec MDATA-SNIP-017
  it('keeps every eligible snippet when query is empty, and only titles containing query case-insensitively otherwise', () => {
    const list = [
      snippet('SNP-1', 'Callback not confirmed'),
      snippet('SNP-2', 'CALLBACK window missed'),
      snippet('SNP-3', 'Greeting skipped', { body: 'The callback was never offered.' }),
    ];
    expect(rankedIds(list, RUBRIC_CONTEXT).sort()).toEqual(['SNP-1', 'SNP-2', 'SNP-3']);
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, query: 'callBACK' }).sort()).toEqual(['SNP-1', 'SNP-2']);
    // A match in the body alone does not count: the query matches titles.
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, query: 'never offered' })).toEqual([]);
    // A query inside a word still matches.
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, query: 'eet' })).toEqual(['SNP-3']);
  });

  // @spec MDATA-SNIP-017
  it('drops a snippet whose rubricCode tag differs from the context rubric, and keeps one whose tag equals it', () => {
    const list = [snippet('SNP-L3', 'Tagged L3', { rubricCode: 'L3' }), snippet('SNP-L4', 'Tagged L4', { rubricCode: 'L4' })];
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(['SNP-L3']);
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, rubricCode: 'L4' })).toEqual(['SNP-L4']);
  });

  // @spec MDATA-SNIP-017
  it('drops a snippet whose flagCode tag differs from the context flag, and keeps one whose tag equals it', () => {
    const flagContext = { programCode: 'HAVEN', fieldKind: 'flag_comment', rubricCode: null, rating: null, flagCode: 'RF-04', query: '' };
    const list = [
      snippet('SNP-04', 'Missed callback wording', { fieldKind: 'flag_comment', flagCode: 'RF-04' }),
      snippet('SNP-07', 'Wrong pharmacy wording', { fieldKind: 'flag_comment', flagCode: 'RF-07' }),
      snippet('SNP-G', 'General flag wording', { fieldKind: 'flag_comment' }),
    ];
    expect(rankedIds(list, flagContext).sort()).toEqual(['SNP-04', 'SNP-G']);
    expect(rankedIds(list, { ...flagContext, flagCode: 'RF-07' }).sort()).toEqual(['SNP-07', 'SNP-G']);
  });

  // @spec MDATA-SNIP-017
  it.each([
    [1, 'low'],
    [2, 'low'],
    [3, 'mid'],
    [4, 'high'],
    [5, 'high'],
  ])('bands rating %i as %s and keeps only the snippets tagged with that band, plus untagged ones', (rating, band) => {
    const list = [
      snippet('SNP-low', 'Low band wording', { ratingBand: 'low' }),
      snippet('SNP-mid', 'Mid band wording', { ratingBand: 'mid' }),
      snippet('SNP-high', 'High band wording', { ratingBand: 'high' }),
      snippet('SNP-any', 'Any band wording'),
    ];
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, rating }).sort()).toEqual([`SNP-${band}`, 'SNP-any'].sort());
  });

  // @spec MDATA-SNIP-017
  it('counts an absent context value as different: a tagged snippet is dropped, an untagged one kept', () => {
    const list = [
      snippet('SNP-R', 'Rubric tagged', { rubricCode: 'L3' }),
      snippet('SNP-B', 'Band tagged', { ratingBand: 'low' }),
      snippet('SNP-F', 'Flag tagged', { flagCode: 'RF-04' }),
      snippet('SNP-U', 'Untagged'),
    ];
    const bare = { programCode: 'HAVEN', fieldKind: 'rubric_comment', query: '' };
    expect(rankedIds(list, bare)).toEqual(['SNP-U']);
    expect(rankedIds(list, { ...bare, rubricCode: null, rating: null, flagCode: null })).toEqual(['SNP-U']);
    // RUBRIC_CONTEXT holds L3 and a low rating but no flag: the flag-tagged snippet is dropped.
    expect(rankedIds(list, RUBRIC_CONTEXT).sort()).toEqual(['SNP-B', 'SNP-R', 'SNP-U']);
  });

  // @spec MDATA-SNIP-017
  it('treats a tag left out of the record like a null tag (unset), so the snippet stays general', () => {
    const { rubricCode, ratingBand, flagCode, ...withoutTags } = snippet('SNP-X', 'Tags left out');
    expect([rubricCode, ratingBand, flagCode]).toEqual([null, null, null]);
    expect(rankedIds([withoutTags], RUBRIC_CONTEXT)).toEqual(['SNP-X']);
    expect(rankedIds([withoutTags], { programCode: 'HAVEN', fieldKind: 'rubric_comment', query: '' })).toEqual(['SNP-X']);
  });

  // @spec MDATA-SNIP-017
  it('applies every rule together: status, program, kind, tags and query', () => {
    const list = [
      snippet('SNP-1', 'Verification skipped', { rubricCode: 'L3', ratingBand: 'low' }),
      snippet('SNP-2', 'Verification late', { ratingBand: 'high' }),
      snippet('SNP-3', 'Verification wording', { status: 'inactive' }),
      snippet('SNP-4', 'Verification note', { programCode: 'OTHER' }),
      snippet('SNP-5', 'Hold etiquette'),
      snippet('SNP-6', 'verification general'),
    ];
    expect(rankedIds(list, { ...RUBRIC_CONTEXT, query: 'VERIFICATION' })).toEqual(['SNP-1', 'SNP-6']);
  });

  // @spec MDATA-SNIP-017
  it('returns the input snippet objects and leaves the input array unchanged', () => {
    const list = [snippet('SNP-B', 'Beta'), snippet('SNP-A', 'Alpha', { status: 'inactive' }), snippet('SNP-C', 'Charlie', { rubricCode: 'L3' })];
    const before = list.map((s) => ({ ...s }));
    const result = rankSnippets(list, RUBRIC_CONTEXT);
    expect(result[0]).toBe(list[2]);
    expect(result).toContain(list[0]);
    expect(list).toEqual(before);
  });
});

describe('rankSnippets orders by matching tags, then title (MDATA-SNIP-018)', () => {
  // @spec MDATA-SNIP-018
  it('puts the snippets matching more context tags first, and untagged snippets after every tagged match', () => {
    const list = [
      snippet('SNP-0', 'Aaa general'),
      snippet('SNP-1r', 'Bbb rubric only', { rubricCode: 'L3' }),
      snippet('SNP-2', 'Zzz rubric and band', { rubricCode: 'L3', ratingBand: 'low' }),
      snippet('SNP-1b', 'Ccc band only', { ratingBand: 'low' }),
    ];
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(['SNP-2', 'SNP-1r', 'SNP-1b', 'SNP-0']);
  });

  // @spec MDATA-SNIP-018
  it('counts all three tags when the context matches each of them', () => {
    const context = { ...RUBRIC_CONTEXT, flagCode: 'RF-04' };
    const list = [
      snippet('SNP-2', 'Aaa two tags', { rubricCode: 'L3', flagCode: 'RF-04' }),
      snippet('SNP-3', 'Zzz three tags', { rubricCode: 'L3', ratingBand: 'low', flagCode: 'RF-04' }),
      snippet('SNP-1', 'Aaa one tag', { flagCode: 'RF-04' }),
    ];
    expect(rankedIds(list, context)).toEqual(['SNP-3', 'SNP-2', 'SNP-1']);
  });

  // @spec MDATA-SNIP-018
  it('orders snippets with the same number of matching tags by title, case-insensitively', () => {
    const list = [
      snippet('SNP-c', 'charlie'),
      snippet('SNP-B', 'Beta'),
      snippet('SNP-a', 'alpha'),
      snippet('SNP-D', 'Delta'),
      snippet('SNP-tB', 'bravo tagged', { ratingBand: 'low' }),
      snippet('SNP-tA', 'Alpha tagged', { rubricCode: 'L3' }),
    ];
    // A case-sensitive sort would put "Beta" and "Delta" before "alpha" and "charlie".
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(['SNP-tA', 'SNP-tB', 'SNP-a', 'SNP-B', 'SNP-c', 'SNP-D']);
  });

  // @spec MDATA-SNIP-018
  it('keeps the same order whatever order the input lists the snippets in', () => {
    const list = [
      snippet('SNP-1', 'Wording one', { rubricCode: 'L3', ratingBand: 'low' }),
      snippet('SNP-2', 'Wording two', { ratingBand: 'low' }),
      snippet('SNP-3', 'another wording'),
      snippet('SNP-4', 'Wording four'),
    ];
    const expected = ['SNP-1', 'SNP-2', 'SNP-3', 'SNP-4'];
    expect(rankedIds(list, RUBRIC_CONTEXT)).toEqual(expected);
    expect(rankedIds([...list].reverse(), RUBRIC_CONTEXT)).toEqual(expected);
  });
});
