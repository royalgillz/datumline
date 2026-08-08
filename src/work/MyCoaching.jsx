// My coaching for Operational Personnel (work-queues design, Table View and
// List Conventions, My coaching): the Evaluations list in two groups, Active
// and Completed, each its own list with its own request, paging and states.
// The server's role scope makes each group's set, so each sends only its
// status filter. Paging is held per group in memory: one `cursor` in the URL
// cannot carry two lists' pages.
import { useState } from 'react';

import { EmptyState } from '../ui/EmptyState.jsx';
import { PageHeader } from '../ui/PageHeader.jsx';
import { DensityControl } from './DataTable.jsx';
import { EvaluationListView } from './EvaluationTable.jsx';

const GROUPS = Object.freeze([
  { key: 'active', title: 'Active', status: 'assigned_ops,coaching_delivered', emptyText: 'No coaching assigned to you right now' },
  { key: 'completed', title: 'Completed', status: 'closed', emptyText: 'No accepted coaching yet' },
]);

/** @spec UI-WORK-TABLE-026, UI-WORK-TABLE-033, UI-WORK-TABLE-034, UI-WORK-TABLE-035 */
function Group({ group }) {
  const [paging, setPaging] = useState({ cursor: null, stack: [], limit: '25', sort: null });
  const headingId = `my-coaching-${group.key}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-h3">
        {group.title}
      </h2>
      <EvaluationListView
        label={`${group.title} coaching`}
        query={{ status: group.status, ...(paging.sort ? { sort: paging.sort } : {}) }}
        sort={paging.sort}
        cursor={paging.cursor}
        stack={paging.stack}
        limit={paging.limit}
        onPage={({ cursor, stack }) => setPaging((held) => ({ ...held, cursor, stack }))}
        onLimitChange={(limit) => setPaging((held) => ({ ...held, limit, cursor: null, stack: [] }))}
        onSortChange={(sort) => setPaging((held) => ({ ...held, sort, cursor: null, stack: [] }))}
        empty={<EmptyState variant="no-results" title={group.emptyText} />}
      />
    </section>
  );
}

/**
 * The `evaluations` page for a holder of `evaluation.coach`: no filter chip
 * and no export control in either group; the page header holds the one
 * density control both groups read.
 * @spec UI-WORK-TABLE-003, UI-WORK-TABLE-026, UI-WORK-TABLE-036, UI-WORK-EXPORT-006, RPT-LIST-004, IAM-VIS-042, UI-WORK-TABLE-045
 * @spec RPT-LIST-045, EVAL-VIS-030
 */
export function MyCoaching() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="My coaching" actions={<DensityControl />} />
      {GROUPS.map((group) => (
        <Group key={group.key} group={group} />
      ))}
    </div>
  );
}
