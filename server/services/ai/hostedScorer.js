// The hosted scorer adapter (AI scoring design: Hosted scorer). The only file
// that names the provider: the Anthropic Messages API, called with the
// platform fetch and a JSON-schema constrained answer. Off unless
// DL_AI_API_KEY and DL_AI_MODEL are both set (scorer.js); never called by a
// test, which injects `fetchImpl`. The answer crosses a trust boundary, so it
// is validated again here.
import { transcriptText } from './transcript.js';

const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 120000;
// shortcut: process memory only, lost on restart; persist AI ratings through a store migration when hosted scoring is used for real.
const MEMO_MAX = 5000;

const SYSTEM = [
  'You rate care-navigation calls for quality assurance.',
  'Rate the Care Navigator on each listed rubric from 1 (behavior missing) to 5 (behavior shown strongly), judging only the transcript.',
  'Answer with the JSON object the schema describes and nothing else.',
].join(' ');

function requestBody(model, transcript, rubrics) {
  const codes = rubrics.map((r) => r.code);
  const rubricList = rubrics.map((r) => `${r.code}: ${r.name}`).join('\n');
  return {
    model,
    max_tokens: MAX_TOKENS,
    system: SYSTEM,
    messages: [{ role: 'user', content: `Rubrics:\n${rubricList}\n\nTranscript:\n${transcriptText(transcript)}` }],
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            ratings: {
              type: 'object',
              properties: Object.fromEntries(codes.map((code) => [code, { type: 'integer', enum: [1, 2, 3, 4, 5] }])),
              required: codes,
              additionalProperties: false,
            },
          },
          required: ['ratings'],
          additionalProperties: false,
        },
      },
    },
  };
}

/** The ratings of an answer, or a thrown error when it is not exactly one integer 1 to 5 per requested code. */
function checkedRatings(body, codes) {
  if (body?.stop_reason !== 'end_turn') throw new Error(`The hosted scorer stopped with ${body?.stop_reason ?? 'no stop reason'}.`);
  const text = (body.content ?? []).find((block) => block?.type === 'text')?.text;
  let ratings;
  try {
    ratings = JSON.parse(text).ratings;
  } catch {
    throw new Error('The hosted scorer did not answer with JSON.');
  }
  const given = Object.keys(ratings ?? {});
  const valid =
    given.length === codes.length && codes.every((code) => Number.isInteger(ratings[code]) && ratings[code] >= 1 && ratings[code] <= 5);
  if (!valid) throw new Error('The hosted scorer answered with ratings that do not match the rubrics.');
  return Object.fromEntries(codes.map((code) => [code, ratings[code]]));
}

/**
 * @param {{ apiKey: string, model: string, fetchImpl?: typeof fetch }} options
 * @returns {{ kind: 'hosted', score: (args: { transcript, rubrics }) => Promise<{ ratings, provider: 'hosted' }> }}
 */
// @spec AI-HOST-001, AI-HOST-002, AI-HOST-003, AI-HOST-004, AI-SCORE-001
export function createHostedScorer({ apiKey, model, fetchImpl = globalThis.fetch }) {
  const memo = new Map();
  return Object.freeze({
    kind: 'hosted',
    async score({ transcript, rubrics }) {
      const key = `${transcript.evaluationId}:${transcript.versionNumber}:${rubrics.map((r) => r.code).join(',')}`;
      if (memo.has(key)) return memo.get(key);
      const response = await fetchImpl(MESSAGES_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': API_VERSION },
        body: JSON.stringify(requestBody(model, transcript, rubrics)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`The hosted scorer answered HTTP ${response.status}.`);
      const result = { ratings: checkedRatings(await response.json(), rubrics.map((r) => r.code)), provider: 'hosted' };
      if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
      memo.set(key, result);
      return result;
    },
  });
}
