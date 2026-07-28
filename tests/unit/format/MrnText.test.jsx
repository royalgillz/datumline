// MrnText renders patient identifiers only through formatMrn (UI-DS).
// Test data only: the MRNs here are synthetic.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MrnText } from '@/ui/MrnText.jsx';
import { formatMrn } from '@/ui/format.js';

vi.mock('@/ui/format.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, formatMrn: vi.fn(actual.formatMrn) };
});

afterEach(() => {
  formatMrn.mockClear();
});

describe('MrnText', () => {
  // @spec UI-DS-FMT-023, UI-DS-FMT-019
  it('renders a masked MRN as "MRN ending 1034" through formatMrn', () => {
    const view = { mrnMasked: '•••• 1034' };
    const { container } = render(<MrnText view={view} />);
    expect(container.textContent).toBe('MRN ending 1034');
    expect(formatMrn).toHaveBeenCalledWith(view);
  });

  // @spec UI-DS-FMT-023, UI-DS-FMT-020
  it('renders "MRN hidden" for a fully masked value', () => {
    const { container } = render(<MrnText view={{ mrnMasked: '••••' }} />);
    expect(container.textContent).toBe('MRN hidden');
    expect(formatMrn).toHaveBeenCalled();
  });

  // @spec UI-DS-FMT-023
  it('shows exactly what formatMrn returns and nothing of its own', () => {
    formatMrn.mockImplementationOnce(() => 'FORMATTER OUTPUT');
    const { container } = render(<MrnText view={{ mrn: 'TEST-20481034', mrnMasked: '•••• 1034' }} />);
    expect(container.textContent).toBe('FORMATTER OUTPUT');
    expect(container.textContent).not.toContain('TEST-20481034');
    expect(container.textContent).not.toContain('•');
  });
});
