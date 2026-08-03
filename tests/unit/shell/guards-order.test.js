// The route guards in order (shell-and-navigation design, Guards, in order):
// session, then capability, then record. Pure checks of guardRoute and
// openRecordOf in src/shell/guards.js. Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';

import { capabilitiesFor } from '@/domain/capabilities.js';
import { guardRoute, openRecordOf } from '@/shell/guards.js';
import { matchRoute } from '@/shell/routes.js';

const QAS = [...capabilitiesFor('qas')];
const LEAD = [...capabilitiesFor('qa_lead')];

describe('guardRoute', () => {
  // @spec UI-NAV-GUARD-001, UI-NAV-GUARD-002
  it('runs the session guard first: no session on a non-public route is sign_in, even where the role could not open it', () => {
    expect(guardRoute({ signedIn: false, match: matchRoute('#/audit'), capabilities: [] })).toBe('sign_in');
    expect(guardRoute({ signedIn: false, match: matchRoute('#/no-such-page'), capabilities: [] })).toBe('sign_in');
    expect(guardRoute({ signedIn: false, match: matchRoute('#/sign-in'), capabilities: [] })).toBe('allowed');
  });

  // @spec UI-NAV-GUARD-001
  it('runs the capability guard before the record guard', () => {
    const match = matchRoute('#/care-navigators/CN-01JA4M3Z8K0000000000000001');
    expect(guardRoute({ signedIn: true, match, capabilities: QAS, recordUnavailable: true })).toBe('forbidden');
    expect(guardRoute({ signedIn: true, match: matchRoute('#/nowhere'), capabilities: LEAD })).toBe('not_found');
  });

  // @spec UI-NAV-GUARD-007
  it('answers record_unavailable for a permitted route whose open record is gone, otherwise allowed', () => {
    const match = matchRoute('#/evaluations/EV-1034');
    expect(guardRoute({ signedIn: true, match, capabilities: LEAD, recordUnavailable: true })).toBe('record_unavailable');
    expect(guardRoute({ signedIn: true, match, capabilities: LEAD })).toBe('allowed');
  });
});

describe('openRecordOf', () => {
  // @spec UI-NAV-GUARD-007
  it('names the evaluation or recurrence case open on a record route, and nothing on other routes', () => {
    expect(openRecordOf(matchRoute('#/evaluations/EV-1034'))).toEqual({ collection: 'evaluations', id: 'EV-1034' });
    expect(openRecordOf(matchRoute('#/recurrence/RC-0012'))).toEqual({ collection: 'recurrenceCases', id: 'RC-0012' });
    expect(openRecordOf(matchRoute('#/evaluations'))).toBeNull();
    expect(openRecordOf(matchRoute('#/work'))).toBeNull();
  });
});
