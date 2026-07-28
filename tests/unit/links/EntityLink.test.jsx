// EntityLink: resolves an entity reference through the route table's
// capability-checked lookup and the router's hrefFor; plain text when the
// reader cannot open the target; human label first, ID second in monospace
// (a labelled recurrence case by its label alone).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SessionProvider } from '@/app/session.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import * as routes from '@/shell/routes.js';
import { EntityLink } from '@/ui/EntityLink.jsx';
import { closestMonospace } from '../helpers/primitives-part2.jsx';

// Spy on the route table's lookup while keeping its real behaviour.
vi.mock('@/shell/routes.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, resolveEntityHref: vi.fn(actual.resolveEntityHref) };
});

// Fixture users (test names only).
const USERS = {
  qas: { id: 'USR-9001', name: 'Test QAS', role: 'qas', programCodes: ['HAVEN'] },
  qa_lead: { id: 'USR-9002', name: 'Test QA Lead', role: 'qa_lead', programCodes: ['HAVEN'] },
  administrator: { id: 'USR-9006', name: 'Test Administrator', role: 'administrator', programCodes: [] },
};

function sessionFor(roleKey) {
  return {
    user: USERS[roleKey],
    capabilities: capabilitiesFor(roleKey),
    branding: { organizationName: 'Test Org', endorsementLine: 'Test Org · Call Quality' },
    environmentName: 'Local pilot · synthetic data only',
  };
}

function renderAs(roleKey, ui) {
  const session = sessionFor(roleKey);
  const result = render(
    <SessionProvider value={session}>
      <HashRouterProvider>{ui}</HashRouterProvider>
    </SessionProvider>,
  );
  return { ...result, session };
}

const CASE_LABEL = 'Test CN One · RF-04';
const EVALUATION_LABEL = 'Test evaluation';

describe('EntityLink', () => {
  beforeEach(() => {
    window.location.hash = '#/work';
    routes.resolveEntityHref.mockClear();
  });

  // @spec UI-DS-PRIM-014
  it('links a reference the reader can open, through resolveEntityHref and the router hrefFor', () => {
    const { session } = renderAs(
      'qa_lead',
      <EntityLink type="recurrence_case" id="RC-9007" label={CASE_LABEL} />,
    );
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '#/recurrence/RC-9007');
    expect(routes.resolveEntityHref).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'recurrence_case', id: 'RC-9007' }),
      session.capabilities,
    );
  });

  // @spec UI-DS-PRIM-014
  it('passes the evaluation focus key through the route table', () => {
    renderAs('qas', <EntityLink type="evaluation" id="EV-9034" focus="sla" label="Evaluation" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '#/evaluations/EV-9034?focus=sla');
  });

  // @spec UI-DS-PRIM-014
  it('never builds the URL by hand: the href is whatever the route table returns', () => {
    routes.resolveEntityHref.mockReturnValueOnce('#/evaluations/EV-9999?focus=decision');
    renderAs('qa_lead', <EntityLink type="evaluation" id="EV-9034" label="Evaluation" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '#/evaluations/EV-9999?focus=decision');
  });

  // @spec UI-DS-PRIM-014
  it('renders plain text with no link when the reader lacks the route capability', () => {
    // A QAS holds no recurrence.read, so #/recurrence/:id is forbidden to them.
    renderAs('qas', <EntityLink type="recurrence_case" id="RC-9007" label={CASE_LABEL} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(CASE_LABEL, { exact: false })).toBeInTheDocument();
    expect(routes.resolveEntityHref).toHaveBeenCalled();
  });

  // @spec UI-DS-PRIM-014
  it('renders plain text with no link for a user reference read by a non-Administrator', () => {
    renderAs('qa_lead', <EntityLink type="user" id="USR-9003" label="Test Ops Personnel" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Test Ops Personnel', { exact: false })).toBeInTheDocument();
  });

  // @spec UI-DS-PRIM-014
  it('links the same user reference for an Administrator', () => {
    renderAs('administrator', <EntityLink type="user" id="USR-9003" label="Test Ops Personnel" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '#/users/USR-9003');
  });

  // @spec UI-DS-PRIM-014
  it('renders plain text with no link for an unknown entity type', () => {
    renderAs('administrator', <EntityLink type="area4_unknown_type" id="ZZ-0001" label="Test record" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Test record', { exact: false })).toBeInTheDocument();
  });

  // @spec UI-DS-PRIM-015
  it('renders the human label first and the record ID second in monospace', () => {
    renderAs('qas', <EntityLink type="evaluation" id="EV-9034" label={EVALUATION_LABEL} />);
    const link = screen.getByRole('link');
    const text = link.textContent;
    expect(text).toContain(EVALUATION_LABEL);
    expect(text).toContain('EV-9034');
    expect(text.indexOf(EVALUATION_LABEL)).toBeLessThan(text.indexOf('EV-9034'));

    const idNode = screen.getByText('EV-9034');
    expect(link).toContainElement(idNode);
    expect(closestMonospace(idNode, link)).not.toBeNull();
    const labelNode = screen.getByText(EVALUATION_LABEL);
    expect(closestMonospace(labelNode, link)).toBeNull();
  });

  // @spec UI-DS-PRIM-015, UI-DS-LABEL-044
  it('names a recurrence case with a label by the label alone, with no case ID', () => {
    renderAs('qa_lead', <EntityLink type="recurrence_case" id="RC-9007" label={CASE_LABEL} />);
    const link = screen.getByRole('link');
    expect(link).toHaveTextContent(CASE_LABEL);
    expect(link.textContent).not.toContain('RC-9007');
    expect(closestMonospace(screen.getByText(CASE_LABEL), link)).toBeNull();
  });
});
