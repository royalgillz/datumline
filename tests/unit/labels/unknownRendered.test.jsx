// An unknown key rendered by each src/ui consumer of label(): the text reads
// "Unknown ({key})" and sits in muted text (--text-muted, directly or as the
// neutral pill ink, whose token is var(--text-muted)).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { readRepoFile } from '../helpers/tokens-theme-build.js';
import { StatusPill } from '@/ui/StatusPill.jsx';
import { ClassificationBadge } from '@/ui/ClassificationBadge.jsx';
import { SeverityBadge } from '@/ui/SeverityBadge.jsx';
import { FlagTag } from '@/ui/FlagTag.jsx';
import { FLAG_KIND_LABELS, label } from '@/ui/labels.js';

const MUTED_INK = /(^|\s)text-(muted|neutral-pill-fg)(\s|$)/;
// Hues an unknown key must never carry.
const STATUS_INK = /(^|\s)text-status-[a-z]+-fg(\s|$)/;

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

/** The innermost element whose own text holds `needle`. */
function holder(container, needle) {
  const all = [...container.querySelectorAll('*')].filter((el) => el.textContent.includes(needle));
  return all.find((el) => ![...el.children].some((c) => c.textContent.includes(needle))) ?? null;
}

/** The ink class in force on `el`: its own or the nearest ancestor's text-* colour class. */
function inkClass(el) {
  for (let node = el; node; node = node.parentElement) {
    const classes = String(node.className || '').split(/\s+/);
    const ink = classes.find((c) => /^text-(muted|text|brand|disabled|neutral-pill-fg|status-[a-z]+-fg|on-[a-z]+)$/.test(c));
    if (ink) return ink;
  }
  return '';
}

describe('unknown keys render in muted text', () => {
  it('the neutral pill ink is --text-muted', () => {
    expect(readRepoFile('src/ui/tokens.css')).toMatch(/--neutral-pill-fg:\s*var\(--text-muted\)/);
  });

  // @spec UI-DS-LABEL-013
  it('StatusPill', () => {
    const { container } = render(<StatusPill status="zz_unknown_status" />);
    const el = holder(container, 'Unknown (zz_unknown_status)');
    expect(el).not.toBeNull();
    expect(inkClass(el)).toMatch(MUTED_INK);
  });

  // @spec UI-DS-LABEL-013
  it('ClassificationBadge', () => {
    const { container } = render(<ClassificationBadge classification="zz_unknown_class" />);
    const el = holder(container, 'Unknown (zz_unknown_class)');
    expect(el).not.toBeNull();
    expect(inkClass(el)).toMatch(MUTED_INK);
    expect(inkClass(el)).not.toMatch(STATUS_INK);
  });

  // @spec UI-DS-LABEL-013
  it('SeverityBadge', () => {
    const { container } = render(<SeverityBadge severity="zz_unknown_severity" />);
    const el = holder(container, 'Unknown (zz_unknown_severity)');
    expect(el).not.toBeNull();
    expect(inkClass(el)).toMatch(MUTED_INK);
  });

  // @spec UI-DS-LABEL-013
  it('FlagTag', () => {
    const { container } = render(<FlagTag code="XX-01" name="Test flag" kind="zz_unknown_kind" />);
    const el = holder(container, 'Unknown (zz_unknown_kind)');
    expect(el).not.toBeNull();
    expect(inkClass(el)).toMatch(MUTED_INK);
  });
});

describe('FlagTag reads its kind word through label()', () => {
  // @spec UI-DS-LABEL-012, UI-DS-LABEL-023
  it('shows the FLAG_KIND_LABELS word, and an unknown kind is reported once by label() for FLAG_KIND_LABELS', () => {
    for (const kind of ['critical_failure', 'red_flag']) {
      const { container, unmount } = render(<FlagTag code="XX-02" name="Test flag" kind={kind} />);
      expect(container.textContent).toContain(label(FLAG_KIND_LABELS, kind));
      unmount();
    }
    expect(errorSpy).not.toHaveBeenCalled();
    render(<FlagTag code="XX-03" kind="zz_reported_kind" />);
    render(<FlagTag code="XX-04" kind="zz_reported_kind" />);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0].join(' ')).toMatch(/FLAG_KIND_LABELS/);
    expect(errorSpy.mock.calls[0].join(' ')).toMatch(/zz_reported_kind/);
  });
});
