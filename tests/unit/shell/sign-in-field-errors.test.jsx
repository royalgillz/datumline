// Sign-in field errors (shell-and-navigation design, Sign-in Screen: "A submit
// with an empty field sends nothing"; Decisions row "Empty sign-in fields";
// showcase WCAG review A4, SC 3.3.1 and 3.3.3) and the sidebar column's
// landmark (Decisions row "Sidebar landmark"; review A16), rendered through
// the real App with the scripted fetch double of boot-fake-api.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name, email and
// password is fictional.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { getSidebarNav, getSidebarRegion, renderShell, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply } from '../../helpers/server/boot-fake-api.js';
import { brandingBody, renderApp, resetAppGlobals, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const emailInput = () => screen.getByLabelText('Work email', { selector: 'input' });
const passwordInput = () => screen.getByLabelText('Password', { selector: 'input' });
const signInButton = () => screen.getByRole('button', { name: 'Sign in' });
const describedText = (input) =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

async function openSignIn(options = {}) {
  const fake = scriptSignInFlow(createFakeApi(), { branding: reply(200, brandingBody({ organizationName: 'Test Health Partners' })), ...options });
  await renderApp({ fake });
  await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
  return { fake, user: userEvent.setup() };
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  resetAppGlobals();
});

describe('sign-in screen: empty fields', () => {
  // @spec UI-NAV-SIGNIN-024
  it('sends nothing for an empty submit and names each empty field beside it, focusing the first', async () => {
    const { user, fake } = await openSignIn();
    await user.click(signInButton());

    await waitFor(() => expect(emailInput()).toHaveAttribute('aria-invalid', 'true'), FIND);
    expect(passwordInput()).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(emailInput())).toContain('Enter your work email.');
    expect(describedText(passwordInput())).toContain('Enter your password.');
    expect(document.activeElement).toBe(emailInput());
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
  });

  // @spec UI-NAV-SIGNIN-024
  it('names only the empty field when the other one is filled, and focuses it', async () => {
    const { user, fake } = await openSignIn();
    await user.type(emailInput(), 'qas@test.local');
    await user.click(signInButton());

    await waitFor(() => expect(passwordInput()).toHaveAttribute('aria-invalid', 'true'), FIND);
    expect(emailInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(describedText(passwordInput())).toContain('Enter your password.');
    expect(document.activeElement).toBe(passwordInput());
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
  });

  // @spec UI-NAV-SIGNIN-025
  it('shows a server field error beside the field it names', async () => {
    const invalid = reply(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Some values need attention.', fields: { email: 'Use a work email address.' }, details: { requestId: 'req-validation-failed' } },
    });
    const { user, fake } = await openSignIn({ login: invalid });
    await user.type(emailInput(), 'not-an-address');
    await user.type(passwordInput(), 'QasTest2026!');
    await user.click(signInButton());

    await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(1), FIND);
    await waitFor(() => expect(emailInput()).toHaveAttribute('aria-invalid', 'true'), FIND);
    expect(describedText(emailInput())).toContain('Use a work email address.');
    expect(passwordInput()).not.toHaveAttribute('aria-invalid', 'true');
  });
});

describe('sidebar column landmark', () => {
  // @spec UI-NAV-SHELL-045
  it('exposes no complementary landmark around the Primary navigation', async () => {
    await renderShell({ role: 'qa_lead', width: 1280 });
    const nav = getSidebarNav();
    expect(nav).toHaveAccessibleName('Primary');
    expect(getSidebarRegion()).toHaveAttribute('role', 'none');
    expect(screen.queryByRole('complementary')).toBeNull();
  });
});
