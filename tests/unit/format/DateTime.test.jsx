// <DateTime iso timeZone variant recordKey /> (UI-DS, Formatting and Labels).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DateTime } from '@/ui/DateTime.jsx';
import { norm } from '../helpers/formatting.js';

const OCT_5 = '2026-10-05T16:29:00Z';
const NY = 'America/New_York';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function hasMutedStyle(element) {
  return element.closest('[class*="muted"]') !== null;
}

describe('DateTime', () => {
  // @spec UI-DS-FMT-022
  it('renders a time element with dateTime set to the iso and the formatted value as text', () => {
    const { container } = render(<DateTime iso={OCT_5} timeZone={NY} variant="datetime" />);
    const time = container.querySelector('time');
    expect(time).not.toBeNull();
    expect(time).toHaveAttribute('datetime', OCT_5);
    expect(norm(time.textContent)).toBe('Oct 5, 2026, 12:29 PM EDT');
  });

  // @spec UI-DS-FMT-022
  it('puts the absolute value in the title for a short variant', () => {
    const { container } = render(<DateTime iso={OCT_5} timeZone={NY} variant="time" />);
    const time = container.querySelector('time');
    expect(norm(time.textContent)).toBe('12:29 PM EDT');
    expect(norm(time.getAttribute('title'))).toBe('Oct 5, 2026, 12:29 PM EDT');
  });

  // @spec UI-DS-FMT-022, UI-DS-FMT-007
  it('shows the relative value as text and the absolute value in the title', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-05T16:32:00Z'));
    const { container } = render(<DateTime iso={OCT_5} timeZone={NY} variant="relative" />);
    const time = container.querySelector('time');
    expect(norm(time.textContent)).toBe('3 min ago');
    expect(time).toHaveAttribute('datetime', OCT_5);
    expect(norm(time.getAttribute('title'))).toBe('Oct 5, 2026, 12:29 PM EDT');
  });

  // @spec UI-DS-TZ-001
  it('names the zone in the title of a date-only or relative instant, whose text shows no time of day', () => {
    for (const variant of ['date', 'relative']) {
      const { container, unmount } = render(<DateTime iso={OCT_5} timeZone={NY} variant={variant} now="2026-10-05T16:32:00Z" />);
      const title = norm(container.querySelector('time').getAttribute('title'));
      expect(title, variant).toMatch(/ EDT$/);
      expect(title, variant).toBe('Oct 5, 2026, 12:29 PM EDT');
      unmount();
    }
  });

  // @spec UI-DS-FMT-011, UI-DS-LABEL-021
  it('renders "Not recorded" in muted text for a null iso', () => {
    render(<DateTime iso={null} timeZone={NY} variant="datetime" />);
    const empty = screen.getByText('Not recorded');
    expect(hasMutedStyle(empty)).toBe(true);
    expect(document.body.textContent).not.toContain(String.fromCharCode(0x2014));
  });

  // @spec UI-DS-TZ-007
  it('renders UTC with a muted "(timezone missing)" marker when the timezone is absent', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      <DateTime iso={OCT_5} timeZone={undefined} variant="datetime" recordKey="evaluation:EV-7401" />,
    );
    expect(norm(container.textContent)).toContain('Oct 5, 2026, 4:29 PM UTC');
    const marker = screen.getByText(/\(timezone missing\)/);
    expect(hasMutedStyle(marker)).toBe(true);
    expect(container.querySelector('time')).toHaveAttribute('datetime', OCT_5);
  });
});
