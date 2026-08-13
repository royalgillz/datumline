// The slice-2 sign-in screen (shell-and-navigation design, Sign-in Screen;
// identity-access design, Sign-in screen behavior; design-system Brand),
// rendered through the real App (src/app/App.jsx, fed by the client data
// layer's boot, forLater F3) with the scripted fetch double of
// boot-fake-api.js standing in for the server.
//
// DOM contract these tests rely on (accessible names, roles and the UI-DS
// primitives' data-slot markers only):
// - the fields are inputs labelled "Work email" and "Password";
// - the Show control is a button whose name contains "Show" (or "Hide" once
//   the password is shown);
// - the submit control is the button named "Sign in", built on the UI-DS
//   Button, whose loading state sets aria-busy="true" and renders the UI-DS
//   Spinner (data-slot="spinner");
// - a sign-in failure is announced in a polite live region (aria-live="polite"
//   or role="status") placed after the Sign in button in document order;
// - each demo role chip is a button; the only other buttons on the screen are
//   Sign in and the Show control;
// - the Groundline mark is the UI-DS BrandMark (data-brand-tone).
//
// The captured `next` route is '#/sla/settings' (route 'sla.settings',
// capability governance.read): the QA Lead holds it and the QAS does not.
// The route table has no '#/settings' route.
//
// Final location: tests/unit/shell/SignInScreen.test.jsx (Vitest project "ui").
// Test data only: every name, email, password and ID is fictional.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QAS,
  AUTH_ME_QA_LEAD,
  createFakeApi,
  deferred,
  replyError,
  reply,
} from '../../helpers/server/boot-fake-api.js';
import {
  ENVIRONMENT_NAME,
  INVALID_CREDENTIALS_MESSAGE,
  authConfigBody,
  bodyText,
  brandingBody,
  enabledButtons,
  invalidCredentials,
  renderApp,
  resetAppGlobals,
  scriptSignInFlow,
} from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const BRANDING = Object.freeze({
  organizationName: 'Test Health Partners',
  endorsementLine: 'TEST HEALTH · CALL QUALITY',
  supportContact: 'help@example.test',
});

const DEMO_USERS = Object.freeze([
  { email: 'qas@test.local', role: 'qas', name: 'Test QAS' },
  { email: 'qa.lead@test.local', role: 'qa_lead', name: 'Test QA Lead' },
  { email: 'admin@test.local', role: 'administrator', name: 'Test Administrator' },
]);

function emailInput() {
  return screen.getByLabelText('Work email', { selector: 'input' });
}

function passwordInput() {
  return screen.getByLabelText('Password', { selector: 'input' });
}

function signInButton() {
  return screen.getByRole('button', { name: 'Sign in' });
}

/** Render the App signed out and wait for the sign-in form. */
async function openSignIn(options = {}, { hash = '' } = {}) {
  const fake = scriptSignInFlow(createFakeApi(), {
    branding: reply(200, brandingBody(BRANDING)),
    ...options,
  });
  const view = await renderApp({ fake, hash });
  await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
  return { ...view, fake, user: userEvent.setup() };
}

