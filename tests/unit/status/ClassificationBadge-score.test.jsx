// ClassificationBadge `score` prop (sub-slice 3b, area B10): a caller that
// knows the record's score passes it, and a score of null renders "Not
// classified" whatever the classification prop holds.
//
// Staged under tests/_pending/unit/status/; the 3b pre-flight moves it
// unchanged to tests/unit/status/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Status
// Encodings, the Classification row: "a score passed as null also renders
// 'Not classified', whatever classification holds ... The score itself is
// shown beside the badge by Score (formatScore), not inside it").
//
// Component contract under test: ClassificationBadge({ classification,
// score }) from src/ui/ClassificationBadge.jsx; `score` is optional, and a
// badge rendered without it keeps its classification behavior
// (tests/unit/status/ClassificationBadge.test.jsx).
//
// Vitest project 'ui' (jsdom). Test data only.

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ClassificationBadge } from '@/ui/ClassificationBadge.jsx';
import { hasIcon, iconCount, tokenText, SEVERITY_HUES } from '../helpers/primitives-part2.jsx';

const CLASSIFICATIONS = ['meets_standard', 'medium', 'high', 'critical'];

describe('ClassificationBadge score prop', () => {
  for (const classification of [...CLASSIFICATIONS, null]) {
    // @spec UI-DS-STATUS-014
    it(`renders "Not classified" in the neutral style for score null with classification ${classification}`, () => {
      const { container } = render(<ClassificationBadge classification={classification} score={null} />);
      const badge = container.firstElementChild;
      expect(badge.textContent.replace(/\s+/g, ' ').trim()).toBe('Not classified');
      // Neutral style: the neutral pill tokens, never a severity hue.
      const tokens = tokenText(badge);
      expect(tokens).toMatch(/neutral-pill/);
      expect(tokens).not.toMatch(SEVERITY_HUES);
      // No shape icon and no score.
      expect(iconCount(badge)).toBe(0);
      for (const shape of ['circle', 'diamond', 'triangle', 'octagon']) expect(hasIcon(badge, shape)).toBe(false);
      expect(badge.textContent).not.toMatch(/\d|%|Not scored/);
    });
  }

  // @spec UI-DS-STATUS-014
  it('keeps the classification badge for a non-null score, with the score shown outside it', () => {
    const { container } = render(<ClassificationBadge classification="medium" score={72.4} />);
    const badge = container.firstElementChild;
    expect(badge.textContent.replace(/\s+/g, ' ').trim()).toBe('Medium');
    expect(hasIcon(badge, 'diamond')).toBe(true);
    expect(tokenText(badge)).toMatch(/status-warning/);
    expect(badge.textContent).not.toMatch(/72|%/);
  });

  // @spec UI-DS-STATUS-014
  it('treats a score of 0 as a score, not as a missing one', () => {
    const { container } = render(<ClassificationBadge classification="critical" score={0} />);
    const badge = container.firstElementChild;
    expect(badge.textContent.replace(/\s+/g, ' ').trim()).toBe('Critical');
    expect(hasIcon(badge, 'octagon')).toBe(true);
  });
});
