// Every primitive in src/ui forwards its ref to the DOM element it renders.
// Covers the primitives of area 3: actions, cards, page header and form controls.
import '../helpers/primitives-part1.jsx';
import { createRef } from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Button, IconButton } from '@/ui/Button';
import { Spinner } from '@/ui/Spinner';
import { Skeleton } from '@/ui/Skeleton';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/ui/Card';
import { PageHeader } from '@/ui/PageHeader';
import { Field, Label } from '@/ui/Field';
import { Input } from '@/ui/Input';
import { Textarea } from '@/ui/Textarea';
import { DateTimeInput, DateInput } from '@/ui/DateTimeInput';
import { TimeInput } from '@/ui/TimeInput';
import { Select } from '@/ui/Select';
import { Combobox } from '@/ui/Combobox';
import { RadioGroup, RadioGroupItem, SegmentedControl } from '@/ui/RadioGroup';
import { Checkbox } from '@/ui/Checkbox';
import { Switch } from '@/ui/Switch';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/ui/Tabs';

const OPTIONS = [
  { value: 'haven', label: 'Haven Care' },
  { value: 'test', label: 'Test Program' },
];

const inField = (control) => <Field label="Sample field">{control}</Field>;

// Each case: [name, (ref) => element, check(node)].
const CASES = [
  ['Button', (ref) => <Button ref={ref}>Save</Button>, (n) => expect(n.tagName).toBe('BUTTON')],
  [
    'IconButton',
    (ref) => (
      <IconButton ref={ref} aria-label="Close">
        <svg aria-hidden="true" />
      </IconButton>
    ),
    (n) => expect(n.tagName).toBe('BUTTON'),
  ],
  ['Spinner', (ref) => <Spinner ref={ref} />, (n) => expect(n).toBeInstanceOf(Element)],
  ['Skeleton', (ref) => <Skeleton ref={ref} />, (n) => expect(n).toBeInstanceOf(HTMLElement)],
  ['Card', (ref) => <Card ref={ref}>Body</Card>, (n) => expect(n.tagName).toBe('SECTION')],
  [
    'CardHeader',
    (ref) => <CardHeader ref={ref}>Head</CardHeader>,
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  ['CardTitle', (ref) => <CardTitle ref={ref}>Title</CardTitle>, (n) => expect(n.tagName).toBe('H2')],
  [
    'CardDescription',
    (ref) => <CardDescription ref={ref}>Text</CardDescription>,
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'CardContent',
    (ref) => <CardContent ref={ref}>Text</CardContent>,
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'CardFooter',
    (ref) => <CardFooter ref={ref}>Text</CardFooter>,
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'PageHeader',
    (ref) => <PageHeader ref={ref} title="My Work" />,
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'Label',
    (ref) => (
      <Label ref={ref} htmlFor="sample">
        Sample
      </Label>
    ),
    (n) => expect(n.tagName).toBe('LABEL'),
  ],
  ['Input', (ref) => inField(<Input ref={ref} />), (n) => expect(n.tagName).toBe('INPUT')],
  ['Textarea', (ref) => inField(<Textarea ref={ref} />), (n) => expect(n.tagName).toBe('TEXTAREA')],
  [
    'DateTimeInput',
    (ref) => inField(<DateTimeInput ref={ref} timeZone="America/New_York" />),
    (n) => {
      expect(n.tagName).toBe('INPUT');
      expect(n.getAttribute('type')).toBe('datetime-local');
    },
  ],
  [
    'DateInput',
    (ref) => inField(<DateInput ref={ref} timeZone="America/New_York" />),
    (n) => {
      expect(n.tagName).toBe('INPUT');
      expect(n.getAttribute('type')).toBe('date');
    },
  ],
  // Sub-slice 9 adds TimeInput (UI-DS-FORM-049, UI-DS-PRIM-003).
  ['TimeInput', (ref) => inField(<TimeInput ref={ref} timeZone="America/New_York" />), (n) => expect(n).toHaveAttribute('type', 'time')],
  [
    'Select',
    (ref) => inField(<Select ref={ref} options={OPTIONS} placeholder="Choose a program" />),
    (n) => {
      expect(n.tagName).toBe('BUTTON');
      expect(n).toHaveAttribute('role', 'combobox');
    },
  ],
  [
    'Combobox',
    (ref) => inField(<Combobox ref={ref} options={OPTIONS} placeholder="Choose a program" />),
    (n) => expect(n.tagName).toBe('BUTTON'),
  ],
  [
    'RadioGroup',
    (ref) => (
      <RadioGroup ref={ref} label="Rating">
        <RadioGroupItem value="yes" label="Yes" />
      </RadioGroup>
    ),
    (n) => expect(n).toHaveAttribute('role', 'radiogroup'),
  ],
  [
    'RadioGroupItem',
    (ref) => (
      <RadioGroup label="Rating">
        <RadioGroupItem ref={ref} value="yes" label="Yes" />
      </RadioGroup>
    ),
    (n) => expect(n).toHaveAttribute('role', 'radio'),
  ],
  [
    'SegmentedControl',
    (ref) => <SegmentedControl ref={ref} label="View" options={OPTIONS} defaultValue="haven" />,
    (n) => expect(n).toHaveAttribute('role', 'radiogroup'),
  ],
  [
    'Checkbox',
    (ref) => inField(<Checkbox ref={ref} />),
    (n) => expect(n).toHaveAttribute('role', 'checkbox'),
  ],
  ['Switch', (ref) => inField(<Switch ref={ref} />), (n) => expect(n).toHaveAttribute('role', 'switch')],
  [
    'Tabs',
    (ref) => (
      <Tabs ref={ref} defaultValue="a">
        <TabsList aria-label="Sections">
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
      </Tabs>
    ),
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'TabsList',
    (ref) => (
      <Tabs defaultValue="a">
        <TabsList ref={ref} aria-label="Sections">
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
      </Tabs>
    ),
    (n) => expect(n).toHaveAttribute('role', 'tablist'),
  ],
  [
    'TabsTrigger',
    (ref) => (
      <Tabs defaultValue="a">
        <TabsList aria-label="Sections">
          <TabsTrigger ref={ref} value="a">
            A
          </TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
      </Tabs>
    ),
    (n) => expect(n).toHaveAttribute('role', 'tab'),
  ],
  [
    'TabsContent',
    (ref) => (
      <Tabs defaultValue="a">
        <TabsList aria-label="Sections">
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
        <TabsContent ref={ref} value="a">
          Panel A
        </TabsContent>
      </Tabs>
    ),
    (n) => expect(n).toHaveAttribute('role', 'tabpanel'),
  ],
];

describe('primitives forward refs', () => {
  // @spec UI-DS-PRIM-003
  it.each(CASES)('%s forwards its ref to the rendered DOM element', (_name, build, check) => {
    const ref = createRef();
    render(build(ref));
    expect(ref.current).not.toBeNull();
    expect(ref.current).toBeInstanceOf(Element);
    expect(ref.current.isConnected).toBe(true);
    check(ref.current);
  });

  // @spec UI-DS-PRIM-003
  it('supports callback refs as well as ref objects', () => {
    let node = null;
    render(
      <Button
        ref={(el) => {
          node = el;
        }}
      >
        Save
      </Button>,
    );
    expect(node).toBeInstanceOf(HTMLButtonElement);
  });
});
