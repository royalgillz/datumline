// The hosted scorer adapter and the start-up scorer selection
// (docs/intent/ai-scoring/ai-scoring-design.md: Hosted scorer, Scorer
// selection). The adapter is never called for real: every test injects a fake
// fetch.
//
// Vitest project 'server'. Test data only.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { createHostedScorer } from '../../../server/services/ai/hostedScorer.js';
import { scorerFromEnv } from '../../../server/services/ai/scorer.js';
import { callTranscript, transcriptText } from '../../../server/services/ai/transcript.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RUBRICS = Object.freeze([
  { code: 'L1', name: 'Professionalism' },
  { code: 'L2', name: 'Active Listening and Empathy' },
]);
const transcriptFor = (evaluationId = 'EV-5001', versionNumber = 1) =>
  callTranscript({ evaluationId, versionNumber, rubrics: RUBRICS, results: { L1: { rating: 4 }, L2: { rating: 2 } } });

/** A fake fetch answering one JSON body with `status`. */
function fakeFetch(body, { status = 200 } = {}) {
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }));
}
const answer = (ratings, extra = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ratings }) }], ...extra });

describe('createHostedScorer', () => {
  // @spec AI-HOST-001, AI-SCORE-001
  it('sends one request with the model, the rubrics and the transcript text, and returns the ratings', async () => {
    const fetchImpl = fakeFetch(answer({ L1: 4, L2: 3 }));
    const scorer = createHostedScorer({ apiKey: 'test-key', model: 'test-model', fetchImpl });
    expect(scorer.kind).toBe('hosted');
    const transcript = transcriptFor();
    const result = await scorer.score({ transcript, rubrics: RUBRICS });
    expect(result).toEqual({ ratings: { L1: 4, L2: 3 }, provider: 'hosted' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toMatch(/^https:\/\//);
    expect(init.method).toBe('POST');
    expect(Object.values(init.headers)).toContain('test-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('test-model');
    const prompt = JSON.stringify(body.messages);
    expect(prompt).toContain(JSON.stringify(transcriptText(transcript)).slice(1, -1));
    for (const { code, name } of RUBRICS) {
      expect(prompt).toContain(code);
      expect(prompt).toContain(name);
    }
    const schema = body.output_config.format;
    expect(schema.type).toBe('json_schema');
    expect(schema.schema.properties.ratings.required).toEqual(['L1', 'L2']);
  });

  // @spec AI-HOST-002
  it.each([
    ['an HTTP error', fakeFetch({ error: { message: 'overloaded' } }, { status: 529 })],
    ['a refusal', fakeFetch(answer({ L1: 4, L2: 3 }, { stop_reason: 'refusal' }))],
    ['text that is not JSON', fakeFetch({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'four and three' }] })],
    ['a missing rubric', fakeFetch(answer({ L1: 4 }))],
    ['an extra rubric', fakeFetch(answer({ L1: 4, L2: 3, L9: 1 }))],
    ['a rating out of range', fakeFetch(answer({ L1: 6, L2: 3 }))],
    ['a fractional rating', fakeFetch(answer({ L1: 3.5, L2: 3 }))],
  ])('rejects on %s', async (_name, fetchImpl) => {
    const scorer = createHostedScorer({ apiKey: 'k', model: 'm', fetchImpl });
    await expect(scorer.score({ transcript: transcriptFor(), rubrics: RUBRICS })).rejects.toThrow();
  });

  // @spec AI-HOST-002
  it('rejects when the request itself fails', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });
    const scorer = createHostedScorer({ apiKey: 'k', model: 'm', fetchImpl });
    await expect(scorer.score({ transcript: transcriptFor(), rubrics: RUBRICS })).rejects.toThrow();
  });

  // @spec AI-HOST-003
  it('answers an evaluation version it has rated from memory, and does not keep failures', async () => {
    const fetchImpl = fakeFetch(answer({ L1: 5, L2: 2 }));
    const scorer = createHostedScorer({ apiKey: 'k', model: 'm', fetchImpl });
    const first = await scorer.score({ transcript: transcriptFor('EV-1', 1), rubrics: RUBRICS });
    const again = await scorer.score({ transcript: transcriptFor('EV-1', 1), rubrics: RUBRICS });
    expect(again).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await scorer.score({ transcript: transcriptFor('EV-1', 2), rubrics: RUBRICS });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const failing = fakeFetch({}, { status: 500 });
    const flaky = createHostedScorer({ apiKey: 'k', model: 'm', fetchImpl: failing });
    await expect(flaky.score({ transcript: transcriptFor('EV-2', 1), rubrics: RUBRICS })).rejects.toThrow();
    await expect(flaky.score({ transcript: transcriptFor('EV-2', 1), rubrics: RUBRICS })).rejects.toThrow();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  // @spec AI-HOST-004
  it('is the only server or client file that names the provider', () => {
    // The provider's name is taken from the adapter's own API host, so this file never spells it.
    const adapter = readFileSync(path.join(REPO_ROOT, 'server/services/ai/hostedScorer.js'), 'utf8');
    const provider = adapter.match(/https:\/\/api\.([a-z]+)\.com\//)[1];
    const names = new RegExp(provider, 'i');
    const offenders = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (!['archive', 'store', 'node_modules'].includes(name)) walk(full);
        } else if (/\.(c|m)?jsx?$/.test(name) && names.test(readFileSync(full, 'utf8'))) {
          offenders.push(path.relative(REPO_ROOT, full).split(path.sep).join('/'));
        }
      }
    };
    walk(path.join(REPO_ROOT, 'server'));
    walk(path.join(REPO_ROOT, 'src'));
    expect(offenders).toEqual(['server/services/ai/hostedScorer.js']);
  });
});

describe('scorerFromEnv', () => {
  // @spec AI-SELECT-001
  it('uses the built-in scorer when neither variable is set', () => {
    expect(scorerFromEnv({}).kind).toBe('built_in');
    expect(scorerFromEnv({ DL_AI_API_KEY: ' ', DL_AI_MODEL: '' }).kind).toBe('built_in');
  });

  // @spec AI-SELECT-002
  it('uses the hosted scorer with the configured model when both are set', async () => {
    const fetchImpl = fakeFetch(answer({ L1: 3, L2: 3 }));
    const scorer = scorerFromEnv({ DL_AI_API_KEY: 'k', DL_AI_MODEL: 'configured-model' }, { fetchImpl });
    expect(scorer.kind).toBe('hosted');
    await scorer.score({ transcript: transcriptFor(), rubrics: RUBRICS });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).model).toBe('configured-model');
  });

  // @spec AI-SELECT-003
  it.each([[{ DL_AI_API_KEY: 'k' }], [{ DL_AI_MODEL: 'm' }]])('refuses a half configuration %j', (env) => {
    expect(() => scorerFromEnv(env)).toThrow(/DL_AI_API_KEY.*DL_AI_MODEL|DL_AI_MODEL.*DL_AI_API_KEY/);
  });
});
