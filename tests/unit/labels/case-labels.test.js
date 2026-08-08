// The slice-8 case label rules in src/ui/labels.js (sub-slice 8, area A1):
// the status-aware `logAction` entry of ACTION_LABELS (decision G181), the
// case display label `caseLabel` (decision G180) and the case event map
// CASE_STATUS_EVENT_LABELS keyed by RECUR's CASE_STATUSES (decision G192).
//
// Staged under tests/_pending/slice8/unit/labels/; the sub-slice 8 pre-flight
// moves it to tests/unit/labels/. Imports use the `@` alias (src/), so the
// move changes nothing.
//
// Expected behavior comes from docs/research/slice8/decisions-8.md:
//   - G181: label(ACTION_LABELS, 'logAction', { role, status }) returns
//     "Log completion evidence" for `ops_lead`, "Log action" while the case
//     is `open`, and "Add note" otherwise; label() gains the optional
//     `status` and every other entry ignores it;
//   - G180: caseLabel({ careNavigatorName, flagCode, programCode },
//     { withProgram }) returns "{name} · {flag code}", and
//     "{name} · {flag code} · {program code}" when withProgram;
//   - G192: CASE_STATUS_EVENT_LABELS maps open "Case opened", action_logged
//     "Action logged", routed "Routed to leadership", resolved "Resolved",
//     adjusted_below_threshold "Adjusted below threshold", and joins the
//     label-map coverage list beside CASE_STATUS_LABELS;
// and from the design-system design, Formatting and Labels
// (UI-DS-LABEL-010, 012 to 014).
//
// Citations: the three new UI-DS label specs that G180, G181 and G192 add are
// written in the sub-slice 8 pre-flight; it adds their IDs to the @spec lines
// marked "pre-flight" below. UI-DS-LABEL-012 is reworded by G181 (marker kept).
// The `logAction` lookup with a role and no status (a surface with no case,
// such as the design gallery) keeps the UI-DS-LABEL-012 tests in
// tests/unit/labels/labels.test.js and is not restated here.
//
// Vitest project 'ui'. Test data only: every name is fictional.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_LABELS,
  CASE_STATUS_EVENT_LABELS,
  CASE_STATUS_LABELS,
  STATUS_LABELS,
  caseLabel,
  label,
} from '@/ui/labels.js';
import { CASE_ACTIONS, CASE_STATUSES } from '@/domain/recurrence.js';

