// The production component list (data-platform design: Module Map, Component
// registration). Each entry is { key, register }; createServer assembles the
// production keys in the order data, iam, mdata, sla, eval, recur, notif,
// work, rpt. Each sub-slice adds its component here: sub-slice 2a
// DATA, sub-slice 2b IAM, sub-slice 2c MDATA and SLA (whose
// `sla.initializeProgramSla` MDATA's program create uses), sub-slice 2f EVAL
// and RECUR together: EVAL's evaluation actions call
// `recur.onEvaluationChanged`, so production lists them together; sub-slice
// 2g NOTIF, whose `notif.notify` DATA calls once per transaction; sub-slice
// 3a WORK, the My Work and records search queries, after NOTIF; sub-slice 3c
// RPT, the reporting metrics and drill-down queries, after WORK.
// @spec DATA-SEAM-007, DATA-SEAM-011

import { register as registerData } from './data.js';
import { register as registerEval } from './eval.js';
import { register as registerIam } from './iam.js';
import { register as registerMdata } from './mdata.js';
import { register as registerNotif } from './notif.js';
import { register as registerRecur } from './recur.js';
import { register as registerRpt } from './rpt.js';
import { register as registerSla } from './sla.js';
import { register as registerWork } from './work.js';

/** The production assembly, in registration order. */
export const PRODUCTION_COMPONENTS = Object.freeze([
  Object.freeze({ key: 'data', register: registerData }),
  Object.freeze({ key: 'iam', register: registerIam }),
  Object.freeze({ key: 'mdata', register: registerMdata }),
  Object.freeze({ key: 'sla', register: registerSla }),
  Object.freeze({ key: 'eval', register: registerEval }),
  Object.freeze({ key: 'recur', register: registerRecur }),
  Object.freeze({ key: 'notif', register: registerNotif }),
  Object.freeze({ key: 'work', register: registerWork }),
  Object.freeze({ key: 'rpt', register: registerRpt }),
]);
