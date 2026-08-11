// The health statuses and job outcomes of DATA's System Health, defined once
// in the shared domain module so the server and the client key on the same
// values (data-platform design: System Health, Jobs; design-system Labels,
// `HEALTH_STATUS_LABELS` and `JOB_OUTCOME_LABELS` key on these lists).
// Test data only: this module holds no record and no PHI.

/** The overall health status DATA reports (`GET /api/health`, `/api/admin/health`). */
export const HEALTH_STATUSES = Object.freeze(['ok', 'degraded', 'unavailable']);

/** The outcome of one job run as the jobs panel shows it. */
export const JOB_OUTCOMES = Object.freeze(['ok', 'changed', 'failed']);
