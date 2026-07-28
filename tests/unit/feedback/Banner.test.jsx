// Banner: info, success, warning and danger variants; persistent; danger is an alert.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Banner } from '@/ui/Banner.jsx';
import { tokenText } from '../helpers/primitives-part2.jsx';

const VARIANTS = [
  { variant: 'info', hue: 'status-info' },
  { variant: 'success', hue: 'status-success' },
  { variant: 'warning', hue: 'status-warning' },
  { variant: 'danger', hue: 'status-danger' },
];

describe('Banner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const v of VARIANTS) {
    // @spec UI-DS-FEED-004
    it(`offers the ${v.variant} variant, drawn from the ${v.hue} tokens`, () => {
      const { container } = render(<Banner variant={v.variant}>Test {v.variant} banner</Banner>);
      expect(screen.getByText(`Test ${v.variant} banner`)).toBeInTheDocument();
      const tokens = tokenText(container.firstElementChild);
      expect(tokens).toMatch(new RegExp(v.hue));
      for (const other of VARIANTS.filter((o) => o.variant !== v.variant)) {
        expect(tokens).not.toMatch(new RegExp(`${other.hue}-`));
      }
    });
  }

  // @spec UI-DS-FEED-005
  it('stays visible with no timeout and no dismiss control until its owner removes it', () => {
    vi.useFakeTimers();
    const { rerender } = render(<Banner variant="warning">Live updates paused</Banner>);
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(screen.getByText('Live updates paused')).toBeVisible();
    expect(screen.queryByRole('button', { name: /dismiss|close/i })).not.toBeInTheDocument();
    rerender(<div />);
    expect(screen.queryByText('Live updates paused')).not.toBeInTheDocument();
  });

  // @spec UI-DS-FEED-006
  it('uses role="alert" for the danger variant', () => {
    render(<Banner variant="danger">Store is restarting</Banner>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Store is restarting');
  });

  // @spec UI-DS-FEED-006
  it('does not use role="alert" for the info and success variants', () => {
    render(
      <div>
        <Banner variant="info">Refreshing</Banner>
        <Banner variant="success">Access updated</Banner>
      </div>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
