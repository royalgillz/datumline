// @vitest-environment node
// The first-load skeletons of the Insights pages stand at the size of the
// figures that replace them (RPT-VIEW-001): each tile row's skeleton count in
// src/insights/skeletonCounts.js equals the number of tiles the server sends
// for that row (server/services/reports/insights.js tilesFor; reporting
// design, Insights page table and Loading and error states).
//
// Test data only. Vitest project 'server'.
import { describe, expect, it } from 'vitest';

import { tilesFor } from '../../../server/services/reports/insights.js';
import { SKELETON_TILE_COUNTS } from '../../../src/insights/skeletonCounts.js';

const QA_LEAD_QUEUES = ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.critical_open', 'queue.recurrence_active'];
const STRIP_KEYS = ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'sla.compliance_incl_open', 'queue.critical_open'];
const keysOf = (page, role) => tilesFor(page, { role, userId: 'USR-01JA4M3Z8K0000000000000001' }).map((tile) => tile.key);

describe('Insights skeleton tile counts', () => {
  // @spec RPT-VIEW-001
  it('match the tiles the server sends for each tile row of each page', () => {
    const qaLead = keysOf('overview', 'qa_lead');
    const director = keysOf('overview', 'program_director');
    expect(SKELETON_TILE_COUNTS).toEqual({
      me: { qas: keysOf('me', 'qas').length, ops_personnel: keysOf('me', 'ops_personnel').length },
      qa_lead: {
        queues: qaLead.filter((key) => QA_LEAD_QUEUES.includes(key)).length,
        quality: qaLead.filter((key) => !QA_LEAD_QUEUES.includes(key) && key !== 'review.return_rate').length,
      },
      ops_lead: { beside: keysOf('overview', 'ops_lead').length },
      director: { rowOne: director.filter((key) => !STRIP_KEYS.includes(key) && key !== 'queue.recurrence_routed' && key !== 'review.return_rate').length },
    });
    expect(keysOf('overview', 'administrator')).toEqual(director);
  });
});
