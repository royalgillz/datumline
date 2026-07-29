// EntityLink as the shell sees it: plain text when routeFor gives no URL or
// the reader cannot open the resolved route (UI-NAV, Entity references), and
// entity links inside the development-only shell preview, which rewrite only
// the preview's `path` parameter (UI-NAV, Shell Preview). Test data only.
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionProvider } from '@/app/session.jsx';
import { RoutedPage } from '@/shell/RoutedPage.jsx';
import { HashRouterProvider, PreviewRouterProvider } from '@/shell/router.jsx';
import { EntityLink } from '@/ui/EntityLink.jsx';
import { renderInApp, sessionFor, setInitialHash } from '../helpers/routing.jsx';

/** The route and decoded query parameters of a hash or href. */
function hashParts(hash) {
  const text = hash.slice(hash.indexOf('#'));
  const [route, query = ''] = text.split('?');
  return { route, ...Object.fromEntries(new URLSearchParams(query)) };
}

beforeEach(() => {
  setInitialHash('#/work');
});

describe('EntityLink plain text', () => {
  // @spec UI-NAV-LINK-012
  it('renders plain text with no link when the reader lacks the resolved route capability', () => {
    // A QAS holds no recurrence.read, so #/recurrence/:id is forbidden to them.
    renderInApp(<EntityLink type="recurrence_case" id="RC-0012" label="Test recurrence case" />, { role: 'qas' });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Test recurrence case')).toBeInTheDocument();
    // A labelled case shows its label alone (UI-DS-PRIM-015, G180).
    expect(screen.queryByText('RC-0012')).toBeNull();
  });

  // @spec UI-NAV-LINK-012
  it('links the same reference for a reader who holds the route capability', () => {
    renderInApp(<EntityLink type="recurrence_case" id="RC-0012" label="Test recurrence case" />, { role: 'qa_lead' });
    expect(screen.getByRole('link')).toHaveAttribute('href', '#/recurrence/RC-0012');
  });

  // @spec UI-NAV-LINK-012
  it('renders a user reference as plain text for a non-Administrator and as a link for an Administrator', () => {
    const view = renderInApp(<EntityLink type="user" id="USR-0009" label="Test Ops Personnel" />, { role: 'qa_lead' });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Test Ops Personnel')).toBeInTheDocument();
    view.unmount();
    renderInApp(<EntityLink type="user" id="USR-0009" label="Test Ops Personnel" />, { role: 'administrator' });
    expect(screen.getByRole('link')).toHaveAttribute('href', '#/users/USR-0009');
  });

  // @spec UI-NAV-LINK-012
  it('renders plain text with no link when routeFor returns null (unknown type, SLA attempt without its evaluation)', () => {
    renderInApp(
      <>
        <EntityLink type="no_such_type" id="ZZ-0001" label="Test record" />
        <EntityLink type="sla_attempt" id="SLA-0007" label="Test attempt" />
      </>,
      { role: 'administrator' },
    );
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Test record')).toBeInTheDocument();
    expect(screen.getByText('Test attempt')).toBeInTheDocument();
  });
});

describe('entity links inside the shell preview', () => {
  // @spec UI-NAV-DEV-009
  it('rewrites only the path parameter, keeping role and theme, and opens the record in the preview', async () => {
    setInitialHash(`#/dev/shell?role=qa_lead&theme=dark&path=${encodeURIComponent('#/work')}`);
    const user = userEvent.setup();
    render(
      <SessionProvider value={sessionFor('qa_lead')}>
        <HashRouterProvider>
          <PreviewRouterProvider param="path">
            <EntityLink type="evaluation" id="EV-1034" label="Test evaluation" />
            <RoutedPage />
          </PreviewRouterProvider>
        </HashRouterProvider>
      </SessionProvider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();

    const link = screen.getByRole('link', { name: /Test evaluation/ });
    expect(hashParts(link.getAttribute('href'))).toEqual({
      route: '#/dev/shell',
      role: 'qa_lead',
      theme: 'dark',
      path: '#/evaluations/EV-1034',
    });

    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'EV-1034' })).toBeInTheDocument();
    await waitFor(() =>
      expect(hashParts(window.location.hash)).toEqual({
        route: '#/dev/shell',
        role: 'qa_lead',
        theme: 'dark',
        path: '#/evaluations/EV-1034',
      }),
    );
  });
});
