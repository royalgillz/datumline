// The shared governance lists of src/governance/GovernanceLists.jsx rendered
// alone (sub-slice 9, area A4, seam S4 of docs/research/slice9/9-build-contract.md):
// headings, columns, the first-load skeleton, the empty texts, the failure
// with Retry and no rows, the row order and the ID link. The pages that host
// them are tested in GovernanceInbox.test.jsx, SlaSettingsPage.test.jsx and
// governance-list-states.test.jsx.
//
// Expected behavior comes from the SLA design (UI States: "Governance and
// history lists"; Governance Screens: inbox columns and order) and the
// SLA-UI-010 to 014 and SLA-SCREEN-002, 003 specs.
//
// Vitest project 'ui' (jsdom). Test data only: every ID is fictional.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChangeSetList, HistoryList, RequestList, sortGovernanceItems } from '@/governance/GovernanceLists.jsx';
import { routeFor } from '@/shell/routes.js';

const ZONE = 'America/New_York';
const timeZoneFor = () => ZONE;

function request(id, status, requestedAtIso, extra = {}) {
  return {
    id,
    programCode: 'TSTP',
    subject: 'calendar',
    direct: false,
    status,
    requestedByUserId: 'USR-TEST-PD',
    requestedAtIso,
    activationAtIso: null,
    ...extra,
  };
}

function changeSet(id, status, createdAtIso, requestedByUserId = 'USR-TEST-PD') {
  return { id, programCode: 'TSTP', status, direct: false, requestedByUserId, createdAtIso, activationAtIso: null };
}

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

const section = (title) => screen.getByRole('heading', { level: 2, name: title }).closest('section');

describe('sortGovernanceItems', () => {
  // @spec SLA-SCREEN-002
  it('puts the owner draft first, then open items oldest first, then the rest newest first, without changing its input', () => {
    const items = [
      changeSet('BCS-A', 'activated', '2026-10-01T10:00:00.000Z'),
      changeSet('BCS-P2', 'scheduled', '2026-10-03T10:00:00.000Z'),
      changeSet('BCS-D', 'draft', '2026-10-09T10:00:00.000Z'),
      changeSet('BCS-R', 'rejected', '2026-10-04T10:00:00.000Z'),
      changeSet('BCS-P1', 'pending_approval', '2026-10-02T10:00:00.000Z'),
      changeSet('BCS-OD', 'draft', '2026-10-08T10:00:00.000Z', 'USR-OTHER'),
    ];
    const before = items.map((item) => item.id);
    expect(sortGovernanceItems(items, { ownDraftUserId: 'USR-TEST-PD' }).map((item) => item.id)).toEqual(['BCS-D', 'BCS-P1', 'BCS-P2', 'BCS-OD', 'BCS-R', 'BCS-A']);
    expect(items.map((item) => item.id)).toEqual(before);
    // With no owner, a draft is one of the rest.
    expect(sortGovernanceItems(items).map((item) => item.id)[0]).toBe('BCS-P1');
  });
});

