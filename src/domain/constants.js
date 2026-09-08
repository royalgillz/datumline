// Shared enumerated keys of the shared domain module (data-platform design,
// Shared Domain Module and Module Map (slice 2), Shared domain module files:
// "constants.js: enumerated keys: statuses, stage types, severities,
// classifications, flag kinds, outcomes", content owner shared, sub-slice 2c).
//
// Records store these keys; display labels, tones and icons live in the
// workspace UI design system's label maps keyed by them, never here. Each
// list is taken from the design that owns the key set, named beside it.
// Origin: docs/reference/phase1-libs/lib/constants.js, with the Phase-1
// display labels ("Meets Standard", "Pending") replaced by lower_snake_case
// keys (data-platform design, Naming).
//
// Pure module: no clock, no randomness, no I/O, no imports.
// @spec DATA-DOMAIN-001, DATA-DOMAIN-006, DATA-DOMAIN-004

/** Evaluation status keys, in lifecycle order (evaluation-workflow design, Status keys). */
export const EVALUATION_STATUSES = Object.freeze([
  'draft',
  'submitted',
  'returned',
  'assigned_ops',
  'coaching_delivered',
  'closed',
]);

/** SLA stage types (SLA design, Allowances; evaluation-workflow design, Status keys). */
export const SLA_STAGE_TYPES = Object.freeze([
  'qas_submission',
  'qas_rework',
  'qa_lead_review',
  'ops_coaching',
  'qa_lead_verification',
]);

/**
 * Effective severity keys, worst first (SLA design, Allowances: the
 * `qa_lead_review` allowance and `effectiveSeveritySnapshot` are keyed by them).
 */
export const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

/** Flag severity keys, worst first (master-data design, Flags: `severity`). */
export const FLAG_SEVERITIES = Object.freeze(['critical', 'high', 'medium']);

/**
 * Score classification band keys, in the stored band order (master-data
 * design, `classificationBands`: exactly four bands in this order).
 */
export const CLASSIFICATION_KEYS = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);

/** Flag kind keys (master-data design, Flags: `kind`). */
export const FLAG_KINDS = Object.freeze(['red_flag', 'critical_failure']);

/**
 * SLA attempt outcome keys (SLA design, Outcome rules). `pending` is the
 * derived outcome of an open attempt; a closed attempt stores one of the other
 * three. There is no `unknown` outcome.
 */
export const SLA_OUTCOMES = Object.freeze(['pending', 'compliant', 'noncompliant', 'not_applicable']);

/** SLA attempt live state keys (SLA design, Live State). */
export const SLA_LIVE_STATES = Object.freeze(['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'closed']);

/** SLA attempt closure kinds (SLA design, SLA Attempt Model: `closureKind`). */
export const SLA_CLOSURE_KINDS = Object.freeze(['completed', 'withdrawn']);

/** Working day keys, Monday first (SLA design, Program Business Calendar: `workingDays`). */
export const WEEKDAY_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

/** The IANA zones a program calendar may use (SLA design, Program Business Calendar: `timezone`). */
export const CALENDAR_TIMEZONES = Object.freeze([
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Asia/Karachi',
  'UTC',
]);

/** The AI scorer kinds the agreement query names (AI scoring design, Scorer Interface). */
// @spec AI-SCORE-001
export const SCORER_KINDS = Object.freeze(['built_in', 'hosted']);

/** The default calendar timezone (SLA design, Program Business Calendar: `timezone`). */
export const DEFAULT_TIMEZONE = 'America/New_York';

/**
 * The product name, hard-coded once and never held in settings
 * (master-data design, Organization Settings; decision G276). The UI brand
 * module, the weekly brief and every export read it from here.
 * @spec MDATA-ORG-015
 */
export const PRODUCT_NAME = 'Datumline';
