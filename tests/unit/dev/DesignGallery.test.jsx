// The development-only design-system gallery (UI-DS Design-System Gallery),
// rendered by the real App on #/dev/gallery while import.meta.env.DEV is true
// (Vitest runs in development mode).
//
// Contract assumed beyond the spec text: the gallery sections are `section`
// elements headed "Tokens", "Typography and spacing", "Brand", "Status
// encodings", "Primitives" and "Formatting and labels"; the Primitives
// section names each primitive it shows by its export name; overlay triggers
// are the buttons "Open dialog", "Open confirm dialog", "Open sheet" and
// "Show tooltip" (area 4 overlay tests). Test data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readRepoFile } from '../helpers/tokens-theme-build.js';
import { resetBrowserState } from '../helpers/shell.jsx';

const gate = vi.hoisted(() => ({ value: 'closed' }));

vi.mock('@/ui/theme.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getThemeGate: () => gate.value,
    get DARK_THEME_ENABLED() {
      return gate.value === 'open';
    },
    applyTheme: vi.fn(actual.applyTheme),
    setThemeChoice: vi.fn(actual.setThemeChoice),
  };
});

function setGate(value) {
  gate.value = value;
  document.documentElement.setAttribute('data-dark-theme-gate', value);
}

const SECTIONS = ['Tokens', 'Typography and spacing', 'Brand', 'Status encodings', 'Primitives', 'Formatting and labels'];

