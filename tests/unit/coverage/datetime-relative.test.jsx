// The relative date-time variant (UI-DS, Formatting): used only for
// notifications and the save status, with the absolute value in its tooltip.
// The component check covers the tooltip; the source check covers where the
// variant may be used. The formatter (src/ui/format.js), the component
// (src/ui/DateTime.jsx) and the development-only design gallery
// (src/ui/dev/), which shows every variant as a specimen, define or display
// the variant and are outside the usage rule.
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { DateTime } from '@/ui/DateTime.jsx';
import { norm } from '../helpers/formatting.js';
import { findInSources } from './source-scan.js';

const OCT_5 = '2026-10-05T16:29:00Z';
const NY = 'America/New_York';

// Notification and save-status modules, the only places the variant belongs.
const RELATIVE_ALLOWED = /notification|bell|save-?status/i;

describe('relative variant', () => {
  // @spec UI-DS-FMT-008
  it('shows "3 min ago" with the absolute value in the time element tooltip', () => {
    const { container } = render(
      <DateTime iso={OCT_5} timeZone={NY} variant="relative" now="2026-10-05T16:32:00Z" />,
    );
    const time = container.querySelector('time');
    expect(norm(time.textContent)).toBe('3 min ago');
    expect(norm(time.getAttribute('title'))).toBe('Oct 5, 2026, 12:29 PM EDT');
  });

  // @spec UI-DS-FMT-008
  it('is used only by notification and save-status code', () => {
    const hits = findInSources(/variant\s*[=:]\s*\{?\s*['"`]relative['"`]/g, {
      exclude: (rel) =>
        rel === 'src/ui/DateTime.jsx' ||
        rel === 'src/ui/format.js' ||
        rel.startsWith('src/ui/dev/') ||
        RELATIVE_ALLOWED.test(rel),
    });
    expect(hits).toEqual([]);
  });
});
