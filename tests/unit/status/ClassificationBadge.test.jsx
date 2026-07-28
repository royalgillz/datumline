// ClassificationBadge: tinted badge with a shape icon and the label word.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ClassificationBadge } from '@/ui/ClassificationBadge.jsx';
import { hasIcon, tokenText, SEVERITY_HUES } from '../helpers/primitives-part2.jsx';

const CASES = [
  { key: 'meets_standard', word: 'Meets Standard', shape: 'circle', hue: 'status-success' },
  { key: 'medium', word: 'Medium', shape: 'diamond', hue: 'status-warning' },
  { key: 'high', word: 'High', shape: 'triangle', hue: 'status-high' },
  { key: 'critical', word: 'Critical', shape: 'octagon', hue: 'status-danger' },
];
const SHAPES = ['circle', 'diamond', 'triangle', 'octagon'];

describe('ClassificationBadge', () => {
  for (const c of CASES) {
    // @spec UI-DS-STATUS-003
    it(`renders ${c.key} as "${c.word}" with the ${c.shape} icon on its ${c.hue} tint`, () => {
      const { container } = render(<ClassificationBadge classification={c.key} />);
      const badge = container.firstElementChild;
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent(c.word);
      expect(hasIcon(badge, c.shape)).toBe(true);
      for (const other of SHAPES.filter((s) => s !== c.shape)) {
        expect(hasIcon(badge, other)).toBe(false);
      }
      const tokens = tokenText(badge);
      // Severity foreground on its tint: both the -fg and the -bg token of the hue.
      expect(tokens).toMatch(new RegExp(`${c.hue}-fg`));
      expect(tokens).toMatch(new RegExp(`${c.hue}-bg`));
    });
  }

  // @spec UI-DS-STATUS-003
  it('marks the shape icon decorative, because the word carries the meaning', () => {
    const { container } = render(<ClassificationBadge classification="critical" />);
    const icon = container.querySelector('svg, [data-icon]');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  // @spec UI-DS-STATUS-004
  it('renders "Not classified" in the neutral style when the classification is null', () => {
    const { container } = render(<ClassificationBadge classification={null} />);
    const badge = container.firstElementChild;
    expect(badge).toHaveTextContent('Not classified');
    const tokens = tokenText(badge);
    expect(tokens).toMatch(/neutral-pill/);
    expect(tokens).not.toMatch(SEVERITY_HUES);
  });

  // @spec UI-DS-STATUS-004
  it('renders "Not classified" when no classification prop is given', () => {
    const { container } = render(<ClassificationBadge />);
    expect(container.firstElementChild).toHaveTextContent('Not classified');
  });

  // @spec UI-DS-STATUS-005
  it('never renders a Critical badge or a "0%" value for a draft with no classification', () => {
    for (const value of [null, undefined]) {
      const { container, unmount } = render(<ClassificationBadge classification={value} />);
      const badge = container.firstElementChild;
      expect(badge.textContent).not.toMatch(/critical/i);
      expect(badge.textContent).not.toMatch(/0\s*%/);
      expect(hasIcon(badge, 'octagon')).toBe(false);
      expect(tokenText(badge)).not.toMatch(/status-danger/);
      unmount();
    }
  });
});