async function renderGallery(query = '') {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/dev/gallery${query}`);
  const { App } = await import('@/app/App.jsx');
  const user = userEvent.setup();
  const view = render(<App />);
  await screen.findByRole('heading', { level: 1, name: 'Design system gallery' }, { timeout: 15000 });
  return { user, ...view };
}

function section(name) {
  const heading = screen.getByRole('heading', { name });
  return heading.closest('section') ?? heading.parentElement;
}

const textOf = (el) => (el.textContent ?? '').replace(/\s+/g, ' ');

/** The innermost element under root whose text contains every needle (case-insensitive). */
function innermostContaining(root, needles, { ordered = false } = {}) {
  const lower = needles.map((n) => String(n).toLowerCase());
  const holds = (el) => {
    const t = textOf(el).toLowerCase();
    if (!lower.every((n) => t.includes(n))) return false;
    // Ordered: each needle first appears after the one before it (a pair's foreground before its background).
    return !ordered || lower.every((n, i) => i === 0 || t.indexOf(n) > t.indexOf(lower[i - 1]));
  };
  const candidates = [...root.querySelectorAll('*')].filter(holds);
  return candidates.find((el) => ![...el.children].some(holds)) ?? null;
}

/** "--name" whatever form the parsed token map uses. */
const tokenName = (key) => (key.startsWith('--') ? key : `--${key}`);

/** Every /brand/ asset an element (and its subtree) references. */
function brandRefs(el) {
  const refs = [];
  for (const node of [el, ...el.querySelectorAll('*')]) {
    for (const attr of node.getAttributeNames()) {
      const matches = (node.getAttribute(attr) || '').match(/\/brand\/[A-Za-z0-9._-]+\.svg/g);
      if (matches) refs.push(...matches);
    }
  }
  return refs;
}

function sizeOf(el) {
  const w = String(el.getAttribute('width') ?? el.style.width ?? '').replace('px', '');
  const h = String(el.getAttribute('height') ?? el.style.height ?? '').replace('px', '');
  return { w, h };
}

/** Elements of `size` px (attribute or inline style) that reference `asset`. */
function sizedRefs(root, size, asset) {
  return [...root.querySelectorAll('*')].filter((el) => {
    const { w, h } = sizeOf(el);
    return w === String(size) && h === String(size) && brandRefs(el).includes(asset);
  });
}

/** All leaves of a fixture object as { path, value }. */
function leaves(value, path = []) {
  if (value == null) return [];
  if (typeof value !== 'object') return [{ path: path.join('.'), value }];
  return Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]));
}

// Import the App and both lazy development routes it opens once, outside any test's time limit
// (data platform design, Test seams: App renders in jsdom tests).
beforeAll(async () => {
  await Promise.all([import('@/app/App.jsx'), import('@/ui/dev/DesignGallery.jsx'), import('@/shell/dev/ShellPreview.jsx')]);
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setGate('closed');
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('availability and page', () => {
  // @spec UI-DS-DEV-001
  it('serves the gallery at #/dev/gallery while import.meta.env.DEV is true, with every section', async () => {
    expect(import.meta.env.DEV).toBe(true);
    const { DesignGallery } = await import('@/ui/dev/DesignGallery.jsx');
    expect(typeof DesignGallery).toBe('function');
    await renderGallery();
    for (const name of SECTIONS) expect(screen.getByRole('heading', { name }), name).toBeInTheDocument();
  });

  // @spec UI-DS-DEV-011
  it('renders one h1 "Design system gallery", sets the browser title and links to the shell preview', async () => {
    const { user } = await renderGallery();
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('Design system gallery');
    await waitFor(() => expect(document.title).toBe('Design system gallery · Groundline'));

    const link = screen.getByRole('link', { name: /shell preview/i });
    expect(link.getAttribute('href')).toMatch(/#\/dev\/shell(\?|$)/);
    await user.click(link);
    await screen.findByRole('heading', { level: 1, name: 'Shell preview' }, { timeout: 15000 });
  });
});

describe('theme parameter', () => {
  // @spec UI-DS-DEV-004
  it('applies theme=dark through applyTheme while the gate is closed and never writes groundline:theme', async () => {
    const theme = await import('@/ui/theme.js');
    window.localStorage.setItem('groundline:theme', 'light');
    await renderGallery('?theme=dark');
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(theme.applyTheme).toHaveBeenCalledWith('dark');
    expect(theme.setThemeChoice).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('groundline:theme')).toBe('light');
  });

  // @spec UI-DS-DEV-004
  it('applies theme=light, and the light theme without a parameter, whatever the gate and stored choice', async () => {
    const theme = await import('@/ui/theme.js');
    setGate('open');
    window.localStorage.setItem('groundline:theme', 'dark');
    document.documentElement.setAttribute('data-theme', 'dark');
    await renderGallery();
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(theme.applyTheme).toHaveBeenCalledWith('light');
    expect(theme.setThemeChoice).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('groundline:theme')).toBe('dark');
  });

  // @spec UI-DS-DEV-004
  it('applies theme=light with the gate open and leaves storage empty', async () => {
    const theme = await import('@/ui/theme.js');
    setGate('open');
    await renderGallery('?theme=light');
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(theme.applyTheme).toHaveBeenCalledWith('light');
    expect(window.localStorage.getItem('groundline:theme')).toBeNull();
  });
});

describe('Tokens section', () => {
  for (const themeName of ['light', 'dark']) {
    // @spec UI-DS-DEV-005, UI-DS-TOKEN-040
    it(`shows every ${themeName} colour token with its value, every ${themeName} TOKEN_PAIRS pair with ratio, threshold and result, and the viz fills on the chart surface`, async () => {
      const { parseTokens, checkTokenPairs, contrastRatio } = await import('@/ui/contrast.js');
      const { TOKEN_PAIRS } = await import('@/ui/tokenPairs.js');
      const tokens = parseTokens(readRepoFile('src/ui/tokens.css'));
      const merged = themeName === 'dark' ? { ...tokens.light, ...tokens.dark } : { ...tokens.light };
      const active = Object.fromEntries(Object.entries(merged).map(([k, v]) => [tokenName(k), String(v).trim()]));

      await renderGallery(`?theme=${themeName}`);
      const tokensSection = section('Tokens');
      const text = textOf(tokensSection).toLowerCase();

      const colours = Object.entries(active).filter(([, v]) => /^#[0-9a-f]{3,8}$/i.test(v));
      expect(colours.length).toBeGreaterThan(10);
      for (const [name, value] of colours) {
        expect(text, `${name} swatch`).toContain(name.toLowerCase());
        expect(text, `${name} value`).toContain(value.toLowerCase());
      }

      const results = checkTokenPairs(tokens, TOKEN_PAIRS).filter((r) => r.theme === themeName);
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) {
        const ratio = Number(r.ratio).toFixed(2);
        // Ordered, so --surface on --viz-cat-1 is not matched by the row of --viz-cat-1 on --surface (same ratio).
        const row = innermostContaining(tokensSection, [tokenName(r.fg), tokenName(r.bg), ratio], { ordered: true });
        expect(row, `${r.fg} on ${r.bg} (${ratio})`).not.toBeNull();
        const rowText = textOf(row);
        if (r.kind === 'exempt') {
          expect(rowText).toMatch(/Exempt/);
        } else {
          const threshold = r.kind === 'text' ? 4.5 : 3;
          expect(rowText).toMatch(r.kind === 'text' ? /4\.5/ : /(^|[^\d.])3(\.0+)?(:1)?([^\d.]|$)/);
          expect(rowText).toMatch(Number(r.ratio) >= threshold ? /Pass/ : /Fail/);
        }
      }

      // The data fills (the classification fills, the categorical palette --viz-cat-1 to 4, Data-visualization
      // ramp, and the small-sample marker --viz-small-n, UI-DS-CHART-033); the chart-chrome tokens --viz-grid and
      // --viz-band are decorative and shown with their pairs above.
      const viz = colours.filter(([name]) => name.startsWith('--viz-') && !['--viz-grid', '--viz-band'].includes(name));
      expect(viz.map(([n]) => n).sort()).toEqual([
        '--viz-cat-1',
        '--viz-cat-2',
        '--viz-cat-3',
        '--viz-cat-4',
        '--viz-critical',
        '--viz-high',
        '--viz-medium',
        '--viz-meets',
        '--viz-small-n',
      ]);
      for (const [name, value] of viz) {
        const ratio = contrastRatio(value, active['--surface']).toFixed(2);
        expect(innermostContaining(tokensSection, [name, ratio]), `${name} on the chart surface (${ratio})`).not.toBeNull();
      }
    });
  }
});

describe('Typography and spacing section', () => {
  // @spec UI-DS-DEV-006, UI-DS-STYLE-021
  it('shows each type-scale style with size, line height and weight, tabular numbers, the ID font and the scales', async () => {
    await renderGallery();
    const sec = section('Typography and spacing');
    const text = textOf(sec);
    const scale = [
      ['display', 30, 36, 600],
      ['h1', 24, 32, 600],
      ['h2', 18, 28, 600],
      ['h3', 15, 22, 600],
      ['body', 14, 20, 400],
      ['body-strong', 14, 20, 500],
      ['small', 13, 18, 400],
      ['caption', 12, 16, 500],
      ['nav label', 12, 16, 500],
      ['overline', 11, 16, 600],
    ];
    for (const [name, size, lh, weight] of scale) {
      const row = innermostContaining(sec, [name]);
      expect(row, name).not.toBeNull();
      expect(text, `${name} ${size}/${lh}/${weight}`).toMatch(new RegExp(`${size}\\D{1,12}${lh}\\D{1,12}${weight}`));
    }
    expect(text).toMatch(/tabular/i);
    expect(text).toMatch(/ui-monospace/);
    expect(text).toMatch(/Cascadia Mono/);
    const exact = (value) => within(sec).queryAllByText(new RegExp(`^${value}( ?px)?$`));
    for (const v of [4, 8, 12, 16, 20, 24, 32, 40, 48, 64]) expect(exact(v).length, `spacing ${v}`).toBeGreaterThan(0);
    expect(text).toMatch(/radius/i);
    for (const v of [4, 6, 8, 12]) expect(exact(v).length, `radius ${v}`).toBeGreaterThan(0);
    expect(text).toMatch(/full/i);
    for (const e of ['e0', 'e1', 'e2', 'e3']) expect(text, e).toContain(e);
    for (const word of [/compact/i, /default/i, /touch/i]) expect(text).toMatch(word);
    for (const v of [32, 36, 40]) expect(exact(v).length, `control height ${v}`).toBeGreaterThan(0);
  });
});

describe('Brand section', () => {
  // @spec UI-DS-DEV-007
  it('shows the 48 px mark, the mono mark in expanded and collapsed headers, the 16 px favicon geometry, the app icon, PRODUCT_NAME and APP_VERSION', async () => {
    const { BRAND_ASSETS, PRODUCT_NAME, APP_VERSION } = await import('@/ui/brand.js');
    const { GALLERY_FIXTURES } = await import('@/ui/dev/galleryFixtures.js');
    await renderGallery();
    const sec = section('Brand');
    expect(sizedRefs(sec, 48, BRAND_ASSETS.mark).length, 'mark at 48 px').toBeGreaterThan(0);
    expect(sizedRefs(sec, 24, BRAND_ASSETS.markMono).length, 'mono mark at 24 px, expanded and collapsed').toBeGreaterThanOrEqual(2);
    expect(sizedRefs(sec, 16, BRAND_ASSETS.favicon).length, 'favicon geometry at 16 px').toBeGreaterThan(0);
    expect(brandRefs(sec)).toContain(BRAND_ASSETS.appIcon);
    const text = textOf(sec);
    expect(text).toContain(PRODUCT_NAME);
    expect(text).toContain(APP_VERSION);
    expect(text).toMatch(/expanded/i);
    expect(text).toMatch(/collapsed/i);
    const endorsement = leaves(GALLERY_FIXTURES).find((l) => /endorsement/i.test(l.path) && typeof l.value === 'string');
    expect(endorsement, 'a sample endorsement line in the fixtures').toBeDefined();
    expect(text).toContain(endorsement.value);
    // Lockups (fixed endorsement text) are never used.
    expect(brandRefs(sec).filter((ref) => /lockup/i.test(ref))).toEqual([]);
  });

  // @spec UI-DS-DEV-007
  it('shows an expanded and a collapsed sidebar header, each with the 24 px mono mark in a 32 px tile, and the endorsement line only when expanded', async () => {
    const { BRAND_ASSETS, PRODUCT_NAME } = await import('@/ui/brand.js');
    const { GALLERY_FIXTURES } = await import('@/ui/dev/galleryFixtures.js');
    await renderGallery();
    const sec = section('Brand');
    const endorsement = GALLERY_FIXTURES.branding.endorsementLine;
    const headerAfter = (caption) => {
      const label = within(sec).getByText(caption, { exact: true });
      const container = label.nextElementSibling;
      expect(container, `${caption}: the header container after its caption`).not.toBeNull();
      return container;
    };
    for (const [caption, expanded] of [['Expanded', true], ['Collapsed', false]]) {
      const container = headerAfter(caption);
      const marks = container.querySelectorAll('svg[data-brand-tone="mono"]');
      expect(marks, `${caption}: one mono mark`).toHaveLength(1);
      const mark = marks[0];
      expect(sizeOf(mark), caption).toEqual({ w: '24', h: '24' });
      expect(brandRefs(mark), caption).toContain(BRAND_ASSETS.markMono);
      // The tile holding the mark is 32 px (Tailwind size-8).
      expect(String(mark.parentElement.className).split(/\s+/), `${caption}: 32 px tile`).toContain('size-8');
      const text = textOf(container);
      if (expanded) {
        expect(text).toContain(PRODUCT_NAME);
        expect(text).toContain(endorsement);
      } else {
        expect(text).not.toContain(PRODUCT_NAME);
        expect(text).not.toContain(endorsement);
      }
    }
  });
});

describe('Status encodings section', () => {
  // @spec UI-DS-DEV-008
  it('shows each classification and "Not classified", SeverityBadge with and without the override, StatusPill per status and both FlagTags', async () => {
    await renderGallery();
    const sec = section('Status encodings');
    const text = textOf(sec);
    for (const word of ['Meets Standard', 'Medium', 'High', 'Critical', 'Not classified']) expect(text, word).toContain(word);
    expect((text.match(/Severity/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(text).toContain('(Critical Failure override)');
    const statuses = {
      draft: /Draft/,
      submitted: /Submitted for QA Lead Review|QA Lead review/,
      returned: /Returned for Rework|Rework/,
      assigned_ops: /Assigned to Operations|With Operations/,
      coaching_delivered: /Coaching Delivered|Coaching to verify/,
      closed: /Closed/,
    };
    for (const [status, pattern] of Object.entries(statuses)) expect(text, status).toMatch(pattern);
    expect(text).toMatch(/RF-\d+/);
    expect(text).toMatch(/CF-\d+/);
  });
});

describe('Primitives section', () => {
  // @spec UI-DS-DEV-009
  it('names every primitive exported by src/ui/index.js and shows the disabled-with-reason, loading, error and required states', async () => {
    const ui = await import('@/ui/index.js');
    const names = Object.keys(ui).filter((n) => /^[A-Z]/.test(n));
    // Parts (CardHeader, TabsTrigger, DropdownMenuItem, TooltipProvider...) are shown inside their primitive.
    const primitives = names.filter((n) => !names.some((o) => o !== n && n.startsWith(o) && /^[A-Z]/.test(n.slice(o.length))));
    expect(primitives).toEqual(expect.arrayContaining(['Button', 'Card', 'Dialog', 'Select', 'Textarea', 'StatusPill']));
    await renderGallery();
    const pageText = textOf(document.body);
    for (const name of primitives) expect(pageText, name).toContain(name);

    const sec = section('Primitives');
    const unavailable = sec.querySelector('[aria-disabled="true"][aria-describedby]');
    expect(unavailable, 'a control unavailable with a reason').not.toBeNull();
    const reason = unavailable
      .getAttribute('aria-describedby')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
    expect(reason.length).toBeGreaterThan(0);
    expect(sec.querySelector('[aria-busy="true"]'), 'a loading control').not.toBeNull();
    expect(sec.querySelector('[aria-invalid="true"]'), 'a control in error').not.toBeNull();
    expect(sec.querySelector('[aria-required="true"]'), 'a required control').not.toBeNull();
    expect(within(sec).getAllByText(/Required/).length).toBeGreaterThan(0);
    for (const variant of ['primary', 'secondary', 'ghost', 'danger', 'link']) expect(textOf(sec).toLowerCase(), variant).toContain(variant);
  });

  // @spec UI-DS-DEV-009
  it('gives every primitive exported by src/ui/index.js a specimen in the Primitives section', async () => {
    const ui = await import('@/ui/index.js');
    const names = Object.keys(ui).filter((n) => /^[A-Z]/.test(n));
    const primitives = names.filter((n) => !names.some((o) => o !== n && n.startsWith(o) && /^[A-Z]/.test(n.slice(o.length))));
    await renderGallery();
    const sec = section('Primitives');
    const specimenNames = [...sec.querySelectorAll('h3')].map((h) => textOf(h));
    const missing = primitives.filter((name) => !specimenNames.some((h) => new RegExp(`\\b${name}\\b`).test(h)));
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-DEV-009
  it('shows each primitive in the variants, sizes and states it offers, inside its own specimen', async () => {
    const { GALLERY_FIXTURES: FX } = await import('@/ui/dev/galleryFixtures.js');
    const { user } = await renderGallery();
    const sec = section('Primitives');
    const specimen = (name) => {
      const heading = [...sec.querySelectorAll('h3')].find((h) => textOf(h).trim() === name);
      expect(heading, `specimen "${name}"`).toBeDefined();
      return heading.parentElement;
    };
    const all = (root, selector) => [...root.querySelectorAll(selector)];
    const reasonOf = (el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();

    // Button: five variants, three sizes, loading, unavailable with a reason, disabled.
    const button = specimen('Button');
    expect(all(button, '[data-slot="button"]').map((b) => b.getAttribute('data-variant'))).toEqual(
      expect.arrayContaining(['primary', 'secondary', 'ghost', 'danger', 'link']),
    );
    for (const h of ['h-8', 'h-9', 'h-10']) expect(all(button, `[data-slot="button"].${h}`).length, `Button ${h}`).toBeGreaterThan(0);
    expect(all(button, '[aria-busy="true"]').length).toBeGreaterThan(0);
    expect(all(button, '[aria-disabled="true"]').some((b) => reasonOf(b).length > 0)).toBe(true);
    expect(all(button, 'button[disabled]').length).toBeGreaterThan(0);

    // IconButton: three sizes, loading, unavailable with a reason, disabled.
    const icon = specimen('IconButton');
    for (const s of ['size-8', 'size-9', 'size-10']) expect(all(icon, `button.${s}`).length, `IconButton ${s}`).toBeGreaterThan(0);
    expect(all(icon, 'button[aria-busy="true"]').length).toBeGreaterThan(0);
    expect(all(icon, 'button[aria-disabled="true"]').some((b) => reasonOf(b).length > 0)).toBe(true);
    expect(all(icon, 'button[disabled]').length).toBeGreaterThan(0);

    // Field parts: hint, error, required and disabled controls.
    const field = specimen('Field, Label, FieldHint and FieldError');
    expect(all(field, '[data-slot="field-hint"]').length).toBeGreaterThan(0);
    expect(all(field, '[data-slot="field-error"]').length).toBeGreaterThan(0);
    expect(all(field, '[aria-required="true"]').length).toBeGreaterThan(0);
    expect(all(field, '[aria-invalid="true"]').length).toBeGreaterThan(0);
    expect(all(field, 'input[disabled]').length).toBeGreaterThan(0);

    // Select and Combobox: default, required, error and disabled instances of each.
    const choice = specimen('Select and Combobox');
    for (const slot of ['select-trigger', 'combobox-trigger']) {
      const triggers = all(choice, `[data-slot="${slot}"]`);
      expect(triggers.length, slot).toBeGreaterThanOrEqual(4);
      expect(triggers.some((t) => t.getAttribute('aria-required') === 'true'), `${slot} required`).toBe(true);
      expect(triggers.some((t) => t.getAttribute('aria-invalid') === 'true'), `${slot} in error`).toBe(true);
      expect(triggers.some((t) => t.disabled || t.hasAttribute('data-disabled')), `${slot} disabled`).toBe(true);
      expect(
        triggers.some((t) => !t.disabled && t.getAttribute('aria-required') !== 'true' && t.getAttribute('aria-invalid') !== 'true'),
        `${slot} default`,
      ).toBe(true);
    }

    // Checkbox: checked, unchecked, indeterminate, disabled. Switch: on, off, disabled.
    const toggles = specimen('Checkbox and Switch');
    const boxes = within(toggles).getAllByRole('checkbox');
    expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(expect.arrayContaining(['true', 'false', 'mixed']));
    expect(boxes.some((b) => b.disabled)).toBe(true);
    const switches = within(toggles).getAllByRole('switch');
    expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(expect.arrayContaining(['true', 'false']));
    expect(switches.some((s) => s.disabled)).toBe(true);

    // DateTime in every variant, Encounter and Score with and without a value, MrnText in its three views.
    const values = specimen('DateTime, Encounter, Score, MrnText and Kbd');
    const times = all(values, 'time').map((t) => textOf(t).trim());
    expect(times).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M [A-Z]{2,5}$/),
        expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/),
        expect.stringMatching(/^\d{1,2}:\d{2}\s[AP]M [A-Z]{2,5}$/),
        expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s[AP]M [A-Z]{2,5}$/),
        expect.stringMatching(/ ago$/),
      ]),
    );
    const notRecorded = within(values).getAllByText('Not recorded', { exact: true });
    expect(notRecorded.length, 'DateTime and Encounter without a value').toBeGreaterThanOrEqual(2);
    for (const el of notRecorded) expect(el.closest('[class*="muted"]')).not.toBeNull();
    expect(within(values).getByText('77.4%', { exact: true })).toHaveClass('tabular-nums');
    expect(within(values).getByText('Not scored', { exact: true })).toHaveClass('text-muted');
    expect(within(values).getAllByText(/^MRN ending \d{4}$/).length).toBeGreaterThan(0);
    expect(within(values).getAllByText('MRN hidden', { exact: true }).length).toBeGreaterThan(0);
    expect(within(values).getAllByText(`MRN ${FX.mrn.full.mrn}`, { exact: true }).length).toBeGreaterThan(0);
    expect(all(values, 'kbd').length).toBeGreaterThan(0);

    // Status markers in their states.
    const markers = textOf(specimen('ClassificationBadge, SeverityBadge, StatusPill and FlagTag'));
    for (const word of ['Not classified', 'Severity: Medium', 'Severity: High', '(Critical Failure override)', 'Severity: Not classified', 'Red Flag', 'Critical Failure']) {
      expect(markers, word).toContain(word);
    }

    // BrandMark at 16, 24 and 48 px in both tones, and BrandTile.
    const brand = specimen('BrandMark and BrandTile');
    expect(all(brand, 'img[width="16"]').length).toBeGreaterThan(0);
    expect(all(brand, '[data-brand-tone="color"]').length).toBeGreaterThanOrEqual(2);
    expect(all(brand, 'svg[data-brand-tone="mono"]').length).toBeGreaterThanOrEqual(2);
    expect(all(brand, '.size-8 svg[data-brand-tone="mono"]').length).toBe(1);

    // Toast: success, info and error, each announced in its live region.
    const toastSpec = specimen('Toast (ToastProvider and useToast)');
    for (const [trigger, role] of [
      ['Show success toast', 'status'],
      ['Show info toast', 'status'],
      ['Show error toast', 'alert'],
    ]) {
      await user.click(within(toastSpec).getByRole('button', { name: trigger }));
      await waitFor(() => {
        const regions = screen.getAllByRole(role);
        expect(regions.some((r) => textOf(r).trim().length > 0), trigger).toBe(true);
      });
    }
    expect(textOf(document.body)).toContain('Live updates paused');
  }, 30000);

  // @spec UI-DS-DEV-009
  it('shows the required, error and disabled states of RadioGroup, SegmentedControl, Textarea, DateTimeInput and DateInput', async () => {
    await renderGallery();
    const sec = section('Primitives');
    const specimen = (name) => {
      const heading = [...sec.querySelectorAll('h3')].find((h) => textOf(h).trim() === name);
      expect(heading, `specimen "${name}"`).toBeDefined();
      return heading.parentElement;
    };
    const all = (root, selector) => [...root.querySelectorAll(selector)];
    const describedText = (el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();

    // RadioGroup: default, required, in error (with its message), a disabled item and a disabled group.
    const radios = specimen('RadioGroup and SegmentedControl');
    const groups = all(radios, '[role="radiogroup"]');
    const radioGroups = groups.filter((g) => g.querySelector('[data-slot="radio-option"]'));
    const segmented = groups.filter((g) => !g.querySelector('[data-slot="radio-option"]'));
    expect(radioGroups.length, 'RadioGroup instances').toBeGreaterThanOrEqual(4);
    expect(
      radioGroups.some((g) => g.getAttribute('aria-required') === 'true' && g.getAttribute('aria-invalid') !== 'true'),
      'a required RadioGroup',
    ).toBe(true);
    const invalid = radioGroups.find((g) => g.getAttribute('aria-invalid') === 'true');
    expect(invalid, 'a RadioGroup in error').toBeDefined();
    expect(describedText(invalid).length, 'the error message is described').toBeGreaterThan(0);
    expect(
      radioGroups.some((g) => {
        const items = all(g, '[role="radio"]');
        return items.some((i) => i.disabled) && items.some((i) => !i.disabled);
      }),
      'a RadioGroup with one disabled item',
    ).toBe(true);
    expect(
      radioGroups.some((g) => all(g, '[role="radio"]').every((i) => i.disabled)),
      'a disabled RadioGroup',
    ).toBe(true);
    expect(
      radioGroups.some((g) => g.getAttribute('aria-required') !== 'true' && g.getAttribute('aria-invalid') !== 'true' && all(g, '[role="radio"]').every((i) => !i.disabled)),
      'a default RadioGroup',
    ).toBe(true);
    // SegmentedControl: default and with a disabled option.
    expect(segmented.length, 'SegmentedControl instances').toBeGreaterThanOrEqual(2);
    expect(segmented.some((g) => all(g, '[role="radio"]').some((i) => i.disabled)), 'a SegmentedControl with a disabled option').toBe(true);

    // Textarea: required, in error and disabled.
    const textareas = all(specimen('Input and Textarea'), 'textarea');
    expect(textareas.some((t) => t.getAttribute('aria-required') === 'true'), 'a required Textarea').toBe(true);
    expect(textareas.some((t) => t.getAttribute('aria-invalid') === 'true' && describedText(t).length > 0), 'a Textarea in error').toBe(true);
    expect(textareas.some((t) => t.disabled), 'a disabled Textarea').toBe(true);

    // DateTimeInput and DateInput: required, in error and disabled, each.
    const dates = specimen('DateTimeInput and DateInput');
    for (const type of ['datetime-local', 'date']) {
      const inputs = all(dates, `input[type="${type}"]`);
      expect(inputs.some((i) => i.getAttribute('aria-required') === 'true'), `${type} required`).toBe(true);
      expect(inputs.some((i) => i.getAttribute('aria-invalid') === 'true' && describedText(i).length > 0), `${type} in error`).toBe(true);
      expect(inputs.some((i) => i.disabled), `${type} disabled`).toBe(true);
    }
  });

  // @spec UI-DS-DEV-009
  it('opens each overlay from a trigger: dialog, confirm dialog, sheet, menu', async () => {
    const { user } = await renderGallery();
    const sec = section('Primitives');
    for (const name of ['Open dialog', 'Open confirm dialog', 'Open sheet']) {
      await user.click(within(sec).getByRole('button', { name }));
      await waitFor(() => expect(screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog')).not.toBeNull());
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog')).toBeNull());
    }
    expect(within(sec).getByRole('button', { name: 'Show tooltip' })).toBeInTheDocument();
    const menuTrigger = sec.querySelector('[aria-haspopup="menu"]');
    expect(menuTrigger, 'a dropdown menu trigger').not.toBeNull();
    menuTrigger.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
    await user.keyboard('{Escape}');
  });
});

describe('Formatting and labels section', () => {
  // @spec UI-DS-DEV-010
  it('shows fixed inputs and outputs for every format.js function and variant, and label() with the role-aware logAction', async () => {
    await renderGallery();
    const sec = section('Formatting and labels');
    const text = textOf(sec);
    for (const fn of ['formatDateTime', 'formatLocalDate', 'formatEncounter', 'formatBusinessDuration', 'formatScore', 'formatMrn']) {
      expect(text, fn).toContain(fn);
    }
    for (const variant of ['datetime', 'date', 'time', 'compact', 'relative']) expect(text, variant).toMatch(new RegExp(`\\b${variant}\\b`));
    const outputs = {
      datetime: /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M [A-Z]{2,5}$/,
      date: /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/,
      time: /^\d{1,2}:\d{2} [AP]M [A-Z]{2,5}$/,
      compact: /^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M [A-Z]{2,5}$/,
      relative: /^\d+ \w+ ago$/,
      duration: /^(\d+d \d+h|\d+h \d+m|\d+m)$/,
      durationBusiness: /^(\d+d \d+h|\d+h \d+m|\d+m) business$/,
      score: /^\d{1,3}\.\d%$/,
      mrnEnding: /^MRN ending \d{4}$/,
    };
    for (const [name, pattern] of Object.entries(outputs)) {
      expect(within(sec).queryAllByText(pattern).length, `${name} output`).toBeGreaterThan(0);
    }
    for (const literal of ['Not recorded', 'Not scored', 'MRN hidden', 'Log completion evidence', 'Log action']) {
      expect(within(sec).queryAllByText(literal, { exact: true }).length, literal).toBeGreaterThan(0);
    }
    expect(text).toMatch(/\blabel\b/);
    expect(text).toMatch(/Operational Lead|ops_lead/);
  });
});

describe('quiet by construction', () => {
  // @spec UI-DS-DEV-012
  it('renders no unknown-key or missing-timezone example and calls console.error never', async () => {
    const errors = vi.spyOn(console, 'error');
    await renderGallery();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryAllByText(/Unknown \(/)).toHaveLength(0);
    expect(screen.queryAllByText(/\(timezone missing\)/)).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
  });

  // @spec UI-DS-DEV-003
  it('sends no request to /api', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const eventSources = [];
    vi.stubGlobal(
      'EventSource',
      class {
        constructor(url) {
          eventSources.push(String(url));
        }
        close() {}
        addEventListener() {}
      },
    );
    await renderGallery('?theme=dark');
    await new Promise((r) => setTimeout(r, 50));
    const urls = [
      ...fetchSpy.mock.calls.map(([input]) => String(input?.url ?? input)),
      ...open.mock.calls.map((args) => String(args[1])),
      ...eventSources,
    ];
    expect(urls.filter((u) => /(^|\/\/[^/]+)\/api(\/|$|\?)/.test(u) || u.startsWith('/api'))).toEqual([]);
  });
});

describe('fixtures', () => {
  // @spec UI-DS-DEV-013
  it('keeps sample values in galleryFixtures.js as test data: no real identifiers, reserved email domains, no em dash', async () => {
    const { GALLERY_FIXTURES } = await import('@/ui/dev/galleryFixtures.js');
    expect(GALLERY_FIXTURES && typeof GALLERY_FIXTURES === 'object').toBe(true);
    const all = leaves(GALLERY_FIXTURES);
    expect(all.length).toBeGreaterThan(10);
    for (const { path, value } of all.filter((l) => typeof l.value === 'string')) {
      expect(value, path).not.toContain('\u2014');
      expect(value, `${path}: no real identifier (long digit run)`).not.toMatch(/\d{6,}/);
      expect(value, `${path}: no SSN-shaped value`).not.toMatch(/\b\d{3}-\d{2}-\d{4}\b/);
      if (/@/.test(value) && /^[^\s@]+@[^\s@]+$/.test(value)) {
        expect(value, `${path}: reserved test email domain`).toMatch(/@(example\.(com|org|net)|[\w.-]+\.(test|example|invalid|local))$/i);
      }
      if (/mrn/i.test(path)) expect(value, `${path}: synthetic MRN`).not.toMatch(/\d{5,}/);
    }
  });

  // @spec UI-DS-DEV-013
  it('draws sample instants, MRNs and emails from the fixture module, not from literals in the gallery', () => {
    const source = readRepoFile('src/ui/dev/DesignGallery.jsx');
    expect(source).toMatch(/galleryFixtures/);
    expect(source).not.toMatch(/['"`]\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(source).not.toMatch(/••••/);
    expect(source).not.toMatch(/['"`][^'"`\s]+@[\w-]+\.[\w.]+['"`]/);
  });

  // @spec UI-DS-DEV-013
  it('gives no control a literal sample value: every value and defaultValue comes from the fixtures, except option keys', () => {
    const source = readRepoFile('src/ui/dev/DesignGallery.jsx');
    // Components whose value props are option or tab keys, not sample record values.
    const KEY_TAKERS = new Set(['Tabs', 'TabsTrigger', 'TabsContent', 'DropdownMenuRadioItem', 'RadioGroupItem']);
    const literalProp = /<([A-Z][\w.]*)\b(?:=>|[^<>])*?\b(defaultValue|value)=\s*(?:\{\s*)?(["'`])([^"'`]*)\3/g;
    // Self-check: the matcher sees both JSX string forms.
    expect([...'<Input defaultValue="HAVEN" />'.matchAll(literalProp)]).toHaveLength(1);
    expect([...'<Input value={\'Missed callback\'} />'.matchAll(literalProp)]).toHaveLength(1);
    expect([...'<Input onChange={() => go()} value="Missed callback" />'.matchAll(literalProp)]).toHaveLength(1);
    expect([...'<Input defaultValue={FX.records.programCode} />'.matchAll(literalProp)]).toHaveLength(0);
    // The scan reaches the gallery's real key-taking props, so it is not vacuous.
    expect([...source.matchAll(literalProp)].some((m) => KEY_TAKERS.has(m[1]))).toBe(true);
    const offenders = [...source.matchAll(literalProp)]
      .filter((m) => !KEY_TAKERS.has(m[1]))
      .map((m) => `<${m[1]} ${m[2]}="${m[4]}">`);
    expect(offenders).toEqual([]);
  });
});
