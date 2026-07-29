// The opening screen ("Opening Groundline"): the colour mark, whose --accent
// ground line passes 3:1 only on --surface, sits on a --surface card centred
// on the --bg page, never directly on --bg. From build slice 2 the opening
// screen is the CheckingSession screen, so GET /api/auth/me is held
// unanswered to keep it on screen (shell-and-navigation design, Boot and
// Session States). Test data only.
import { describe, it, expect, afterEach } from 'vitest';
import { screen } from '@testing-library/react';

import { createFakeApi, deferred } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals } from '../../helpers/server/signin-app-harness.js';

const BACKGROUND = /(?:^|\s)bg-([\w-]+)(?=\s|$)/;

/** The background utility of the nearest ancestor (or the element) that paints one. */
function groundOf(el) {
  for (let node = el; node && node !== document.body; node = node.parentElement) {
    const m = BACKGROUND.exec(node.getAttribute('class') ?? '');
    if (m && m[1] !== 'transparent') return { node, token: m[1] };
  }
  return null;
}

afterEach(() => {
  resetAppGlobals();
});

describe('opening screen', () => {
  // @spec UI-DS-BRAND-025, UI-NAV-BOOT-002
  // A fresh App import (renderApp resets the module graph) can take several seconds under load.
  it('draws the 48 px colour mark and "Opening Groundline" on a --surface card over the --bg page', { timeout: 20000 }, async () => {
    const fake = createFakeApi().on('GET', '/api/auth/me', deferred());
    const { container } = await renderApp({ fake });
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Opening Groundline');

    const mark = container.querySelector('[data-brand-tone="color"]');
    expect(mark, 'the colour mark').not.toBeNull();
    for (const img of mark.querySelectorAll('img')) expect(img).toHaveAttribute('width', '48');

    const card = groundOf(mark);
    expect(card?.token, 'the ground directly behind the colour mark').toBe('surface');
    expect(card.node.contains(status), 'the status text is on the same card').toBe(true);

    const page = groundOf(card.node.parentElement);
    expect(page?.token, 'the page behind the card').toBe('bg');
  });
});
