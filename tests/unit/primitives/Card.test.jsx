// Card: a section element with header, title, description, content and footer
// parts. Padding and divider values are measured in the browser
// (tests/e2e/form-controls.spec.js); here the structure and semantics.
//
// Contract assumed by these tests: each part carries a data-slot attribute
// (card, card-header, card-title, card-description, card-content,
// card-footer), which the browser test uses to measure the parts.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/ui/Card';

function SampleCard(props) {
  return (
    <Card data-testid="card" {...props}>
      <CardHeader data-testid="header">
        <CardTitle>QA Lead decision</CardTitle>
        <CardDescription>Choose how this evaluation proceeds.</CardDescription>
      </CardHeader>
      <CardContent data-testid="content">Decision options</CardContent>
      <CardFooter data-testid="footer">Footer actions</CardFooter>
    </Card>
  );
}

function classTokens(el) {
  return el.className.split(/\s+/).filter(Boolean);
}

describe('Card', () => {
  // @spec UI-DS-PRIM-010
  it('renders a section element containing its header, title, description, content and footer parts', () => {
    render(<SampleCard />);
    const card = screen.getByTestId('card');
    expect(card.tagName).toBe('SECTION');
    const header = screen.getByTestId('header');
    const content = screen.getByTestId('content');
    const footer = screen.getByTestId('footer');
    expect(card).toContainElement(header);
    expect(card).toContainElement(content);
    expect(card).toContainElement(footer);
    expect(header).toContainElement(screen.getByRole('heading', { name: 'QA Lead decision' }));
    expect(header).toContainElement(screen.getByText('Choose how this evaluation proceeds.'));
    expect(content).toHaveTextContent('Decision options');
    expect(footer).toHaveTextContent('Footer actions');
    // Header, content, footer in reading order.
    expect(header.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(content.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-DS-PRIM-010
  it('marks each part with its data-slot so the parts can be measured', () => {
    render(<SampleCard />);
    expect(screen.getByTestId('card')).toHaveAttribute('data-slot', 'card');
    expect(screen.getByTestId('header')).toHaveAttribute('data-slot', 'card-header');
    expect(screen.getByRole('heading', { name: 'QA Lead decision' })).toHaveAttribute(
      'data-slot',
      'card-title',
    );
    expect(screen.getByText('Choose how this evaluation proceeds.')).toHaveAttribute(
      'data-slot',
      'card-description',
    );
    expect(screen.getByTestId('content')).toHaveAttribute('data-slot', 'card-content');
    expect(screen.getByTestId('footer')).toHaveAttribute('data-slot', 'card-footer');
  });

  // @spec UI-DS-PRIM-012
  it('renders CardTitle as an h2 by default', () => {
    render(<SampleCard />);
    const title = screen.getByRole('heading', { name: 'QA Lead decision' });
    expect(title.tagName).toBe('H2');
    expect(screen.getByRole('heading', { level: 2, name: 'QA Lead decision' })).toBe(title);
  });

  // @spec UI-DS-PRIM-012
  it('renders CardTitle as an h3 when as="h3", keeping the same size and weight classes', () => {
    render(
      <div>
        <CardTitle>Default title</CardTitle>
        <CardTitle as="h3">Nested title</CardTitle>
      </div>,
    );
    const h2 = screen.getByRole('heading', { level: 2, name: 'Default title' });
    const h3 = screen.getByRole('heading', { level: 3, name: 'Nested title' });
    expect(h3.tagName).toBe('H3');
    expect(h3.className).toBe(h2.className);
  });

  // @spec UI-DS-PRIM-002
  it('lets a caller padding class replace the default padding of CardContent', () => {
    render(
      <Card>
        <CardContent className="p-0" data-testid="flush">
          Flush table
        </CardContent>
      </Card>,
    );
    const tokens = classTokens(screen.getByTestId('flush'));
    expect(tokens).toContain('p-0');
    expect(tokens.filter((t) => /^p[xytrbl]?-/.test(t))).toEqual(['p-0']);
  });
});
