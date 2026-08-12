// DiffCard: the diff card page pattern for version comparison (slice 5) and
// approvals (slice 9). The consumer builds the rows; `changed` alone decides
// whether a row sits in the before and after table or behind the one
// disclosure of unchanged fields. The card never compares values itself.
import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from './Button.jsx';
import { Card, CardContent, CardHeader, CardTitle } from './Card.jsx';
import { cn } from './cn.js';

// The table type of every Groundline table: overline headers on --bg, small body cells.
const HEAD = 'border-b border-border bg-bg px-3 py-2 text-left align-bottom text-overline uppercase text-muted';
// Words never split while they fit a column; a token longer than its column breaks, and the table scrolls inside its region at worst.
const CELL = 'px-2 py-2 align-top text-small sm:px-3';

// A group heading: one cell across the three columns, in the overline style of the table type.
const GROUP = 'border-b border-border bg-bg px-2 pt-3 pb-1 text-left text-overline uppercase text-muted sm:px-3';

function Row({ row }) {
  return (
    <tr className="border-b border-border last:border-b-0">
      <td className={cn(CELL, 'text-text', row.changed ? 'font-medium' : null)}>{row.label}</td>
      <td className={cn(CELL, 'break-words hyphens-auto sm:hyphens-manual text-muted')}>{row.before}</td>
      <td className={cn(CELL, 'break-words hyphens-auto sm:hyphens-manual text-text')}>{row.after}</td>
    </tr>
  );
}

function GroupHeading({ children }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={3} className={GROUP}>
        {children}
      </th>
    </tr>
  );
}

/** The shown rows split into runs, each headed by the label of the group that names its key (null for none). */
function runsOf(rows, groups) {
  const groupOf = new Map();
  for (const group of groups ?? []) for (const key of group.rowKeys ?? []) groupOf.set(key, group);
  const runs = [];
  for (const row of rows) {
    const group = groupOf.get(row.key) ?? null;
    const last = runs.at(-1);
    if (last && last.group === group) last.rows.push(row);
    else runs.push({ group, rows: [row] });
  }
  return runs;
}

/**
 * @param {{ title: import('react').ReactNode,
 *   rows: Array<{ key: string, label: import('react').ReactNode, before: import('react').ReactNode, after: import('react').ReactNode, changed: boolean }>,
 *   pinned?: Array<{ key: string, label: import('react').ReactNode, before: import('react').ReactNode, after: import('react').ReactNode, changed: boolean }>,
 *   groups?: Array<{ key: string, label: import('react').ReactNode, rowKeys: string[] }>,
 *   collapsedLabel: string, fieldHeader?: string }} props
 * `pinned` rows show first under the heading "Outcome", changed or not, and
 * never collapse; `groups` head each run of rows; the unchanged rows, once
 * the disclosure opens, join the same table in their order.
 */
// @spec UI-DS-PAGE-008, UI-DS-PAGE-009, UI-DS-PAGE-016
export function DiffCard({ title, rows = [], pinned = [], groups = [], collapsedLabel = 'Unchanged fields', fieldHeader = 'Field', className }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const unchanged = rows.filter((row) => !row.changed);
  const shown = rows.filter((row) => row.changed || open);
  const runs = runsOf(shown, groups);
  const Icon = open ? ChevronDown : ChevronRight;

  return (
    <Card data-slot="diff-card" className={cn(className)}>
      <CardHeader>
        <CardTitle as="h3" className="text-h3">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {pinned.length > 0 || shown.length > 0 ? (
          // A scroll region must be reachable by keyboard (axe scrollable-region-focusable).
          <div id={panelId} role="region" aria-label="Changed fields" tabIndex={0} className="overflow-x-auto rounded-sm focus-visible:ring-2 focus-visible:ring-(--focus-ring) focus-visible:outline-none">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD, 'w-1/4')}>
                    {fieldHeader}
                  </th>
                  <th scope="col" className={HEAD}>
                    Before
                  </th>
                  <th scope="col" className={HEAD}>
                    After
                  </th>
                </tr>
              </thead>
              {pinned.length > 0 ? (
                <tbody>
                  <GroupHeading>Outcome</GroupHeading>
                  {pinned.map((row) => (
                    <Row key={row.key} row={row} />
                  ))}
                </tbody>
              ) : null}
              {runs.map((run, i) => (
                <tbody key={`${run.group?.key ?? 'rows'}-${i}`}>
                  {run.group ? <GroupHeading>{run.group.label}</GroupHeading> : null}
                  {run.rows.map((row) => (
                    <Row key={row.key} row={row} />
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        ) : null}
        {unchanged.length > 0 ? (
          <Button variant="ghost" size={32} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((v) => !v)} className="self-start px-2">
            <Icon aria-hidden="true" focusable="false" className="size-4 text-muted" />
            {`${collapsedLabel} (${unchanged.length})`}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
