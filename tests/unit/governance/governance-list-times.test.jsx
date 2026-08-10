// The times the governance lists of src/governance/GovernanceLists.jsx show on
// the pages that host them: the inbox at #/governance and SLA settings at
// #/sla/settings (sub-slice 9 closure, owner point on UI-DS-TZ-004).
// Covered here:
//   - UI-DS-TZ-004: a governance item's Requested time and a configuration
//     history entry's Activated and Effective from times read in the program
//     calendar timezone from bootstrap;
//   - UI-DS-TZ-011: a scheduled item's Activation reads in the item's stored
//     timezone;
//   - UI-DS-TZ-006: the settings page takes the program zone only from
//     bootstrap, never from its own GET /api/program-calendars read, so a
//     calendar read in another zone changes no list time.
//
// Expected behavior comes from docs/intent/workspace-ui/design-system/
// design-system-design.md (Display timezone rule, step 3) and docs/intent/sla/
// sla-design.md (Governance Screens: inbox, SLA settings).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatDateTime } from '../../../src/ui/format.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  GOV_AT,
  ITEM_ZONE,
  LIVE_CALENDAR,
  PROGRAM_ZONE,
  changeSetRecord,
  closeGovernancePage,
  governanceList,
  historyEntry,
  openGovernancePage,
  requestRecord,
} from '../../helpers/ui/governance-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
});

/** A zone the calendars read may carry that is neither the bootstrap's PROGRAM_ZONE nor ITEM_ZONE. */
const READ_ZONE = 'Pacific/Honolulu';

/** The text of the `<time>` for `iso` inside the list headed `title`. */
function listTime(title, iso) {
  const list = governanceList(title);
  expect(list, `the list "${title}"`).not.toBeNull();
  const time = list.querySelector(`time[datetime="${iso}"]`);
  expect(time, `a time for ${iso} in "${title}"`).not.toBeNull();
  return squash(time.textContent);
}

const inZone = (iso, timeZone) => squash(formatDateTime(iso, { timeZone }));

function records() {
  const pending = requestRecord('pending_approval', { requestedAtIso: GOV_AT.t2 });
  const scheduled = requestRecord('scheduled', { subject: 'sla_config', requestedAtIso: GOV_AT.t3 });
  const changeSet = changeSetRecord('pending_approval', { requestedAtIso: GOV_AT.t4 });
  const entry = historyEntry({ activatedAtIso: GOV_AT.t6, effectiveFromIso: GOV_AT.t7 });
  return { pending, scheduled, changeSet, entry };
}

describe('Governance list times on their pages', () => {
  // @spec UI-DS-TZ-004, UI-DS-TZ-011
  it('the inbox shows Requested in the bootstrap program zone and a scheduled Activation in the item zone', async () => {
    const { pending, scheduled, changeSet } = records();
    await openGovernancePage({ role: 'administrator', path: '#/governance', requests: [pending, scheduled], changeSets: [changeSet] });

    expect(listTime('SLA configuration requests', GOV_AT.t2)).toBe(inZone(GOV_AT.t2, PROGRAM_ZONE));
    expect(listTime('SLA configuration requests', GOV_AT.t3)).toBe(inZone(GOV_AT.t3, PROGRAM_ZONE));
    expect(listTime('SLA configuration requests', GOV_AT.ACTIVATION)).toBe(inZone(GOV_AT.ACTIVATION, ITEM_ZONE));
    expect(listTime('Breach category change sets', GOV_AT.t4)).toBe(inZone(GOV_AT.t4, PROGRAM_ZONE));
  });

  // @spec UI-DS-TZ-004, UI-DS-TZ-006, UI-DS-TZ-011
  it('SLA settings shows its list times in the bootstrap program zone even when its calendar read carries another zone', async () => {
    const { pending, scheduled, changeSet, entry } = records();
    await openGovernancePage({
      role: 'administrator',
      path: '#/sla/settings',
      requests: [pending, scheduled],
      changeSets: [changeSet],
      history: [entry],
      calendars: [{ ...LIVE_CALENDAR, timezone: READ_ZONE }],
    });

    expect(listTime('SLA configuration requests', GOV_AT.t2)).toBe(inZone(GOV_AT.t2, PROGRAM_ZONE));
    expect(listTime('SLA configuration requests', GOV_AT.ACTIVATION)).toBe(inZone(GOV_AT.ACTIVATION, ITEM_ZONE));
    expect(listTime('Breach category change sets', GOV_AT.t4)).toBe(inZone(GOV_AT.t4, PROGRAM_ZONE));
    expect(listTime('Configuration history', GOV_AT.t6)).toBe(inZone(GOV_AT.t6, PROGRAM_ZONE));
    expect(listTime('Configuration history', GOV_AT.t7)).toBe(inZone(GOV_AT.t7, PROGRAM_ZONE));
  });
});
