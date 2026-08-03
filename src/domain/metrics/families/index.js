// The family seam of the reporting module (reporting design, Code modules):
// each family file exports a frozen evaluator map keyed by catalog key, and
// this file merges them into the one map the engine reads.
import { EFFORT_EVALUATORS } from './effort.js';
import { FLOW_EVALUATORS } from './flow.js';
import { QUALITY_EVALUATORS } from './quality.js';
import { REVIEW_EVALUATORS } from './review.js';
import { SLA_EVALUATORS } from './sla.js';
import { WORK_EVALUATORS } from './work.js';

export const EVALUATORS = Object.freeze({ ...QUALITY_EVALUATORS, ...WORK_EVALUATORS, ...FLOW_EVALUATORS, ...SLA_EVALUATORS, ...EFFORT_EVALUATORS, ...REVIEW_EVALUATORS });
