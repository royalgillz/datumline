// Unknown keys at runtime: label(map, key) returns "Unknown ({key})" and
// reports each map and key once (UI-DS, Unknown keys at runtime). Each test
// uses its own keys because the report is made only once per map and key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATUS_LABELS, STAGE_LABELS, ACTION_LABELS, label } from '@/ui/labels.js';

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('label with an unknown key', () => {
  // @spec UI-DS-LABEL-013
  it('returns "Unknown ({key})"', () => {
    expect(label(STAGE_LABELS, 'qa_lead_rereview')).toBe('Unknown (qa_lead_rereview)');
  });

  // @spec UI-DS-LABEL-013
  it('returns "Unknown ({key})" for a status in both the long and the short form', () => {
    expect(label(STATUS_LABELS, 'on_hold_x1')).toBe('Unknown (on_hold_x1)');
    expect(label(STATUS_LABELS, 'on_hold_x1', { short: true })).toBe('Unknown (on_hold_x1)');
  });

  // @spec UI-DS-LABEL-013
  it('returns "Unknown ({key})" for an action key whatever the role', () => {
    expect(label(ACTION_LABELS, 'escalateToBoard', { role: 'ops_lead' })).toBe('Unknown (escalateToBoard)');
    expect(label(ACTION_LABELS, 'escalateToBoard', { role: 'qas' })).toBe('Unknown (escalateToBoard)');
  });

  // @spec UI-DS-LABEL-013
  it('does not treat inherited object properties as labels', () => {
    expect(label(STAGE_LABELS, 'toString')).toBe('Unknown (toString)');
    expect(label(STAGE_LABELS, 'constructor')).toBe('Unknown (constructor)');
  });

  // @spec UI-DS-LABEL-014
  it('calls console.error once per map and key', () => {
    label(STAGE_LABELS, 'stage_unknown_a');
    label(STAGE_LABELS, 'stage_unknown_a');
    label(STAGE_LABELS, 'stage_unknown_a');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0].join(' ')).toContain('stage_unknown_a');

    // Another key in the same map is a new report.
    label(STAGE_LABELS, 'stage_unknown_b');
    expect(errorSpy).toHaveBeenCalledTimes(2);

    // The same key in another map is a new report.
    label(STATUS_LABELS, 'stage_unknown_a');
    expect(errorSpy).toHaveBeenCalledTimes(3);
    label(STATUS_LABELS, 'stage_unknown_a', { short: true });
    expect(errorSpy).toHaveBeenCalledTimes(3);
  });

  // @spec UI-DS-LABEL-014
  it('reports once per action key across roles', () => {
    label(ACTION_LABELS, 'archiveForever', { role: 'qas' });
    label(ACTION_LABELS, 'archiveForever', { role: 'ops_lead' });
    label(ACTION_LABELS, 'archiveForever', { role: 'administrator' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-LABEL-014
  it('does not call console.error for a known key', () => {
    label(STAGE_LABELS, 'qa_lead_review');
    label(STATUS_LABELS, 'draft', { short: true });
    label(ACTION_LABELS, 'logAction', { role: 'ops_lead' });
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
