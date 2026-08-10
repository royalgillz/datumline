// governanceSendResult (src/governance/sendResults.js, seam S3 of
// docs/research/slice9/9-build-contract.md): the one reading of a governance
// create, update or submit answer that the proposal Sheets and the breach
// category draft branch on. Expected behavior comes from the SLA design
// (Governance Screens: Proposal Sheets, Breach categories) and SLA-SCREEN-014
// to 016. Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';

import { ApiError } from '@/data/api.js';
import { governanceSendResult, sendEffect } from '@/governance/sendResults.js';
import { routeFor } from '@/shell/routes.js';

const failed = (fields) => ({ error: new ApiError({ status: 409, requestId: 'REQ-TEST-1', ...fields }) });

describe('governanceSendResult', () => {
  it('reads a 2xx answer as success with its record', () => {
    const record = { id: 'SCR-TEST-1' };
    expect(governanceSendResult({ data: record })).toMatchObject({ kind: 'success', record, fields: {}, openItem: null });
  });

  // @spec SLA-SCREEN-014
  it('hands a 422 VALIDATION_FAILED its fields under proposedValue', () => {
    const result = governanceSendResult(failed({ status: 422, code: 'VALIDATION_FAILED', fields: { 'proposedValue.businessEndLocal': 'Must be later.' } }));
    expect(result).toMatchObject({ kind: 'fields', fields: { 'proposedValue.businessEndLocal': 'Must be later.' }, requestId: 'REQ-TEST-1' });
  });

  // @spec SLA-SCREEN-015
  it('hands BASE_REVISION_CHANGED the live value from details.current', () => {
    const current = { timezone: 'America/Chicago' };
    expect(governanceSendResult(failed({ code: 'BASE_REVISION_CHANGED', details: { baseRevision: 1, currentRevision: 2, current } }))).toMatchObject({
      kind: 'base_revision_changed',
      current,
    });
  });

  // @spec SLA-SCREEN-016
  it('names the open item of GOVERNANCE_ITEM_OPEN with the link to its page', () => {
    const result = governanceSendResult(failed({ code: 'GOVERNANCE_ITEM_OPEN', details: { collection: 'breachCategoryChangeSets', id: 'BCS-TEST-1' } }));
    expect(result.kind).toBe('open_item');
    expect(result.openItem).toEqual({
      collection: 'breachCategoryChangeSets',
      id: 'BCS-TEST-1',
      href: routeFor({ type: 'breach_category_change_set', id: 'BCS-TEST-1' }),
    });
  });

  it('tells a duplicate draft and a stale version apart, and keeps the server message of anything else', () => {
    expect(governanceSendResult(failed({ code: 'DUPLICATE_KEY' })).kind).toBe('duplicate_draft');
    expect(governanceSendResult(failed({ code: 'STALE_VERSION' })).kind).toBe('stale_version');
    expect(governanceSendResult(failed({ status: 500, code: 'INTERNAL_ERROR', message: 'Something broke.' }))).toMatchObject({ kind: 'error', message: 'Something broke.' });
  });
});

describe('sendEffect', () => {
  // @spec SLA-SCREEN-047
  it('names the effect a successful send confirms by the item status, and nothing for any other status', () => {
    expect(sendEffect({ status: 'pending_approval' })).toBe('submitted for approval');
    expect(sendEffect({ status: 'scheduled' })).toBe('scheduled');
    expect(sendEffect({ status: 'activated' })).toBe('activated');
    for (const status of ['draft', 'rejected', 'withdrawn', 'canceled', 'activation_failed', 'discarded']) expect(sendEffect({ status }), status).toBeNull();
    expect(sendEffect(null)).toBeNull();
  });
});
