// Tabs (Radix Tabs): optionally mirrors the selected tab into the route's
// query state through the router context (useRouter, src/shell/router.jsx),
// serialized by buildQuery (src/shell/routes.js).
//
// Contract assumed by these tests:
//   <Tabs defaultValue queryKey="tab"> mirrors its value into
//   useRouter().location.query[queryKey], keeping the other query keys.
//   Without queryKey, Tabs never touches the location.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/ui/Tabs';
import { HashRouterProvider, useRouter } from '@/shell/router';
import { buildQuery } from '@/shell/routes';

function QueryProbe() {
  const { location } = useRouter();
  return <output data-testid="query">{JSON.stringify(location.query || {})}</output>;
}

function readProbe() {
  return JSON.parse(screen.getByTestId('query').textContent);
}

function EvaluationTabs({ queryKey = 'tab' }) {
  return (
    <Tabs defaultValue="summary" queryKey={queryKey}>
      <TabsList aria-label="Evaluation sections">
        <TabsTrigger value="summary">Summary</TabsTrigger>
        <TabsTrigger value="timeline">Timeline</TabsTrigger>
        <TabsTrigger value="versions">Versions</TabsTrigger>
      </TabsList>
      <TabsContent value="summary">Summary panel</TabsContent>
      <TabsContent value="timeline">Timeline panel</TabsContent>
      <TabsContent value="versions">Versions panel</TabsContent>
    </Tabs>
  );
}

function setHash(hash) {
  window.history.replaceState(null, '', `${window.location.pathname}${hash}`);
}

describe('Tabs mirrored to the URL', () => {
  beforeEach(() => {
    setHash('');
  });

  // @spec UI-DS-FORM-029
  it('selects the tab named in the route query on first render', () => {
    setHash('#/evaluations/EV-1034?tab=timeline');
    render(
      <HashRouterProvider>
        <EvaluationTabs />
      </HashRouterProvider>,
    );
    expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Timeline panel');
  });

  // @spec UI-DS-FORM-029
  it('writes the selected tab into the route query state, keeping the other query keys', async () => {
    const user = userEvent.setup();
    setHash('#/evaluations/EV-1034?focus=sla');
    render(
      <HashRouterProvider>
        <EvaluationTabs />
        <QueryProbe />
      </HashRouterProvider>,
    );
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('tab', { name: 'Versions' }));

    expect(screen.getByRole('tab', { name: 'Versions' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(readProbe()).toEqual({ focus: 'sla', tab: 'versions' }));
    const expectedQuery = buildQuery({ focus: 'sla', tab: 'versions' });
    expect(expectedQuery).toMatch(/tab=versions/);
    await waitFor(() => expect(window.location.hash.startsWith('#/evaluations/EV-1034')).toBe(true));
    expect(window.location.hash.endsWith(expectedQuery)).toBe(true);
  });

  // @spec UI-DS-FORM-029
  it('follows the route query when it changes after render', async () => {
    setHash('#/evaluations/EV-1034');
    render(
      <HashRouterProvider>
        <EvaluationTabs />
      </HashRouterProvider>,
    );
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    window.location.hash = '#/evaluations/EV-1034?tab=timeline';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true'),
    );
  });

  // @spec UI-DS-FORM-029
  it('uses the configured query key', async () => {
    const user = userEvent.setup();
    setHash('#/evaluations/EV-1034');
    render(
      <HashRouterProvider>
        <EvaluationTabs queryKey="section" />
        <QueryProbe />
      </HashRouterProvider>,
    );
    await user.click(screen.getByRole('tab', { name: 'Timeline' }));
    await waitFor(() => expect(readProbe()).toEqual({ section: 'timeline' }));
  });

  // @spec UI-DS-FORM-029
  it('leaves the location untouched when not configured to mirror its state', async () => {
    const user = userEvent.setup();
    setHash('#/evaluations/EV-1034?focus=sla');
    render(
      <HashRouterProvider>
        <Tabs defaultValue="summary">
          <TabsList aria-label="Local sections">
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
          </TabsList>
          <TabsContent value="summary">Summary panel</TabsContent>
          <TabsContent value="timeline">Timeline panel</TabsContent>
        </Tabs>
        <QueryProbe />
      </HashRouterProvider>,
    );
    await user.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
    expect(readProbe()).toEqual({ focus: 'sla' });
    expect(window.location.hash).toBe('#/evaluations/EV-1034?focus=sla');
  });

  // @spec UI-DS-PRIM-016
  it('renders the Radix tab pattern: tablist, tabs and the selected tabpanel', () => {
    render(
      <Tabs defaultValue="b">
        <TabsList aria-label="Plain sections">
          <TabsTrigger value="a">Alpha</TabsTrigger>
          <TabsTrigger value="b">Beta</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Alpha panel</TabsContent>
        <TabsContent value="b">Beta panel</TabsContent>
      </Tabs>,
    );
    expect(screen.getByRole('tablist', { name: 'Plain sections' })).toBeInTheDocument();
    const beta = screen.getByRole('tab', { name: 'Beta' });
    expect(beta).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent('Beta panel');
    expect(panel).toHaveAttribute('aria-labelledby', beta.id);
  });
});
