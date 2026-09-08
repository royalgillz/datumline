// The AI versus manual agreement read model and its query (AI scoring design:
// Agreement Read Model, Query).
//
// - `compareEvaluations(items, scorer, { logger, requestId })`: the figures
//   over comparison items (one per evaluation: its counted version's rubrics
//   and results), scoring each item's synthetic transcript.
// - `aiAgreementQuery(context, scorer)`:
//   `POST /api/reports/queries/aiAgreement`, the closed evaluations among
//   RPT's counted evaluations in the reader's scope, period and programs.
// The query writes nothing. Test data only: this module holds no record.
import { formatOneDecimal } from '../../../src/domain/format.js';
import { drillRows, exactAgreement, resolvePeriod, withinOneAgreement } from '../../../src/domain/metrics.js';
import { aiAgreementQueryRequest } from '../../../src/domain/schemas/reports.js';
import { countedVersion } from '../../../src/domain/workflow.js';
import { checkBody, forbidden, minuteOf } from '../reports/metrics.js';

import { callTranscript } from './transcript.js';

const SCOPE_NAMES = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes']);
const MAX_DISAGREEMENTS = 10;
const HOSTED_CONCURRENCY = 4;

const isRating = (value) => Number.isInteger(value) && value >= 1 && value <= 5;
const byCode = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/** A rate with its display: "64.2% (77 of 120)", or "No data". */
function rateOf(pairs, statistic) {
  const figure = statistic(pairs);
  const display = figure.value === null ? 'No data' : `${formatOneDecimal(figure.value * 100)}% (${figure.numerator} of ${figure.denominator})`;
  return { ...figure, display };
}

function meanDifferenceOf(pairs) {
  if (pairs.length === 0) return { value: null, n: 0, display: 'No data' };
  const value = pairs.reduce((sum, [manual, ai]) => sum + Math.abs(manual - ai), 0) / pairs.length;
  return { value, n: pairs.length, display: value.toFixed(2) };
}

const figuresOf = (pairs) => ({ exact: rateOf(pairs, exactAgreement), withinOne: rateOf(pairs, withinOneAgreement), meanAbsoluteDifference: meanDifferenceOf(pairs) });

/** Runs `task` over `list` at most `limit` at a time, keeping order; each entry is `{ value }` or `{ error }`. */
async function settledInBatches(list, limit, task) {
  const out = [];
  for (let i = 0; i < list.length; i += limit) {
    const batch = await Promise.allSettled(list.slice(i, i + limit).map(task));
    out.push(...batch.map((r) => (r.status === 'fulfilled' ? { value: r.value } : { error: r.reason })));
  }
  return out;
}

/**
 * @param {Array<{ evaluationId, programCode, encounterDate, versionNumber, rubrics: Array<{ code, name }>, results }>} items
 * @param {{ kind: string, score: Function }} scorer
 * @returns {Promise<{ evaluations, excluded, exact, withinOne, meanAbsoluteDifference, rubrics, disagreements }>}
 */
