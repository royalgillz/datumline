// The page reload, one seam for the App's Reload paths (the UserSwitched
// banner's Reload through the boot, the new-version Reload), so a test can
// observe the moment the page unloads.

/** Reload the page. @spec UI-NAV-BOOT-044, UI-NAV-DIRTY-017 */
export function reloadPage() {
  window.location.reload();
}