/** The demo role chips: every operable button other than Sign in and the Show control. */
function demoChips() {
  return enabledButtons().filter((b) => {
    const name = (b.getAttribute('aria-label') ?? b.textContent ?? '').trim();
    return !/^sign in$/i.test(name) && !/\b(show|hide)\b/i.test(name);
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  resetAppGlobals();
});

describe('sign-in screen: the form', () => {
  // @spec UI-NAV-SIGNIN-005, UI-NAV-SIGNIN-006, UI-NAV-SIGNIN-008, IAM-SCREEN-001, IAM-SCREEN-003
  it('labels the fields "Work email" and "Password" with autocomplete username and current-password, both empty on open', async () => {
    await openSignIn();
    const email = emailInput();
    const password = passwordInput();
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAttribute('type', 'password');
    expect(email).toHaveValue('');
    expect(password).toHaveValue('');
  });

  // @spec UI-NAV-SIGNIN-007
  it('accepts pasted text in both fields', async () => {
    const { user } = await openSignIn();
    await user.click(emailInput());
    await user.paste('qas@test.local');
    await user.click(passwordInput());
    await user.paste('QasTest2026!');
    expect(emailInput()).toHaveValue('qas@test.local');
    expect(passwordInput()).toHaveValue('QasTest2026!');
  });

  // @spec UI-NAV-SIGNIN-009
  it('offers a Show control on the Password field that reveals the typed password', async () => {
    const { user } = await openSignIn();
    await user.type(passwordInput(), 'QasTest2026!');
    const show = screen.getByRole('button', { name: /show/i });
    expect(passwordInput()).toHaveAttribute('type', 'password');
    await user.click(show);
    expect(passwordInput()).toHaveAttribute('type', 'text');
    expect(passwordInput()).toHaveValue('QasTest2026!');
  });

  // @spec IAM-SCREEN-002, IAM-SCREEN-017
  it('has no copy about a pre-filled account and no forgot-password action', async () => {
    await openSignIn();
    const text = bodyText();
    expect(text).not.toMatch(/pre-?fill/i);
    expect(text).not.toMatch(/default (account|credentials)/i);
    expect(text).not.toContain('@test.local');
    expect(text).not.toMatch(/forgot/i);
    expect(screen.queryByRole('button', { name: /forgot|reset password/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /forgot|reset password/i })).toBeNull();
  });

  // @spec UI-NAV-SIGNIN-010, IAM-SCREEN-004
  it('submits the form when Enter is pressed in the Password field', async () => {
    const { user, fake } = await openSignIn({ login: invalidCredentials() });
    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'QasTest2026!{Enter}');
    await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', '/api/auth/login')[0].body).toEqual({ email: 'qas@test.local', password: 'QasTest2026!' });
  });

  // @spec UI-NAV-SIGNIN-010, IAM-SCREEN-004
  it('submits the form when Enter is pressed in the Work email field', async () => {
    const { user, fake } = await openSignIn({ login: invalidCredentials() });
    await user.type(passwordInput(), 'QasTest2026!');
    await user.type(emailInput(), 'qas@test.local{Enter}');
    await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', '/api/auth/login')[0].body).toEqual({ email: 'qas@test.local', password: 'QasTest2026!' });
  });

  // @spec UI-NAV-SIGNIN-011, IAM-SCREEN-005
  it('shows a spinner in the Sign in button and sets aria-busy="true" while the sign-in request is waiting', async () => {
    const pending = deferred();
    const { user, fake } = await openSignIn({ login: pending });
    const button = signInButton();
    expect(button).not.toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('[data-slot="spinner"]')).toBeNull();

    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'QasTest2026!');
    await user.click(button);
    await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(1), FIND);
    await waitFor(() => expect(signInButton()).toHaveAttribute('aria-busy', 'true'), FIND);
    expect(signInButton().querySelector('[data-slot="spinner"]')).not.toBeNull();

    pending.release(invalidCredentials());
    await screen.findByText(INVALID_CREDENTIALS_MESSAGE, {}, FIND);
    expect(signInButton()).not.toHaveAttribute('aria-busy', 'true');
    expect(signInButton().querySelector('[data-slot="spinner"]')).toBeNull();
  });

  // @spec UI-NAV-SIGNIN-012, IAM-SCREEN-006
  it('shows "Email or password is incorrect." in a polite live region below the Sign in button after a 401', async () => {
    const { user, fake } = await openSignIn({ login: invalidCredentials() });
    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'WrongPassword2026!');
    await user.click(signInButton());

    const message = await screen.findByText(INVALID_CREDENTIALS_MESSAGE, {}, FIND);
    const region = message.closest('[aria-live="polite"], [role="status"]');
    expect(region, 'the message sits in a polite live region').not.toBeNull();
    expect(region.getAttribute('aria-live') ?? 'polite').toBe('polite');
    expect(signInButton().compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Still on the sign-in screen: no bootstrap, no routed page.
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
    expect(emailInput()).toHaveValue('qas@test.local');
  });
});

