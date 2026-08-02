// The sign-in screen's brand block and its fields (UI-DS Brand and
// Accessibility Foundations): once GET /api/public/branding has succeeded,
// the Groundline mark at 48 px, "Groundline" at display size and the
// endorsement line beneath it; the Work email and Password fields accept
// paste and password managers.
//
// Rendered through the real App (src/app/App.jsx) with the scripted fetch
// double of boot-fake-api.js, as tests/unit/shell/SignInScreen.test.jsx
// does. DOM contract: the Groundline mark is the UI-DS BrandMark
// (data-brand-tone; the colour tone draws its images at the requested size),
// the display size is the type-scale class text-display.
//
// Final location: tests/unit/brand/sign-in-brand.test.jsx (Vitest project
// "ui"; imports below are relative to that location).
// Test data only: every name, email and password is fictional.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply } from '../../helpers/server/boot-fake-api.js';
import { brandingBody, renderApp, resetAppGlobals, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const BRANDING = Object.freeze({
  organizationName: 'Test Health Partners',
  endorsementLine: 'TEST HEALTH · CALL QUALITY',
  supportContact: 'help@example.test',
});

async function openSignIn() {
  const fake = scriptSignInFlow(createFakeApi(), { branding: reply(200, brandingBody(BRANDING)) });
  const view = await renderApp({ fake });
  await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
  await screen.findByText(BRANDING.endorsementLine, { exact: true }, FIND);
  return { ...view, fake, user: userEvent.setup() };
}

function emailInput() {
  return screen.getByLabelText('Work email', { selector: 'input' });
}

function passwordInput() {
  return screen.getByLabelText('Password', { selector: 'input' });
}

/** The rendered pixel size of a BrandMark element. */
function markSize(mark) {
  const drawn = mark.matches('img, svg') ? mark : mark.querySelector('img, svg');
  expect(drawn, 'the mark draws an image').not.toBeNull();
  return Number(drawn.getAttribute('width') ?? Number.parseFloat(drawn.style.width));
}

function classes(el) {
  return (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
}

/** Dispatch a paste event carrying `text` and report whether a handler cancelled it. */
function pasteInto(input, text) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text, types: ['text/plain'] } });
  input.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  resetAppGlobals();
});

describe('sign-in brand block', () => {
  // @spec UI-DS-BRAND-017
  it('shows the Groundline mark at 48 px once GET /api/public/branding has succeeded', async () => {
    const { container, fake } = await openSignIn();
    expect(fake.requestsTo('GET', '/api/public/branding').length).toBeGreaterThanOrEqual(1);
    const marks = [...container.querySelectorAll('[data-brand-tone]')];
    expect(marks, 'one Groundline mark on the sign-in screen').toHaveLength(1);
    expect(markSize(marks[0])).toBe(48);
    // The colour mark: the full mark at 48 px, never the small favicon geometry.
    expect(marks[0].getAttribute('data-brand-tone')).toBe('color');
    for (const img of marks[0].querySelectorAll('img')) {
      expect(img.getAttribute('width')).toBe('48');
      expect(img.getAttribute('height')).toBe('48');
      expect(img.getAttribute('src') ?? '').not.toMatch(/favicon/);
    }
  });

  // @spec UI-DS-BRAND-017
  it('shows "Groundline" at display size with the endorsement line beneath it', async () => {
    const { container } = await openSignIn();
    const names = screen.getAllByText('Groundline', { exact: true });
    expect(names, 'one product name on the sign-in screen').toHaveLength(1);
    const name = names[0];
    expect(classes(name)).toContain('text-display');
    for (const other of ['text-h1', 'text-h2', 'text-h3', 'text-body', 'text-small', 'text-caption']) {
      expect(classes(name), `the product name is not ${other}`).not.toContain(other);
    }

    const endorsement = screen.getByText(BRANDING.endorsementLine, { exact: true });
    expect(name.compareDocumentPosition(endorsement) & Node.DOCUMENT_POSITION_FOLLOWING, 'endorsement after the name').toBeTruthy();
    // Beneath the name in the same brand block as the mark, before the form.
    const mark = container.querySelector('[data-brand-tone]');
    const block = name.parentElement;
    expect(block.contains(endorsement), 'name and endorsement share a block').toBe(true);
    expect(mark.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING, 'the mark comes first').toBeTruthy();
    expect(
      endorsement.compareDocumentPosition(screen.getByRole('heading', { name: 'Sign in' })) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the brand block precedes the form',
    ).toBeTruthy();
  });
});

describe('sign-in fields and password managers', () => {
  // @spec UI-DS-A11Y-020
  it('marks the fields autocomplete="username" and autocomplete="current-password" inside one form', async () => {
    await openSignIn();
    const email = emailInput();
    const password = passwordInput();
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(email).toHaveAttribute('type', 'email');
    expect(password).toHaveAttribute('type', 'password');
    // A password manager fills a username and password pair of one form.
    const form = email.closest('form');
    expect(form, 'the fields sit in a form').not.toBeNull();
    expect(password.closest('form')).toBe(form);
    expect(form.getAttribute('autocomplete') ?? 'on').not.toBe('off');
    for (const input of [email, password]) {
      expect(input.hasAttribute('readonly')).toBe(false);
      expect(input.hasAttribute('data-lpignore')).toBe(false);
      expect(input.hasAttribute('data-1p-ignore')).toBe(false);
      expect(input.hasAttribute('data-bwignore')).toBe(false);
    }
  });

  // @spec UI-DS-A11Y-020
  it('keeps autocomplete="current-password" while the password is shown', async () => {
    const { user } = await openSignIn();
    await user.click(screen.getByRole('button', { name: /show/i }));
    expect(passwordInput()).toHaveAttribute('type', 'text');
    expect(passwordInput()).toHaveAttribute('autocomplete', 'current-password');
  });

  // @spec UI-DS-A11Y-020
  it('lets a paste through in both fields: no handler cancels it and the pasted text lands', async () => {
    const { user } = await openSignIn();
    expect(pasteInto(emailInput(), 'qas@test.local'), 'email paste cancelled').toBe(false);
    expect(pasteInto(passwordInput(), 'QasTest2026!'), 'password paste cancelled').toBe(false);

    await user.click(emailInput());
    await user.paste('qas@test.local');
    await user.click(passwordInput());
    await user.paste('QasTest2026!');
    expect(emailInput()).toHaveValue('qas@test.local');
    expect(passwordInput()).toHaveValue('QasTest2026!');
  });

  // @spec UI-DS-A11Y-020
  it('accepts a value filled in by a password manager (an input event with no keystrokes)', async () => {
    await openSignIn();
    fireEvent.input(emailInput(), { target: { value: 'qa.lead@test.local' } });
    fireEvent.input(passwordInput(), { target: { value: 'QaLeadTest2026!' } });
    expect(emailInput()).toHaveValue('qa.lead@test.local');
    expect(passwordInput()).toHaveValue('QaLeadTest2026!');
  });
});
