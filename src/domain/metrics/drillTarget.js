// The drill-target encoding (reporting design: Drill-target encoding). The
// query string holds exactly the drill-down request, parameters in the
// table's order and values percent-encoded, so one figure always encodes to
// the same string. Decoding reports each unknown parameter or value on that
// parameter, as the drill-down query does. A report cell names its
// definition, published version and row `groupKey` instead of a period,
// programs, filter or page (Report cells, G259).
import { isIsoInstant } from '../dates.js';
import { decodeEvaluationFilter, encodeEvaluationFilter } from '../evaluationFilter.js';
import { isPrefixedId, isProgramCode } from '../ids.js';

import { METRICS } from './catalog.js';
import { PERIOD_PRESETS } from './periods.js';

const ORDER = Object.freeze(['key', 'params', 'part', 'group', 'fromDate', 'toDate', 'preset', 'programCodes', 'filter', 'page', 'definitionId', 'publishedVersion', 'groupKey', 'asOfIso', 'storeEpoch', 'fp']);
/** The pages whose figures drill with their own populations (My performance). */
const DRILL_PAGES = Object.freeze(['me']);
const PARTS = Object.freeze(['numerator', 'denominator', 'population', 'excluded']);
const REQUIRED = Object.freeze(['key', 'part', 'asOfIso', 'storeEpoch', 'fp']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FP_RE = /^[0-9a-f]{16}$/;
const VERSION_RE = /^[1-9]\d*$/;
/** The parameters a report cell's target never carries: its published version supplies them. */
const NOT_ON_REPORT_CELL = Object.freeze(['fromDate', 'toDate', 'preset', 'programCodes', 'filter', 'page']);

const isRealDate = (value) => DATE_RE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** The EvaluationFilter query text of a filter object, as the codec writes it. */
function filterText(filter) {
  const { filter: decoded, errors } = decodeEvaluationFilter(filter);
  const plain = Object.keys(errors).length === 0 ? encodeEvaluationFilter(decoded) : filter;
  return new URLSearchParams(plain).toString();
}

/** The query string of a drill target, with no leading `?`. */
// @spec RPT-DRILL-022, RPT-DRILL-038
export function encodeDrillTarget(target) {
  const values = {
    key: target.key,
    params: Object.keys(target.params ?? {}).length > 0 ? Object.keys(target.params).sort().map((name) => `${name}:${target.params[name]}`).join(',') : undefined,
    part: target.part,
    group: target.group,
    fromDate: target.fromDate,
    toDate: target.toDate,
    preset: target.preset,
    programCodes: target.programCodes?.length ? target.programCodes.join(',') : undefined,
    filter: target.filter && Object.keys(target.filter).length > 0 ? filterText(target.filter) : undefined,
    page: target.page,
    definitionId: target.definitionId,
    publishedVersion: target.publishedVersion,
    groupKey: target.groupKey,
    asOfIso: target.asOfIso,
    storeEpoch: target.storeEpoch,
    fp: target.fp,
  };
  return ORDER.filter((name) => values[name] !== undefined && values[name] !== null && values[name] !== '')
    .map((name) => `${name}=${encodeURIComponent(String(values[name]))}`)
    .join('&');
}

/**
 * The drill target a query string names, and the errors keyed by each
 * failing parameter (empty when the target is valid).
 * @returns {{ target: object, errors: Record<string, string> }}
 */
// @spec RPT-DRILL-022, RPT-DRILL-023, RPT-DRILL-038
export function decodeDrillTarget(query) {
  const target = { params: {} };
  const errors = {};
  const entries = new URLSearchParams(String(query ?? '').replace(/^\?/, ''));
  for (const [name, value] of entries) {
    switch (name) {
      case 'key':
        if (Object.hasOwn(METRICS, value)) target.key = value;
        else errors.key = 'Use a metric key of the catalog.';
        break;
      case 'params': {
        const pairs = value.split(',').map((pair) => pair.split(':'));
        if (pairs.some((pair) => pair.length !== 2 || pair[0] === '' || pair[1] === '')) errors.params = 'Use name:value pairs separated by commas.';
        else target.params = Object.fromEntries(pairs);
        break;
      }
      case 'part':
        if (PARTS.includes(value)) target.part = value;
        else errors.part = `Use one of: ${PARTS.join(', ')}.`;
        break;
      case 'group':
      case 'storeEpoch':
        if (value === '') errors[name] = 'Give a value.';
        else target[name] = value;
        break;
      case 'fromDate':
      case 'toDate':
        if (isRealDate(value)) target[name] = value;
        else errors[name] = 'Use a date as YYYY-MM-DD.';
        break;
      case 'preset':
        if (PERIOD_PRESETS.includes(value)) target.preset = value;
        else errors.preset = `Use one of: ${PERIOD_PRESETS.join(', ')}.`;
        break;
      case 'programCodes': {
        const codes = value.split(',');
        if (codes.every(isProgramCode)) target.programCodes = codes;
        else errors.programCodes = 'Use program codes separated by commas.';
        break;
      }
      case 'filter': {
        const plain = Object.fromEntries(new URLSearchParams(value));
        if (Object.keys(decodeEvaluationFilter(plain).errors).length === 0) target.filter = plain;
        else errors.filter = 'Use the evaluation list filter parameters.';
        break;
      }
      case 'page':
        if (DRILL_PAGES.includes(value)) target.page = value;
        else errors.page = `Use one of: ${DRILL_PAGES.join(', ')}.`;
        break;
      case 'definitionId':
        if (isPrefixedId(value, 'RPD')) target.definitionId = value;
        else errors.definitionId = 'Use a report definition ID.';
        break;
      case 'publishedVersion':
        if (VERSION_RE.test(value)) target.publishedVersion = Number(value);
        else errors.publishedVersion = 'Use a published version number.';
        break;
      case 'groupKey':
        if (value === '') errors.groupKey = 'Give a value.';
        else target.groupKey = value;
        break;
      case 'asOfIso':
        if (isIsoInstant(value)) target.asOfIso = value;
        else errors.asOfIso = 'Use an ISO 8601 UTC date and time ending in Z.';
        break;
      case 'fp':
        if (FP_RE.test(value)) target.fp = value;
        else errors.fp = 'Use the 16-digit hex fingerprint of the figure.';
        break;
      default:
        errors[name] = 'A drill target does not take this parameter.';
    }
  }
  if (target.key && !errors.params) {
    const allowed = METRICS[target.key].params;
    if (Object.keys(target.params).some((name) => !allowed.includes(name))) errors.params = `Use the parameters of ${target.key}: ${allowed.join(', ') || 'none'}.`;
  }
  if (target.fromDate && target.toDate && target.fromDate > target.toDate && !errors.toDate) errors.toDate = 'Choose an end date on or after the start date.';
  if (target.definitionId !== undefined || errors.definitionId) {
    if (target.publishedVersion === undefined && !errors.publishedVersion) errors.publishedVersion = 'This parameter is required.';
    for (const name of NOT_ON_REPORT_CELL) if (target[name] !== undefined && !errors[name]) errors[name] = 'A report cell link takes its period, programs and filters from its report.';
  } else {
    for (const name of ['publishedVersion', 'groupKey']) if (target[name] !== undefined) errors[name] = 'Only a report cell link takes this parameter.';
  }
  for (const name of REQUIRED) if (target[name] === undefined && !errors[name]) errors[name] = 'This parameter is required.';
  return { target, errors };
}
