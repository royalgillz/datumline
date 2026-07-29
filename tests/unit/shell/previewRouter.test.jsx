// PreviewRouterProvider without an enclosing router (UI-NAV Router context)
// and the shell preview's role picker (UI-NAV Shell Preview).
import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ROLE_KEYS } from '@/domain/capabilities.js';
import { Link, PreviewRouterProvider, useRouter } from '@/shell/router.jsx';
import { ROLE_LABELS, label } from '@/ui/labels.js';
import { renderShell, resetBrowserState } from '../helpers/shell.jsx';

beforeEach(() => {
  resetBrowserState();
});

describe('PreviewRouterProvider in memory', () => {
  function renderInMemory(props) {
    let router = null;
    function Capture() {
      router = useRouter();
      return (
        <Link to="#/pipeline?view=board" data-testid="pipeline">
          Pipeline
        </Link>
      );
    }
    render(
      <PreviewRouterProvider {...props}>
        <Capture />
      </PreviewRouterProvider>,
    );
    return () => router;
  }

  // @spec UI-NAV-DEV-013
  it('starts at #/work without initialPath, and at initialPath when given', () => {
    let current = renderInMemory({});
    expect(current().location.hash).toBe('#/work');
    expect(current().match.routeId).toBe('work');
    current = renderInMemory({ initialPath: '#/evaluations/EV-1034?focus=sla' });
    expect(current().location.path).toBe('#/evaluations/EV-1034');
    expect(current().location.query).toEqual({ focus: 'sla' });
    expect(current().match).toMatchObject({ routeId: 'evaluation', params: { id: 'EV-1034' } });
  });

  // @spec UI-NAV-DEV-013
  it('changes only the in-memory route on navigate and on a link, leaving the browser hash alone', async () => {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/outside`);
    const length = window.history.length;
    const current = renderInMemory({ initialPath: '#/work' });
    const link = screen.getByTestId('pipeline');
    expect(link).toHaveAttribute('href', '#/pipeline?view=board');

    await userEvent.setup().click(link);
    expect(current().location.hash).toBe('#/pipeline?view=board');
    expect(current().match.routeId).toBe('pipeline');

    await act(async () => current().navigate('#/recurrence/RC-0012'));
    expect(current().match).toMatchObject({ routeId: 'recurrenceCase', params: { id: 'RC-0012' } });
    await act(async () => current().navigate('#/'));
    expect(current().location.hash).toBe('#/work');

    expect(window.location.hash).toBe('#/outside');
    expect(window.history.length).toBe(length);
  });
});

describe('role picker', () => {
  // @spec UI-NAV-DEV-006
  it('offers exactly one link per role key and no other link apart from the skip link', async () => {
    await renderShell({ role: null, path: '#/work' });
    expect(screen.getByRole('heading', { level: 1, name: 'Shell preview' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    const names = within(main)
      .getAllByRole('link')
      .map((a) => a.textContent.trim());
    expect(names).toEqual(ROLE_KEYS.map((role) => label(ROLE_LABELS, role)));
    const others = screen
      .getAllByRole('link')
      .filter((a) => !main.contains(a))
      .map((a) => a.textContent.trim());
    expect(others).toEqual(['Skip to main content']);
    expect(screen.queryByRole('link', { name: /gallery/i })).toBeNull();
  });
});
