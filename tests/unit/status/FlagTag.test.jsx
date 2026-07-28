// FlagTag: outline tag holding the flag code and name, severity stated as text.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { FlagTag } from '@/ui/FlagTag.jsx';
import { tokenText } from '../helpers/primitives-part2.jsx';

function text(el) {
  return el.textContent.replace(/\s+/g, ' ').trim();
}

describe('FlagTag', () => {
  // @spec UI-DS-STATUS-010
  it('renders a Red Flag as an outline tag holding "RF-04 Rude tone"', () => {
    const { container } = render(<FlagTag code="RF-04" name="Rude tone" kind="red_flag" />);
    const tag = container.firstElementChild;
    expect(text(tag)).toMatch(/RF-04 Rude tone/);
    expect(tokenText(tag)).toMatch(/border/);
  });

  // @spec UI-DS-STATUS-010
  it('renders a Critical Failure as an outline tag holding "CF-03 HIPAA breach"', () => {
    const { container } = render(<FlagTag code="CF-03" name="HIPAA breach" kind="critical_failure" />);
    const tag = container.firstElementChild;
    expect(text(tag)).toMatch(/CF-03 HIPAA breach/);
    expect(tokenText(tag)).toMatch(/border/);
  });

  // @spec UI-DS-STATUS-011
  it('uses the --status-danger-fg outline for a Critical Failure flag', () => {
    const { container } = render(<FlagTag code="CF-03" name="HIPAA breach" kind="critical_failure" />);
    const tokens = tokenText(container.firstElementChild);
    expect(tokens).toMatch(/status-danger-fg/);
    expect(tokens).not.toMatch(/status-high-fg/);
  });

  // @spec UI-DS-STATUS-012
  it('uses the --status-high-fg outline for a Red Flag', () => {
    const { container } = render(<FlagTag code="RF-04" name="Rude tone" kind="red_flag" />);
    const tokens = tokenText(container.firstElementChild);
    expect(tokens).toMatch(/status-high-fg/);
    expect(tokens).not.toMatch(/status-danger-fg/);
  });

  // @spec UI-DS-STATUS-013
  it('states the severity of each kind as text, not by hue alone', () => {
    const rf = render(<FlagTag code="RF-04" name="Rude tone" kind="red_flag" />);
    expect(text(rf.container.firstElementChild)).toMatch(/Red Flag/);
    expect(text(rf.container.firstElementChild)).not.toMatch(/Critical Failure/);
    rf.unmount();

    const cf = render(<FlagTag code="CF-03" name="HIPAA breach" kind="critical_failure" />);
    expect(text(cf.container.firstElementChild)).toMatch(/Critical Failure/);
    expect(text(cf.container.firstElementChild)).not.toMatch(/Red Flag/);
  });
});
