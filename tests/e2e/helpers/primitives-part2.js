// Gallery contract used by the area 4 overlay browser tests. The design-system
// gallery (#/dev/gallery, Primitives section) opens every overlay from a
// trigger (UI-DS-DEV-009); these are the accessible names of those triggers.
export const GALLERY_URL = '/#/dev/gallery';

export const TRIGGERS = {
  dialog: 'Open dialog',
  confirmDialog: 'Open confirm dialog',
  sheet: 'Open sheet',
  tooltip: 'Show tooltip',
};

export async function openGallery(page, theme) {
  const url = theme ? `${GALLERY_URL}?theme=${theme}` : GALLERY_URL;
  await page.goto(url);
  await page
    .getByRole('heading', { level: 1, name: 'Design system gallery' })
    .waitFor({ state: 'visible' });
}

// True when the focused element sits inside the given element handle.
export async function focusIsInside(page, locator) {
  const handle = await locator.elementHandle();
  return page.evaluate((el) => el.contains(document.activeElement), handle);
}
