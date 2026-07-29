// <Encounter content recordKey />: the encounter formatted by formatEncounter,
// with "Not recorded" in muted text when encounterLocal is absent (UI-DS,
// Formatting). Test data only.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Encounter } from '@/ui/Encounter.jsx';
import { norm } from '../helpers/formatting.js';

function isMuted(element) {
  return String(element.getAttribute('class') ?? '').split(/\s+/).includes('text-muted');
}

describe('Encounter', () => {
  // @spec UI-DS-FMT-014, UI-DS-LABEL-021
  it('renders "Not recorded" in muted text when content.encounterLocal is absent', () => {
    for (const content of [{ timezone: 'America/New_York' }, { encounterLocal: null, timezone: 'America/New_York' }, null]) {
      const { unmount } = render(<Encounter content={content} recordKey="evaluation:EV-7301" />);
      const empty = screen.getByText('Not recorded', { exact: true });
      expect(isMuted(empty), JSON.stringify(content)).toBe(true);
      expect(document.body.textContent).not.toContain(String.fromCharCode(0x2014));
      unmount();
    }
  });

  // @spec UI-DS-FMT-013, UI-DS-FMT-014
  it('renders a recorded encounter in the regular text colour, never muted', () => {
    const content = {
      encounterLocal: '2026-10-02T14:10',
      encounterAtIso: '2026-10-02T18:10:00Z',
      timezone: 'America/New_York',
    };
    const { container } = render(<Encounter content={content} recordKey="evaluation:EV-7302" />);
    const value = container.firstElementChild;
    expect(norm(value.textContent)).toBe('Oct 2, 2026, 2:10 PM EDT');
    expect(isMuted(value)).toBe(false);
  });
});
