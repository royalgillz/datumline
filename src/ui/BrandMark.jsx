// The Groundline mark, drawn from the one brand asset slot (BRAND_ASSETS).
//
// - Below 24 px: always the simplified three-bar favicon geometry.
// - 24 px and larger, tone "color": the full mark (its dark-background
//   variant while the dark theme is active).
// - 24 px and larger, tone "mono": the single-colour mark as a CSS mask
//   filled with currentColor, so it inherits the surrounding text colour.
// Lockup files are never used. Without a `label` the mark is decorative
// (it sits beside the visible product name); with one it is an image with
// that accessible name.
import { forwardRef } from 'react';
import { cn } from './cn.js';
import { BRAND_ASSETS } from './brand.js';

const SMALL_LIMIT = 24;

function maskStyle(src, px) {
  const url = `url("${src}")`;
  return {
    width: px,
    height: px,
    maskImage: url,
    WebkitMaskImage: url,
    maskSize: 'contain',
    WebkitMaskSize: 'contain',
    maskRepeat: 'no-repeat',
    WebkitMaskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskPosition: 'center',
  };
}

// @spec UI-DS-BRAND-011, UI-DS-BRAND-012, UI-DS-BRAND-018
export const BrandMark = forwardRef(function BrandMark({ size = 24, tone = 'color', label, className, style, ...props }, ref) {
  const px = Number(size) || SMALL_LIMIT;
  const named = typeof label === 'string' && label.length > 0;
  const a11y = named ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };

  if (px < SMALL_LIMIT) {
    return (
      <img
        ref={ref}
        src={BRAND_ASSETS.favicon}
        width={px}
        height={px}
        alt={named ? label : ''}
        aria-hidden={named ? undefined : true}
        draggable={false}
        className={cn('inline-block shrink-0 align-middle', className)}
        style={style}
        {...props}
      />
    );
  }

  if (tone === 'mono') {
    // An inline SVG box filled with currentColor and masked by the mono
    // asset, so the mark inherits the surrounding text colour and is still a
    // graphic element of the requested size.
    return (
      <svg
        ref={ref}
        {...a11y}
        focusable="false"
        data-brand-tone="mono"
        width={px}
        height={px}
        viewBox={`0 0 ${px} ${px}`}
        className={cn('inline-block shrink-0 align-middle', className)}
        style={{ ...maskStyle(BRAND_ASSETS.markMono, px), ...style }}
        {...props}
      >
        <rect width={px} height={px} fill="currentColor" />
      </svg>
    );
  }

  return (
    <span ref={ref} {...a11y} data-brand-tone="color" className={cn('inline-flex shrink-0 align-middle', className)} style={style} {...props}>
      <img src={BRAND_ASSETS.mark} width={px} height={px} alt="" draggable={false} className="block dark:hidden" />
      <img src={BRAND_ASSETS.markDark} width={px} height={px} alt="" draggable={false} className="hidden dark:block" />
    </span>
  );
});

// The 24 px mono mark inside a 32 px brand tile (sidebar header; the
// collapsed sidebar shows the tile alone).
// @spec UI-DS-BRAND-015, UI-DS-BRAND-016
export const BrandTile = forwardRef(function BrandTile({ label, className, ...props }, ref) {
  return (
    <span
      ref={ref}
      className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand text-on-brand', className)}
      {...props}
    >
      <BrandMark size={24} tone="mono" label={label} />
    </span>
  );
});
