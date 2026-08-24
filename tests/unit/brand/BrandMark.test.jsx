// BrandMark and BrandTile: the D1 mark from the one asset slot at 24 px and
// larger, and the simplified favicon geometry below 24 px.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { BrandMark, BrandTile } from '@/ui/BrandMark.jsx';
import { BRAND_ASSETS } from '@/ui/brand.js';

// Every /brand/ asset URL the rendered output references, whether through
// an img src, an SVG <use> or <image> href, or an inline CSS url().
function brandRefs(container) {
  const refs = [];
  for (const el of container.querySelectorAll('*')) {
    for (const attr of el.getAttributeNames()) {
      const value = el.getAttribute(attr) || '';
      const matches = value.match(/\/brand\/[A-Za-z0-9._-]+\.svg/g);
      if (matches) refs.push(...matches);
    }
  }
  return refs;
}

function renderedSize(el) {
  const w = el.getAttribute('width') ?? el.style.width;
  const h = el.getAttribute('height') ?? el.style.height;
  return { w: String(w).replace('px', ''), h: String(h).replace('px', '') };
}

function sizedElement(container, size) {
  const all = [...container.querySelectorAll('*')];
  return all.find((el) => {
    const { w, h } = renderedSize(el);
    return w === String(size) && h === String(size);
  });
}

describe('brand asset slot', () => {
  // @spec UI-DS-BRAND-011
  it('supplies the D1 assets by default, served from /brand/', () => {
    expect(BRAND_ASSETS.mark).toBe('/brand/d1-mark.svg');
    expect(BRAND_ASSETS.markMono).toBe('/brand/d1-mark-mono.svg');
    expect(BRAND_ASSETS.favicon).toBe('/brand/d1-favicon.svg');
    expect(BRAND_ASSETS.appIcon).toBe('/brand/d1-appicon.svg');
  });
});

describe('BrandMark', () => {
  for (const size of [24, 32, 48]) {
    // @spec UI-DS-BRAND-011
    it(`renders the full mark from the asset slot at ${size} px`, () => {
      const { container } = render(<BrandMark size={size} />);
      const refs = brandRefs(container);
      expect(refs).toContain(BRAND_ASSETS.mark);
      expect(refs).not.toContain(BRAND_ASSETS.favicon);
      expect(sizedElement(container, size)).toBeTruthy();
    });
  }

  // @spec UI-DS-BRAND-011
  it('renders the mono mark from the asset slot at 24 px when tone is mono', () => {
    const { container } = render(<BrandMark size={24} tone="mono" />);
    const refs = brandRefs(container);
    expect(refs).toContain(BRAND_ASSETS.markMono);
    expect(refs).not.toContain(BRAND_ASSETS.favicon);
  });

  for (const size of [16, 20, 23]) {
    // @spec UI-DS-BRAND-012
    it(`uses the three-bar favicon geometry, never the full mark, at ${size} px`, () => {
      const { container } = render(<BrandMark size={size} />);
      const refs = brandRefs(container);
      expect(refs).toContain(BRAND_ASSETS.favicon);
      expect(refs).not.toContain(BRAND_ASSETS.mark);
      expect(refs).not.toContain(BRAND_ASSETS.markMono);
      expect(sizedElement(container, size)).toBeTruthy();
    });
  }

  // @spec UI-DS-BRAND-012
  it('uses the favicon geometry below 24 px in the mono tone too', () => {
    const { container } = render(<BrandMark size={16} tone="mono" />);
    const refs = brandRefs(container);
    expect(refs).toContain(BRAND_ASSETS.favicon);
    expect(refs).not.toContain(BRAND_ASSETS.mark);
    expect(refs).not.toContain(BRAND_ASSETS.markMono);
  });

  // @spec UI-DS-BRAND-018
  it('never references a lockup SVG at any size or tone', () => {
    for (const size of [16, 24, 48]) {
      for (const tone of ['color', 'mono']) {
        const { container, unmount } = render(<BrandMark size={size} tone={tone} />);
        expect(container.innerHTML).not.toMatch(/lockup/);
        unmount();
      }
    }
  });
});

describe('BrandTile', () => {
  // @spec UI-DS-BRAND-011
  it('renders the 24 px mono mark from the asset slot inside a 32 px tile', () => {
    const { container } = render(<BrandTile />);
    const refs = brandRefs(container);
    expect(refs).toContain(BRAND_ASSETS.markMono);
    const tile = container.firstElementChild;
    const tileClass = typeof tile.className === 'string' ? tile.className : '';
    const w32 = /(^|\s)(w-8|w-\[32px\]|size-8|size-\[32px\])(\s|$)/.test(tileClass) || tile.style.width === '32px';
    const h32 = /(^|\s)(h-8|h-\[32px\]|size-8|size-\[32px\])(\s|$)/.test(tileClass) || tile.style.height === '32px';
    const tileIs32 = (w32 && h32) || renderedSize(tile).w === '32';
    expect(tileIs32).toBe(true);
    expect(sizedElement(container, 24)).toBeTruthy();
  });

  // @spec UI-DS-BRAND-015
  it('draws d1-mark-mono.svg at 24 px as a currentColor fill in a 32 px tile, so the mark takes the tile ink', () => {
    const { container } = render(<BrandTile />);
    const tile = container.firstElementChild;
    expect(tile.className).toMatch(/(^|\s)size-8(\s|$)/);
    // The tile sets the ink the mark inherits.
    expect(tile.className).toMatch(/(^|\s)text-on-brand(\s|$)/);
    const marks = tile.querySelectorAll('svg[data-brand-tone="mono"]');
    expect(marks).toHaveLength(1);
    const svg = marks[0];
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('height')).toBe('24');
    // The asset is the mono mark, applied as the mask of the graphic.
    const mask = svg.style.maskImage || svg.style.webkitMaskImage || svg.getAttribute('style');
    expect(mask).toContain('/brand/d1-mark-mono.svg');
    expect(BRAND_ASSETS.markMono).toBe('/brand/d1-mark-mono.svg');
    // The visible paint is a rect filled with currentColor, and nothing on the
    // mark sets a colour of its own, so it inherits the tile colour.
    const rects = svg.querySelectorAll('rect');
    expect(rects).toHaveLength(1);
    expect(rects[0].getAttribute('fill')).toBe('currentColor');
    expect(svg.style.color).toBe('');
    expect(svg.getAttribute('fill')).toBeNull();
    expect(String(svg.getAttribute('class') || '')).not.toMatch(/(^|\s)(text|fill)-/);
  });
});
