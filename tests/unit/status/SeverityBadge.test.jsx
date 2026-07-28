// SeverityBadge: the effective severity on the classification ramp,
// prefixed "Severity", with the Critical Failure override note.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SeverityBadge } from '@/ui/SeverityBadge.jsx';
import { hasIcon, tokenText } from '../helpers/primitives-part2.jsx';

const RAMP = [
  { key: 'medium', word: 'Medium', shape: 'diamond', hue: 'status-warning' },
  { key: 'high', word: 'High', shape: 'triangle', hue: 'status-high' },
  { key: 'critical', word: 'Critical', shape: 'octagon', hue: 'status-danger' },
];

describe('SeverityBadge', () => {
  for (const s of RAMP) {
    // @spec UI-DS-STATUS-006
    it(`renders ${s.key} prefixed "Severity" on the classification ramp (${s.hue}, ${s.shape})`, () => {
      const { container } = render(<SeverityBadge severity={s.key} />);
      const badge = container.firstElementChild;
      const text = badge.textContent.replace(/\s+/g, ' ').trim();
      expect(text).toMatch(new RegExp(`^Severity\\b.*\\b${s.word}\\b`));
      expect(text.indexOf('Severity')).toBeLessThan(text.indexOf(s.word));
      expect(hasIcon(badge, s.shape)).toBe(true);
      const tokens = tokenText(badge);
      expect(tokens).toMatch(new RegExp(`${s.hue}-fg`));
      expect(tokens).toMatch(new RegExp(`${s.hue}-bg`));
    });
  }

  // @spec UI-DS-STATUS-006, UI-DS-STATUS-007
  it('does not append the override note when the severity is not forced', () => {
    const { container } = render(<SeverityBadge severity="critical" />);
    expect(container.firstElementChild.textContent).not.toMatch(/Critical Failure override/);
  });

  // @spec UI-DS-STATUS-007
  it('appends "(Critical Failure override)" when a Critical Failure flag forces the severity', () => {
    const { container } = render(<SeverityBadge severity="critical" criticalFailureOverride />);
    const text = container.firstElementChild.textContent.replace(/\s+/g, ' ').trim();
    expect(text).toMatch(/^Severity\b.*\bCritical\b.*\(Critical Failure override\)$/);
  });
});
