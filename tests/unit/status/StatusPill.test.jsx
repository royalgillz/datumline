// StatusPill: neutral workflow-status pill with a stage icon.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { StatusPill } from '@/ui/StatusPill.jsx';
import { hasIcon, iconCount, tokenText, SEVERITY_HUES } from '../helpers/primitives-part2.jsx';

const STATUSES = [
  { key: 'draft', label: /^(Draft)$/, icon: 'pencil' },
  { key: 'submitted', label: /^(Submitted for QA Lead Review|QA Lead Review)$/, icon: 'inbox' },
  { key: 'returned', label: /^(Returned for Rework|Rework)$/, icon: 'rotate' },
  { key: 'assigned_ops', label: /^(Assigned to Operations|With Operations)$/, icon: 'users' },
  { key: 'coaching_delivered', label: /^(Coaching Delivered|Coaching to verify)$/, icon: 'check-check' },
  { key: 'closed', label: /^(Closed)$/, icon: 'lock' },
];

// "rotate" matches any lucide rotate icon (rotate-ccw, rotate-cw) or data-icon="rotate".
function hasStageIcon(el, name) {
  if (name === 'rotate') {
    return Boolean(el.querySelector('svg[class*="lucide-rotate"], [data-icon="rotate"]'));
  }
  return hasIcon(el, name);
}

describe('StatusPill', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const s of STATUSES) {
    // @spec UI-DS-STATUS-008
    it(`renders ${s.key} as a neutral pill with its label and the ${s.icon} stage icon`, () => {
      const { container } = render(<StatusPill status={s.key} />);
      const pill = container.firstElementChild;
      expect(pill.textContent.replace(/\s+/g, ' ').trim()).toMatch(s.label);
      expect(hasStageIcon(pill, s.icon)).toBe(true);
      expect(iconCount(pill)).toBe(1);
      const tokens = tokenText(pill);
      expect(tokens).toMatch(/neutral-pill-fg/);
      expect(tokens).toMatch(/neutral-pill-bg/);
    });
  }

  // @spec UI-DS-STATUS-009
  it('is never coloured by outcome or classification for any status', () => {
    for (const s of STATUSES) {
      const { container, unmount } = render(<StatusPill status={s.key} />);
      expect(tokenText(container.firstElementChild)).not.toMatch(SEVERITY_HUES);
      unmount();
    }
  });

  // @spec UI-DS-STATUS-009
  it('ignores outcome and classification data passed alongside the status', () => {
    const { container } = render(
      <StatusPill status="closed" data-outcome="noncompliant" data-classification="critical" />,
    );
    expect(tokenText(container.firstElementChild)).not.toMatch(SEVERITY_HUES);
  });

  // @spec UI-DS-LABEL-015
  it('renders "Unknown ({key})" with no stage icon for a status key with no label', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<StatusPill status="area4_unlabelled_status" />);
    const pill = container.firstElementChild;
    expect(pill.textContent.replace(/\s+/g, ' ').trim()).toBe('Unknown (area4_unlabelled_status)');
    expect(iconCount(pill)).toBe(0);
    expect(errorSpy).toHaveBeenCalled();
    expect(errorSpy.mock.calls.some((args) => args.join(' ').includes('area4_unlabelled_status'))).toBe(true);
  });
});