describe('sign-in screen: identity and branding', () => {
  // @spec UI-NAV-SIGNIN-001, UI-NAV-SIGNIN-004, IAM-SCREEN-007, UI-DS-BRAND-003, MDATA-ORG-010
  it('shows the Groundline mark and name, the organization name and endorsement line from GET /api/public/branding, the heading and the three lines', async () => {
    const { container, fake } = await openSignIn();
    expect(fake.requestsTo('GET', '/api/public/branding').length).toBeGreaterThanOrEqual(1);

    expect(container.querySelector('[data-brand-tone]'), 'the Groundline mark').not.toBeNull();
    expect(screen.getAllByText('Groundline', { exact: true }).length).toBeGreaterThanOrEqual(1);
    const text = bodyText();
    expect(text).toContain('Test Health Partners');
    expect(screen.getByText('TEST HEALTH · CALL QUALITY', { exact: true })).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'Call-quality assurance for care navigation' })).toBeInTheDocument();
    expect(screen.getByText("Score calls against your program's rubric", { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Every stage on a business-hour SLA', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Coaching and recurrence, tracked to closure', { exact: true })).toBeInTheDocument();
  });

  // @spec UI-NAV-SIGNIN-003, UI-DS-BRAND-008, UI-DS-BRAND-009
  it('shows the product name alone when the branding read fails, and the form still signs in', async () => {
    const { user, fake } = await openSignIn({
      branding: replyError(500, 'INTERNAL_ERROR', 'Something went wrong. Try again.'),
    });
    expect(screen.getAllByText('Groundline', { exact: true }).length).toBeGreaterThanOrEqual(1);
    const text = bodyText();
    expect(text).not.toContain('Test Health Partners');
    expect(text).not.toContain('CALL QUALITY');
    expect(text).not.toContain('CARE NETWORK');
    expect(text).not.toMatch(/Support:/);

    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'QasTest2026!');
    await user.click(signInButton());
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(fake.requestsTo('POST', '/api/auth/login')[0].body).toEqual({ email: 'qas@test.local', password: 'QasTest2026!' });
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-NAV-SIGNIN-020, MDATA-ORG-013
  it('shows "Support: help@example.test" below the form as plain text with no link', async () => {
    await openSignIn();
    const line = screen.getByText('Support: help@example.test', { exact: true });
    expect(line.closest('a')).toBeNull();
    expect(line.querySelector('a')).toBeNull();
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(signInButton().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-NAV-SIGNIN-020, MDATA-ORG-013
  it('shows no support line when the support contact is empty', async () => {
    await openSignIn({ branding: reply(200, brandingBody({ ...BRANDING, supportContact: '' })) });
    expect(screen.getByText('TEST HEALTH · CALL QUALITY', { exact: true })).toBeInTheDocument();
    expect(bodyText()).not.toMatch(/Support:/);
  });
});

describe('sign-in screen: environment line and demo role chips', () => {
  // @spec UI-NAV-SIGNIN-002, UI-NAV-SIGNIN-018, UI-DS-BRAND-004
  it('reads GET /api/auth/config and shows the environment line "Local pilot · synthetic data only"', async () => {
    const { fake } = await openSignIn({ config: reply(200, authConfigBody({ environmentName: ENVIRONMENT_NAME })) });
    expect(fake.requestsTo('GET', '/api/auth/config').length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByText(ENVIRONMENT_NAME, { exact: true }, FIND)).toBeInTheDocument();
  });

  // @spec UI-NAV-SIGNIN-019
  it('shows no environment line when environmentName is null', async () => {
    const { fake } = await openSignIn({ config: reply(200, authConfigBody({ environmentName: null })) });
    await waitFor(() => expect(fake.requestsTo('GET', '/api/auth/config').length).toBeGreaterThanOrEqual(1), FIND);
    expect(bodyText()).not.toContain('Local pilot');
    expect(bodyText()).not.toContain('synthetic data only');
  });

  // @spec UI-NAV-SIGNIN-013, IAM-SCREEN-013, UI-DS-BRAND-004
  it('shows one role chip per demo user listed by GET /api/auth/config', async () => {
    await openSignIn({ config: reply(200, authConfigBody({ demoUsers: DEMO_USERS })) });
    await waitFor(() => expect(demoChips()).toHaveLength(3), FIND);
    const names = demoChips().map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim());
    expect(names.filter((n) => /QA Lead/.test(n))).toHaveLength(1);
    expect(names.filter((n) => /QAS/.test(n))).toHaveLength(1);
    expect(names.filter((n) => /Administrator/.test(n))).toHaveLength(1);
  });

  // @spec UI-NAV-SIGNIN-023
  it('labels each chip of a role two demo users share "{role}: {name}" and every other chip with the role label alone', async () => {
    const users = [...DEMO_USERS, { email: 'second.qas@test.local', role: 'qas', name: 'Zz Second QAS' }];
    await openSignIn({ config: reply(200, authConfigBody({ demoUsers: users })) });
    await waitFor(() => expect(demoChips()).toHaveLength(4), FIND);
    expect(demoChips().map((b) => b.textContent.trim())).toEqual(['QAS: Test QAS', 'QA Lead', 'Administrator', 'QAS: Zz Second QAS']);
  });

  // @spec UI-NAV-SIGNIN-013
  it('shows no role chip when the config lists no demo users', async () => {
    const { fake } = await openSignIn({ config: reply(200, authConfigBody({ demoUsers: [] })) });
    await waitFor(() => expect(fake.requestsTo('GET', '/api/auth/config').length).toBeGreaterThanOrEqual(1), FIND);
    expect(demoChips()).toHaveLength(0);
  });

  // @spec UI-NAV-SIGNIN-014, UI-NAV-SIGNIN-015, IAM-SCREEN-013, IAM-SCREEN-014
  it('fills only the Work email from a chosen chip and never touches the Password field', async () => {
    const { user } = await openSignIn({ config: reply(200, authConfigBody({ demoUsers: DEMO_USERS })) });
    await waitFor(() => expect(demoChips()).toHaveLength(3), FIND);
    const chipFor = (pattern) => demoChips().find((b) => pattern.test((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()));

    await user.click(chipFor(/QA Lead/));
    expect(emailInput()).toHaveValue('qa.lead@test.local');
    expect(passwordInput()).toHaveValue('');

    await user.type(passwordInput(), 'Typed2026!');
    await user.click(chipFor(/Administrator/));
    expect(emailInput()).toHaveValue('admin@test.local');
    expect(passwordInput()).toHaveValue('Typed2026!');
  });
});

describe('sign-in screen: where sign-in lands', () => {
  // @spec UI-NAV-SIGNIN-016, IAM-SCREEN-015
  it('navigates to the captured next route #/sla/settings when the signed-in QA Lead may open it', async () => {
    const { user } = await openSignIn({ signedInAs: AUTH_ME_QA_LEAD }, { hash: '#/sla/settings' });
    await user.type(emailInput(), 'qa.lead@test.local');
    await user.type(passwordInput(), 'QaLeadTest2026!');
    await user.click(signInButton());
    await screen.findByRole('heading', { level: 1, name: 'SLA settings' }, FIND);
    expect(window.location.hash).toBe('#/sla/settings');
  });

  // @spec UI-NAV-SIGNIN-017, IAM-SCREEN-016
  it('navigates to My Work (#/work) when the captured route is not permitted for the signed-in QAS', async () => {
    const { user } = await openSignIn({ signedInAs: AUTH_ME_QAS }, { hash: '#/sla/settings' });
    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'QasTest2026!');
    await user.click(signInButton());
    const heading = await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(window.location.hash).toBe('#/work');
    // The My Work screen itself (not its placeholder): the empty first-boot answer shows the all-clear state.
    const main = within(document.getElementById('main-content'));
    expect(main.getByText('Nothing assigned to you.')).toBeInTheDocument();
    expect(main.queryByText('Arrives in slice 3: My Work inbox')).toBeNull();
    expect(heading).toBeInTheDocument();
  });

  // @spec UI-NAV-SIGNIN-017, IAM-SCREEN-016
  it('navigates to My Work (#/work) when no route was captured', async () => {
    const { user } = await openSignIn({ signedInAs: AUTH_ME_QAS });
    await user.type(emailInput(), 'qas@test.local');
    await user.type(passwordInput(), 'QasTest2026!');
    await user.click(signInButton());
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(window.location.hash).toBe('#/work');
  });
});
