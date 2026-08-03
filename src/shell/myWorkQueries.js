// The My Work query keys that gate the first boot's Ready for each role
// (shell-and-navigation design, Boot and Session States, The role's My Work
// queries). Every role has the one myWork query: UI-WORK's
// single query computes every item kind a role can receive. The KPI rail's
// work counts are never part of the set.

const MY_WORK = Object.freeze(['myWork']);

/**
 * The My Work query keys for a role key, as a frozen list.
 * @param {string} _roleKey
 * @returns {readonly string[]}
 */
// @spec UI-NAV-WORKQ-001, UI-WORK-STATE-022
export function myWorkQueriesFor(_roleKey) {
  return MY_WORK;
}
