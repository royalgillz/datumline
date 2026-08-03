// Unit tests for the page-level shortcut target test, src/shell/shortcuts.js
// (sub-slice 4a, area A10): `SHORTCUT_REGION_ATTR` and
// `isPageShortcutTarget(target)`, the one place that decides whether a
// page-level single-key shortcut such as N may act on a key event's target.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Keyboard Shortcuts: "Page-level shortcut target") and decision G65 of
// docs/research/slice4/decisions-4.md (the region and switch rule lives in
// shortcuts.js plus useShortcutsEnabled, which the scoring form and, in slice
// 5, the action panels reuse). The switch half of the rule and N itself are
// exercised in tests/unit/work/NextInMyWork.test.jsx.
//
// Module contract under test (UI-NAV Module Map, slice 4):
//   SHORTCUT_REGION_ATTR === 'data-shortcut-region'
//   isPageShortcutTarget(target) -> boolean; false for a text field (a
//   textarea, a select, an input that accepts typed text, an element with
//   contenteditable), for anything inside an element carrying the region
//   marker, and for anything inside an open modal dialog or sheet
//   (role="dialog" with aria-modal="true"); true otherwise.
//
// Vitest project 'ui' (jsdom). Test data only.

import { afterEach, describe, expect, it } from 'vitest';

import { SHORTCUT_REGION_ATTR, isPageShortcutTarget } from '../../../src/shell/shortcuts.js';

/** Build an element tree from a small HTML string and attach it to the body; returns the root. */
function mount(html) {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SHORTCUT_REGION_ATTR', () => {
  // @spec UI-NAV-KEY-001
  it('is the attribute name "data-shortcut-region"', () => {
    expect(SHORTCUT_REGION_ATTR).toBe('data-shortcut-region');
  });
});

describe('isPageShortcutTarget: text fields', () => {
  // @spec UI-NAV-KEY-001
  it('returns false for a textarea and a select', () => {
    const host = mount('<textarea></textarea><select><option>One</option></select>');
    expect(isPageShortcutTarget(host.querySelector('textarea'))).toBe(false);
    expect(isPageShortcutTarget(host.querySelector('select'))).toBe(false);
  });

  // @spec UI-NAV-KEY-001
  it.each(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])(
    'returns false for an input of type "%s", which accepts typed text',
    (type) => {
      const host = mount(`<input type="${type}">`);
      expect(isPageShortcutTarget(host.querySelector('input'))).toBe(false);
    },
  );

  // @spec UI-NAV-KEY-001
  it('returns false for an input with no type attribute (a text input)', () => {
    const host = mount('<input>');
    expect(isPageShortcutTarget(host.querySelector('input'))).toBe(false);
  });

  // @spec UI-NAV-KEY-001
  it.each(['checkbox', 'radio', 'button', 'submit', 'range'])(
    'returns true for an input of type "%s", which accepts no typed text',
    (type) => {
      const host = mount(`<input type="${type}">`);
      expect(isPageShortcutTarget(host.querySelector('input'))).toBe(true);
    },
  );

  // @spec UI-NAV-KEY-001
  it('returns false for an element with contenteditable', () => {
    const host = mount('<div contenteditable="true">Editable</div><p contenteditable="">Also editable</p>');
    expect(isPageShortcutTarget(host.querySelector('div[contenteditable]'))).toBe(false);
    expect(isPageShortcutTarget(host.querySelector('p[contenteditable]'))).toBe(false);
  });
});

describe('isPageShortcutTarget: regions that claim their own single keys', () => {
  // @spec UI-NAV-KEY-001, UI-DS-A11Y-009
  it('returns false for a button inside an element carrying data-shortcut-region', () => {
    const host = mount(
      '<form data-shortcut-region=""><fieldset><div role="radiogroup"><button type="button">Rating 3</button></div></fieldset></form>',
    );
    expect(isPageShortcutTarget(host.querySelector('button'))).toBe(false);
  });

  // @spec UI-NAV-KEY-001, UI-DS-A11Y-009
  it('returns false for the region root itself', () => {
    const host = mount('<section data-shortcut-region="" tabindex="-1">Action panel</section>');
    expect(isPageShortcutTarget(host.querySelector('section'))).toBe(false);
  });

  // @spec UI-NAV-KEY-001, UI-DS-A11Y-009
  it('reads the marker through SHORTCUT_REGION_ATTR, whatever value the attribute carries', () => {
    const host = mount('<div class="panel"><a href="#/work">My Work</a></div>');
    host.querySelector('.panel').setAttribute(SHORTCUT_REGION_ATTR, 'review');
    expect(isPageShortcutTarget(host.querySelector('a'))).toBe(false);
  });
});

describe('isPageShortcutTarget: modal dialogs and sheets', () => {
  // @spec UI-NAV-KEY-001
  it('returns false for a button inside role="dialog" with aria-modal="true"', () => {
    const host = mount('<div role="dialog" aria-modal="true"><div><button type="button">Cancel</button></div></div>');
    expect(isPageShortcutTarget(host.querySelector('button'))).toBe(false);
  });

  // @spec UI-NAV-KEY-001
  it('returns true inside a non-modal dialog (role="dialog" without aria-modal="true")', () => {
    const host = mount('<div role="dialog"><button type="button">Close</button></div><div role="dialog" aria-modal="false"><button type="button">Other</button></div>');
    const [first, second] = host.querySelectorAll('button');
    expect(isPageShortcutTarget(first)).toBe(true);
    expect(isPageShortcutTarget(second)).toBe(true);
  });
});

describe('isPageShortcutTarget: page-level targets', () => {
  // @spec UI-NAV-KEY-001, UI-DS-A11Y-009
  it('returns true for the body, a link, a button and a heading outside every region, field and modal', () => {
    const host = mount(
      '<header><a href="#/work">My Work</a></header><main><h1 tabindex="-1">EV-1034</h1><button type="button">Open EV-1043</button></main>',
    );
    expect(isPageShortcutTarget(document.body)).toBe(true);
    expect(isPageShortcutTarget(host.querySelector('a'))).toBe(true);
    expect(isPageShortcutTarget(host.querySelector('h1'))).toBe(true);
    expect(isPageShortcutTarget(host.querySelector('button'))).toBe(true);
  });

  // @spec UI-NAV-KEY-001
  it('returns true for a button beside, not inside, a marked region', () => {
    const host = mount('<div data-shortcut-region=""><button type="button">Inside</button></div><button type="button" id="beside">Beside</button>');
    expect(isPageShortcutTarget(host.querySelector('#beside'))).toBe(true);
  });
});
