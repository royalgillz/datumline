// Textarea: character counter near the server limit, refusal past the limit,
// minimum-length hint counted on trimmed text, Enter inserts a new line,
// Ctrl+Enter is left to the owning form. Auto-grow (3 to 8 lines) needs real
// layout and is checked in tests/e2e/form-controls.spec.js.
//
// Contract assumed by these tests:
//   <Textarea maxLength={4000} minLength={10} ... /> inside a Field.
//   The minimum length is enforced through the element's validity
//   (setCustomValidity), counted on trimmed text, not through the native
//   minlength attribute, which counts untrimmed text.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Textarea } from '@/ui/Textarea';

function renderTextarea(props = {}, label = 'Coaching notes') {
  return render(
    <Field label={label}>
      <Textarea {...props} />
    </Field>,
  );
}

describe('Textarea', () => {
  // @spec UI-DS-FORM-009
  it('shows no character counter below 3,600 of 4,000 characters', () => {
    renderTextarea({ maxLength: 4000, defaultValue: 'a'.repeat(3599) });
    expect(screen.getByLabelText('Coaching notes')).toBeInstanceOf(HTMLTextAreaElement);
    expect(screen.queryByText(/of 4,000/)).toBeNull();
  });

  // @spec UI-DS-FORM-009
  it('shows the counter "3,812 of 4,000" at 3,812 characters', () => {
    renderTextarea({ maxLength: 4000, defaultValue: 'a'.repeat(3812) });
    expect(screen.getByText('3,812 of 4,000')).toBeVisible();
  });

  // @spec UI-DS-FORM-009
  it('shows the counter from exactly 3,600 characters and updates it as the text changes', () => {
    renderTextarea({ maxLength: 4000, defaultValue: 'a'.repeat(3500) });
    const textarea = screen.getByLabelText('Coaching notes');
    expect(screen.queryByText(/of 4,000/)).toBeNull();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(3600) } });
    expect(screen.getByText('3,600 of 4,000')).toBeVisible();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(3999) } });
    expect(screen.getByText('3,999 of 4,000')).toBeVisible();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(10) } });
    expect(screen.queryByText(/of 4,000/)).toBeNull();
  });

  // @spec UI-DS-FORM-009
  it('updates the counter in a controlled textarea', () => {
    function Controlled() {
      return <Textarea maxLength={4000} value={'b'.repeat(3700)} onChange={() => {}} />;
    }
    render(
      <Field label="Breach explanation">
        <Controlled />
      </Field>,
    );
    expect(screen.getByText('3,700 of 4,000')).toBeVisible();
  });

  // @spec UI-DS-FORM-010
  it('refuses typed input beyond the server length limit', async () => {
    const user = userEvent.setup();
    renderTextarea({ maxLength: 4000, defaultValue: 'a'.repeat(3998) });
    const textarea = screen.getByLabelText('Coaching notes');
    expect(textarea).toHaveAttribute('maxlength', '4000');
    await user.click(textarea);
    await user.keyboard('{End}xyz');
    expect(textarea.value).toHaveLength(4000);
    expect(textarea.value.endsWith('xy')).toBe(true);
    expect(screen.getByText('4,000 of 4,000')).toBeVisible();
  });

  // @spec UI-DS-FORM-010
  it('refuses pasted input beyond the server length limit', async () => {
    const user = userEvent.setup();
    renderTextarea({ maxLength: 20 }, 'Short reason');
    const textarea = screen.getByLabelText('Short reason');
    await user.click(textarea);
    await user.paste('0123456789012345678901234567890');
    expect(textarea.value.length).toBeLessThanOrEqual(20);
  });

  // @spec UI-DS-FORM-011
  it('shows a minimum-length hint such as "At least 10 characters" and describes the textarea with it', () => {
    renderTextarea({ minLength: 10 }, 'Return reason');
    const textarea = screen.getByLabelText('Return reason');
    expect(screen.getByText('At least 10 characters')).toBeVisible();
    expect(textarea).toHaveAccessibleDescription(/At least 10 characters/);
  });

  // @spec UI-DS-FORM-011
  it('counts trimmed text against the minimum length, as the server does', async () => {
    const user = userEvent.setup();
    renderTextarea({ minLength: 10 }, 'Return reason');
    const textarea = screen.getByLabelText('Return reason');
    // 13 characters typed, 3 after trimming: too short.
    await user.type(textarea, '     abc     ');
    expect(textarea.value).toBe('     abc     ');
    expect(textarea.checkValidity()).toBe(false);
    await user.clear(textarea);
    // Exactly 10 characters after trimming: long enough.
    await user.type(textarea, '  0123456789  ');
    expect(textarea.checkValidity()).toBe(true);
  });

  // @spec UI-DS-FORM-012
  it('inserts a new line when the user presses Enter', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Field label="Comment">
          <Textarea />
        </Field>
      </form>,
    );
    const textarea = screen.getByLabelText('Comment');
    await user.type(textarea, 'line one{Enter}line two');
    expect(textarea).toHaveValue('line one\nline two');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-013
  it('leaves Ctrl+Enter to the owning form: no new line, and the key event reaches the form', async () => {
    const user = userEvent.setup();
    const formKeys = [];
    function onFormKeyDown(event) {
      if (event.key === 'Enter' && event.ctrlKey) formKeys.push({ prevented: event.defaultPrevented });
    }
    render(
      <form onKeyDown={onFormKeyDown}>
        <Field label="Comment">
          <Textarea />
        </Field>
      </form>,
    );
    const textarea = screen.getByLabelText('Comment');
    await user.type(textarea, 'ready');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(textarea).toHaveValue('ready');
    expect(formKeys).toHaveLength(1);
  });
});
