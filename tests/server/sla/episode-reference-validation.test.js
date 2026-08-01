// @vitest-environment node
//
// Server test for SLA's episode reference rule in startup validation
// (sub-slice 2d, area A7): the `sla_episode_reference` validation entry that
// server/components/sla.js registers beside the `sla_inv_n` entries.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Missing-owner
// episodes, References: every episode names an attempt of the named
// evaluation and an ownership entry of that attempt; Code modules,
// Registration > Validation: the episode reference rule is registered with
// the invariant entries as a warning) and
// docs/intent/data-platform/data-platform-design.md (Validation severity:
// a warning in startup mode, blocking in strict mode).
//
// Test-pinned detail (design silent): the entry's code is
// `sla_episode_reference`, distinct from the `sla_owner_episode` commit check
// code (build contract, B3).
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { runValidation } from '../../../server/repo/validate-store.js';

import { A7_USERS, fixtureEpisodeId, fixtureIds, openAttemptAndEntry, storedEpisode, submittedForReview } from '../../helpers/server/sla-episode-fixtures.js';
import { slaInvariantDocument, slaInvariantRegistry } from '../../helpers/server/sla-invariant-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

function documentWithEpisodes() {
  const evaluation = submittedForReview({ id: 'EV-1001', programCode: 'OTHER', qas: A7_USERS.outsider, n: 1 });
  const { attempt, entry } = openAttemptAndEntry(evaluation);
  const valid = storedEpisode({ id: fixtureEpisodeId(1), evaluation, attempt, ownershipEntryId: entry.id, missingOwnerSinceIso: START_ISO });
  const strayEntry = storedEpisode({ id: fixtureEpisodeId(2), evaluation, attempt, ownershipEntryId: fixtureIds(21).ownershipEntryId, missingOwnerSinceIso: START_ISO });
  const document = slaInvariantDocument({ evaluations: [evaluation] });
  document.slaOwnerEpisodes = [valid, strayEntry];
  return { document, valid, strayEntry };
}

function validate(document, mode) {
  return runValidation(document, slaInvariantRegistry().registry, { mode, readSiblingFile: async () => null });
}

describe('startup validation of episode references', () => {
  // @spec SLA-EPISODE-005
  it('warns once for an episode naming no ownership entry of its attempt, and not for a valid one', async () => {
    const { document, valid, strayEntry } = documentWithEpisodes();

    const { blocking, warnings } = await validate(document, 'startup');

    const found = warnings.filter((f) => f.code === 'sla_episode_reference');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ owner: 'SLA', severity: 'warning', collection: 'slaOwnerEpisodes', id: strayEntry.id });
    expect(JSON.stringify(warnings)).not.toContain(valid.id);
    expect(blocking.filter((f) => f.owner === 'SLA')).toEqual([]);
  });

  // @spec SLA-EPISODE-005
  it('blocks in strict mode', async () => {
    const { document, strayEntry } = documentWithEpisodes();

    const { blocking } = await validate(document, 'strict');

    expect(blocking.filter((f) => f.code === 'sla_episode_reference').map((f) => f.id)).toEqual([strayEntry.id]);
  });
});
