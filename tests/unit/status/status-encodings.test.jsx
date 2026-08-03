// The four status encodings side by side (design-system design, Status
// encodings): ClassificationBadge is a tinted badge with a shape icon,
// StatusPill a neutral pill with a stage icon, SlaChip a chip with a clock
// icon and FlagTag an outline tag, and none of them states its meaning by
// colour alone. The per-primitive details live in ClassificationBadge.test.jsx,
// StatusPill.test.jsx, SlaChip.test.jsx and FlagTag.test.jsx.
//
// Vitest project 'ui' (jsdom). Test data only: every code and name is fictional.

import { render } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';

import { attemptView } from '@/domain/sla.js';
import { ClassificationBadge } from '@/ui/ClassificationBadge.jsx';
import { FlagTag } from '@/ui/FlagTag.jsx';
import { CLASSIFICATION_LABELS, FLAG_KIND_LABELS, label, STATUS_LABELS } from '@/ui/labels.js';
import { SlaChip } from '@/ui/SlaChip.jsx';
import { StatusPill } from '@/ui/StatusPill.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { buildOpenAttempt, DIRECTORY } from '../../helpers/server/sla-close-fixtures.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

const SHAPE_ICONS = ['circle', 'diamond', 'triangle', 'octagon'];
// Server times against the fixture attempt (see SlaChip.test.jsx).
const NOW = Object.freeze({ onTrack: '2026-10-05T15:40:00.000Z', dueSoon: '2026-10-05T21:50:00.000Z', overdue: '2026-10-06T18:00:00.000Z' });

beforeAll(() => {
  installResizeObserverStub();
});

function root(ui) {
  const { container } = render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>);
  return container.firstElementChild;
}

function icons(el) {
  return [...el.querySelectorAll('svg')].map((svg) => svg.getAttribute('class') ?? '');
}

function hasShapeIcon(el) {
  return icons(el).some((cls) => SHAPE_ICONS.some((name) => new RegExp(`\\blucide-${name}\\b`).test(cls)));
}

function hasClockIcon(el) {
  return icons(el).some((cls) => /\blucide-clock\b/.test(cls));
}

/** Text a sighted user reads: everything but visually hidden spans and the meter. */
function visibleText(el) {
  const copy = el.cloneNode(true);
  for (const hidden of copy.querySelectorAll('.sr-only, [data-slot="sla-meter"]')) hidden.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function chip(now) {
  const { container } = render(
    <TooltipProvider delayDuration={0}>
      <SlaChip attempt={attemptView(buildOpenAttempt(), now, DIRECTORY)} now={now} />
    </TooltipProvider>,
  );
  return container.querySelector('[data-slot="sla-chip"]');
}

describe('four distinct visual forms', () => {
  // @spec UI-DS-STATUS-001
  it('draws a classification as a tinted badge with a shape icon and no clock', () => {
    for (const key of Object.keys(CLASSIFICATION_LABELS)) {
      const badge = root(<ClassificationBadge classification={key} />);
      expect(hasShapeIcon(badge), key).toBe(true);
      expect(hasClockIcon(badge), key).toBe(false);
      expect(badge.className, key).toMatch(/\bbg-status-[\w-]+-bg\b/);
    }
  });

  // @spec UI-DS-STATUS-001
  it('draws a workflow status as a neutral pill with a stage icon, no shape icon and no clock', () => {
    for (const key of Object.keys(STATUS_LABELS)) {
      const pill = root(<StatusPill status={key} />);
      expect(pill.className, key).toMatch(/\bbg-neutral-pill-bg\b/);
      expect(pill.className, key).not.toMatch(/\bbg-status-/);
      expect(icons(pill), key).toHaveLength(1);
      expect(hasShapeIcon(pill), key).toBe(false);
      expect(hasClockIcon(pill), key).toBe(false);
    }
  });

  // @spec UI-DS-STATUS-001
  it('draws an SLA live state as a chip with a clock icon and no shape icon', () => {
    for (const now of Object.values(NOW)) {
      const el = chip(now);
      expect(el).not.toBeNull();
      expect(hasClockIcon(el), now).toBe(true);
      expect(hasShapeIcon(el), now).toBe(false);
    }
  });

  // @spec UI-DS-STATUS-001
  it('draws a flag as an outline tag: a visible border on a transparent background, with no icon', () => {
    for (const kind of Object.keys(FLAG_KIND_LABELS)) {
      const tag = root(<FlagTag code="HIPAA" name="Test flag" kind={kind} />);
      expect(tag.className, kind).toMatch(/(^|\s)border(\s|$)/);
      expect(tag.className, kind).toMatch(/\bborder-status-[\w-]+-fg\b/);
      expect(tag.className, kind).not.toMatch(/(^|\s)bg-/);
      expect(icons(tag), kind).toEqual([]);
    }
  });
});

describe('never by colour alone', () => {
  // @spec UI-DS-STATUS-002
  it('states every classification, status, SLA state and flag kind in its own visible words', () => {
    const words = new Map();
    for (const key of Object.keys(CLASSIFICATION_LABELS)) words.set(`classification:${key}`, visibleText(root(<ClassificationBadge classification={key} />)));
    for (const key of Object.keys(STATUS_LABELS)) words.set(`status:${key}`, visibleText(root(<StatusPill status={key} />)));
    for (const [name, now] of Object.entries(NOW)) words.set(`sla:${name}`, visibleText(chip(now)));
    for (const kind of Object.keys(FLAG_KIND_LABELS)) words.set(`flag:${kind}`, visibleText(root(<FlagTag code="HIPAA" name="Test flag" kind={kind} />)));

    for (const [key, text] of words) expect(text, key).not.toBe('');
    for (const [key, text] of words) {
      if (key.startsWith('classification:')) expect(text).toBe(CLASSIFICATION_LABELS[key.split(':')[1]]);
      if (key.startsWith('status:')) expect(text).toBe(label(STATUS_LABELS, key.split(':')[1]));
      if (key.startsWith('flag:')) expect(text).toContain(FLAG_KIND_LABELS[key.split(':')[1]]);
    }

    // Same-hue pairs read differently.
    const critical = words.get('classification:critical');
    const overdue = words.get('sla:overdue');
    const criticalFailure = words.get('flag:critical_failure');
    expect(new Set([critical, overdue, criticalFailure]).size).toBe(3);
    expect(overdue).toMatch(/^Overdue/);
    expect(criticalFailure).toContain('Critical Failure');
    expect(critical).toBe('Critical');
    const medium = words.get('classification:medium');
    const dueSoon = words.get('sla:dueSoon');
    expect(medium).toBe('Medium');
    expect(dueSoon).toMatch(/^Due soon/);
    expect(medium).not.toBe(dueSoon);
  });
});
