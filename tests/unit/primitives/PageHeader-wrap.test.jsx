// The page header wrap (sub-slice 11b, area B8; design-system design, Page
// patterns: "Page header behaviour" and the Decisions row "Page header wrap";
// slice-9 C20, slice-10 C17): the description wraps to as many lines as it
// needs, and when the page actions do not fit beside the title they move as
// one group onto a line under the title.
//
// jsdom lays nothing out, so the layout is read from the classes: the
// description carries no truncation or nowrap; the actions sit in one
// container that does not shrink beside the title, is capped at the header's
// width (so it wraps inside itself only on a 320 px screen, WCAG 2.2 SC
// 1.4.10) and holds no auto margin that would push a wrapped group to the
// right; the header wraps its two blocks.
//
// Spec citation: UI-DS-PAGE-017. The painted result at 1024 and 390 px is in
// the 11b after screenshots.
//
// Vitest project 'ui' (jsdom). Test data only.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Button } from '@/ui/Button.jsx';
import { PageHeader } from '@/ui/PageHeader.jsx';

const classesOf = (el) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('page header wrap', () => {
  // @spec UI-DS-PAGE-017
  it('lets a long description wrap, never cutting it to one line', () => {
    const long = 'Every evaluation you can read, newest first, with its stage, owner, due time and classification. '.repeat(3).trim();
    render(<PageHeader title="Evaluations" description={long} />);
    const description = screen.getByText(long);
    for (const cut of ['truncate', 'whitespace-nowrap', 'line-clamp-1', 'overflow-hidden']) expect(classesOf(description)).not.toContain(cut);
  });

  // @spec UI-DS-PAGE-017
  it('keeps the actions as one group that moves under the title as a whole, wrapping inside only when wider than the header', () => {
    const { container } = render(
      <PageHeader title="Users" description="Accounts for this workspace." actions={<><Button>Import users</Button><Button>New user</Button></>} />,
    );
    const group = screen.getByRole('button', { name: 'New user' }).parentElement;
    expect(group).toBe(screen.getByRole('button', { name: 'Import users' }).parentElement);
    // One group that never shrinks beside the title, capped at the header's width: it wraps inside only at 320 px.
    expect(classesOf(group)).toContain('shrink-0');
    expect(classesOf(group)).toContain('max-w-full');
    expect(classesOf(group)).toContain('flex-wrap');
    expect(classesOf(group)).not.toContain('flex-nowrap');
    expect(classesOf(group)).not.toContain('ml-auto');
    const header = container.querySelector('[data-slot="page-header"]');
    expect(classesOf(header)).toContain('flex-wrap');
    expect(classesOf(header)).toContain('justify-between');
  });
});