describe('RequestList and ChangeSetList', () => {
  // @spec SLA-SCREEN-001, SLA-SCREEN-003, SLA-UI-010, UI-DS-LABEL-066
  it('shows the heading, the six columns, the labels, the subject linking to its page with the ID beneath it, and "On approval"', () => {
    render(<RequestList items={[request('SCR-TEST-1', 'pending_approval', '2026-10-02T10:00:00.000Z')]} timeZoneFor={timeZoneFor} />);
    const list = section('SLA configuration requests');
    const table = within(list).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent.trim())).toEqual(['Status', 'Subject', 'Program', 'Requested by', 'Requested', 'Activation']);
    const cells = within(table).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells[0]).toBe('Pending approval');
    expect(cells[1]).toContain('Business calendar');
    expect(cells[5]).toBe('On approval');
    const link = within(table).getByRole('link', { name: 'Business calendar' });
    expect(link).toHaveAttribute('href', routeFor({ type: 'sla_configuration_request', id: 'SCR-TEST-1' }));
    expect(within(table).queryByRole('link', { name: /SCR-TEST-1/ })).toBeNull();
    const id = within(table).getByText('SCR-TEST-1');
    expect(id).toHaveClass('font-mono', 'whitespace-nowrap', 'text-muted');
    expect(link.contains(id)).toBe(false);
  });

  // @spec SLA-SCREEN-001
  it('links a change set by its subject, "Breach categories", with its ID beneath the link', () => {
    render(<ChangeSetList items={[changeSet('BCS-TEST-1', 'pending_approval', '2026-10-02T10:00:00.000Z')]} timeZoneFor={timeZoneFor} />);
    const table = within(section('Breach category change sets')).getByRole('table');
    expect(within(table).getByRole('link', { name: 'Breach categories' })).toHaveAttribute('href', routeFor({ type: 'breach_category_change_set', id: 'BCS-TEST-1' }));
    expect(within(table).getByText('BCS-TEST-1')).toHaveClass('font-mono', 'whitespace-nowrap');
  });

  // @spec SLA-UI-010
  it('shows a skeleton only while the first load is pending, and no empty text', () => {
    render(<ChangeSetList items={[]} loading timeZoneFor={timeZoneFor} />);
    const list = section('Breach category change sets');
    expect(list.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(list.textContent).not.toContain('No change sets');
  });

  // @spec SLA-UI-011, SLA-UI-012
  it('shows the empty texts when a load returns nothing', () => {
    render(
      <>
        <RequestList items={[]} timeZoneFor={timeZoneFor} />
        <ChangeSetList items={[]} timeZoneFor={timeZoneFor} />
      </>,
    );
    expect(section('SLA configuration requests').textContent).toContain('No open requests');
    expect(section('Breach category change sets').textContent).toContain('No change sets');
  });

  // @spec SLA-UI-014
  it('shows a failure as an alert with Retry and no rows, even with items of an earlier read', () => {
    const onRetry = vi.fn();
    const error = { message: 'The governance items could not be read. Nothing was changed.', requestId: 'REQ-TEST-1' };
    render(<RequestList items={[request('SCR-TEST-1', 'pending_approval', '2026-10-02T10:00:00.000Z')]} loading error={error} onRetry={onRetry} timeZoneFor={timeZoneFor} />);
    const list = section('SLA configuration requests');
    expect(within(list).getByRole('alert')).toHaveTextContent(error.message);
    expect(within(list).queryByRole('link')).toBeNull();
    expect(list.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
    expect(list.textContent).not.toContain('No open requests');
    fireEvent.click(within(list).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('HistoryList', () => {
  // @spec SLA-UI-013
  it('shows "No configuration changes yet" when the program has no history', () => {
    render(<HistoryList entries={[]} programTimeZone={ZONE} />);
    expect(section('Configuration history').textContent).toContain('No configuration changes yet');
  });

  // @spec SLA-UI-010, SLA-UI-013, SLA-SCREEN-049
  it('lists each entry with its subject linking to its source, the source ID beneath it, and its times in the program zone', () => {
    const entry = {
      id: 'SCH-TEST-1',
      programCode: 'TSTP',
      subject: 'sla_config',
      sourceCollection: 'slaConfigurationRequests',
      sourceId: 'SCR-TEST-9',
      activatedAtIso: '2026-10-02T15:00:00.000Z',
      effectiveFromIso: '2026-10-02T15:00:00.000Z',
    };
    render(<HistoryList entries={[entry]} programTimeZone={ZONE} />);
    const table = within(section('Configuration history')).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent.trim())).toEqual(['Subject', 'Activated', 'Effective from']);
    expect(within(table).getByRole('link', { name: 'Allowances and alerts' })).toHaveAttribute('href', routeFor({ type: 'sla_configuration_request', id: 'SCR-TEST-9' }));
    expect(within(table).getByText('SCR-TEST-9')).toHaveClass('font-mono', 'whitespace-nowrap', 'text-muted');
    expect(table.querySelector(`time[datetime="${entry.activatedAtIso}"]`).textContent).toMatch(/11:00 AM EDT/);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

// Walkthrough S5: a program reads by its name on the governance lists, never its code.
describe('program names on the governance lists', () => {
  // @spec UI-DS-FMT-037
  it('shows the program by its bootstrap name', async () => {
    const { SessionProvider } = await import('@/app/session.jsx');
    const snapshot = Object.freeze({ state: 'ready', bootstrap: { programs: [{ id: 'TSTP', code: 'TSTP', name: 'Test Pilot Line' }], users: [] } });
    const boot = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    render(
      <SessionProvider boot={boot} state="ready">
        <RequestList items={[request('SCR-TEST-2', 'pending_approval', '2026-10-02T10:00:00.000Z')]} timeZoneFor={timeZoneFor} />
      </SessionProvider>,
    );
    const table = within(section('SLA configuration requests')).getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent.trim());
    const cell = within(table).getAllByRole('cell')[headers.indexOf('Program')];
    expect(cell.textContent).toBe('Test Pilot Line');
    expect(within(table).queryByText('TSTP')).toBeNull();
  });
});