const NON_OPEN = CASE_STATUSES.filter((status) => status !== 'open');
const CN_NAME = 'Test Navigator Current';
const EM_DASH = String.fromCharCode(0x2014);

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('the status-aware logAction label (G181)', () => {
  // @spec UI-DS-LABEL-012, UI-DS-LABEL-043
  it('reads "Log completion evidence" for an Operational Lead in every case status', () => {
    for (const status of CASE_STATUSES) {
      expect(label(ACTION_LABELS, 'logAction', { role: 'ops_lead', status }), status).toBe('Log completion evidence');
    }
  });

  // @spec UI-DS-LABEL-012, UI-DS-LABEL-043
  it('reads "Log action" for a QA Lead while the case is open', () => {
    expect(label(ACTION_LABELS, 'logAction', { role: 'qa_lead', status: 'open' })).toBe('Log action');
  });

  // @spec UI-DS-LABEL-012, UI-DS-LABEL-043
  it('reads "Add note" for a QA Lead in every other case status', () => {
    expect(NON_OPEN).toEqual(expect.arrayContaining(['action_logged', 'routed']));
    for (const status of NON_OPEN) {
      expect(label(ACTION_LABELS, 'logAction', { role: 'qa_lead', status }), status).toBe('Add note');
    }
  });

  // @spec UI-DS-LABEL-012, UI-DS-LABEL-043
  it('leaves every other entry unchanged by status', () => {
    for (const action of CASE_ACTIONS.filter((a) => a !== 'logAction')) {
      for (const role of ['qa_lead', 'ops_lead']) {
        const plain = label(ACTION_LABELS, action, { role });
        for (const status of CASE_STATUSES) {
          expect(label(ACTION_LABELS, action, { role, status }), `${action} ${role} ${status}`).toBe(plain);
        }
      }
    }
    expect(label(STATUS_LABELS, 'submitted', { short: true, status: 'routed' })).toBe(label(STATUS_LABELS, 'submitted', { short: true }));
    expect(label(STATUS_LABELS, 'submitted', { status: 'open' })).toBe(label(STATUS_LABELS, 'submitted'));
    expect(label(CASE_STATUS_LABELS, 'routed', { role: 'qa_lead', status: 'open' })).toBe(label(CASE_STATUS_LABELS, 'routed'));
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('caseLabel, the case display label (G180)', () => {
  const fields = { careNavigatorName: CN_NAME, flagCode: 'RF-04', programCode: 'HAVEN' };

  // @spec UI-DS-LABEL-044
  it('reads "{Care Navigator name} · {flag code}" for a reader of one program', () => {
    expect(caseLabel(fields, { withProgram: false })).toBe(`${CN_NAME} · RF-04`);
  });

  // @spec UI-DS-LABEL-044
  it('adds " · {program code}" when the reader holds more than one program', () => {
    expect(caseLabel(fields, { withProgram: true })).toBe(`${CN_NAME} · RF-04 · HAVEN`);
    expect(caseLabel({ ...fields, programCode: 'BEACON' }, { withProgram: true })).toBe(`${CN_NAME} · RF-04 · BEACON`);
  });

  // @spec UI-DS-LABEL-044
  it('takes the name it is given, so a caller passing the careNavigatorId fallback gets the ID in its place', () => {
    const id = 'CN-01JA4M3Z8K0000000000000401';
    expect(caseLabel({ ...fields, careNavigatorName: id }, { withProgram: false })).toBe(`${id} · RF-04`);
  });

  // @spec UI-DS-LABEL-022, UI-DS-LABEL-044
  it('separates the parts with a middle dot, never the em dash', () => {
    for (const withProgram of [false, true]) {
      const text = caseLabel(fields, { withProgram });
      expect(text).not.toContain(EM_DASH);
      expect(text.split(' · ')[0]).toBe(CN_NAME);
    }
  });
});

describe('CASE_STATUS_EVENT_LABELS, the case event phrasing (G192)', () => {
  const EXPECTED = {
    open: 'Case opened',
    action_logged: 'Action logged',
    routed: 'Routed to leadership',
    resolved: 'Resolved',
    adjusted_below_threshold: 'Adjusted below threshold',
  };

  // @spec UI-DS-LABEL-045
  it('phrases each case status as the event that entered it', () => {
    expect(Object.keys(CASE_STATUS_EVENT_LABELS).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [status, text] of Object.entries(EXPECTED)) expect(label(CASE_STATUS_EVENT_LABELS, status), status).toBe(text);
    expect(Object.isFrozen(CASE_STATUS_EVENT_LABELS)).toBe(true);
  });

  // @spec UI-DS-LABEL-010, UI-DS-LABEL-045
  it('labels every key of RECUR CASE_STATUSES, as CASE_STATUS_LABELS does', () => {
    for (const map of [CASE_STATUS_EVENT_LABELS, CASE_STATUS_LABELS]) {
      const missing = CASE_STATUSES.filter((status) => {
        const text = label(map, status);
        return typeof text !== 'string' || text === '' || text.startsWith('Unknown (');
      });
      expect(missing).toEqual([]);
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // The coverage list in labels.js names each map in the console report of an unknown key.
  // @spec UI-DS-LABEL-013, UI-DS-LABEL-014, UI-DS-LABEL-045
  it('is registered on the label-map list, so an unknown key is reported once under its name', () => {
    expect(label(CASE_STATUS_EVENT_LABELS, 'paused')).toBe('Unknown (paused)');
    label(CASE_STATUS_EVENT_LABELS, 'paused');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toContain('CASE_STATUS_EVENT_LABELS');
    expect(String(errorSpy.mock.calls[0][0])).toContain('paused');
  });
});