// @spec AI-AGREE-002, AI-AGREE-003, AI-AGREE-004, AI-AGREE-005, AI-AGREE-006, AI-AGREE-007, AI-AGREE-008
export async function compareEvaluations(items, scorer, { logger, requestId = null } = {}) {
  const prepared = items.map((item) => {
    const rubrics = item.rubrics.filter((r) => isRating(item.results?.[r.code]?.rating)).map(({ code, name }) => ({ code, name }));
    // Only ratings and rubric names reach the transcript; the scorer never sees a manual rating.
    const results = Object.fromEntries(rubrics.map(({ code }) => [code, { rating: item.results[code].rating }]));
    return { item, rubrics, transcript: callTranscript({ evaluationId: item.evaluationId, versionNumber: item.versionNumber, rubrics, results }) };
  });
  const scored = await settledInBatches(prepared, scorer.kind === 'hosted' ? HOSTED_CONCURRENCY : prepared.length || 1, ({ transcript, rubrics }) =>
    scorer.score({ transcript, rubrics }),
  );

  let failed = 0;
  let evaluations = 0;
  const all = [];
  const perRubric = new Map();
  const disagreements = [];
  scored.forEach((outcome, i) => {
    const { item, rubrics } = prepared[i];
    if (outcome.error) {
      failed += 1;
      logger?.error?.(`The AI scorer could not score ${item.evaluationId}.`, { requestId, details: { evaluationId: item.evaluationId, error: String(outcome.error?.message ?? outcome.error) } });
      return;
    }
    const differences = [];
    let pairs = 0;
    for (const { code, name } of rubrics) {
      const manual = item.results[code].rating;
      const ai = outcome.value?.ratings?.[code];
      if (!isRating(ai)) continue;
      pairs += 1;
      all.push([manual, ai]);
      const row = perRubric.get(code) ?? { code, name, latest: '', pairs: [] };
      if ((item.encounterDate ?? '') >= row.latest) Object.assign(row, { name, latest: item.encounterDate ?? '' });
      row.pairs.push([manual, ai]);
      perRubric.set(code, row);
      if (manual !== ai) differences.push({ code, manual, ai });
    }
    if (pairs === 0) return;
    evaluations += 1;
    const totalDifference = differences.reduce((sum, d) => sum + Math.abs(d.manual - d.ai), 0);
    if (totalDifference > 0) {
      differences.sort((a, b) => Math.abs(b.manual - b.ai) - Math.abs(a.manual - a.ai) || byCode(a.code, b.code));
      disagreements.push({ evaluationId: item.evaluationId, programCode: item.programCode, encounterDate: item.encounterDate, pairs, totalDifference, differences });
    }
  });

  disagreements.sort((a, b) => b.totalDifference - a.totalDifference || (a.evaluationId < b.evaluationId ? -1 : 1));
  return {
    evaluations,
    excluded: { scorer_failed: failed },
    ...figuresOf(all),
    rubrics: [...perRubric.values()].sort((a, b) => byCode(a.code, b.code)).map((row) => ({ code: row.code, name: row.name, pairs: row.pairs.length, ...figuresOf(row.pairs) })),
    disagreements: disagreements.slice(0, MAX_DISAGREEMENTS),
  };
}

/** The comparison items: the closed evaluations among the counted evaluations the actor sees in the period and programs. */
// @spec AI-AGREE-001
function comparisonItems(snapshot, actor, scope, at) {
  const records = new Map((snapshot.evaluations ?? []).map((e) => [e.id, e]));
  const items = [];
  for (const row of drillRows({ ...scope, key: 'quality.evaluations', params: {}, part: 'population' }, snapshot, actor, at)) {
    const evaluation = records.get(row.id);
    if (evaluation?.status !== 'closed') continue;
    const version = countedVersion(evaluation);
    if (!version) continue;
    items.push({
      evaluationId: evaluation.id,
      programCode: row.programCode,
      encounterDate: row.encounterDate,
      versionNumber: version.versionNumber,
      rubrics: (version.configSnapshot?.rubrics ?? []).map(({ code, name }) => ({ code, name })),
      results: version.content?.results ?? {},
    });
  }
  return items;
}

/**
 * `POST /api/reports/queries/aiAgreement`.
 * @param {object} context the reporting handler context (server/components/rpt.js)
 * @param {{ kind: string, score: Function }} scorer
 */
// @spec AI-API-001, AI-API-002, AI-API-003, AI-CAP-001
export async function aiAgreementQuery({ view, input, actor, snapshot, timezone, cache, storeEpoch, storeRev, requestId = null, logger }, scorer) {
  const body = checkBody(aiAgreementQueryRequest, input, () => ({}));
  if (!actor?.capabilities?.has?.('ai.agreement.read')) throw forbidden('aiAgreement', {});
  const scope = Object.fromEntries(SCOPE_NAMES.filter((name) => body[name] !== undefined).map((name) => [name, body[name]]));
  const asOfIso = minuteOf(view.now);
  return cache.getOrCompute({ storeEpoch, storeRev, asOfIso, actorUserId: actor.userId, request: { aiAgreement: scope, scorer: scorer.kind } }, async () => {
    const items = comparisonItems(snapshot(), actor, scope, { now: view.now, timezone });
    const figures = await compareEvaluations(items, scorer, { logger, requestId });
    return {
      asOfIso,
      period: resolvePeriod({ preset: body.preset, fromDate: body.fromDate, toDate: body.toDate }, { asOfIso, timezone }),
      scorer: scorer.kind,
      ...figures,
    };
  });
}
