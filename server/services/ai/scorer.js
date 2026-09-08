// Scorer selection at start-up (AI scoring design: Scorer selection): the
// hosted scorer when DL_AI_API_KEY and DL_AI_MODEL are both set (no default
// model), the built-in scorer when neither is, and a start-up failure when
// only one is.
import { builtInScorer } from './builtInScorer.js';
import { createHostedScorer } from './hostedScorer.js';

const textOf = (value) => (value === undefined || value === null ? '' : String(value).trim());

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch }} [options] a test seam for the hosted scorer's transport
 */
// @spec AI-SELECT-001, AI-SELECT-002, AI-SELECT-003
export function scorerFromEnv(env = {}, { fetchImpl } = {}) {
  const apiKey = textOf(env.DL_AI_API_KEY);
  const model = textOf(env.DL_AI_MODEL);
  if (!apiKey && !model) return builtInScorer;
  if (!apiKey || !model) {
    throw new Error('Set both DL_AI_API_KEY and DL_AI_MODEL to use the hosted scorer, or neither to use the built-in scorer.');
  }
  return createHostedScorer({ apiKey, model, ...(fetchImpl ? { fetchImpl } : {}) });
}
