// The provisional badge and the neutral score band (sub-slice 11b, area B9;
// design-system design, Status encodings: "Provisional and overridden
// classification"; decision G290). The evaluation header that uses them is
// checked in tests/unit/evaluation/header-classification.test.jsx.
//
// Spec citations: UI-DS-STATUS-015 (the "Provisional" mark) and
// UI-DS-STATUS-016 (the neutral "Score band: {label}" text).
//
// Vitest project 'ui' (jsdom). Test data only.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ClassificationBadge, ScoreBand } from '@/ui/ClassificationBadge.jsx';
import { SeverityBadge } from '@/ui/SeverityBadge.jsx';

const STATUS_HUE = /\bstatus-(success|warning|high|danger)-(fg|bg)\b/;
const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

describe('provisional classification', () => {
  // @spec UI-DS-STATUS-015
  it('marks a classified badge "Provisional" and never shows "Not classified" beside it', () => {
    const { container } = render(<ClassificationBadge classification="meets_standard" provisional />);
    expect(squash(container.textContent)).toContain('Meets Standard');
    expect(squash(container.textContent)).toContain('Provisional');
    expect(squash(container.textContent)).not.toContain('Not classified');
  });

  // @spec UI-DS-STATUS-015
  it('adds no mark without the prop, and none to a badge with no classification', () => {
    expect(render(<ClassificationBadge classification="medium" />).container.textContent).not.toContain('Provisional');
    expect(render(<ClassificationBadge classification={null} provisional />).container.textContent).not.toContain('Provisional');
    expect(render(<SeverityBadge severity="high" provisional />).container.textContent).toContain('Provisional');
  });
});

describe('the neutral score band', () => {
  // @spec UI-DS-STATUS-016
  it('reads "Score band: {label}" with no status hue', () => {
    const { container } = render(<ScoreBand classification="meets_standard" />);
    const band = container.querySelector('[data-slot="score-band"]');
    expect(squash(band.textContent)).toBe('Score band: Meets Standard');
    expect(band.getAttribute('class')).not.toMatch(STATUS_HUE);
  });
});
