// Placeholder-like text (UI-DS, Tokens): input and textarea placeholders, the
// Select placeholder, and the Combobox trigger placeholder, empty-list text
// and search-field placeholder all use the one token --text-muted, which
// passes 4.5:1 on the control fill. --text-disabled is for disabled controls.
//
// jsdom applies no stylesheet, so these tests read the token utility each
// element carries for the placeholder state; the browser check of the painted
// colour is in tests/e2e/form-controls.spec.js.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Input } from '@/ui/Input';
import { Textarea } from '@/ui/Textarea';
import { Select } from '@/ui/Select';
import { Combobox } from '@/ui/Combobox';

const OPTIONS = [
  { value: 'cn-01', label: 'Test Navigator One' },
  { value: 'cn-02', label: 'Test Navigator Two' },
];

const classesOf = (el) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
// Every text-colour utility an element applies in a given state prefix.
const textColours = (el, prefix) =>
  classesOf(el)
    .filter((c) => c.startsWith(`${prefix}text-`))
    .map((c) => c.slice(prefix.length))
    .filter((c) => !/^text-(xs|sm|base|lg|xl|\d|left|right|center|body|small|caption|h\d|display|overline|nav-label)/.test(c));

describe('placeholder-like text uses --text-muted', () => {
  // @spec UI-DS-TOKEN-051, UI-DS-TOKEN-010
  it('styles the Input and Textarea placeholders with text-muted, never text-disabled', () => {
    render(
      <>
        <Field label="Program code">
          <Input placeholder="For example TEST-01" />
        </Field>
        <Field label="Coaching note">
          <Textarea placeholder="What was discussed" />
        </Field>
      </>,
    );
    for (const name of ['Program code', 'Coaching note']) {
      const control = screen.getByRole('textbox', { name });
      expect(textColours(control, 'placeholder:'), name).toEqual(['text-muted']);
    }
  });

  // @spec UI-DS-TOKEN-051
  it('styles the empty Select trigger, which shows its placeholder, with text-muted', () => {
    render(
      <Field label="Encounter type">
        <Select placeholder="Choose an encounter type" options={OPTIONS} />
      </Field>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Encounter type' });
    expect(trigger).toHaveTextContent('Choose an encounter type');
    expect(trigger).toHaveAttribute('data-placeholder');
    expect(textColours(trigger, 'data-placeholder:')).toEqual(['text-muted']);
  });

  // @spec UI-DS-TOKEN-051
  it('styles the Combobox trigger placeholder, search-field placeholder and empty-list text with text-muted', async () => {
    const user = userEvent.setup();
    render(
      <Field label="Care Navigator">
        <Combobox placeholder="Choose a Care Navigator" searchPlaceholder="Search Care Navigators" emptyText="No matches" options={OPTIONS} />
      </Field>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Care Navigator' });
    expect(trigger).toHaveTextContent('Choose a Care Navigator');
    expect(trigger).toHaveAttribute('data-placeholder');
    expect(textColours(trigger, 'data-placeholder:')).toEqual(['text-muted']);

    await user.click(trigger);
    const search = await waitFor(() => {
      const input = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
      expect(input).toBeTruthy();
      return input;
    });
    expect(search).toHaveAttribute('placeholder', 'Search Care Navigators');
    expect(textColours(search, 'placeholder:')).toEqual(['text-muted']);

    await user.type(search, 'zzzz');
    const empty = await screen.findByText('No matches');
    expect(textColours(empty, '')).toEqual(['text-muted']);
  });
});
