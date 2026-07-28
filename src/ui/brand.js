// Product identity constants. The product name lives in code, never in
// settings; the organization name and endorsement line are configuration
// delivered by the server, so this module holds no default for either.
// @spec UI-DS-BRAND-001, UI-DS-BRAND-006, UI-DS-BRAND-010, UI-DS-BRAND-011, UI-DS-BRAND-018, UI-DS-BUILD-022

export { PRODUCT_NAME } from '../domain/constants.js';

// Defined at build time from package.json by vite.web.config.js (and by
// vitest.config.js for tests).
export const APP_VERSION = __APP_VERSION__;

// The one brand asset slot, served from web/public/brand/ at /brand/.
// G1 "Ground Wave" by default; the slot accepts the G2 files in its place.
// Lockup files are never listed: they carry fixed endorsement text.
export const BRAND_ASSETS = Object.freeze({
  mark: '/brand/g1-mark.svg',
  markDark: '/brand/g1-mark-dark.svg',
  markMono: '/brand/g1-mark-mono.svg',
  favicon: '/brand/g1-favicon.svg',
  appIcon: '/brand/g1-appicon.svg',
});
