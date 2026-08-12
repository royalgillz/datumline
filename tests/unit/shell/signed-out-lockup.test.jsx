// The signed-out card lockup and the main region of chrome-less pages
// (sub-slice 11b; design-system design, Decisions rows "Signed-out card
// lockup" and "Skip links on chrome-less pages"; slice-10 C11, G285): every
// signed-out card (sign-in, set password, invalid setup link) shows the
// sign-in lockup (the mark at 48 px, "Groundline" at display size, the
// endorsement line beneath), and each of those chrome-less pages holds one
// main region.
//
// Spec citations: UI-DS-BRAND-026 and UI-DS-A11Y-024 (chrome-less half; the
// skip link inside the shell is checked by the e2e crawl).
//
// Vitest project 'ui' (jsdom). Test data only: every name and token is fictional.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PRODUCT_NAME } from '../../../src/ui/brand.js';
import { resetBrowserState } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };
const TOKEN = 'TESTlockupSetupToken000000000000000000001';
const ENDORSEMENT = 'CARE NETWORK · CALL QUALITY';

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  resetAppGlobals();
});

/** The lockup: the colour mark's image width, whether the name is at display size, and whether the endorsement follows. */
function lockup() {
  const mark = document.querySelector('[data-brand-tone="color"] img');
  const name = [...document.querySelectorAll('span')].find((el) => el.textContent === PRODUCT_NAME && el.children.length === 0);
  return {
    markWidth: mark?.getAttribute('width') ?? null,
    nameDisplay: (name?.getAttribute('class') ?? '').split(/\s+/).includes('text-display'),
    endorsement: name?.nextElementSibling?.textContent ?? null,
  };
}

/**
 * The endorsement line shows only while the tab holds branding (UI-DS-BRAND-025, MDATA-READ-026); the
 * set-password page opens before any branding read, so it is checked on the sign-in page.
 */
async function expectLockupAndOneMain({ endorsement }) {
  await waitFor(() => expect(lockup().markWidth).toBe('48'), FIND);
  expect(lockup()).toEqual({ markWidth: '48', nameDisplay: true, endorsement });
  expect(screen.getAllByRole('main')).toHaveLength(1);
}

describe('the signed-out card lockup', () => {
  // @spec UI-DS-BRAND-026, UI-DS-A11Y-024
  it('shows the sign-in lockup on the sign-in page, in its one main region', async () => {
    const fake = scriptSignInFlow(createFakeApi());
    await renderApp({ fake, hash: '#/sign-in' });
    await screen.findByRole('heading', { level: 1 }, FIND);
    await expectLockupAndOneMain({ endorsement: ENDORSEMENT });
  });

  // @spec UI-DS-BRAND-026, UI-DS-A11Y-024
  it('shows the same lockup on the set-password page', async () => {
    const fake = scriptSignInFlow(createFakeApi());
    fake.on('POST', '/api/auth/password/inspect', reply(200, { data: { name: 'Jordan New', emailMasked: 'j***@test.local', purpose: 'setup', expiresAtIso: '2026-10-11T16:00:00.000Z' } }));
    await renderApp({ fake, hash: `#/set-password?token=${TOKEN}` });
    await screen.findByRole('heading', { level: 1, name: /set your password/i }, FIND);
    await expectLockupAndOneMain({ endorsement: null });
  });

  // @spec UI-DS-BRAND-026, UI-DS-A11Y-024
  it('shows the same lockup when the setup link is no longer valid', async () => {
    const fake = scriptSignInFlow(createFakeApi());
    fake.on('POST', '/api/auth/password/inspect', replyError(400, 'INVALID_TOKEN', 'This link is no longer valid. Ask your Administrator for a new one.'));
    await renderApp({ fake, hash: `#/set-password?token=${TOKEN}` });
    await screen.findByText(/This link is no longer valid/, {}, FIND);
    await expectLockupAndOneMain({ endorsement: null });
  });
});
