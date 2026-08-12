// The number of KPI tiles in each tile row of the Insights pages, by role
// group, so the first-load skeletons stand at the size of the tiles that
// replace them (RPT-VIEW-001). The server's tile lists
// (server/services/reports/insights.js) decide the tiles;
// tests/server/reports/insights-skeleton-counts.test.js keeps the two equal.

/** @spec RPT-VIEW-001 */
export const SKELETON_TILE_COUNTS = Object.freeze({
  /** My performance: every tile of the QAS page, or of the Operational Personnel page. */
  me: Object.freeze({ qas: 10, ops_personnel: 9 }),
  /** QA Lead Overview: row 1 the four queues, row 3 the quality and review tiles. */
  qa_lead: Object.freeze({ queues: 4, quality: 5 }),
  /** Operational Lead Overview: the tiles beside the team load chart. */
  ops_lead: Object.freeze({ beside: 3 }),
  /** Program Director and Administrator Overview: row 1 after the summary strip. */
  director: Object.freeze({ rowOne: 1 }),
});
