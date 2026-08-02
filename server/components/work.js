// The `work` component (work-queues design: Work item read model, Module Map;
// shell-and-navigation design: Search read model). It registers two read-only
// queries through DATA's `platform.query` and no action:
//   - `myWork` on collection `work-items` (`POST /api/work-items/queries/myWork`);
//   - `records` on collection `search` (`POST /api/search/queries/records`).
// Both read models get IAM's provided functions, the committed read view and
// its instant; My Work also reads DATA's health and store counters, bound from
// the route services at assembly as NOTIF binds its own.
// Test data only: this module holds no record and no PHI.
import { myWork } from '../readmodels/work-items.js';
import { searchRecords } from '../readmodels/search.js';
import { myWorkQueryRequest } from '../../src/domain/schemas/workItems.js';
import { searchRecordsRequest } from '../../src/domain/schemas/search.js';

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec UI-WORK-API-001, UI-WORK-API-002, UI-WORK-API-021, UI-NAV-SEARCH-001, UI-NAV-SEARCH-002, UI-NAV-SEARCH-017, UI-NAV-SEARCH-021
export function register(platform) {
  const iam = {
    canSee: platform.use('iam.canSee'),
    canPerform: platform.use('iam.canPerform'),
    project: platform.use('iam.project'),
    directory: platform.use('iam.directory'),
  };
  let services = null;
  platform.routes((router, bound) => {
    services = bound;
  }, { public: false });
  const readContext = (view) => ({ view, now: view.now, iam, health: services?.health ?? null, repo: services?.repo ?? null });

  platform.query({
    collection: 'work-items',
    name: 'myWork',
    schema: myWorkQueryRequest,
    handler(view, { actor, meta }) {
      const result = myWork(readContext(view), actor);
      // DATA answers storeEpoch and storeRev itself; the handler adds the instant the list next changes.
      if (meta && typeof meta === 'object') meta.nextChangeAtIso = result.meta.nextChangeAtIso;
      return { items: result.items };
    },
  });
  platform.query({
    collection: 'search',
    name: 'records',
    schema: searchRecordsRequest,
    handler: (view, { input, actor }) => searchRecords(readContext(view), actor, input),
  });
}
